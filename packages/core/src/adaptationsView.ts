import { targetShape, weightSetsIn, thresholdEnduranceCount, GAP_CUTOFF } from './adaptations'
import { ADAPTATIONS, ADAPTATION_PRINCIPLE } from './constants/adaptations'
import { MUSCLE_WINDOW_DAYS } from './constants/reads'
import { muscleQualityStatesFor, muscleWindow, qualityStates, rankMuscleGaps, type MuscleState } from './fusedRead'
import { coverageOn, type ReadRows } from './reads'
import { zoneFills, type ZoneFill } from './bodyMap'
import { mapCallouts, type MapCallout } from './homeView'
import { coverageLine, fmtAgo, fmtSets, rampStep } from './words'
import type { MuscleQuality, TargetShape, TargetUnit } from './adaptations'
import type { WholeBodyQuality } from './fusedRead'
import type { Adaptation } from './types'

// What the Adaptations screen prints (RFC 0118 step 2): the header, the body map
// for each of the four muscle-linked qualities, the muscle list behind it, and
// the effort spectrum of the whole-body three. All four maps come in one answer,
// so switching the quality on the screen asks nothing of the network.

/** A target's unit as the reads print it (roadmap 0012). */
const UNIT_WORD: Record<TargetUnit, string> = { sets: 'sets', sessions: 'sessions', minutes: 'min' }

/** One row of the all-muscles list, worst first. */
export interface MuscleListRow {
  muscle: string
  /** The fill's ramp band, 0 (the gap) to 3 (on target). */
  step: 0 | 1 | 2 | 3
  /** Sets in the window, as printed. */
  value: string
  /** "recovering", "never", "today" or "4 d ago". */
  note: string
  /** Never trained: the note is in the accent. */
  never: boolean
}

export interface QualityMap {
  /** "10 sets/wk per muscle". */
  shapeLine: string
  muscles: MuscleState[]
  zones: ZoneFill[]
  callouts: MapCallout[]
  list: {
    /** "10 sets/wk per muscle · 14-day window · target 20 sets". */
    sub: string
    /** The window target, as printed beside each row's value. */
    target: string
    rows: MuscleListRow[]
  }
}

/** One band of the effort spectrum. */
export interface SpectrumBand {
  key: WholeBodyQuality
  /** The fill's ramp band; null before anything is logged. */
  step: 0 | 1 | 2 | 3 | null
  /** blank: nothing logged at all; accent: stale or never; none: no edge. */
  edge: 'blank' | 'accent' | 'none'
  /** "3/6 sessions · 2 d ago", or "—" before anything is logged. */
  sub: string
  /** Endurance only, on a day it has sessions: "2 sessions at threshold". */
  threshold: string | null
}

/** How to train one adaptation: its prescription, row by row. */
export interface HowToTrain {
  title: string
  /** Its essence in a line. */
  summary: string
  /** "Load", "Reps", "Sets", "Rest", "Effort", with what each should be. */
  rows: { label: string; value: string }[]
  cue: string
  /** What the map does not show about it. */
  note: string | null
}

export interface AdaptationsView {
  date: string
  windowDays: number
  /** Nothing logged ever: the screen says so and points at logging. */
  zeroData: boolean
  /** "19 lifting sets · 1 cardio session". */
  counts: string
  /** "3 of 7 on target", or "Nothing to read yet.". */
  title: string
  /** The same sentence Home prints under its map; empty when there is no data. */
  sub: string
  maps: Record<MuscleQuality, QualityMap>
  spectrum: SpectrumBand[]
  /** Fixed copy, in the answer so that a sheet opens on it at once. */
  howTo: {
    qualities: Record<Adaptation, HowToTrain>
    /** Said under every one of them, then where the seven come from. */
    principle: string
    credit: string
  }
}

const MAP_ORDER: MuscleQuality[] = ['power', 'strength', 'hypertrophy', 'muscular_endurance']
const SPECTRUM_ORDER: WholeBodyQuality[] = ['anaerobic_capacity', 'vo2max', 'endurance']

/** 039 S4 (inventory D17): heavy strength work also builds power in the
 *  not-yet-strong, but the map never credits a strength set to power. */
const POWER_NOTE = 'If you already squat heavy, an empty power fill is a smaller gap than it looks: heavy strength sets also '
  + 'build power in the not-yet-strong (Cormie 2010). The map still counts velocity work only — that is the part '
  + 'that silently disappears from a lifter\'s week.'

