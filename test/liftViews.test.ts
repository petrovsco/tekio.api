import { describe, it, expect } from 'vitest'
import { normaliseExerciseName } from '@tekio/core'
import type { ExerciseAlias, ExerciseMuscleLink, LiftSet, PlannedExercise, WeightEntry } from '@tekio/core'
import {
  CATALOGUE_NAMES, MOVEMENT_AREAS, bestSets, fillOptions, liftView, liftsView, mainQuality, muscleLiftsView,
} from '@tekio/core/catalogue'

// RFC 0118 step 4: the lifts there are to log, and one lift for its log form.
// Every figure below is invented.

const DATE = '2026-06-24'
const sets = (...s: [number, number][]): LiftSet[] => s.map(([weight, reps]) => ({ weight, reps }))
const hold = (seconds: number, weight = 0): LiftSet => ({ weight, reps: 1, seconds })
const row = (id: string, date: string, s: LiftSet[], exercise = 'Row Machine'): WeightEntry => ({ id, date, exercise, sets: s })
const link = (exercise: string, group: string, contribution: ExerciseMuscleLink['contribution'] = 'stimulus', level: 1 | 2 = 1): ExerciseMuscleLink =>
  ({ exercise, group, region: 'lower', level, contribution })

describe('the lifts on offer', () => {
  const alias = (a: string, canonicalName: string, isOwn = false): ExerciseAlias => ({ alias: a, canonicalName, isOwn })
  const rows = {
    weights: [row('a', '2026-06-01', sets([50, 8]), 'Rows'), row('b', '2026-06-02', [hold(40)], 'Ring Hold'), row('c', '2026-06-03', sets([50, 8]), 'Bench Press')],
    exerciseMuscles: [link('Sled Push', 'Quadriceps'), link('Bench Press', 'Chest'), link('Couch Stretch', 'Hip Flexors', 'recovery')],
    aliases: [alias('My Row', 'Rows', true), alias('Prowler', 'Sled Push'), alias('Rear-foot Stretch', 'Couch Stretch'), alias('my-row', 'Leg Press')],
    plans: [
      { id: 'p', date: DATE, exercise: 'Sled Push', targets: [hold(20, 40)], plannedBy: 'user' },
      { id: 'q', date: DATE, exercise: 'Tyre Drag', targets: sets([40, 6]), plannedBy: 'user' },
    ] as PlannedExercise[],
  }
  const { lifts, movements } = liftsView(rows, DATE)
  const by = (name: string) => lifts.find(l => l.name === name)

  it('offers what is on file by name, then the rest of the catalogue by name', () => {
    expect(lifts.slice(0, 4).map(l => [l.name, l.from])).toEqual([
      ['Bench Press', 'log'], ['Ring Hold', 'log'], ['Rows', 'log'], ['Sled Push', 'file'],
    ])
    const rest = lifts.filter(l => l.from === 'catalogue').map(l => l.name)
    expect(rest).toEqual([...rest].sort())
    const onFile = lifts.filter(l => l.from === 'log' || l.from === 'file').map(l => normaliseExerciseName(l.name))
    expect(rest).toHaveLength(CATALOGUE_NAMES.filter(n => !onFile.includes(normaliseExerciseName(n))).length)
  })

  it('leaves out a stretch, but still knows a spelling that points at it', () => {
    expect(by('Couch Stretch')).toEqual({ name: 'Couch Stretch', spellings: ['Rear-foot Stretch'], timed: false, from: 'spelling' })
    expect(lifts.filter(l => l.from === 'spelling').map(l => l.name)).toEqual(['Couch Stretch'])
  })

  it('knows how a planned lift, or a hold not in the catalogue, is counted, last of all', () => {
    expect(by('Tyre Drag')).toEqual({ name: 'Tyre Drag', spellings: [], timed: false, from: 'named' })
    expect(by('Dead Hang')).toEqual({ name: 'Dead Hang', spellings: [], timed: true, from: 'named' })
    expect(by('Plank')!.from).toBe('catalogue')
    expect(lifts.at(-1)!.from).toBe('named')
    expect(new Set(lifts.map(l => normaliseExerciseName(l.name))).size).toBe(lifts.length)
  })

  it('files a spelling under one lift, the person’s own first', () => {
    expect(by('Rows')!.spellings).toContain('My Row')
    expect(by('Leg Press')!.spellings).not.toContain('my-row')
    expect(by('Back Squat')!.spellings).toContain('Squat')
  })

  it('knows a hold by its name, its last log or its plan', () => {
    expect(by('Plank')!.timed).toBe(true)
    expect(by('Ring Hold')!.timed).toBe(true)
    expect(by('Sled Push')!.timed).toBe(true)
    expect(by('Rows')!.timed).toBe(false)
  })

  it('asks which movement a new name is, with the muscles each counts for', () => {
    expect(movements).toBe(MOVEMENT_AREAS)
    const squat = movements[0].choices.find(c => c.pattern === 'squat')!
    expect(squat.muscles).toContain('Quadriceps')
  })
})

