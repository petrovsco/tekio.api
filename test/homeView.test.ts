import { describe, it, expect } from 'vitest'
import { homeRead, homeView, mapCallouts, zoneFills, BODY_MAP, MAPPED_MUSCLES, muscleShort, type PlannedExercise, type ReadRows } from '@tekio/core'
import { planPreview, type PlanPreview } from '@tekio/core/catalogue'

// RFC 0096: what Home prints, written once for every client. Every figure
// below is invented for the test; none is anyone's reading.

const DATE = '2026-10-20'

const rows: ReadRows = {
  weights: [
    { id: 'w1', date: '2026-10-18', exercise: 'Bench press', sets: [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }, { weight: 60, reps: 8 }] },
  ],
  cardio: [],
  sports: [],
  sleep: [],
  donations: [],
  readinessInputs: [],
  muscleGroups: [
    { id: 'chest', name: 'Chest', bodyRegion: 'upper' },
    { id: 'quads', name: 'Quadriceps', bodyRegion: 'lower' },
    { id: 'hams', name: 'Hamstrings', bodyRegion: 'lower' },
  ],
  exerciseMuscles: [
    { exercise: 'Bench press', group: 'Chest', region: 'upper', level: 1, contribution: 'stimulus' },
  ],
  exerciseAdaptations: {},
  adaptationTargets: {},
  hrMax: 190,
  readinessMethod: null,
}

const view = (
  r: ReadRows, bodyweight = null as { id: string; date: string; weight: number } | null, plan: PlanPreview | null = null,
) => homeView(homeRead(r, DATE), r, '2026-10-19', bodyweight, plan)

describe('Home prints one view on every client', () => {
  it('with nothing logged it says so, and points at nothing', () => {
    const v = view({ ...rows, weights: [] })
    expect(v.zeroData).toBe(true)
    expect(v.verdict.text).toBe('Nothing logged yet.')
    expect(v.map.callouts).toEqual([])
    expect(v.qualities.line).toBe('All seven qualities — no data yet.')
    expect(v.wholeBody.every(t => t.step === null && t.edge === 'blank')).toBe(true)
  })

  it('a push day names its two largest gaps, in the verdict and on the map', () => {
    const v = view(rows)
    expect(v.verdict.text).toBe('Push. Hams and quads are the gap.')
    expect(v.verdict.sub).toContain('Hams: never trained.')
    expect(v.map.callouts.map(c => c.label)).toEqual(['1 · HAMS', '2 · QUADS', '3 · CHEST'])
    expect(v.map.callouts[0].sub).toBe('never trained')
    expect(v.readiness.gated).toBe(false)
    expect(v.readinessLabel).toBe('no readiness data')
  })

  it('the fold tiles read the latest weigh-in and the donation record', () => {
    const v = view({ ...rows, donations: [{ id: 'd1', date: '2026-10-19', type: 'Full Blood', notes: '' }] },
      { id: 'b1', date: '2026-10-19', weight: 70.25 })
    expect(v.folds[0]).toMatchObject({ kind: 'weight', value: '70.3 kg', note: 'yesterday' })
    expect(v.folds[1]).toMatchObject({ kind: 'blood', note: '48 h hold', accent: true })
    expect(v.folds[1].logNote).toBe('A full donation holds training for 48 h and suppresses aerobic work for ~21 d — it lands on the readiness gate, not on the map.')
    expect(v.folds[0].logNote).toBeNull()
    expect(v.verdict.text).toBe('Hold. Walk or mobility only.')
    expect(v.readiness.gated).toBe(true)
    expect(v.banner).toContain('48 h acute window')
  })

  it('a callout prints the unit it is given', () => {
    const gaps = homeRead(rows, DATE).gaps
    expect(mapCallouts(gaps, 'sessions')[0].sub).toBe('never trained')
  })
})

describe('the body map is one geometry for every client', () => {
  it('every muscle a callout can point at has a name and a zone to point into', () => {
    const zoned = new Set([...BODY_MAP.front, ...BODY_MAP.back].map(z => z.muscle))
    for (const m of MAPPED_MUSCLES) {
      expect(zoned.has(m), m).toBe(true)
      expect(muscleShort(m), m).toMatch(/^[A-Z ]+$/)
    }
  })
})

describe('each zone of the map arrives already filled', () => {
  it('a zone with no sets of its own follows a trained parent, and no data leaves every zone blank', () => {
    const child = [...BODY_MAP.front, ...BODY_MAP.back].find(z => z.parent && z.parent !== z.muscle)!
    const parent = { name: child.parent, sets: 12, fillFraction: 0.5, recovering: true }
    const fills = zoneFills([parent] as never, false)
    expect(fills.find(f => f.muscle === child.muscle)).toEqual({ muscle: child.muscle, step: 2, recovering: true, pick: child.parent })
    expect(new Set(fills.map(f => f.muscle)).size).toBe(fills.length)
    expect(zoneFills([parent] as never, true).every(f => f.step === null && !f.recovering)).toBe(true)
  })
})

describe('the day\'s plan, a layer over Home (RFC 0098)', () => {
  const plan = (exercise: string, targets: PlannedExercise['targets'], extra: Partial<PlannedExercise> = {}): PlannedExercise =>
    ({ id: exercise, date: DATE, exercise, targets, plannedBy: 'user', ...extra })
  const run = (plans: PlannedExercise[]) => planPreview({ ...rows, plans, aliases: [], date: DATE })
  const many = Array.from({ length: 40 }, () => ({ weight: 100, reps: 5 }))

  it('is absent with no open plan that day', () => {
    expect(run([])).toBeNull()
    expect(run([plan('Bench press', [], { date: '2026-10-19' })])).toBeNull()
    expect(run([plan('Bench press', [], { loggedAs: 'se-9' })])).toBeNull()
    expect(view(rows).plan).toBeNull()
  })

  it('names the gaps the plan reaches and those left after it', () => {
    const p = run([plan('Bench press', many)])!
    expect([...p.reached]).toEqual(['Chest'])
    expect(view(rows, null, p).plan).toEqual({
      reached: ['Chest'], line: "Today's plan reaches chest. After it: hams and quads still missing.",
    })
  })

  it('reaches a catalogue lift never logged, through the links a first log would write', () => {
    expect(run([plan('Back Squat', [])])!.reached.has('Quadriceps')).toBe(true)
  })

  it('a plan without targets reaches its muscles but adds no sets', () => {
    const p = run([plan('Bench press', [])])!
    expect(p.reached.has('Chest')).toBe(true)
    expect(p.gapsAfter.map(g => g.name)).toContain('Chest')
  })

  it('says so when it reaches no gap, and leaves the read to logged work', () => {
    const p = { reached: new Set(['Calves']), gapsAfter: [] }
    const v = view(rows, null, p)
    expect(v.plan!.line).toBe("Today's plan reaches no gap. After it, no muscle gap is left.")
    expect({ ...v, plan: null }).toEqual(view(rows))
  })
})
