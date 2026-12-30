// The Mobility screen as it is printed (RFC 0118 step 4): this week's minutes
// per muscle against the target, one line per stretch over time, the history,
// and what each stretch works, so a form can fill it in. Moved out of the web
// app's mobility tab, sentence for sentence.
import { WEEKLY_STRETCH_TARGET_MIN } from './constants/reads'
import type { MobilityEntry, WeekStartDay } from './types'
import { startOfWeek, uniqSorted } from './utils'
import { fmtDate } from './words'

export interface StretchVolumeRow {
  muscle: string
  /** "3 / 5 min". */
  value: string
  /** The bar, out of 100. */
  pct: number
  /** The week's target is met. */
  met: boolean
}

export interface MobilitySessionRow {
  id: string
  date: string
  /** The date as printed: "Today", "8 Oct". */
  day: string
  /** "12 min total". */
  total: string
  stretches: { name: string; value: string; notes: string | null; muscles: string | null }[]
}

export interface MobilityView {
  date: string
  /** This week, furthest from the target first; empty until a stretch names a muscle. */
  volume: { title: string; target: string; rows: StretchVolumeRow[] }
  /** Every stretch logged, by name: its minutes over time, and the muscles it
   *  was last said to work. */
  stretches: { name: string; muscles: string[]; points: { key: string; label: string; minutes: number }[] }[]
  /** Newest first. */
  sessions: MobilitySessionRow[]
}

/** Minutes per muscle inside [from, to], each stretch crediting every muscle it names. */
export function weeklyMuscleVolume(mobility: MobilityEntry[], from: string, to: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const m of mobility) {
    if (m.date < from || m.date > to) continue
    for (const e of m.exercises) {
      for (const g of e.muscleGroups ?? []) out.set(g, (out.get(g) ?? 0) + e.duration)
    }
  }
  return out
}

export function mobilityView(
  rows: { mobility: MobilityEntry[]; weekStartDay: WeekStartDay }, date: string,
): MobilityView {
  const oldestFirst = [...rows.mobility].sort((a, b) => a.date.localeCompare(b.date))
  const week = weeklyMuscleVolume(rows.mobility, startOfWeek(date, rows.weekStartDay), date)
  const volume = uniqSorted(rows.mobility.flatMap(m => m.exercises.flatMap(e => e.muscleGroups ?? [])))
    .map(muscle => ({ muscle, minutes: week.get(muscle) ?? 0 }))
    .sort((a, b) =>
      Number(a.minutes >= WEEKLY_STRETCH_TARGET_MIN) - Number(b.minutes >= WEEKLY_STRETCH_TARGET_MIN)
      || a.minutes - b.minutes || a.muscle.localeCompare(b.muscle))

  const stretches = new Map<string, MobilityView['stretches'][number]>()
  // A name is one stretch however it is capitalised when a form looks up what
  // it works; the chart keeps each spelling apart, as the picker lists them.
  const worked = new Map<string, string[]>()
  for (const m of oldestFirst) {
    for (const e of m.exercises) if (e.muscleGroups?.length) worked.set(e.name.toLowerCase(), e.muscleGroups)
  }
  for (const m of oldestFirst) {
    const seen = new Set<string>()
    for (const e of m.exercises) {
      const s = stretches.get(e.name) ?? { name: e.name, muscles: worked.get(e.name.toLowerCase()) ?? [], points: [] }
      stretches.set(e.name, s)
      if (seen.has(e.name)) continue // one point a session: its first row of the name
      seen.add(e.name)
      s.points.push({ key: m.id, label: fmtDate(m.date, date, { year: 'never', relative: false }), minutes: e.duration })
    }
  }

  return {
    date,
    volume: {
      title: "This week's stretch volume",
      target: `Target: ${WEEKLY_STRETCH_TARGET_MIN} min per muscle group / week`,
      rows: volume.map(({ muscle, minutes }) => ({
        muscle,
        value: `${minutes} / ${WEEKLY_STRETCH_TARGET_MIN} min`,
        pct: Math.min(minutes / WEEKLY_STRETCH_TARGET_MIN, 1) * 100,
        met: minutes >= WEEKLY_STRETCH_TARGET_MIN,
      })),
    },
    stretches: uniqSorted([...stretches.keys()]).map(name => stretches.get(name)!),
    sessions: [...rows.mobility].sort((a, b) => b.date.localeCompare(a.date)).map(m => ({
      id: m.id, date: m.date, day: fmtDate(m.date, date), total: `${m.duration} min total`,
      stretches: m.exercises.map(e => ({
        name: e.name, value: `${e.duration} min`, notes: e.notes || null,
        muscles: e.muscleGroups?.length ? e.muscleGroups.join(', ') : null,
      })),
    })),
  }
}
