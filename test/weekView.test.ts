import { describe, it, expect } from 'vitest'
import type { ExerciseMuscleLink, MuscleGroup, PlannedExercise } from '@tekio/core'
import { weekAhead, weekView } from '@tekio/core/catalogue'

// RFC 0118 step 4: the week sheet's outlook. Every plan below is invented.
// 2026-10-19 is a Monday.

const TODAY = '2026-10-21'
const GROUPS = ['Quadriceps', 'Lats', 'Calves'].map((name, i): MuscleGroup =>
  ({ id: `g${i}`, name, bodyRegion: 'lower' }) as MuscleGroup)
const link = (exercise: string, group: string): ExerciseMuscleLink =>
  ({ exercise, group, region: 'lower', level: 1, contribution: 'stimulus' })
const LINKS = [link('Squat', 'Quadriceps'), link('Row', 'Lats'), link('Calf raise', 'Calves')]
const plan = (date: string, exercise: string, sets = 25, extra: Partial<PlannedExercise> = {}): PlannedExercise => ({
  id: `${date}-${exercise}`, date, exercise, targets: Array.from({ length: sets }, () => ({ weight: 40, reps: 8 })),
  plannedBy: 'user', ...extra,
}) as PlannedExercise
const outlook = (plans: PlannedExercise[], start = '2026-10-19') =>
  weekView({ plans, weights: [], exerciseMuscles: LINKS, aliases: [], muscleGroups: GROUPS }, start, TODAY).outlook
const said = (o: ReturnType<typeof outlook>) => o?.map(r => r.text).join('') ?? null

describe('the week\'s outlook', () => {
  it('names what the open lifts from today on would leave short', () => {
    const o = outlook([plan(TODAY, 'Squat'), plan('2026-10-24', 'Row')])
    expect(said(o)).toBe("If you do the week's plan: still short on calves.")
    expect(o?.filter(r => r.strong).map(r => r.text)).toEqual(["If you do the week's plan: ", 'calves'])
  })

  it('says when no muscle is left short', () => {
    expect(said(outlook([plan(TODAY, 'Squat'), plan('2026-10-22', 'Row'), plan('2026-10-25', 'Calf raise')])))
      .toBe("If you do the week's plan: no muscle is left short.")
  })

  it('counts no missed plan, no logged one and none of another week', () => {
    expect(outlook([plan('2026-10-20', 'Squat'), plan(TODAY, 'Row', 25, { loggedAs: 'w1' }), plan('2026-10-26', 'Calf raise')])).toBeNull()
    expect(said(outlook([plan('2026-10-26', 'Calf raise')], '2026-10-26'))).toContain('short on')
  })

  it('looks from today in this week, over all of the next, and not at a past one', () => {
    expect(weekAhead('2026-10-19', TODAY)).toEqual({ from: TODAY, to: '2026-10-25' })
    expect(weekAhead('2026-10-26', TODAY)).toEqual({ from: '2026-10-26', to: '2026-11-01' })
    expect(weekAhead('2026-10-12', TODAY)).toBeNull()
  })
})
