import { describe, it, expect } from 'vitest'
import { adaptationsRead, adaptationsView, mapCallouts, coverageLine, MUSCLE_WINDOW_DAYS, type ReadRows } from '@tekio/core'

// RFC 0118 step 2: what Adaptations prints, written once for every client.
// Every figure below is invented for the test; none is anyone's reading.

const DATE = '2026-10-20'

const rows: ReadRows = {
  weights: [
    { id: 'w1', date: '2026-10-18', exercise: 'Bench press', sets: [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }, { weight: 60, reps: 8 }] },
  ],
  cardio: [{ id: 'c1', date: '2026-10-17', type: 'Running', duration: 40, distance: 7, avgHr: 150 }],
  sports: [],
  sleep: [],
  donations: [],
  readinessInputs: [],
  muscleGroups: [
    { id: 'chest', name: 'Chest', bodyRegion: 'upper' },
    { id: 'quads', name: 'Quadriceps', bodyRegion: 'lower' },
  ],
  exerciseMuscles: [
    { exercise: 'Bench press', group: 'Chest', region: 'upper', level: 1, contribution: 'stimulus' },
  ],
  exerciseAdaptations: {},
  adaptationTargets: {},
  hrMax: 190,
  readinessMethod: null,
}

describe('Adaptations prints one view on every client', () => {
  it('says what the screen said: counts, the score and Home\'s sentence', () => {
    const v = adaptationsView(rows, DATE)
    const read = adaptationsRead(rows, 'hypertrophy', DATE)
    expect(v.zeroData).toBe(false)
    expect(v.counts).toBe('3 lifting sets · 1 cardio session')
    expect(v.title).toMatch(/^\d of 7 on target$/)
    expect(v.sub).toBe(coverageLine(read.coverage, MUSCLE_WINDOW_DAYS))
  })

  it('carries a map per muscle-linked quality, each its own read', () => {
    const v = adaptationsView(rows, DATE)
    for (const q of ['power', 'strength', 'hypertrophy', 'muscular_endurance'] as const) {
      const read = adaptationsRead(rows, q, DATE)
      expect(v.maps[q].muscles).toEqual(read.muscles)
      expect(v.maps[q].callouts).toEqual(mapCallouts(read.gaps, read.shape.unit === 'minutes' ? 'min' : read.shape.unit))
      expect(v.maps[q].shapeLine).toMatch(/\/wk per muscle$/)
    }
    const list = v.maps.hypertrophy.list
    expect(list.rows.map(r => r.muscle)).toEqual(['Quadriceps', 'Chest'])
    expect(list.rows[0]).toMatchObject({ note: 'never', never: true, value: '0' })
    expect(list.sub).toContain(`${MUSCLE_WINDOW_DAYS}-day window · target ${list.target}`)
  })

  it('draws the spectrum from coverage and recency', () => {
    const v = adaptationsView(rows, DATE)
    expect(v.spectrum.map(b => b.key)).toEqual(['anaerobic_capacity', 'vo2max', 'endurance'])
    const anaerobic = v.spectrum[0]
    expect(anaerobic.edge).toBe('accent')
    expect(anaerobic.sub).toMatch(/· never$/)
    expect(v.spectrum.find(b => b.key !== 'endurance' && b.threshold !== null)).toBeUndefined()
  })

  it('says how to train each of the seven, logged work or none', () => {
    const { howTo } = adaptationsView({ ...rows, weights: [], cardio: [] }, DATE)
    expect(howTo).toEqual(adaptationsView(rows, DATE).howTo)
    expect(Object.keys(howTo.qualities)).toHaveLength(7)
    for (const q of Object.values(howTo.qualities)) {
      expect(q.rows.map(r => r.label)).toEqual(['Load', 'Reps', 'Sets', 'Rest', 'Effort'])
      expect(q.rows.every(r => r.value !== '')).toBe(true)
    }
    // Only power needs saying that the map leaves heavy strength sets out of it.
    expect(Object.entries(howTo.qualities).filter(([, q]) => q.note !== null).map(([k]) => k)).toEqual(['power'])
    expect(howTo.principle).toContain('quality-driven')
  })

  it('with nothing logged it says so and draws nothing', () => {
    const v = adaptationsView({ ...rows, weights: [], cardio: [] }, DATE)
    expect(v.title).toBe('Nothing to read yet.')
    expect(v.sub).toBe('')
    expect(v.spectrum.every(b => b.step === null && b.edge === 'blank' && b.sub === '—' && b.threshold === null)).toBe(true)
    expect(v.maps.power.callouts).toEqual([])
  })
})
