// The Weights screen's own read as it is printed (RFC 0118 step 4): the log,
// newest first, with a superset as one block. What a lift can be filled from
// and its progress are asked for one lift at a time (catalogue/liftView.ts).
import { ONE_RM_REP_MAX } from './oneRepMax'
import { fmtSet } from './sets'
import type { WeightEntry } from './types'
import { groupBy, uniqSorted } from './utils'
import { fmtDate } from './words'

// Supersets and circuits (RFC 0106): lifts sharing a group id are done back to
// back. One shape for plans and logged entries alike, since a plan's group id
// becomes the logged entry's `supersetId` unchanged.

/** Two lifts are a superset; three or more are a circuit. */
export const groupName = (size: number): 'Superset' | 'Circuit' => (size >= 3 ? 'Circuit' : 'Superset')

/**
 * The items in their order, with every group gathered where its first member
 * stands. A group left with one member reads as a plain lift.
 */
export function groupRuns<T>(items: T[], groupOf: (item: T) => string | undefined): T[][] {
  const byGroup = groupBy(items.filter(i => groupOf(i)), i => groupOf(i)!)
  const seen = new Set<string>()
  const runs: T[][] = []
  for (const item of items) {
    const g = groupOf(item)
    if (!g) { runs.push([item]); continue }
    if (seen.has(g)) continue
    seen.add(g)
    runs.push(byGroup.get(g)!)
  }
  return runs
}

/** One row of the log: a lift, or the lifts done as one superset. */
export interface LiftRun {
  date: string
  /** The date as printed: "Today", "8 Oct". */
  day: string
  /** "Superset" or "Circuit"; null for a lift on its own. */
  group: string | null
  /** `id` is the log entry; each set as printed: "60kg×8", "45 s". */
  lifts: { id: string; exercise: string; sets: string[] }[]
}

export interface WeightsView {
  date: string
  /** Newest first. */
  log: LiftRun[]
  /** Every lift ever logged, by name. */
  exercises: string[]
  oneRepMax: {
    /** The most reps a one-rep max is stated from: offer it for a set with a
     *  load and no more reps than this. */
    upToReps: number
    /** Said when the set was not taken to failure. */
    notToFailure: string
  }
}

export function weightsView(weights: WeightEntry[], date: string): WeightsView {
  const newest = [...weights].sort((a, b) => b.date.localeCompare(a.date))
  return {
    date,
    log: groupRuns(newest, w => w.supersetId).map(run => ({
      date: run[0].date,
      day: fmtDate(run[0].date, date),
      group: run.length > 1 ? groupName(run.length) : null,
      lifts: run.map(w => ({ id: w.id, exercise: w.exercise, sets: w.sets.map(fmtSet) })),
    })),
    exercises: uniqSorted(weights.map(w => w.exercise)),
    oneRepMax: {
      upToReps: ONE_RM_REP_MAX,
      notToFailure: 'No estimate — the formula is only validated on a set taken to failure.',
    },
  }
}
