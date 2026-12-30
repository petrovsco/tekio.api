// What the readiness sheet prints (RFC 0118 step 3): the reading placed on the
// person's normal, the sentences around it, the chart's days and words, and
// the list of what can be logged. Moved out of the web app's RecoverySheet,
// sentence for sentence, so every client reads the same sheet.
import {
  systemicReadiness, readinessTrend, HRV_BASELINE_DAYS,
  type Gauge, type ReadinessMethod, type ReadinessTrend, type SystemicReadiness,
} from './fusedRead'
import { CHECK_IN_BAND } from './constants/reads'
import type { ReadRows } from './reads'
import type { ExposureBout, WeekStartDay } from './types'
import { startOfWeek } from './utils'

/** Everything the sheet reads: the readiness rows, this week's sauna and cold,
 *  and the week start the person picked. */
export type ReadinessViewRows = Pick<ReadRows, 'sleep' | 'readinessInputs' | 'readinessMethod'> & {
  sauna: ExposureBout[]
  cold: ExposureBout[]
  weekStartDay: WeekStartDay
}

/** How the chart names its parts, for the method it draws. */
export interface TrendWords {
  /** The chart's name: 'HRV'. */
  title: string
  /** The window, as the header names it: '60 NIGHTS + THIS WEEK'. */
  span: string
  /** One reading in the readout: 'night', 'morning', 'check-in'. */
  singleName: string
  /** The line, in the legend and the readout: '7-night average'. */
  lineName: string
  /** The band: 'your normal', 'your usual'. */
  bandName: string
  /** After a printed number: ' ms', ' of 25'. */
  unit: string
  /** HRV draws a line over grey dots; the check-in reads each day on its own,
   *  so its days are ink dots and nothing joins them. */
  dots: boolean
}

/** One row of the sheet's LOG list: a capture it opens, and where it stands. */
export interface ReadinessLogRow {
  step: 'morning_hrv' | 'check_in' | 'sauna' | 'cold' | 'sleep'
  label: string
  meta: string
}

export interface ReadinessView {
  date: string
  /** The step the sheet opens on: today's typed reading when that is what is
   *  missing ("Answer ›" on the card), else the read. */
  opensOn: 'read' | 'morning_hrv' | 'check_in'
  /** Today's reading on the person's normal; null when there is none. */
  reading: {
    /** 'Low', 'Moderate', 'OK'. */
    band: string
    /** The method it came from, inside a sentence: 'overnight HRV'. */
    from: string
    gauge: Gauge
    /** The gauge's labels: the reading and the normal's two edges. */
    labels: { value: string; low: string; high: string }
    /** The reading against the normal, then the single reading behind it. */
    lines: string[]
    /** Where the normal comes from. */
    source: string
    /** Said when the chosen method had no reading and a lower one gave it. */
    fellBack: string | null
  } | null
  /** Why there is no reading, when there is none. */
  missing: string | null
  /** Notes that never change the verdict: resting heart rate, a short night. */
  notes: string[]
  /** The chart: the days the normal is built from and the days it reads. */
  trend: { data: ReadinessTrend; words: TrendWords } | null
  /** What a better method would add, under the chart. */
  footnote: string | null
  log: ReadinessLogRow[]
}

const BAND_WORD = { low: 'Low', moderate: 'Moderate', ok: 'OK' } as const

/** The method's name inside a sentence. */
export const METHOD_NAME: Record<ReadinessMethod, string> = {
  overnight_hrv: 'overnight HRV',
  morning_hrv: 'morning HRV',
  check_in: 'check-in',
}

/** Where the reading sits against the person's normal, in words: the gauge
 *  says it in position, this says it in the sentence. */
function sideWords(sys: SystemicReadiness): string {
  if (sys.gauge?.side === 'above') return 'above'
  if (sys.gauge?.side === 'inside') return 'inside'
  return sys.band === 'low' ? 'well under' : 'under'
}

/** The reading against the person's normal, in the method's own unit. */
function readingLine(sys: SystemicReadiness): string | null {
  if (!sys.method || sys.recent === null || sys.normal === null) return null
  const { low, high } = sys.normal
  if (sys.method === 'check_in') return `Today ${sys.recent} of 25, ${sideWords(sys)} your usual of ${low}–${high}.`
  const average = sys.method === 'morning_hrv' ? '7‑day average' : '7‑night average'
  return `${average[0].toUpperCase()}${average.slice(1)} ${sys.recent} ms, ${sideWords(sys)} your normal of ${low}–${high} ms.`
}

/** The single reading behind the week, and why the week decides (0085: single
 *  readings are too noisy to act on, so the verdict reads the rolling mean). */
function singleLine(sys: SystemicReadiness, morningToday: number | null | undefined): string | null {
  if (sys.method === 'overnight_hrv' && sys.hrv != null) {
    return `Last night ${sys.hrv} ms. One night is too noisy to act on, so the 7‑night average decides.`
  }
  if (sys.method === 'morning_hrv' && morningToday != null) {
    return `This morning ${morningToday} ms. One reading is too noisy to act on, so the 7‑day average decides.`
  }
  return null
}

/** Where the normal comes from: the window each method's baseline reads. */
const SOURCE_LINE: Record<ReadinessMethod, string> = {
  overnight_hrv: `Your normal comes from the ${HRV_BASELINE_DAYS} nights before this week.`,
  morning_hrv: `Your normal comes from the ${HRV_BASELINE_DAYS} mornings before this week.`,
  check_in: `Your usual comes from your check-ins over the ${CHECK_IN_BAND.baselineDays} days before today.`,
}

