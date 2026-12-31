import { describe, it, expect, vi } from 'vitest'
import { daysBetween, groupBy, today, lastNightDate, startOfWeek, fmtSets, fmtAgo } from '@tekio/core'

describe('daysBetween', () => {
  it('counts whole days between date strings', () => {
    expect(daysBetween('2026-08-28', '2026-08-30')).toBe(2)
    expect(daysBetween('2026-08-30', '2026-08-30')).toBe(0)
  })

  it('is negative when `to` is before `from`', () => {
    expect(daysBetween('2026-08-30', '2026-08-28')).toBe(-2)
  })

  it('crosses a DST boundary without drifting', () => {
    // Europe/Sofia moves its clocks on 2026-10-25; both dates parse as UTC
    // midnight, so the count stays whole whatever the browser's timezone.
    expect(daysBetween('2026-10-24', '2026-10-26')).toBe(2)
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2)
  })
})

describe('groupBy', () => {
  const rows = [{ k: 'a', n: 1 }, { k: 'b', n: 2 }, { k: 'a', n: 3 }]

  it('keeps first-seen key order and within-group order', () => {
    const g = groupBy(rows, r => r.k)
    expect([...g.keys()]).toEqual(['a', 'b'])
    expect(g.get('a')).toEqual([{ k: 'a', n: 1 }, { k: 'a', n: 3 }])
  })

  it('maps each row into its group when given a value function', () => {
    expect(groupBy(rows, r => r.k, r => r.n).get('a')).toEqual([1, 3])
  })

  it('returns an empty map for no rows', () => {
    expect(groupBy([], (r: { k: string }) => r.k).size).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 1RM estimation
// ---------------------------------------------------------------------------

describe('fmtSets', () => {
  it('prints whole numbers plain and fractions to one decimal', () => {
    expect(fmtSets(0)).toBe('0')
    expect(fmtSets(12)).toBe('12')
    expect(fmtSets(1.5)).toBe('1.5')
    // A level-2 muscle link weighs 0.5, so thirds of a set never occur; round.
    expect(fmtSets(2.25)).toBe('2.3')
  })
})

describe('fmtAgo', () => {
  it('says never, today, or N d ago', () => {
    expect(fmtAgo(null)).toBe('never')
    expect(fmtAgo(0)).toBe('today')
    expect(fmtAgo(1)).toBe('1 d ago')
    expect(fmtAgo(116)).toBe('116 d ago')
  })
})

describe('today', () => {
  const inZone = (tz: string, fn: () => void) => {
    const was = process.env.TZ
    process.env.TZ = tz
    try { fn() } finally { process.env.TZ = was }
  }
  it('is the local date just after midnight east of Greenwich', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T22:30:00Z')) // 01:30 on the 10th in Sofia
    try {
      inZone('Europe/Sofia', () => expect(today()).toBe('2026-10-10'))
      inZone('America/Los_Angeles', () => expect(today()).toBe('2026-10-09'))
    } finally {
      vi.useRealTimers()
    }
  })
  it('starts the week on the right day west of Greenwich', () => {
    inZone('America/Los_Angeles', () => {
      expect(startOfWeek('2026-10-07', 'monday')).toBe('2026-10-05')
      expect(startOfWeek('2026-10-05', 'monday')).toBe('2026-10-05')
      expect(startOfWeek('2026-10-07', 'sunday')).toBe('2026-10-04')
    })
  })
})

describe('lastNightDate', () => {
  it('turns over at 04:00 on the device clock, not at midnight', () => {
    expect(lastNightDate(new Date(2026, 9, 16, 1, 30))).toBe('2026-10-15')
    expect(lastNightDate(new Date(2026, 9, 16, 3, 59))).toBe('2026-10-15')
    expect(lastNightDate(new Date(2026, 9, 16, 4, 0))).toBe('2026-10-16')
    expect(lastNightDate(new Date(2026, 10, 1, 2, 0))).toBe('2026-10-31')
  })
})
