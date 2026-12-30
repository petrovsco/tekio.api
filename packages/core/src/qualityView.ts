// What a whole-body quality's sheet prints (RFC 0118): the sessions inside the
// coverage window that credited it. Each row is classified by the same calls
// `adaptationCoverage` makes, so the list is the count behind the tile's fill,
// never a second opinion. Moved out of the web app's QualitySheet.
import { classifyCardioAdaptations, classifySportAdaptations } from './adaptations'
import { MUSCLE_WINDOW_DAYS } from './constants/reads'
import { muscleWindow, type WholeBodyQuality } from './fusedRead'
import { coverageOn, type ReadRows } from './reads'
import type { Adaptation } from './types'
import { daysBetween } from './utils'
import { fmtAgo, fmtDay, formatDurationMins, QUALITY_SHORT } from './words'

/** One credited session. `kind` and `id` name the log entry it opens. */
export interface QualitySessionRow {
  kind: 'cardio' | 'sport'
  id: string
  name: string
  /** Its duration, distance and heart rate, as printed. */
  facts: string
  /** The other qualities it credited: 'VO₂MAX, ENDURANCE'; null for none. */
  also: string | null
  day: string
}

export interface QualityView {
  date: string
  quality: WholeBodyQuality
  eyebrow: string
  /** The tile's own number: '2 of 4 sessions', '80 of 300 min'. */
  title: string
  /** Said when nothing in the window credited it. */
  sub: string | null
  rows: QualitySessionRow[]
  /** With an empty window: the newest session that ever credited it. */
  last: { label: string; row: QualitySessionRow } | null
}

export function qualityView(rows: ReadRows, quality: WholeBodyQuality, date: string): QualityView {
  const credited: { on: string; row: QualitySessionRow }[] = []
  const add = (on: string, credits: Adaptation[], row: Omit<QualitySessionRow, 'also' | 'day'>) => {
    if (!credits.includes(quality)) return
    const also = credits.filter(c => c !== quality).map(c => QUALITY_SHORT[c]).join(', ')
    credited.push({ on, row: { ...row, also: also || null, day: fmtDay(on, date) } })
  }
  const facts = (e: { duration?: number | null; avgHr?: number | null }, distance?: number | null): string => [
    e.duration != null ? formatDurationMins(e.duration) : null,
    distance ? `${distance} km` : null,
    e.avgHr ? `${e.avgHr} bpm` : null,
  ].filter(Boolean).join(' · ') || '—'

  for (const e of rows.cardio) {
    if (e.date > date) continue
    add(e.date, classifyCardioAdaptations(e, rows.hrMax), {
      kind: 'cardio', id: e.id, name: `${e.type}${e.format === 'intervals' ? ' · intervals' : ''}`, facts: facts(e, e.distance),
    })
  }
  for (const e of rows.sports) {
    if (e.date > date) continue
    add(e.date, classifySportAdaptations(e), { kind: 'sport', id: e.id, name: e.sport, facts: facts(e) })
  }
  credited.sort((a, b) => b.on.localeCompare(a.on))

  const { from } = muscleWindow(date)
  const inWindow = credited.filter(c => c.on >= from).map(c => c.row)
  const last = inWindow.length === 0 ? credited[0] : undefined

  const summary = coverageOn(rows, date)[quality]
  const target = Math.round(summary.target * 10) / 10
  const name = QUALITY_SHORT[quality]
  return {
    date,
    quality,
    eyebrow: `${name} · LAST ${MUSCLE_WINDOW_DAYS} DAYS`,
    // Endurance counts minutes (Galpin's side of 0012's fork); the others
    // count the sessions listed.
    title: summary.unit === 'minutes'
      ? `${Math.round(summary.volume)} of ${Math.round(summary.target)} min`
      : `${inWindow.length} of ${target} session${target === 1 ? '' : 's'}`,
    sub: inWindow.length > 0
      ? null
      : credited.length === 0
        ? `Nothing on record has credited ${name.toLowerCase()} yet.`
        : `Nothing in the window credited ${name.toLowerCase()}.`,
    rows: inWindow,
    last: last ? { label: `LAST ELIGIBLE SESSION · ${fmtAgo(daysBetween(last.on, date)).toUpperCase()}`, row: last.row } : null,
  }
}
