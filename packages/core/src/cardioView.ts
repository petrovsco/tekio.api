// The Cardio screen as it is printed (RFC 0118 step 4): the history's rows,
// and the progress chart with the win/loss record. Moved out of the web app's
// cardio tab, sentence for sentence, so every client files a session under the
// same name, rolls a chart up the same way and flags the same threshold run.
// A chart here is a chart window, not a read: Home and Adaptations keep their
// own grounded windows (roadmap 054).
import { isThresholdCardio, isThresholdSport } from './adaptations'
import { CARDIO_TYPES } from './constants/reads'
import type { NewSportFlags } from './shapes'
import type { CardioEntry, MatchResult, SportEntry, WeekStartDay } from './types'
import { startOfWeek, uniqSorted } from './utils'
import { fmtDate, fmtPace, formatDurationMins } from './words'

/** Which sessions the screen looks at (roadmap 076). A sport session is cardio
 *  stimulus, so under `all` the two logs read as one list. */
export const CARDIO_LENSES = ['cardio', 'sport', 'all'] as const
export type CardioLens = typeof CARDIO_LENSES[number]

type Session = { kind: 'cardio'; entry: CardioEntry } | { kind: 'sport'; entry: SportEntry }

/** The name a session is filed under: the cardio type or the sport. */
const nameOf = (s: Session): string => (s.kind === 'cardio' ? s.entry.type : s.entry.sport)

/** The sessions the lens admits, newest first. */
function lensSessions(cardio: CardioEntry[], sports: SportEntry[], lens: CardioLens): Session[] {
  return [
    ...(lens === 'sport' ? [] : cardio.map(entry => ({ kind: 'cardio' as const, entry }))),
    ...(lens === 'cardio' ? [] : sports.map(entry => ({ kind: 'sport' as const, entry }))),
  ].sort((a, b) => b.entry.date.localeCompare(a.entry.date))
}

// ── The history ─────────────────────────────────────────────────────────────

/** One logged session as its row prints it. */
export interface CardioSessionRow {
  kind: 'cardio' | 'sport'
  id: string
  date: string
  /** The date as printed: "Today", "8 Oct". */
  day: string
  name: string
  /** Small labels beside the name: "Intervals · 4:00", "Threshold", "Garmin". */
  labels: string[]
  /** Small labels on a line of their own, for a sport: "With trainer", "win". */
  marks: string[]
  /** 1–5, or null when it was not rated. */
  rating: number | null
  /** The session's figures: "42:10 · 8 km · 5:16/km · 150 bpm". */
  facts: string | null
  /** The tracker's own word and its two effects. */
  effect: string | null
  /** "vs …" and "with …". */
  people: string[]
  notes: string | null
}

export interface CardioView {
  date: string
  /** Every cardio and sport session, newest first. */
  sessions: CardioSessionRow[]
  /** The names a list can be narrowed to, for each lens. */
  names: Record<CardioLens, string[]>
  /** Said beside a typed average heart rate while nothing can read it: the
   *  person has neither a max heart rate nor a birth date. */
  typedHrNote: string | null
}

/** Garmin's Training-Effect label ("VO2MAX", "AEROBIC_BASE") as text. */
const prettyEffect = (label: string): string =>
  label.toLowerCase().split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
    .replace(/Vo2max/i, 'VO₂max').replace(/Vo2/i, 'VO₂')

function cardioRow(d: CardioEntry, hrMax: number | null, date: string): CardioSessionRow {
  // The one fact a hard endurance session used to lose on its way to the read
  // (roadmap 057). It says what the session was, never what it credits.
  const threshold = isThresholdCardio(d, hrMax)
  const labels = [
    d.format === 'intervals'
      ? `Intervals${d.boutSeconds ? ` · ${formatDurationMins(d.boutSeconds / 60)}` : ''}`
      : d.format ? 'Steady' : null,
    threshold ? 'Threshold' : null,
    d.source === 'garmin' ? 'Garmin' : null,
  ]
  const facts = [
    formatDurationMins(d.duration),
    d.distance ? `${d.distance} km` : null,
    d.distance && d.duration ? fmtPace(d.duration, d.distance) : null,
    d.avgHr ? `${d.avgHr} bpm` : null,
    d.elevationGain ? `${Math.round(d.elevationGain)} m up` : null,
  ]
  // The label above already says Threshold, so the row prints Garmin's word
  // only when it adds one (VO₂max, Recovery, Aerobic Base).
  const word = d.trainingEffectLabel && !threshold ? `${prettyEffect(d.trainingEffectLabel)} · ` : ''
  return {
    kind: 'cardio', id: d.id, date: d.date, day: fmtDate(d.date, date), name: d.type,
    labels: labels.filter(l => l !== null), marks: [], rating: null,
    facts: facts.filter(f => f !== null).join(' · '),
    effect: d.aerobicTe != null || d.anaerobicTe != null
      ? `${word}aerobic ${d.aerobicTe ?? '—'} · anaerobic ${d.anaerobicTe ?? '—'}`
      : null,
    people: [], notes: d.notes || null,
  }
}

