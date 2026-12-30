import { describe, it, expect } from 'vitest'
import {
  cardioProgressView, cardioView, fmtDate, fmtPace, rollupCardio, startOfWeek, inTimeFrame,
  type CardioEntry, type SportEntry,
} from '@tekio/core'

// RFC 0118 step 4: the Cardio screen, written once for every client. Every
// session below is invented.

const ON = '2026-09-06'
const run = (id: string, date: string, extra: Partial<CardioEntry> = {}): CardioEntry =>
  ({ id, date, type: 'Running', duration: 30, ...extra })
const match = (id: string, date: string, extra: Partial<SportEntry> = {}): SportEntry =>
  ({ id, date, sport: 'Tennis', withTrainer: false, quality: 0 as SportEntry['quality'], notes: '', ...extra })

describe('the history', () => {
  const view = (cardio: CardioEntry[], sports: SportEntry[] = []) => cardioView({ cardio, sports, hrMax: 190 }, ON)

  it('says why a typed heart rate is not read, only while nothing can read it', () => {
    expect(view([]).typedHrNote).toBeNull()
    expect(cardioView({ cardio: [], sports: [], hrMax: null }, ON).typedHrNote).toMatch(/^Not read yet — add your birth date/)
  })

  it('prints a run with its format, figures and the tracker\'s word', () => {
    const [row] = view([run('c1', ON, {
      type: 'Cycling', format: 'intervals', boutSeconds: 240, duration: 42.5, distance: 8, avgHr: 150, elevationGain: 30.4,
      source: 'garmin', trainingEffectLabel: 'VO2MAX', aerobicTe: 3.1, notes: 'windy',
    })]).sessions
    expect(row).toMatchObject({
      day: 'Today', name: 'Cycling', labels: ['Intervals · 4:00', 'Garmin'],
      facts: '42:30 · 8 km · 5:19/km · 150 bpm · 30 m up',
      effect: 'VO₂max · aerobic 3.1 · anaerobic —', notes: 'windy',
    })
  })

  it('says Threshold once, not again in the tracker\'s word', () => {
    const [row] = view([run('c1', '2026-09-01', { trainingEffectLabel: 'LACTATE_THRESHOLD', aerobicTe: 4, anaerobicTe: 1 })]).sessions
    expect(row.labels).toEqual(['Threshold'])
    expect(row.effect).toBe('aerobic 4 · anaerobic 1')
    expect(row.day).toBe('1 Sept')
  })

  it('prints a match with who it was with, and nothing where nothing was logged', () => {
    const [won, bare] = view([], [
      match('s1', '2026-09-05', { withTrainer: true, quality: 4, result: 'win', duration: 90, avgHr: 130, competitorNames: ['A', 'B'], teammateNames: ['C'], notes: 'n' }),
      match('s2', '2026-09-02'),
    ]).sessions
    expect(won).toMatchObject({
      day: 'Yesterday', labels: [], marks: ['With trainer', 'win'], rating: 4, facts: '1:30:00 · 130 bpm',
      people: ['vs A, B', 'with C'], notes: 'n',
    })
    expect(bare).toMatchObject({ marks: [], rating: null, facts: null, effect: null, people: [], notes: null })
  })

  it('lists both logs as one, newest first, and names each lens', () => {
    const v = view([run('c1', '2026-09-01'), run('c2', '2026-09-04')], [match('s1', '2026-09-03', { sport: 'Swimming' })])
    expect(v.sessions.map(s => s.id)).toEqual(['c2', 's1', 'c1'])
    expect(v.names.sport).toEqual(['Swimming'])
    expect(v.names.all.filter(n => n === 'Swimming')).toHaveLength(1)
  })
})

describe('the chart', () => {
  const rows = { cardio: [] as CardioEntry[], sports: [] as SportEntry[], sportTypes: [{ name: 'Tennis', hasCompetitor: true }], weekStartDay: 'monday' as const }
  const chart = (over: Partial<typeof rows>, lens: 'cardio' | 'sport' | 'all' = 'cardio', filter = 'All') => {
    const v = cardioProgressView({ ...rows, ...over }, lens, filter, ON)
    return { ...v, at: Object.fromEntries(v.frames.map(f => [f.frame, f])) }
  }

  it('draws a point a session in the short frames, a week this year, a month over all time', () => {
    const cardio = [run('c3', '2026-09-05', { distance: 6 }), run('c2', '2026-09-05', { distance: 5 }), run('c1', '2026-08-20')]
    const { at, second } = chart({ cardio })
    expect(second).toEqual({ kind: 'pace', label: 'Pace (min/km)' })
    expect(at['Last 30 days'].points.map(p => [p.key, p.label, p.second])).toEqual([
      ['2026-08-20#0', '20 Aug', null], ['2026-09-05#1', '5 Sept', 6], ['2026-09-05#2', '5 Sept', 5],
    ])
    expect(at['Last 30 days'].points.every(p => !p.lone)).toBe(true)
    expect(at['This year'].points.map(p => p.title)).toEqual(['17 Aug · 1 session', '24 Aug · 0 sessions', '31 Aug · 2 sessions · 11 km'])
    expect(at['This year'].points.map(p => p.lone)).toEqual([false, false, true])
    expect(at['All time'].points.map(p => p.label)).toEqual(["Aug '26", "Sept '26"])
  })

  it('says why there is no chart', () => {
    const { at } = chart({ cardio: [run('c1', '2026-08-31'), run('c2', '2026-09-01')] })
    expect(at['Last 30 days'].empty).toBeNull()
    expect(at['This year'].empty).toBe('All Running sessions in this frame fall in one week')
    expect(chart({}).at['All time'].empty).toBe('Not enough data to chart yet')
    expect(chart({}, 'all', 'Sport').at['This year'].empty).toBe('Fewer than two Sport sessions in this frame')
    expect(chart({}, 'sport').at['This year'].empty).toBe('Fewer than two sport sessions in this frame')
  })

  it('charts heart rate under Sport and All, and narrows All to the two kinds', () => {
    const over = { cardio: [run('c1', '2026-09-01', { avgHr: 140 })], sports: [match('s1', '2026-09-02', { avgHr: 120 })] }
    expect(chart(over, 'all').at['Last 30 days'].points.map(p => [p.duration, p.second])).toEqual([[30, 140], [null, 120]])
    expect(chart(over, 'all', 'Cardio').at['Last 30 days'].points).toHaveLength(1)
    expect(chart(over, 'sport').filters).toEqual(['All', 'Tennis'])
  })

  it('counts one sport\'s results against each opponent, in every frame', () => {
    const sports = [
      match('s1', '2026-09-02', { result: 'win', competitorNames: ['A'] }),
      match('s2', '2026-01-02', { result: 'loss', competitorNames: ['A', 'B'] }),
      match('s3', '2026-09-03'),
    ]
    const { record } = chart({ sports }, 'sport', 'Tennis')
    expect(record!.competitors).toEqual(['A', 'B'])
    const of = (competitor: string | null, frame: string) => record!.results.find(r => r.competitor === competitor && r.frame === frame)
    expect(of(null, 'All time')).toMatchObject({ win: 1, loss: 1, tie: 0 })
    expect(of('A', 'Last 30 days')).toMatchObject({ win: 1, loss: 0 })
    expect(of('B', 'This year')).toMatchObject({ win: 0, loss: 1 })
    expect(chart({ sports }, 'sport').record).toBeNull()
    expect(chart({ sports, sportTypes: [{ name: 'Tennis', hasCompetitor: false }] }, 'sport', 'Tennis').record).toBeNull()
  })
})

