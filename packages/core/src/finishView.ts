// What finishing a lift, or a superset, does to Home's muscle read (RFCs 0115,
// 0118): the body map before and after, the sets each muscle gained, and the
// quality the sets mostly trained. The lifts come from the form, not the log,
// so the question can be answered while the last tick is still being written.
import {
  MUSCLE_QUALITIES, muscleStimulus, type MuscleQuality,
} from './adaptations'
import { zoneFills, type ZoneFill } from './bodyMap'
import { ADAPTATION_MAP } from './constants/adaptations'
import { MUSCLE_SET_TARGET, MUSCLE_WINDOW_DAYS } from './constants/reads'
import { muscleStates, muscleWindow, type MuscleState } from './fusedRead'
import type { ExerciseMuscleLink, MuscleGroup, WeightEntry } from './types'
import { fmtSets, joinNames, muscleShort } from './words'
import { groupName } from './weightsView'

/** The most muscles the list names. */
const ROWS = 6

/** A lift being finished; `id` is its log entry once a set of it is in. */
export type FinishLift = Omit<WeightEntry, 'id' | 'supersetId'> & { id?: string }

export interface FinishView {
  date: string
  /** Null when the lifts count for no muscle: there is nothing to show. */
  change: {
    /** Before, then after. */
    maps: { label: string; zones: ZoneFill[] }[]
    /** The muscles the lifts reached, to be edged on both maps. */
    trained: string[]
    caption: string
    /** Most moved first. */
    rows: { muscle: string; before: string; after: string }[]
    /** "This exercise: mostly hypertrophy, 3 of 3 sets", then the window's. */
    mix: { label: string; mostly: string; count: string }[]
  } | null
}

interface MuscleChange { name: string; before: number; after: number }

/** The muscles a finish moves, most moved first: weighted sets in the muscle
 *  window before the entry and with it, the same count Home's map shades. */
export function muscleChanges(before: MuscleState[], after: MuscleState[]): MuscleChange[] {
  const was = new Map(before.map(m => [m.name, m.sets]))
  return after
    .map(m => ({ name: m.name, before: was.get(m.name) ?? 0, after: m.sets }))
    .filter(c => c.after - c.before > 1e-9)
    .sort((a, b) => (b.after - b.before) - (a.after - a.before) || a.name.localeCompare(b.name))
}

/** Which muscle-linked quality the sets mostly trained: the rep band of each,
 *  as the Adaptations read classifies it, a set counting for every quality its
 *  band covers. Ties are named together; null when no set trains one. */
function mixLine(label: string, weights: WeightEntry[], links: ExerciseMuscleLink[]) {
  const byQuality: Record<MuscleQuality, number> = muscleStimulus(weights, links, { from: '0000-01-01', to: '9999-12-31' }).sets
  const top = Math.max(0, ...MUSCLE_QUALITIES.map(q => byQuality[q]))
  if (top === 0) return null
  const named = MUSCLE_QUALITIES.filter(q => byQuality[q] === top).map(q => ADAPTATION_MAP[q].label.toLowerCase())
  const of = weights.reduce((n, w) => n + w.sets.length, 0)
  return { label, mostly: joinNames(named), count: `${top} of ${of} sets` }
}

export function finishView(
  rows: { weights: WeightEntry[]; exerciseMuscles: ExerciseMuscleLink[]; muscleGroups: MuscleGroup[] },
  lifts: FinishLift[], date: string,
): FinishView {
  const { exerciseMuscles, muscleGroups } = rows
  const ids = new Set(lifts.map(l => l.id).filter(Boolean))
  const rest = rows.weights.filter(w => !ids.has(w.id))
  const mine: WeightEntry[] = lifts.map((l, i) => ({ ...l, id: l.id ?? `form:${i}` }))
  const all = [...rest, ...mine]
  const before = muscleStates(rest, exerciseMuscles, muscleGroups, date)
  const after = muscleStates(all, exerciseMuscles, muscleGroups, date)
  const changes = muscleChanges(before, after)
  if (changes.length === 0) return { date, change: null }

  const win = muscleWindow(date)
  return {
    date,
    change: {
      maps: [{ label: 'Before', zones: zoneFills(before, false) }, { label: 'After', zones: zoneFills(after, false) }],
      trained: changes.map(c => c.name),
      caption: `Sets in the last ${MUSCLE_WINDOW_DAYS} days. Target is ${MUSCLE_SET_TARGET}.`,
      rows: changes.slice(0, ROWS).map(c => ({ muscle: muscleShort(c.name), before: fmtSets(c.before), after: fmtSets(c.after) })),
      mix: [
        mixLine(lifts.length > 1 ? `This ${groupName(lifts.length).toLowerCase()}` : 'This exercise', mine, exerciseMuscles),
        mixLine(`Last ${MUSCLE_WINDOW_DAYS} days`, all.filter(w => w.date >= win.from && w.date <= win.to), exerciseMuscles),
      ].filter(m => m !== null),
    },
  }
}
