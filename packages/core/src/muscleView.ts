// What the muscle sheet prints (RFC 0118): the one-line verdict, its two
// dimensions, six weeks of sets, what fed the muscle and its quality mix.
// Moved out of the web app's MuscleSheet, sentence for sentence. The log flow
// behind the sheet's button is a capture, not a read, and is not here.
import { GAP_CUTOFF, MUSCLE_QUALITIES, targetShape, type MuscleQuality } from './adaptations'
import { MUSCLE_SET_TARGET, MUSCLE_WINDOW_DAYS, RECOVER_DAYS, WEEKLY_SET_FLOOR } from './constants/reads'
import {
  HISTORY_WEEKS, muscleQualityMix, muscleSources, muscleStates, muscleWeeklySets, windowMuscleTarget, type MuscleState,
} from './fusedRead'
import type { ReadRows } from './reads'
import { fmtAgo, fmtSets, QUALITY_SHORT, rampStep } from './words'

/** Where the muscle stands. A client draws it: `untrained` and `gap` are the
 *  two that ask for work and read inverted. */
export type MuscleStanding = 'untrained' | 'recovering' | 'over' | 'gap' | 'close'

/** One of the sheet's two dimensions: a figure, what it is out of, a bar. */
export interface MuscleDimension {
  value: string
  unit: string
  /** The bar's fill, out of 100. */
  pct: number
  note: string
}

/** One week's bar. */
export interface MuscleWeek {
  /** 'w1' is the oldest. */
  label: string
  value: string
  /** The bar's height as a share of the tallest, or of the weekly target when
   *  no week reached it, 0 to 1. */
  share: number
  tone: 'none' | 'under' | 'met'
}

/** One quality's sets or sessions on this muscle, on its own target. */
export interface QualityMixItem {
  key: MuscleQuality
  label: string
  value: string
  /** What it is out of, as printed after the value: '/20', '/4 sess'. */
  of: string
  /** The bar's fill, out of 100, and its band on the map's ramp. */
  pct: number
  step: 0 | 1 | 2 | 3
  /** Nothing in the window. */
  none: boolean
}

export interface MuscleView {
  date: string
  muscle: string
  verdict: { standing: MuscleStanding; text: string; sub: string }
  stimulus: MuscleDimension
  recovery: MuscleDimension
  weeks: { title: string; target: string; bars: MuscleWeek[] }
  /** The lifts that fed it in the window, most sets first. */
  fedBy: { exercise: string; sets: string }[]
  /** Said in the list's place when it is empty. */
  fedByNone: string
  mix: { title: string; items: QualityMixItem[] }
}

function verdictFor(state: MuscleState | undefined): MuscleView['verdict'] {
  const sets = fmtSets(state?.sets ?? 0)
  const fill = state?.fillFraction ?? 0
  const daysSince = state?.daysSince ?? null
  if (daysSince === null) {
    return {
      standing: 'untrained', text: 'Never trained.',
      sub: `Zero sets in the last ${MUSCLE_WINDOW_DAYS} days and no logged history — the biggest kind of gap.`,
    }
  }
  if (state?.recovering) {
    return {
      standing: 'recovering', text: 'Recently hit — leave it.',
      sub: `Last stimulus ${fmtAgo(daysSince)} — inside the ${RECOVER_DAYS * 24} h recovery window.`,
    }
  }
  if (fill >= 1) {
    return {
      standing: 'over', text: 'Recovered — but back off.',
      sub: `At ${Math.round(fill * 100)}% of the ${MUSCLE_WINDOW_DAYS}-day target with ${sets} sets. It is available; it is just not what is missing.`,
    }
  }
  if (fill < GAP_CUTOFF) {
    return {
      standing: 'gap', text: 'Train it.',
      sub: `Fully recovered and under target: ${sets} sets in ${MUSCLE_WINDOW_DAYS} days, last stimulus ${daysSince} d ago.`,
    }
  }
  return {
    standing: 'close', text: 'Recovered, close to target.',
    sub: `${sets} sets in ${MUSCLE_WINDOW_DAYS} days — ${Math.round(fill * 100)}% of the target and recovered.`,
  }
}

/** The sheet for one muscle, by its name in the catalogue, on `date`. */
export function muscleView(rows: ReadRows, muscle: string, date: string): MuscleView {
  const { weights, exerciseMuscles, muscleGroups, exerciseAdaptations, adaptationTargets } = rows
  const state = muscleStates(weights, exerciseMuscles, muscleGroups, date).find(s => s.name === muscle)
  const daysSince = state?.daysSince ?? null

  const weeks = muscleWeeklySets(weights, exerciseMuscles, muscle, date)
  const tallest = Math.max(WEEKLY_SET_FLOOR, ...weeks)

  // Each quality on its own target, through the resolver and the scaler the
  // Adaptations map uses (064); power counts sessions, the others sets (0012).
  const shapes = MUSCLE_QUALITIES.map(key => ({ key, ...targetShape(key, adaptationTargets) }))
  const mix = muscleQualityMix(
    weights, exerciseMuscles, muscle, exerciseAdaptations, date,
    Object.fromEntries(shapes.map(s => [s.key, s.unit])),
  )

  return {
    date,
    muscle,
    verdict: verdictFor(state),
    stimulus: {
      value: fmtSets(state?.sets ?? 0),
      unit: `/ ${MUSCLE_SET_TARGET} hard sets`,
      pct: Math.min(100, Math.round((state?.fillFraction ?? 0) * 100)),
      note: `${MUSCLE_WINDOW_DAYS}-day window · ${WEEKLY_SET_FLOOR}/wk · power sets count on their own map`,
    },
    recovery: {
      value: daysSince === null ? '—' : String(daysSince),
      unit: daysSince === null ? 'never trained' : 'days ago',
      pct: daysSince === null ? 100 : Math.min(100, Math.round((100 * daysSince) / RECOVER_DAYS)),
      note: `recovered after ${RECOVER_DAYS * 24} h`,
    },
    weeks: {
      title: `SETS PER WEEK, LAST ${HISTORY_WEEKS} WEEKS`,
      target: `target ${WEEKLY_SET_FLOOR}/wk`,
      bars: weeks.map((n, i) => ({
        label: `w${i + 1}`,
        value: fmtSets(n),
        share: n / tallest,
        tone: n === 0 ? 'none' : n < WEEKLY_SET_FLOOR ? 'under' : 'met',
      })),
    },
    fedBy: muscleSources(weights, exerciseMuscles, muscle, date)
      .filter(s => s.windowSets > 0)
      .sort((a, b) => b.windowSets - a.windowSets)
      .map(s => ({ exercise: s.exercise, sets: `${fmtSets(s.windowSets)} sets` })),
    fedByNone: `— nothing in the last ${MUSCLE_WINDOW_DAYS} days`,
    mix: {
      title: `QUALITY MIX, LAST ${MUSCLE_WINDOW_DAYS} DAYS`,
      items: shapes.map(({ key, unit, weekly }) => {
        const target = windowMuscleTarget(weekly)
        const fraction = target > 0 ? mix[key] / target : 0
        return {
          key,
          label: QUALITY_SHORT[key],
          value: fmtSets(mix[key]),
          of: `/${fmtSets(target)}${unit === 'sessions' ? ' sess' : ''}`,
          pct: Math.min(100, fraction * 100),
          step: rampStep(fraction),
          none: mix[key] === 0,
        }
      }),
    },
  }
}