function sportRow(d: SportEntry, date: string): CardioSessionRow {
  // Garmin's word only: a match's average HR is an intermittent average, so a
  // hand-logged match is never flagged (roadmap 057, 059 decision 4).
  const marks = [
    isThresholdSport(d) ? 'Threshold' : null,
    d.withTrainer ? 'With trainer' : null,
    d.result ?? null,
  ]
  const facts = [d.duration ? formatDurationMins(d.duration) : null, d.avgHr ? `${d.avgHr} bpm` : null]
  return {
    kind: 'sport', id: d.id, date: d.date, day: fmtDate(d.date, date), name: d.sport,
    labels: d.source === 'garmin' ? ['Garmin'] : [], marks: marks.filter(m => m !== null),
    rating: d.quality > 0 ? d.quality : null,
    facts: facts.filter(f => f !== null).join(' · ') || null,
    effect: null,
    people: [
      ...(d.competitorNames?.length ? [`vs ${d.competitorNames.join(', ')}`] : []),
      ...(d.teammateNames?.length ? [`with ${d.teammateNames.join(', ')}`] : []),
    ],
    notes: d.notes || null,
  }
}

/** The Cardio screen's history on `date`, the person's own day. */
export function cardioView(
  rows: { cardio: CardioEntry[]; sports: SportEntry[]; hrMax: number | null }, date: string,
): CardioView {
  const sports = uniqSorted(rows.sports.map(d => d.sport))
  return {
    date,
    sessions: lensSessions(rows.cardio, rows.sports, 'all')
      .map(s => (s.kind === 'cardio' ? cardioRow(s.entry, rows.hrMax, date) : sportRow(s.entry, date))),
    // Swimming is a cardio type and a sport; one name covers both rows.
    names: { cardio: [...CARDIO_TYPES], sport: sports, all: [...new Set<string>([...CARDIO_TYPES, ...sports])] },
    typedHrNote: rows.hrMax == null
      ? 'Not read yet — add your birth date in Profile to read it against your max heart rate.'
      : null,
  }
}

// ── The progress chart ──────────────────────────────────────────────────────

export const TIME_FRAMES = ['All time', 'Last 30 days', 'Last 90 days', 'This year'] as const
export type TimeFrame = typeof TIME_FRAMES[number]

/** What one point on the chart is. The grain follows the frame, not the point
 *  count (roadmap 055): a count threshold would change what a point means the
 *  day one more session is logged, and nothing on the card would say so. */
export type CardioGrain = 'session' | 'week' | 'month'
const GRAIN: Record<TimeFrame, CardioGrain> = {
  'All time': 'month', 'This year': 'week', 'Last 30 days': 'session', 'Last 90 days': 'session',
}

/** The test for a date inside `frame`, counted back from `on`. Pure string
 *  arithmetic on ISO dates, so the boundary does not move with a timezone. */
