// The product's words, shared by every client (RFC 0096): the web app, the
// phone apps and the agent print the same names and the same sentences, so a
// read can never say one thing on the web and another on a phone. Moved here
// from the web app's components when the Android app needed them.
import { GAP_CUTOFF, splitCoverage, type AdaptationSummary } from './adaptations'
import type { ReadinessMethod } from './fusedRead'
import type { Adaptation } from './types'
import { daysBetween } from './utils'

/** A set count: whole numbers plain, halves to one decimal. A muscle's share of
 *  a set is fractional (level 2 links weigh 0.5), so "1.5 sets" is a real read. */
export const fmtSets = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1))

/** How long ago, for a recency note. `null` means it has never happened. */
export const fmtAgo = (daysSince: number | null): string =>
  daysSince === null ? 'never' : daysSince === 0 ? 'today' : `${daysSince} d ago`

/** "a", "a and b", "a, b and c". */
export const joinNames = (names: string[]): string =>
  names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/** Ramp band by share of the window target, 0 (the gap) to 3 (on target). The
 *  top band starts at GAP_CUTOFF (adaptations.ts) — the same line the callouts
 *  stop at and the "on target" counter reads (roadmap 045). */
export function rampStep(fraction: number): 0 | 1 | 2 | 3 {
  if (fraction < 0.10) return 0
  if (fraction < 0.35) return 1
  if (fraction < GAP_CUTOFF) return 2
  return 3
}

/** Editorial short labels for map callouts and the verdict sentence. */
const MUSCLE_SHORT: Record<string, string> = {
  'Rectus Abdominis': 'CORE',
  'Obliques': 'OBLIQUES',
  'Hip Flexors': 'HIP FLEX',
  'Quadriceps': 'QUADS',
  'Hamstrings': 'HAMS',
  'Glutes': 'GLUTES',
  'Calves': 'CALVES',
  'Adductors': 'ADDUCTORS',
  'Erectors': 'ERECTORS',
  'Chest': 'CHEST',
  'Biceps': 'BICEPS',
  'Triceps': 'TRICEPS',
  'Forearms': 'FOREARMS',
  'Lats': 'LATS',
  'Rhomboids': 'RHOMBOIDS',
  'Upper Back / Traps': 'TRAPS',
  'Anterior Deltoid': 'ANT DELT',
  'Lateral Deltoid': 'LAT DELT',
  'Posterior Deltoid': 'POST DELT',
  'Rotator Cuff': 'ROTATOR',
}

export function muscleShort(name: string): string {
  return MUSCLE_SHORT[name] ?? name.toUpperCase()
}


/** The readiness method's name, as a label (RFC 0092). */
export const METHOD_LABEL: Record<ReadinessMethod, string> = {
  overnight_hrv: 'Overnight HRV',
  morning_hrv: 'Morning HRV',
  check_in: 'Check-in',
}

/** Lowercase names for running prose ("Untouched: power, anaerobic."). */
const QUALITY_PROSE: Record<Adaptation, string> = {
  power: 'power',
  strength: 'strength',
  hypertrophy: 'hypertrophy',
  muscular_endurance: 'muscular endurance',
  anaerobic_capacity: 'anaerobic',
  vo2max: 'VO₂max',
  endurance: 'endurance',
}

/**
 * The window in one sentence — "Untouched: power, anaerobic. Short: strength."
 * — or the all-clear. Home's "what is missing" card and the Adaptations header
 * print this same string, so the two screens can never disagree about which
 * quality is missing (roadmap 062). Callers handle the zero-data case first.
 */
export function coverageLine(coverage: Record<Adaptation, AdaptationSummary>, windowDays: number): string {
  const { untouched, short } = coverageParts(coverage)
  const parts: string[] = []
  if (untouched) parts.push(`Untouched: ${untouched}.`)
  if (short) parts.push(`Short: ${short}.`)
  return parts.length > 0 ? parts.join(' ') : `Every quality on target in the last ${windowDays} days.`
}

/**
 * The names in each half of that sentence ("power, anaerobic"), so Home can
 * weight them apart — the untouched names lead in the accent, their label
 * stays ink (roadmap 0082). An empty half is null. `coverageLine` is built from
 * these, so the two screens still print one sentence.
 */
export function coverageParts(
  coverage: Record<Adaptation, AdaptationSummary>,
): { untouched: string | null; short: string | null } {
  const { untouched, short } = splitCoverage(coverage)
  const names = (keys: Adaptation[]) => (keys.length > 0 ? keys.map(k => QUALITY_PROSE[k]).join(', ') : null)
  return { untouched: names(untouched), short: names(short) }
}

/** The seven's short names, for labels and sheet titles. */
export const QUALITY_SHORT: Record<Adaptation, string> = {
  power: 'POWER',
  strength: 'STRENGTH',
  hypertrophy: 'HYPERTROPHY',
  muscular_endurance: 'MUSC. END',
  anaerobic_capacity: 'ANAEROBIC',
  vo2max: 'VO₂MAX',
  endurance: 'ENDURANCE',
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** How a date carries its year: `auto` only when it is not the reading day's
 *  (3 Mar 2025), `short` always and abbreviated (8 Oct '26), `never` — for a
 *  chart axis inside one year. */
type DateYear = 'auto' | 'short' | 'never'

const RELATIVE: Record<number, string> = { [-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow' }

/** A stored date (YYYY-MM-DD, or YYYY-MM for a month) as the product prints
 *  it, read on `on`, the person's own day: day first, month as a word — a
 *  numeric 08/10 reads as August to half the world. "8 Oct", "Oct '26", and
 *  "Today", "Yesterday" or "Tomorrow" unless `relative` is off (a chart axis,
 *  where a word among dates breaks the run); `midSentence` lowercases the word
 *  inside a sentence: "a ride, yesterday". The weekday comes from UTC, so it
 *  is the date's own in any time zone. */
export function fmtDate(
  date: string, on: string,
  { weekday = false, year = 'auto', relative = true, midSentence = false }:
    { weekday?: boolean; year?: DateYear; relative?: boolean; midSentence?: boolean } = {},
): string {
  const [y, m, d] = date.split('-').map(Number)
  if (relative && d) {
    const word = RELATIVE[daysBetween(on, date)]
    if (word) return midSentence ? word.toLowerCase() : word
  }
  const yearPart = year === 'short' ? ` '${String(y).slice(2)}`
    : year === 'auto' && date.slice(0, 4) !== on.slice(0, 4) ? ` ${y}`
      : ''
  if (!d) return `${MONTHS[m - 1]}${yearPart}`
  const day = weekday ? `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ` : ''
  return `${day}${d} ${MONTHS[m - 1]}${yearPart}`
}

/** A logged day as a row prints it: "Today", "Yesterday", "Wed 8 Oct". */
export const fmtDay = (date: string, on: string): string => fmtDate(date, on, { weekday: true })

/** Minutes over kilometres: "5:16/km". Rounds to the whole second first, as
 *  below, so 5.995 min reads 6:00, never 5:60. */
export function fmtPace(mins: number, km: number): string {
  const total = Math.round((mins / km) * 60)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}/km`
}

/** Decimal minutes as a clock: "H:MM:SS", or "M:SS" under an hour. Rounds to
 *  the whole second first, so 59.999 min reads 1:00:00, never 59:60. */
export function formatDurationMins(mins: number): string {
  const total = Math.round(mins * 60)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
