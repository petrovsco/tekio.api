import { describe, it, expect } from 'vitest'
import { mobilityView, weeklyMuscleVolume, type MobilityEntry } from '@tekio/core'

// RFC 0118 step 4: the Mobility screen, written once for every client. Every
// session below is invented. 2026-06-22 is a Monday.

type Stretch = [name: string, duration: number, muscleGroups?: string[], notes?: string]
const entry = (id: string, date: string, ...stretches: Stretch[]): MobilityEntry => ({
  id, date,
  exercises: stretches.map(([name, duration, muscleGroups = [], notes = '']) => ({ name, duration, muscleGroups, notes })),
  duration: stretches.reduce((s, [, d]) => s + d, 0),
})

const mobility = [
  entry('m1', '2026-06-22', ['Couch Stretch', 3, ['Hip Flexors', 'Quadriceps']], ['Pancake', 2, ['Adductors', 'Hamstrings']]),
  entry('m2', '2026-06-24', ['Couch Stretch', 4, ['Hip Flexors', 'Quadriceps'], 'tight']),
  entry('m3', '2026-06-15', ['Calf Stretch', 9, ['Calves']]),
  entry('m4', '2026-06-23', ['Foam Roll', 5]),
]
const view = (rows = mobility, weekStartDay: 'monday' | 'sunday' = 'monday', on = '2026-06-24') =>
  mobilityView({ mobility: rows, weekStartDay }, on)

describe('weeklyMuscleVolume', () => {
  it('sums minutes per muscle within the days, crediting every muscle a stretch names', () => {
    expect(Object.fromEntries(weeklyMuscleVolume(mobility, '2026-06-22', '2026-06-28')))
      .toEqual({ 'Hip Flexors': 7, Quadriceps: 7, Adductors: 2, Hamstrings: 2 })
  })

  it('is empty when nothing falls in the days', () => {
    expect(weeklyMuscleVolume(mobility, '2026-07-06', '2026-07-12').size).toBe(0)
  })
})

describe('the week against its target', () => {
  it('lists every muscle ever worked, furthest from the target first', () => {
    expect(view().volume).toEqual({
      title: "This week's stretch volume",
      target: 'Target: 5 min per muscle group / week',
      rows: [
        { muscle: 'Calves', value: '0 / 5 min', pct: 0, met: false },
        { muscle: 'Adductors', value: '2 / 5 min', pct: 40, met: false },
        { muscle: 'Hamstrings', value: '2 / 5 min', pct: 40, met: false },
        { muscle: 'Hip Flexors', value: '7 / 5 min', pct: 100, met: true },
        { muscle: 'Quadriceps', value: '7 / 5 min', pct: 100, met: true },
      ],
    })
  })

  it('starts the week on the person\'s own day', () => {
    // Sunday 21 June opens a Sunday week that Monday's leaves out.
    const rows = [entry('s', '2026-06-21', ['Pigeon', 6, ['Glutes']])]
    expect(view(rows, 'sunday').volume.rows[0].met).toBe(true)
    expect(view(rows, 'monday').volume.rows[0].value).toBe('0 / 5 min')
  })
})

describe('the stretches', () => {
  it('names each once with its minutes over time, oldest first', () => {
    const { stretches } = view([...mobility].reverse())
    expect(stretches.map(s => s.name)).toEqual(['Calf Stretch', 'Couch Stretch', 'Foam Roll', 'Pancake'])
    expect(stretches[1]).toEqual({
      name: 'Couch Stretch', muscles: ['Hip Flexors', 'Quadriceps'],
      points: [{ key: 'm1', label: '22 Jun', minutes: 3 }, { key: 'm2', label: '24 Jun', minutes: 4 }],
    })
    expect(stretches[2].muscles).toEqual([])
  })

  it('keeps the muscles a stretch was last said to work, whatever its capitals', () => {
    const { stretches } = view([
      entry('new', '2026-06-20', ['pigeon', 2, ['Glutes', 'Lower Back']]),
      entry('old', '2026-06-01', ['Pigeon', 2, ['Glutes']]),
    ])
    expect(stretches.map(s => s.muscles)).toEqual([['Glutes', 'Lower Back'], ['Glutes', 'Lower Back']])
  })

  it('plots a session once when it repeats a stretch', () => {
    const { stretches } = view([entry('m', '2026-06-20', ['Pigeon', 2], ['Pigeon', 5])])
    expect(stretches[0].points.map(p => p.minutes)).toEqual([2])
  })
})

describe('the history', () => {
  it('prints each session newest first, with what was written beside a stretch', () => {
    const { sessions } = view()
    expect(sessions.map(s => [s.id, s.day, s.total])).toEqual([
      ['m2', 'Today', '4 min total'], ['m4', 'Yesterday', '5 min total'], ['m1', '22 Jun', '5 min total'], ['m3', '15 Jun', '9 min total'],
    ])
    expect(sessions[0].stretches).toEqual([{ name: 'Couch Stretch', value: '4 min', notes: 'tight', muscles: 'Hip Flexors, Quadriceps' }])
    expect(sessions[1].stretches[0]).toMatchObject({ notes: null, muscles: null })
  })

  it('answers with nothing logged', () => {
    expect(view([])).toMatchObject({ volume: { rows: [] }, stretches: [], sessions: [] })
  })
})
