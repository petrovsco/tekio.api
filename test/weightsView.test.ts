import { describe, it, expect } from 'vitest'
import {
  bestOneRM, finishView, groupName, groupRuns, muscleChanges, oneRM, oneRepMaxView, weightsView,
  type ExerciseMuscleLink, type LiftSet, type MuscleGroup, type MuscleState, type WeightEntry,
} from '@tekio/core'

// RFC 0118 step 4: the Weights screen, written once for every client. Every
// figure below is invented.

const DATE = '2026-06-24'
const sets = (...s: [number, number][]): LiftSet[] => s.map(([weight, reps]) => ({ weight, reps }))
const entry = (id: string, date: string, exercise: string, s: LiftSet[], supersetId?: string): WeightEntry =>
  ({ id, date, exercise, sets: s, ...(supersetId ? { supersetId } : {}) })

describe('groupRuns', () => {
  it('gathers a group where its first member stands, in order', () => {
    const items = [{ id: 'a' }, { id: 'b', g: 'x' }, { id: 'c' }, { id: 'd', g: 'x' }, { id: 'e', g: 'x' }]
    expect(groupRuns(items, i => i.g).map(r => r.map(i => i.id))).toEqual([['a'], ['b', 'd', 'e'], ['c']])
  })

  it('reads a group left with one member as a plain lift', () => {
    expect(groupRuns([{ g: 'x' }, { g: undefined }], i => i.g).map(r => r.length)).toEqual([1, 1])
  })

  it('names two lifts a superset and three or more a circuit', () => {
    expect(groupName(2)).toBe('Superset')
    expect(groupName(3)).toBe('Circuit')
  })
})

describe('the log', () => {
  const view = weightsView([
    entry('w1', '2026-06-20', 'Leg Press', sets([120, 10])),
    entry('w2', '2026-06-24', 'Romanian Deadlift', sets([60, 8], [60, 7]), 'g'),
    entry('w3', '2026-06-24', 'Lateral Raise', sets([7.5, 15]), 'g'),
    entry('w4', '2026-06-23', 'Plank', [{ weight: 0, reps: 1, seconds: 45 }], 'alone'),
  ], DATE)

  it('prints newest first, a superset as one row', () => {
    expect(view.log).toEqual([
      {
        date: '2026-06-24', day: 'Today', group: 'Superset',
        lifts: [
          { id: 'w2', exercise: 'Romanian Deadlift', sets: ['60kg×8', '60kg×7'] },
          { id: 'w3', exercise: 'Lateral Raise', sets: ['7.5kg×15'] },
        ],
      },
      { date: '2026-06-23', day: 'Yesterday', group: null, lifts: [{ id: 'w4', exercise: 'Plank', sets: ['45 s'] }] },
      { date: '2026-06-20', day: '20 Jun', group: null, lifts: [{ id: 'w1', exercise: 'Leg Press', sets: ['120kg×10'] }] },
    ])
  })

  it('names every lift once and says how far a one-rep max reaches', () => {
    expect(view.exercises).toEqual(['Lateral Raise', 'Leg Press', 'Plank', 'Romanian Deadlift'])
    expect(view.oneRepMax.upToReps).toBe(5)
  })
})

describe('oneRM', () => {
  it('reports a single rep as measured, not estimated', () => {
    expect(oneRM(100, 1)).toEqual({ kind: 'measured', kg: 100 })
  })

  it('estimates inside the window with Brzycki, rounded to the plate', () => {
    // Brzycki: 100 × 36/32 = 112.5 — already on a 2.5 kg boundary
    expect(oneRM(100, 5)).toEqual({ kind: 'estimated', kg: 112.5, fromReps: 5 })
    // Brzycki: 100 × 36/34 = 105.88 → 105
    expect(oneRM(100, 3)).toEqual({ kind: 'estimated', kg: 105, fromReps: 3 })
  })

  it('refuses to estimate above the grounded ceiling', () => {
    expect(oneRM(100, 6)).toBeNull()
    expect(oneRM(50, 40)).toBeNull()
  })

  it('is null for empty input', () => {
    expect(oneRM(0, 5)).toBeNull()
    expect(oneRM(100, 0)).toBeNull()
  })
})