const HOW_TO: AdaptationsView['howTo'] = {
  qualities: Object.fromEntries(ADAPTATIONS.map((a): [Adaptation, HowToTrain] => [a.key, {
    title: a.label,
    summary: a.summary,
    rows: [
      { label: 'Load', value: a.rx.load },
      { label: 'Reps', value: a.rx.reps },
      { label: 'Sets', value: a.rx.sets },
      { label: 'Rest', value: a.rx.rest },
      { label: 'Effort', value: a.rx.effort },
    ],
    cue: a.rx.cue,
    note: a.key === 'power' ? POWER_NOTE : null,
  }])) as Record<Adaptation, HowToTrain>,
  principle: ADAPTATION_PRINCIPLE,
  // A taxonomy credit only — the blanket attribution was false for four of the
  // protocols (039 S10, ledger D26); named protocols carry their author.
  credit: 'Seven adaptations after Dr. Andy Galpin (Huberman Lab guest series, 2023). Each prescription is sourced '
    + 'separately; named protocols carry their author.',
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function adaptationsView(rows: ReadRows, date: string): AdaptationsView {
  // The window's coverage and counts are those of adaptationsRead, read once
  // for all four maps, and the four maps share their per-entry work. A request has
  // a few milliseconds of compute on the Worker, so this matters.
  const { from } = muscleWindow(date)
  const inWindow = (d: string) => d >= from && d <= date
  const coverage = coverageOn(rows, date)
  const qualities = qualityStates(rows.cardio, rows.sports, date)
  const liftingSets = weightSetsIn(rows.weights, from, date)
  const cardioSessions = rows.cardio.filter(c => inWindow(c.date)).length + rows.sports.filter(c => inWindow(c.date)).length
  const atThreshold = thresholdEnduranceCount(rows.cardio, rows.sports, from, date, rows.hrMax)
  const shapes = Object.fromEntries(MAP_ORDER.map(q => [q, targetShape(q, rows.adaptationTargets)])) as Record<MuscleQuality, TargetShape>
  const states = muscleQualityStatesFor(
    rows.weights, rows.exerciseMuscles, rows.muscleGroups, shapes, rows.exerciseAdaptations, date,
  ) as Record<MuscleQuality, MuscleState[]>
  const mapRead = (q: MuscleQuality) => ({
    shape: shapes[q],
    muscles: states[q],
    gaps: rankMuscleGaps(states[q]).filter(m => m.fillFraction < GAP_CUTOFF),
  })
  const zeroData = rows.weights.length === 0 && rows.cardio.length === 0 && rows.sports.length === 0
  const onTarget = ADAPTATIONS.filter(a => coverage[a.key].met).length

  const maps = Object.fromEntries(MAP_ORDER.map(q => {
    const { shape, muscles, gaps } = mapRead(q)
    const unit = UNIT_WORD[shape.unit]
    const target = shape.weekly * MUSCLE_WINDOW_DAYS / 7
    const shapeLine = `${shape.weekly} ${unit}/wk per muscle`
    const map: QualityMap = {
      shapeLine,
      muscles,
      zones: zoneFills(muscles, zeroData),
      callouts: zeroData ? [] : mapCallouts(gaps, unit),
      list: {
        sub: `${shapeLine} · ${MUSCLE_WINDOW_DAYS}-day window · target ${fmtSets(target)} ${unit}`,
        target: fmtSets(target),
        rows: rankMuscleGaps(muscles).map(m => ({
          muscle: m.name,
          step: rampStep(m.fillFraction),
          value: fmtSets(m.sets),
          note: m.recovering ? 'recovering' : fmtAgo(m.daysSince),
          never: m.daysSince === null,
        })),
      },
    }
    return [q, map]
  })) as Record<MuscleQuality, QualityMap>

  const spectrum: SpectrumBand[] = SPECTRUM_ORDER.map(key => {
    const c = coverage[key]
    const q = qualities.find(s => s.key === key)
    const stale = q?.stale ?? true
    return {
      key,
      step: zeroData ? null : rampStep(c.target > 0 ? c.volume / c.target : 0),
      edge: zeroData ? 'blank' : stale ? 'accent' : 'none',
      sub: zeroData ? '—' : `${Math.round(c.volume)}/${Math.round(c.target)} ${UNIT_WORD[c.unit]} · ${fmtAgo(q?.daysSince ?? null)}`,
      threshold: !zeroData && key === 'endurance' && c.volume > 0 ? `${plural(atThreshold, 'session', 'sessions')} at threshold` : null,
    }
  })

  return {
    date,
    windowDays: MUSCLE_WINDOW_DAYS,
    zeroData,
    counts: `${plural(liftingSets, 'lifting set', 'lifting sets')} · ${plural(cardioSessions, 'cardio session', 'cardio sessions')}`,
    title: zeroData ? 'Nothing to read yet.' : `${onTarget} of ${ADAPTATIONS.length} on target`,
    sub: zeroData ? '' : coverageLine(coverage, MUSCLE_WINDOW_DAYS),
    maps,
    spectrum,
    howTo: HOW_TO,
  }
}