describe('the lifts for one muscle', () => {
  const view = muscleLiftsView({
    weights: [
      row('a', '2026-06-10', sets([24, 8], [24, 8], [24, 8]), 'Goblet Squat'),
      row('b', DATE, sets([100, 10], [110, 8]), 'Leg Press'),
      row('c', '2026-06-23', [hold(45), hold(45)], 'Wall Sit'),
      row('d', DATE, sets([60, 8]), 'Bench Press'),
    ],
    exerciseMuscles: [
      link('Goblet Squat', 'Quadriceps'), link('Leg Press', 'Quadriceps'), link('Wall Sit', 'Quadriceps'),
      link('Bench Press', 'Chest'), link('Sled Push', 'Quadriceps', 'stimulus', 2), link('Lunge Walk', 'Quadriceps'),
    ],
  }, 'Quadriceps', DATE)

  it('says when each was last logged and what was done', () => {
    expect(view.lifts.slice(0, 3)).toEqual([
      { name: 'Leg Press', line: 'today · 2 sets · last 8 @ 110 kg', today: true, timed: false, sets: sets([100, 10], [110, 8]) },
      { name: 'Wall Sit', line: 'yesterday · 2×45 s @ BW', today: false, timed: true, sets: [hold(45), hold(45)] },
      { name: 'Goblet Squat', line: 'last 10 Jun · 3×8 @ 24 kg', today: false, timed: false, sets: sets([24, 8], [24, 8], [24, 8]) },
    ])
  })

  it('then the ones never logged, on file before the catalogue’s, none twice', () => {
    expect(view.lifts.slice(3, 5).map(l => l.name)).toEqual(['Lunge Walk', 'Sled Push'])
    expect(view.lifts.slice(3).every(l => l.line === 'not logged yet' && l.sets.length === 0)).toBe(true)
    const names = view.lifts.map(l => l.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('Back Squat')
    expect(names).not.toContain('Bench Press')
  })
})

describe('mainQuality (RFC 0117)', () => {
  it('names the quality most sets trained', () => {
    expect(mainQuality(row('a', '2026-01-01', sets([80, 3], [80, 3], [60, 10])))).toBe('strength')
    expect(mainQuality(row('a', '2026-01-01', sets([60, 10], [60, 8])))).toBe('hypertrophy')
  })
  it('gives a tie to the narrower band: fives are strength, twenties endurance', () => {
    expect(mainQuality(row('a', '2026-01-01', sets([80, 5], [80, 5])))).toBe('strength')
    expect(mainQuality(row('a', '2026-01-01', sets([30, 20], [30, 20])))).toBe('muscular_endurance')
  })
  it('follows an exercise that is always one quality', () => {
    expect(mainQuality(row('a', '2026-01-01', sets([20, 10])), { 'row machine': 'power' })).toBe('power')
  })
})

describe('fillOptions (RFC 0117)', () => {
  const pick = (o: ReturnType<typeof fillOptions>) => Object.fromEntries(o.map(x => [x.from, x.entry.id]))
  const log = [
    row('volume', '2026-01-01', sets([60, 12], [60, 12], [60, 12], [60, 12])),
    row('heavy', '2026-01-05', sets([100, 2], [90, 4])),
    row('hyper', '2026-01-10', sets([65, 10], [65, 9])),
    row('last', '2026-01-15', sets([90, 5], [90, 5])),
  ]

  it('offers the last session first, then each kind the log holds', () => {
    const o = fillOptions(log, false)
    expect(o[0].from).toBe('last')
    expect(pick(o)).toEqual({ last: 'last', strength: 'last', hypertrophy: 'hyper', max_weight: 'heavy', max_volume: 'volume' })
  })
  it('parts equal top weights by reps, then takes the newer', () => {
    const at = (id: string, date: string, reps: number) => row(id, date, sets([100, reps]))
    expect(pick(fillOptions([at('a', '2026-01-01', 4), at('b', '2026-01-02', 3)], false)).max_weight).toBe('a')
    expect(pick(fillOptions([at('a', '2026-01-01', 3), at('b', '2026-01-02', 3)], false)).max_weight).toBe('b')
  })
  it('has no weight or volume best for bodyweight work', () => {
    expect(pick(fillOptions([row('a', '2026-01-01', sets([0, 8]))], false))).toEqual({ last: 'a', hypertrophy: 'a' })
  })
  it('reads holds by their seconds', () => {
    expect(pick(fillOptions([row('long', '2026-01-01', [hold(50)]), row('new', '2026-01-02', [hold(20)])], true)))
      .toEqual({ last: 'new', hypertrophy: 'new', muscular_endurance: 'long', max_weight: 'long' })
  })
  it('is empty with no history', () => {
    expect(fillOptions([], false)).toEqual([])
  })
})

describe('the sets to beat', () => {
  /** The rule a client applies, as the description words it. */
  const isBest = (s: LiftSet, bests: LiftSet[]) => !bests.some(b => (b.seconds == null) === (s.seconds == null)
    && b.weight >= s.weight && (s.seconds == null ? b.reps >= s.reps : b.seconds! >= s.seconds))
  const logged = sets([100, 5], [110, 3], [90, 5], [100, 4], [0, 20])

  it('keeps only sets no other beats', () => {
    expect(bestSets(logged)).toEqual(sets([100, 5], [110, 3]))
    expect(bestSets([...sets([60, 8]), hold(40), hold(30), hold(20, 10)])).toEqual([...sets([60, 8]), hold(40), hold(20, 10)])
  })

  it('answers as the whole log would: beaten at the same reps or the same load', () => {
    const bests = bestSets(logged)
    expect(isBest({ weight: 105, reps: 5 }, bests)).toBe(true)
    expect(isBest({ weight: 100, reps: 6 }, bests)).toBe(true)
    expect(isBest({ weight: 100, reps: 5 }, bests)).toBe(false)
    expect(isBest({ weight: 95, reps: 3 }, bests)).toBe(false)
    for (let weight = 80; weight <= 120; weight += 5) {
      for (let reps = 1; reps <= 8; reps++) expect(isBest({ weight, reps }, bests)).toBe(isBest({ weight, reps }, logged))
    }
  })
})

describe('one lift for its form', () => {
  const log = [
    row('now', DATE, sets([70, 8])), row('last', '2026-06-23', sets([60, 8], [60, 7])), row('first', '2026-06-01', sets([50, 10])),
  ]

  it('fills from the past, not from the entry being logged', () => {
    const view = liftView({ log, exerciseAdaptations: {} }, 'Row Machine', DATE, 'now')
    expect(view.fills[0]).toEqual({
      from: 'last', label: 'Last', id: 'last', day: 'yesterday', sets: sets([60, 8], [60, 7]), line: '60kg×8 · 60kg×7',
    })
    expect(view.bests).toEqual(sets([60, 8], [50, 10]))
    expect(liftView({ log, exerciseAdaptations: {} }, 'Row Machine', DATE).fills[0].id).toBe('now')
  })

  it('draws every session, oldest first', () => {
    expect(liftView({ log, exerciseAdaptations: {} }, 'Row Machine', DATE, 'now').progress).toEqual({
      timed: false,
      points: [
        { key: 'first', label: '1 Jun', maxWeight: 50, volume: 500, longest: 0 },
        { key: 'last', label: '23 Jun', maxWeight: 60, volume: 900, longest: 0 },
        { key: 'now', label: '24 Jun', maxWeight: 70, volume: 560, longest: 0 },
      ],
    })
  })

  it('reads a hold by its seconds, and a lift never logged as empty', () => {
    const plank = liftView({ log: [row('p', '2026-06-20', [hold(40), hold(35)], 'Plank')], exerciseAdaptations: {} }, 'Plank', DATE)
    expect(plank.progress).toEqual({ timed: true, points: [{ key: 'p', label: '20 Jun', maxWeight: 0, volume: 0, longest: 40 }] })
    expect(plank.fills.map(f => f.label)).toContain('Longest')
    expect(liftView({ log: [], exerciseAdaptations: {} }, 'Zercher Carry', DATE))
      .toEqual({ date: DATE, exercise: 'Zercher Carry', fills: [], bests: [], progress: { timed: false, points: [] } })
  })
})
