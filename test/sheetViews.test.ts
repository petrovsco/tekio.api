import { describe, it, expect } from 'vitest'
import {
  adaptationsRead, fmtDay, formatDurationMins, muscleStates, muscleView, qualityView, type CardioEntry, type LiftSet, type ReadRows,
} from '@tekio/core'

// RFC 0118: what Home's muscle and quality sheets print, written once for
// every client. Every figure below is invented for the test; none is anyone's.

const DATE = '2026-10-20' // a Tuesday

const sets = (n: number, reps = 8, weight = 60): LiftSet[] => Array.from({ length: n }, () => ({ reps, weight }))
const press = (id: string, date: string, n: number) => ({ id, date, exercise: 'Bench press', sets: sets(n) })

const rows: ReadRows = {
  weights: [],
  cardio: [],
  sports: [],
  sleep: [],
  donations: [],
  readinessInputs: [],
  muscleGroups: [
    { id: 'chest', name: 'Chest', bodyRegion: 'upper' },
    { id: 'triceps', name: 'Triceps', bodyRegion: 'upper' },
  ],
  exerciseMuscles: [
    { exercise: 'Bench press', group: 'Chest', region: 'upper', level: 1, contribution: 'stimulus' },
    { exercise: 'Bench press', group: 'Triceps', region: 'upper', level: 2, contribution: 'stimulus' },
    { exercise: 'Dip', group: 'Chest', region: 'upper', level: 1, contribution: 'stimulus' },
  ],
  exerciseAdaptations: {},
  adaptationTargets: {},
  hrMax: 190,
  readinessMethod: null,
}

describe('the muscle sheet', () => {
  const standing = (weights: ReadRows['weights']) => muscleView({ ...rows, weights }, 'Chest', DATE).verdict

  it('says one of five things, by fill and recovery', () => {
    expect(standing([])).toMatchObject({ standing: 'untrained', text: 'Never trained.' })
    expect(standing([press('a', '2026-10-19', 4)])).toMatchObject({
      standing: 'recovering', sub: 'Last stimulus 1 d ago — inside the 48 h recovery window.',
    })
    expect(standing([press('a', '2026-10-15', 4)])).toMatchObject({
      standing: 'gap', sub: 'Fully recovered and under target: 4 sets in 14 days, last stimulus 5 d ago.',
    })
    expect(standing([press('a', '2026-10-15', 16)])).toMatchObject({
      standing: 'close', sub: '16 sets in 14 days — 80% of the target and recovered.',
    })
    expect(standing([press('a', '2026-10-15', 24)]).standing).toBe('over')
  })

  it('prints the map\'s own number, with half sets for a level 2 link', () => {
    const r = { ...rows, weights: [press('a', '2026-10-15', 5)] }
    const v = muscleView(r, 'Triceps', DATE)
    const state = muscleStates(r.weights, r.exerciseMuscles, r.muscleGroups, DATE).find(s => s.name === 'Triceps')
    expect(state?.sets).toBe(2.5)
    expect(v.stimulus).toMatchObject({ value: '2.5', unit: '/ 20 hard sets', pct: 13 })
    expect(v.recovery).toMatchObject({ value: '5', unit: 'days ago', pct: 100 })
    expect(v.fedBy).toEqual([{ exercise: 'Bench press', sets: '2.5 sets' }])
  })

  it('draws six weeks against the weekly target, and lists what fed it, most first', () => {
    const v = muscleView({
      ...rows,
      weights: [
        press('a', '2026-10-15', 5),
        { id: 'b', date: '2026-10-14', exercise: 'Dip', sets: sets(6) },
        press('c', '2026-09-20', 20),
      ],
    }, 'Chest', DATE)
    expect(v.weeks.bars.map(b => [b.label, b.value, b.tone])).toEqual([
      ['w1', '0', 'none'], ['w2', '20', 'met'], ['w3', '0', 'none'], ['w4', '0', 'none'], ['w5', '0', 'none'], ['w6', '11', 'met'],
    ])
    expect(v.weeks.bars[1].share).toBe(1)
    expect(v.fedBy).toEqual([{ exercise: 'Dip', sets: '6 sets' }, { exercise: 'Bench press', sets: '5 sets' }])
  })

  it('puts each quality on the target its own map uses', () => {
    const r = { ...rows, weights: [press('a', '2026-10-15', 10)] }
    const v = muscleView(r, 'Chest', DATE)
    expect(v.mix.items.map(i => i.label)).toEqual(['STRENGTH', 'HYPERTROPHY', 'MUSC. END', 'POWER'])
    for (const item of v.mix.items) {
      const onMap = adaptationsRead(r, item.key, DATE).muscles.find(m => m.name === 'Chest')
      expect(item.pct).toBeCloseTo(Math.min(1, onMap?.fillFraction ?? 0) * 100)
    }
    expect(v.mix.items.find(i => i.key === 'power')).toMatchObject({ none: true, pct: 0, step: 0 })
    expect(v.mix.items.find(i => i.key === 'power')?.of).toMatch(/^\/\d+(\.\d)? sess$/)
  })
})

describe('a whole-body quality\'s sheet', () => {
  const easy: CardioEntry = { id: 'c1', date: '2026-10-17', type: 'Running', duration: 40, distance: 7, avgHr: 130 }

  it('lists the sessions behind the tile, in the tile\'s own unit', () => {
    const v = qualityView({ ...rows, cardio: [easy] }, 'endurance', DATE)
    expect(v.eyebrow).toBe('ENDURANCE · LAST 14 DAYS')
    expect(v.title).toMatch(/^40 of \d+ min$/)
    expect(v.sub).toBeNull()
    expect(v.rows).toEqual([
      { kind: 'cardio', id: 'c1', name: 'Running', facts: '40:00 · 7 km · 130 bpm', also: null, day: 'Sat 17 Oct' },
    ])
    expect(v.last).toBeNull()
  })

  it('points at the newest older session when the window is empty', () => {
    const v = qualityView({ ...rows, cardio: [{ ...easy, date: '2026-09-20' }, { ...easy, id: 'c0', date: '2025-09-20' }] }, 'endurance', DATE)
    expect(v.rows).toEqual([])
    expect(v.sub).toBe('Nothing in the window credited endurance.')
    expect(v.last?.label).toBe('LAST ELIGIBLE SESSION · 30 D AGO')
    expect(v.last?.row).toMatchObject({ id: 'c1', day: 'Sun 20 Sept' })
  })

  it('says so when nothing ever has, and never counts a day still to come', () => {
    const v = qualityView({ ...rows, cardio: [{ ...easy, date: '2026-10-21' }] }, 'endurance', DATE)
    expect(v.sub).toBe('Nothing on record has credited endurance yet.')
    expect(v.last).toBeNull()
  })
})

describe('the words a row prints', () => {
  it('names a day from the person\'s own', () => {
    expect(fmtDay(DATE, DATE)).toBe('Today')
    expect(fmtDay('2026-10-19', DATE)).toBe('Yesterday')
    expect(fmtDay('2025-03-03', DATE)).toBe('Mon 3 Mar 2025')
  })
  it('prints minutes as a clock', () => {
    expect(formatDurationMins(59.999)).toBe('1:00:00')
    expect(formatDurationMins(4.5)).toBe('4:30')
  })
})
