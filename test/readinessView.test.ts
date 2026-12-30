import { describe, it, expect } from 'vitest'
import { readinessView, readinessRead, type ReadinessViewRows, type ReadinessInput } from '@tekio/core'

// RFC 0118 step 3: what the readiness sheet prints, written once for every
// client. Every figure below is invented for the test; none is anyone's reading.

const DATE = '2026-10-21' // a Wednesday

const day = (n: number): string => {
  const d = new Date(`${DATE}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

/** Invented check-ins: a steady 20 of 25 for 20 days before today, then today's. */
const checkIns = (todayEach: number): ReadinessInput[] => [
  ...Array.from({ length: 20 }, (_, i) => {
    const v = i % 2 ? 5 : 3 // 20 of 25 on average, with some spread
    return { id: `c${i}`, date: day(i + 1), checkIn: { energy: v, soreness: 4, sleepQuality: 4, stress: 4, mood: 4 } }
  }),
  { id: 'today', date: DATE, checkIn: { energy: todayEach, soreness: todayEach, sleepQuality: todayEach, stress: todayEach, mood: todayEach } },
]

const base: ReadinessViewRows = {
  sleep: [], readinessInputs: [], readinessMethod: null, sauna: [], cold: [], weekStartDay: 'monday',
}

describe('the readiness sheet prints one view on every client', () => {
  it('says why there is nothing to read, with no method at all', () => {
    const v = readinessView(base, DATE)
    expect(v.reading).toBeNull()
    expect(v.missing).toBe('No readiness yet. Pick how it is measured in Profile.')
    expect(v.trend).toBeNull()
    expect(v.opensOn).toBe('read')
    expect(v.log.map(r => r.meta)).toEqual(['nothing this week', 'nothing this week', 'nothing on record'])
  })

  it('opens on the check-in when today\'s is the thing missing', () => {
    const v = readinessView({ ...base, readinessMethod: 'check_in', readinessInputs: checkIns(4).slice(0, -1) }, DATE)
    expect(v.opensOn).toBe('check_in')
    expect(v.missing).toBe("Answer today's check-in below.")
    expect(v.log[0]).toEqual({ step: 'check_in', label: 'CHECK-IN', meta: 'not answered today' })
  })

  it('places a check-in on the person\'s usual, in the method\'s words', () => {
    const rows = { ...base, readinessMethod: 'check_in' as const, readinessInputs: checkIns(2) }
    const v = readinessView(rows, DATE)
    const read = readinessRead({ ...rows, donations: [] }, DATE)
    expect(v.reading).not.toBeNull()
    expect(v.reading?.from).toBe('check-in')
    expect(v.reading?.band).toBe('Low')
    expect(v.reading?.labels.value).toBe('10 of 25')
    expect(v.reading?.lines[0]).toMatch(/^Today 10 of 25, well under your usual of \d+–\d+\.$/)
    expect(v.reading?.source).toBe('Your usual comes from your check-ins over the 28 days before today.')
    expect(v.reading?.fellBack).toBeNull()
    expect(v.trend?.data).toEqual(read.trend)
    expect(v.trend?.words).toMatchObject({ title: 'CHECK-IN', unit: ' of 25', dots: false })
    expect(v.footnote).toMatch(/^Less certain than HRV\./)
    expect(v.log[0].meta).toBe('answered today')
  })

  it('counts sauna and cold from the week start the person picked', () => {
    const sauna = [
      { id: 's1', date: DATE, duration: 15 },
      { id: 's2', date: day(2), duration: 20 }, // Monday
      { id: 's3', date: day(3), duration: 10 }, // Sunday
    ]
    const monday = readinessView({ ...base, sauna }, DATE)
    expect(monday.log.find(r => r.step === 'sauna')?.meta).toBe('2× this week · 35 min')
    const sunday = readinessView({ ...base, sauna, weekStartDay: 'sunday' }, DATE)
    expect(sunday.log.find(r => r.step === 'sauna')?.meta).toBe('3× this week · 45 min')
  })
})