const TREND_WORDS: Record<ReadinessMethod, TrendWords> = {
  overnight_hrv: {
    title: 'HRV', span: `${HRV_BASELINE_DAYS} NIGHTS + THIS WEEK`,
    singleName: 'night', lineName: '7‑night average', bandName: 'your normal', unit: ' ms', dots: true,
  },
  morning_hrv: {
    title: 'MORNING HRV', span: `${HRV_BASELINE_DAYS} MORNINGS + THIS WEEK`,
    singleName: 'morning', lineName: '7‑day average', bandName: 'your normal', unit: ' ms', dots: true,
  },
  check_in: {
    title: 'CHECK-IN', span: `${CHECK_IN_BAND.baselineDays} DAYS + TODAY`,
    singleName: 'check-in', lineName: 'daily total', bandName: 'your usual', unit: ' of 25', dots: false,
  },
}

/** Why there is no reading, when there is none. */
function missingLine(sys: SystemicReadiness): string {
  if (!sys.chosen) return 'No readiness yet. Pick how it is measured in Profile.'
  if (sys.chosen === 'overnight_hrv' && !sys.connected) return 'No watch or ring is connected, so there is no overnight HRV.'
  if (sys.awaitingInput) {
    return sys.chosen === 'check_in' ? "Answer today's check-in below." : "Type this morning's reading below."
  }
  if (sys.progress && sys.progress.have < sys.progress.need) {
    return `Building your baseline: ${sys.progress.have} of ${sys.progress.need} readings. No verdict until then.`
  }
  return sys.chosen === 'overnight_hrv' ? 'No HRV from last night yet. It arrives when the watch syncs.' : 'No reading today.'
}

const FOOTNOTE: Partial<Record<ReadinessMethod, string>> = {
  check_in: 'Less certain than HRV. A 1-minute morning HRV reading would read your body directly.',
  morning_hrv: 'A watch or ring would read HRV overnight, with nothing to type.',
}

const minutesMeta = (xs: ExposureBout[]): string =>
  xs.length > 0 ? `${xs.length}× this week · ${xs.reduce((n, e) => n + e.duration, 0)} min` : 'nothing this week'

/** The readiness sheet on `date`, the person's own day. */
export function readinessView(rows: ReadinessViewRows, date: string): ReadinessView {
  const sys = systemicReadiness(rows.sleep, date, rows.readinessInputs, rows.readinessMethod)
  const todays = rows.readinessInputs.find(e => e.date === date)
  const weekStart = startOfWeek(date, rows.weekStartDay)
  const inWeek = (e: { date: string }) => e.date >= weekStart && e.date <= date

  const line = readingLine(sys)
  const single = singleLine(sys, todays?.morningHrv)
  const unit = sys.method === 'check_in' ? ' of 25' : ' ms'
  const reading = sys.method && sys.band && sys.gauge && sys.normal && sys.recent !== null && line
    ? {
        band: BAND_WORD[sys.band],
        from: METHOD_NAME[sys.method],
        gauge: sys.gauge,
        labels: { value: `${sys.recent}${unit}`, low: String(sys.normal.low), high: String(sys.normal.high) },
        lines: single ? [line, single] : [line],
        source: SOURCE_LINE[sys.method],
        fellBack: sys.chosen && sys.method !== sys.chosen
          ? `No ${METHOD_NAME[sys.chosen]} reading today, so this comes from the next method down.`
          : null,
      }
    : null

  const notes: string[] = []
  if (sys.notes.restingHrAbove !== null) {
    notes.push(`Resting heart rate ${sys.notes.restingHrAbove} bpm above your normal. A note only; it does not change the verdict.`)
  }
  if (sys.notes.shortNight !== null) {
    notes.push(`Short night: ${sys.notes.shortNight.toFixed(1)} h. A note only; it does not change the verdict.`)
  }

  // The window behind today's reading, for the method read (or the one
  // chosen, while it builds its baseline).
  const trendMethod = sys.method ?? sys.chosen
  const trend = trendMethod
    ? { data: readinessTrend(trendMethod, rows.sleep, rows.readinessInputs, date), words: TREND_WORDS[trendMethod] }
    : null

  const log: ReadinessLogRow[] = [
    ...(sys.chosen === 'morning_hrv'
      ? [{ step: 'morning_hrv' as const, label: 'MORNING HRV', meta: todays?.morningHrv != null ? `today ${todays.morningHrv} ms` : 'not typed today' }]
      : []),
    ...(sys.chosen === 'check_in'
      ? [{ step: 'check_in' as const, label: 'CHECK-IN', meta: todays?.checkIn ? 'answered today' : 'not answered today' }]
      : []),
    { step: 'sauna', label: 'SAUNA', meta: minutesMeta(rows.sauna.filter(inWeek)) },
    { step: 'cold', label: 'COLD', meta: minutesMeta(rows.cold.filter(inWeek)) },
    { step: 'sleep', label: 'SLEEP', meta: rows.sleep[0] ? `last night on record ${rows.sleep[0].hours} h` : 'nothing on record' },
  ]

  return {
    date,
    opensOn: sys.awaitingInput && (sys.chosen === 'morning_hrv' || sys.chosen === 'check_in') ? sys.chosen : 'read',
    reading,
    missing: reading ? null : missingLine(sys),
    notes,
    trend,
    footnote: (sys.method && FOOTNOTE[sys.method]) ?? null,
    log,
  }
}