export function inTimeFrame(frame: TimeFrame, on: string): (date: string) => boolean {
  if (frame === 'All time') return () => true
  if (frame === 'This year') return date => date.slice(0, 4) === on.slice(0, 4)
  const cutoff = new Date(`${on}T00:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - (frame === 'Last 30 days' ? 30 : 90))
  const from = cutoff.toISOString().slice(0, 10)
  return date => date >= from
}

/** One point: a session, or a week or a month of them summed. */
export interface CardioPoint {
  /** Unique along the axis; two runs on one day are two points. */
  key: string
  /** The axis label. */
  label: string
  /** The point's own heading: a rolled-up one is a sum, so it says of how many. */
  title: string
  /** Minutes. Null for a session logged without any; 0 in an empty bucket. */
  duration: number | null
  /** The second line: pace in min/km, or average heart rate. Null = a hole. */
  second: number | null
  /** The second line has no neighbour to join here, so it draws as a dot or is
   *  invisible (roadmap 056). */
  lone: boolean
}

export interface CardioFrame {
  frame: TimeFrame
  grain: CardioGrain
  points: CardioPoint[]
  /** Draw the second line: there is one to draw. */
  hasSecond: boolean
  /** Said in the chart's place; null when there are two points to join. */
  empty: string | null
}

export interface CardioProgressView {
  date: string
  lens: CardioLens
  filter: string
  /** What the chart can be narrowed to; the first is `All`. */
  filters: string[]
  second: { kind: 'pace' | 'avgHr'; label: string }
  frames: CardioFrame[]
  /** For one sport that tracks an opponent: its results against each, and
   *  against anyone (`competitor: null`), in every frame. */
  record: {
    competitors: string[]
    results: ({ competitor: string | null; frame: TimeFrame } & Record<MatchResult, number>)[]
  } | null
}

/** What the chart takes of a session. */
interface Dated { date: string; duration?: number; distance?: number; avgHr?: number }

interface Bucket { key: string; sessions: number; duration?: number; distance?: number; pace?: number; avgHr?: number }

const nextBucketKey = (key: string, grain: 'week' | 'month'): string => {
  if (grain === 'month') {
    const [y, m] = key.split('-').map(Number)
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  }
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 7)
  return d.toISOString().slice(0, 10)
}

/** Rolls sessions up into consecutive week or month buckets. Every bucket
 *  between the first and last session is returned, empty ones included, so a
 *  gap in training draws as a gap rather than a trend that never happened
 *  (P2). Pace is summed minutes over summed km across the sessions that have a
 *  distance — distance-weighted, so a 3 km jog does not count as much as a
 *  20 km run. Average heart rate is weighted the same way by minutes, across
 *  the sessions that carry both. A sport session need not state a duration: it
 *  counts the session and adds no minutes (roadmap 076). */
export function rollupCardio(
  sessions: Dated[],
  grain: 'week' | 'month',
  weekStart: WeekStartDay = 'monday',
): Bucket[] {
  if (sessions.length === 0) return []
  const sums = new Map<string, { sessions: number; duration: number; distance: number; distDuration: number; hrMinutes: number; hrDuration: number }>()
  for (const s of sessions) {
    const k = grain === 'month' ? s.date.slice(0, 7) : startOfWeek(s.date, weekStart)
    const b = sums.get(k) ?? { sessions: 0, duration: 0, distance: 0, distDuration: 0, hrMinutes: 0, hrDuration: 0 }
    const duration = s.duration ?? 0
    b.sessions += 1
    b.duration += duration
    if (s.distance) {
      b.distance += s.distance
      b.distDuration += duration
    }
    if (s.avgHr && duration > 0) {
      b.hrMinutes += s.avgHr * duration
      b.hrDuration += duration
    }
    sums.set(k, b)
  }
  const keys = [...sums.keys()].sort()
  const last = keys[keys.length - 1]
  const out: Bucket[] = []
  for (let k = keys[0]; k <= last; k = nextBucketKey(k, grain)) {
    const b = sums.get(k)
    out.push(b
      ? {
          key: k,
          sessions: b.sessions,
          duration: +b.duration.toFixed(2),
          ...(b.distance > 0 ? { distance: +b.distance.toFixed(2), pace: +(b.distDuration / b.distance).toFixed(2) } : {}),
          ...(b.hrDuration > 0 ? { avgHr: Math.round(b.hrMinutes / b.hrDuration) } : {}),
        }
      : { key: k, sessions: 0, duration: 0 })
  }
  return out
}

function frameOf(
  frame: TimeFrame, all: Session[], second: 'pace' | 'avgHr', subject: string, weekStart: WeekStartDay, on: string,
): CardioFrame {
  const inFrame = inTimeFrame(frame, on)
  const sessions = all.filter(s => inFrame(s.entry.date)).reverse().map((s): Dated => ({
    date: s.entry.date,
    duration: s.entry.duration,
    ...(second === 'pace' ? s.kind === 'cardio' ? { distance: s.entry.distance } : {} : { avgHr: s.entry.avgHr }),
  }))
  const grain = GRAIN[frame]
  // The year joins a session's label only when the frame spans two; weeks sit
  // inside this year, and months always carry it.
  const spansYears = new Set(sessions.map(d => d.date.slice(0, 4))).size > 1
  const buckets: Bucket[] = grain === 'session'
    ? sessions.map((d, i) => ({
        key: `${d.date}#${i}`,
        sessions: 1,
        ...(d.duration ? { duration: +d.duration.toFixed(2) } : {}),
        ...(d.distance && d.duration ? { pace: +(d.duration / d.distance).toFixed(2) } : {}),
        ...(d.avgHr ? { avgHr: d.avgHr } : {}),
      }))
    : rollupCardio(sessions, grain, weekStart)
  const year = grain === 'month' || (grain === 'session' && spansYears) ? 'short' : 'never'
  const points = buckets.map((b, i): CardioPoint => {
    const label = fmtDate(b.key.split('#')[0], on, { year, relative: false })
    const sum = `${label} · ${b.sessions} session${b.sessions === 1 ? '' : 's'}${b.distance ? ` · ${b.distance} km` : ''}`
    return {
      key: b.key, label, title: grain === 'session' ? label : sum,
      duration: b.duration ?? null, second: b[second] ?? null,
      // Per session the line bridges every hole, so nothing stands alone.
      lone: grain !== 'session' && b[second] != null && buckets[i - 1]?.[second] == null && buckets[i + 1]?.[second] == null,
    }
  })
  return {
    frame, grain, points,
    hasSecond: points.length > 1 && points.some(p => p.second !== null),
    empty: points.length > 1 ? null
      : sessions.length >= 2 ? `All ${subject}sessions in this frame fall in one ${grain}`
        : frame === 'All time' ? 'Not enough data to chart yet'
          : `Fewer than two ${subject}sessions in this frame`,
  }
}

