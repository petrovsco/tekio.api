// The week sheet's one line that is a read (RFCs 0114, 0118): what the week's
// plan would leave short, the preview Home prints for the day's plan, over the
// days still to come. Moved out of the web app's week sheet.
import type { ExerciseAlias, ExerciseMuscleLink, MuscleGroup, PlannedExercise, WeightEntry } from '../types'
import { addDays } from '../utils'
import { joinNames, muscleShort } from '../words'
import { planPreview } from './planPreview'

export interface WeekView {
  date: string
  /** The week's first and last day. */
  start: string
  end: string
  /** The sentence in runs, to be printed end to end, the strong ones in bold;
   *  null with no lift left to do in the week. */
  outlook: { text: string; strong: boolean }[] | null
}

/** The days of a week whose open lifts the outlook counts: from today on. Null
 *  when the week has passed. */
export function weekAhead(start: string, date: string): { from: string; to: string } | null {
  const end = addDays(start, 6)
  return end < date ? null : { from: start > date ? start : date, to: end }
}

export function weekView(
  rows: {
    plans: PlannedExercise[]; weights: WeightEntry[]; exerciseMuscles: ExerciseMuscleLink[]
    aliases: ExerciseAlias[]; muscleGroups: MuscleGroup[]
  },
  start: string, date: string,
): WeekView {
  const ahead = weekAhead(start, date)
  // Dated today, because the preview reads one day's open plan.
  const plans = ahead ? rows.plans.filter(p => p.date >= ahead.from && p.date <= ahead.to).map(p => ({ ...p, date })) : []
  const preview = planPreview({ ...rows, plans, date })
  const short = preview?.gapsAfter.slice(0, 3).map(g => muscleShort(g.name).toLowerCase()) ?? []
  return {
    date, start, end: addDays(start, 6),
    outlook: preview && [
      { text: "If you do the week's plan: ", strong: true },
      ...(short.length
        ? [{ text: 'still short on ', strong: false }, { text: joinNames(short), strong: true }, { text: '.', strong: false }]
        : [{ text: 'no muscle is left short.', strong: false }]),
    ],
  }
}