describe('inTimeFrame', () => {
  it('counts days inclusive of the cutoff, and the year by the calendar', () => {
    expect(inTimeFrame('All time', ON)('2023-05-13')).toBe(true)
    expect(inTimeFrame('This year', ON)('2026-01-01')).toBe(true)
    expect(inTimeFrame('This year', ON)('2025-12-31')).toBe(false)
    expect(inTimeFrame('Last 30 days', ON)('2026-08-07')).toBe(true)
    expect(inTimeFrame('Last 30 days', ON)('2026-08-06')).toBe(false)
    expect(inTimeFrame('Last 90 days', ON)('2026-06-08')).toBe(true)
    expect(inTimeFrame('Last 90 days', ON)('2026-06-07')).toBe(false)
    expect(inTimeFrame('Last 30 days', '2026-01-10')('2025-12-20')).toBe(true)
  })
})

describe('rollupCardio', () => {
  const s = (date: string, duration: number, distance?: number) => ({ date, duration, distance })

  it('sums a bucket, weighting pace by distance over the sessions that have one', () => {
    expect(rollupCardio([s('2026-03-02', 30, 5), s('2026-03-04', 100, 20)], 'month'))
      .toEqual([{ key: '2026-03', sessions: 2, duration: 130, distance: 25, pace: 5.2 }])
    expect(rollupCardio([s('2026-03-02', 30, 5), s('2026-03-04', 45)], 'month'))
      .toEqual([{ key: '2026-03', sessions: 2, duration: 75, distance: 5, pace: 6 }])
    expect(rollupCardio([s('2026-03-02', 30)], 'month')).toEqual([{ key: '2026-03', sessions: 1, duration: 30 }])
    expect(rollupCardio([], 'month')).toEqual([])
  })

  it('keeps empty buckets as holes, across a year end', () => {
    expect(rollupCardio([s('2025-11-10', 30, 5), s('2026-02-01', 30, 5)], 'month').map(b => [b.key, b.sessions, b.pace]))
      .toEqual([['2025-11', 1, 6], ['2025-12', 0, undefined], ['2026-01', 0, undefined], ['2026-02', 1, 6]])
  })

  it('keys weeks by the week start chosen', () => {
    expect(rollupCardio([s('2026-09-01', 30), s('2026-09-06', 30), s('2026-09-16', 30)], 'week').map(b => [b.key, b.sessions]))
      .toEqual([[startOfWeek('2026-09-01'), 2], [startOfWeek('2026-09-09'), 0], [startOfWeek('2026-09-16'), 1]])
    expect(rollupCardio([s('2026-09-06', 30), s('2026-09-07', 30)], 'week', 'sunday')).toHaveLength(1)
  })

  it('weights average heart rate by minutes, over the sessions that carry both', () => {
    const [b] = rollupCardio([
      { date: '2026-03-02', duration: 30, avgHr: 120 }, { date: '2026-03-04', duration: 90, avgHr: 160 },
      { date: '2026-03-05', duration: 45 }, { date: '2026-03-06', avgHr: 200 },
    ], 'month')
    expect(b.avgHr).toBe(150)
  })
})

describe('dates and pace as printed', () => {
  it('prints a date day first, relative to the person\'s own day', () => {
    expect(fmtDate('2026-09-07', ON)).toBe('Tomorrow')
    expect(fmtDate(ON, ON, { relative: false })).toBe('6 Sept')
    expect(fmtDate('2025-10-08', ON)).toBe('8 Oct 2025')
    expect(fmtDate('2025-10-08', ON, { weekday: true, year: 'short' })).toBe("Wed 8 Oct '25")
    expect(fmtDate('2026-10', ON, { year: 'short' })).toBe("Oct '26")
  })

  it('rounds a pace to the whole second before splitting it', () => {
    expect(fmtPace(42.5, 8)).toBe('5:19/km')
    expect(fmtPace(5.995, 1)).toBe('6:00/km')
  })
})