/** The win/loss/tie record of one sport. It belongs to one sport, so there is
 *  none until one is picked, and none for a sport without an opponent. */
function recordOf(
  sport: string, sports: SportEntry[], types: (Pick<NewSportFlags, 'hasCompetitor'> & { name: string })[], on: string,
): CardioProgressView['record'] {
  if (!types.find(t => t.name.toLowerCase() === sport.toLowerCase())?.hasCompetitor) return null
  const played = sports.filter(d => d.sport === sport)
  const competitors = uniqSorted(played.flatMap(d => d.competitorNames ?? []))
  const results = TIME_FRAMES.flatMap(frame => {
    const inFrame = inTimeFrame(frame, on)
    const row = (competitor: string | null) => ({ competitor, frame, win: 0, loss: 0, tie: 0 })
    const anyone = row(null)
    const against = new Map(competitors.map(c => [c, row(c)]))
    for (const d of played) {
      if (!d.result || !inFrame(d.date)) continue
      anyone[d.result] += 1
      for (const c of new Set(d.competitorNames)) against.get(c)![d.result] += 1
    }
    return [anyone, ...against.values()]
  })
  return { competitors, results }
}

/**
 * Duration over time with a second line on its own axis: pace under Cardio,
 * average heart rate under Sport and All (roadmap 076), because a match has no
 * distance and pace would be empty. Heart rate is as recorded — a match's
 * average is an intermittent one, and the chart claims no more than that. Every
 * frame comes in one answer, so changing the frame asks nothing.
 */
export function cardioProgressView(
  rows: {
    cardio: CardioEntry[]; sports: SportEntry[]
    sportTypes: (Pick<NewSportFlags, 'hasCompetitor'> & { name: string })[]
    weekStartDay: WeekStartDay
  },
  lens: CardioLens, filter: string, date: string,
): CardioProgressView {
  const second = lens === 'cardio' ? 'pace' : 'avgHr'
  const all = filter === 'All'
  // Under Cardio, All still charts one type: a pace line across running and
  // cycling would average two scales into neither.
  const type = all ? 'Running' : filter
  const sessions = lensSessions(rows.cardio, rows.sports, lens).filter(s =>
    lens === 'cardio' ? nameOf(s) === type
      : all ? true
        // Under All the filters are the two kinds, not thirty names.
        : lens === 'all' ? s.kind === filter.toLowerCase() : nameOf(s) === filter)
  const subject = lens === 'cardio' ? `${type} ` : all ? (lens === 'sport' ? 'sport ' : '') : `${filter} `
  return {
    date, lens, filter,
    filters: lens === 'cardio' ? ['All', ...CARDIO_TYPES]
      : lens === 'sport' ? ['All', ...uniqSorted(rows.sports.map(d => d.sport))]
        : ['All', 'Cardio', 'Sport'],
    second: { kind: second, label: second === 'pace' ? 'Pace (min/km)' : 'Avg HR (bpm)' },
    frames: TIME_FRAMES.map(f => frameOf(f, sessions, second, subject, rows.weekStartDay, date)),
    record: lens === 'sport' && !all ? recordOf(filter, rows.sports, rows.sportTypes, date) : null,
  }
}