describe('bestOneRM', () => {
  it('takes the best across sets and ignores out-of-window ones', () => {
    expect(bestOneRM(sets([80, 8], [100, 3], [60, 12]))).toEqual({ kind: 'estimated', kg: 105, fromReps: 3 })
  })

  it('prefers a measured max over an equal estimate', () => {
    // 89 × 36/32 = 100.125 → 100, the same number the single rep proves outright
    expect(bestOneRM(sets([89, 5], [100, 1]))).toEqual({ kind: 'measured', kg: 100 })
  })

  it('is null when no set supports one, a hold among them', () => {
    expect(bestOneRM([])).toBeNull()
    expect(bestOneRM(sets([60, 12]))).toBeNull()
    expect(bestOneRM([{ weight: 20, reps: 1, seconds: 30 }])).toBeNull()
  })
})

describe('the one-rep max as printed', () => {
  it('says how it knows', () => {
    expect(oneRepMaxView(sets([100, 3]))).toEqual({
      label: 'Est. 1RM', value: '≈105 kg',
      note: 'Brzycki, from 3 reps. A tested max moves about 3 % day to day, so this is rounded to the plate.',
    })
    expect(oneRepMaxView(sets([100, 1]))).toEqual({
      label: '1RM', value: '100 kg', note: 'Measured — a single rep to failure is the max itself.',
    })
    expect(oneRepMaxView(sets([60, 12]))).toBeNull()
  })
})

describe('muscleChanges (RFC 0115)', () => {
  const st = (name: string, n: number): MuscleState =>
    ({ id: name, name, parentId: null, leaf: true, sets: n, daysSince: null, recovering: false, fillFraction: n / 20 })

  it('lists only the muscles whose sets rose, most moved first', () => {
    const before = [st('Quadriceps', 7), st('Hamstrings', 0), st('Calves', 0), st('Chest', 4)]
    const after = [st('Quadriceps', 10), st('Hamstrings', 3), st('Calves', 1.5), st('Chest', 4)]
    expect(muscleChanges(before, after)).toEqual([
      { name: 'Hamstrings', before: 0, after: 3 },
      { name: 'Quadriceps', before: 7, after: 10 },
      { name: 'Calves', before: 0, after: 1.5 },
    ])
  })
})

describe('finishing (RFC 0115)', () => {
  const muscleGroups: MuscleGroup[] = ['Chest', 'Triceps', 'Lats'].map(name => ({ id: name, name, bodyRegion: 'upper' }))
  const link = (exercise: string, group: string, level: 1 | 2): ExerciseMuscleLink =>
    ({ exercise, group, region: 'upper', level, contribution: 'stimulus' })
  const exerciseMuscles = [link('Bench Press', 'Chest', 1), link('Bench Press', 'Triceps', 2), link('Pull-up', 'Lats', 1)]
  const weights = [
    entry('old', '2026-06-20', 'Bench Press', sets([60, 10], [60, 10])),
    // The entry the ticks went into: it holds two sets of the three on the form.
    entry('now', DATE, 'Bench Press', sets([60, 10], [60, 9])),
  ]
  const rows = { weights, exerciseMuscles, muscleGroups }
  const bench = { id: 'now', date: DATE, exercise: 'Bench Press', sets: sets([60, 10], [60, 9], [60, 8]) }

  it('counts the form in the entry’s place, never both', () => {
    const { change } = finishView(rows, [bench], DATE)
    expect(change).toMatchObject({
      trained: ['Chest', 'Triceps'],
      caption: 'Sets in the last 14 days. Target is 20.',
      rows: [{ muscle: 'CHEST', before: '2', after: '5' }, { muscle: 'TRICEPS', before: '1', after: '2.5' }],
      mix: [
        { label: 'This exercise', mostly: 'hypertrophy', count: '3 of 3 sets' },
        { label: 'Last 14 days', mostly: 'hypertrophy', count: '5 of 5 sets' },
      ],
    })
    expect(change!.maps.map(m => m.label)).toEqual(['Before', 'After'])
    const chest = (i: number) => change!.maps[i].zones.find(z => z.muscle === 'Chest')
    expect(chest(0)).not.toEqual(chest(1))
  })

  it('names a superset, and qualities that tie together', () => {
    const { change } = finishView(rows, [bench, { date: DATE, exercise: 'Pull-up', sets: sets([0, 3], [0, 3], [0, 3]) }], DATE)
    expect(change!.mix[0]).toEqual({ label: 'This superset', mostly: 'strength and hypertrophy', count: '3 of 6 sets' })
    expect(change!.trained).toContain('Lats')
  })

  it('shows nothing for a lift that counts for no muscle', () => {
    expect(finishView(rows, [{ date: DATE, exercise: 'Wrist Roller', sets: sets([10, 10]) }], DATE)).toEqual({ date: DATE, change: null })
  })
})
