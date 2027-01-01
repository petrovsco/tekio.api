// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createApi } from '@tekio/api'

// RFC 0094 step 2c: the API serves the three reads to whoever holds a live
// access token, loading that person's rows with their own token. Supabase is a
// fake here; every row and id is invented.

const URL_ = 'http://supabase.test'
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (claims: object) => `${b64({ alg: 'HS256' })}.${b64(claims)}.sig`
const LIVE = jwt({ sub: 'login-1', exp: Date.now() / 1000 + 3600, app_metadata: { user_id: 'rows-owner' } })
const DATE = '2026-10-20'

/** A Supabase that accepts `accepted` and answers every table with no rows,
 *  but a profile, unless `profile` is false, and the menu's sections when
 *  `sections` holds them. Records each request's address and bearer token. */
function fakeSupabase(accepted: string | null, sections: string[] = [], muscles: string[] = [], plans: string[] = [], profile = true) {
  const calls: { url: string; auth: string | null; method: string }[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({ url, auth, method: init?.method ?? 'GET' })
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/auth/v1/user')) {
      return auth === `Bearer ${accepted}` ? json({ id: 'login-1' }) : json({ msg: 'bad jwt' }, 401)
    }
    if (url.includes('/user_profiles') && profile) {
      return json({ week_start_day: 'monday', hr_max_override: null, hr_max_source: null, birth_date: null, readiness_method: null })
    }
    if (url.includes('/user_section_config')) {
      return json(sections.map((key, i) => ({ section_key: key, show_in_menu: true, sort_order: i })))
    }
    if (url.includes('/muscle_groups')) {
      return json(muscles.map(name => ({ id: name, name, body_region: 'upper', parent_id: null })))
    }
    if (url.includes('/planned_exercises')) {
      return json(plans.map((exercise, i) => ({
        id: `p${i}`, plan_date: DATE, exercise, target_sets: [{ weight: 40, reps: 8 }], sort_order: i,
        planned_by: 'user', session_exercise_id: null, superset_group_id: null,
      })))
    }
    return json([])
  }
  return { api: createApi({ supabaseUrl: URL_, anonKey: 'anon', origin: 'staging', fetch: fakeFetch }), calls }
}

const get = (api: ReturnType<typeof createApi>, path: string, token?: string) =>
  api.request(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} })

describe('the API reads', () => {
  it('serves Home for a live token, loading with that token and its adopted id', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const res = await get(api, `/api/read/home?date=${DATE}`, LIVE)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.date).toBe(DATE)
    expect(Object.keys(body)).toEqual(
      ['date', 'muscles', 'gaps', 'qualities', 'coverage', 'readiness', 'donation', 'verdict'],
    )
    const rest = calls.filter(c => c.url.includes('/rest/v1/'))
    expect(rest.length).toBeGreaterThan(0)
    expect(rest.every(c => c.auth === `Bearer ${LIVE}`)).toBe(true)
    expect(rest.some(c => c.url.includes('user_id=eq.rows-owner'))).toBe(true)
  })

  it('answers a new account whose profile the first start has yet to write', async () => {
    // The app asks for Home's view beside the start that writes the row.
    const { api, calls } = fakeSupabase(LIVE, [], ['Chest'], [], false)
    const asked = [
      'read/home', 'view/home?lastNight=2026-10-19', 'view/adaptations', 'view/readiness', 'view/muscle?muscle=Chest',
      'view/quality?quality=vo2max', 'view/cardio', 'view/cardio/progress?lens=sport', 'view/mobility', 'view/profile', 'view/week?start=2026-10-19',
    ]
    for (const path of asked) {
      const res = await get(api, `/api/${path}${path.includes('?') ? '&' : '?'}date=${DATE}`, LIVE)
      expect([path, res.status]).toEqual([path, 200])
    }
    // Only the start writes it.
    expect(calls.every(c => c.method === 'GET' || !c.url.includes('/user_profiles'))).toBe(true)
  })

  it('serves Adaptations for one quality, and readiness', async () => {
    const { api } = fakeSupabase(LIVE)
    const adapt = await get(api, `/api/read/adaptations?date=${DATE}&quality=power`, LIVE)
    expect(adapt.status).toBe(200)
    expect((await adapt.json()).quality).toBe('power')
    const ready = await get(api, `/api/read/readiness?date=${DATE}`, LIVE)
    expect(ready.status).toBe(200)
    expect(await ready.json()).toHaveProperty('verdict')
  })

  it('serves every row the app opens with in one answer, with the caller\'s token', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const res = await get(api, '/api/start', LIVE)
    expect(res.status).toBe(200)
    expect(Object.keys(await res.json())).toEqual([
      'weights', 'bodyweight', 'cardio', 'mobility', 'muscleGroups', 'exerciseMuscles', 'exerciseAdaptations',
      'sports', 'sportTypes', 'donations', 'sleep', 'sauna', 'cold', 'adaptationTargets', 'exerciseAliases',
      'readinessInputs', 'plans', 'sessionPlans', 'profile', 'sections',
    ])
    const rest = calls.filter(c => c.url.includes('/rest/v1/'))
    expect(rest.every(c => c.auth === `Bearer ${LIVE}`)).toBe(true)
    // A profile with no sections yet gets the default sections, and nothing else.
    expect(calls.filter(c => c.method === 'POST').map(c => c.url.split('/rest/v1/')[1].split('?')[0]))
      .toEqual(['user_section_config'])
    expect((await get(fakeSupabase(null).api, '/api/start', LIVE)).status).toBe(401)
  })

  it('writes nothing on an opening that finds the profile and the sections', async () => {
    const { api, calls } = fakeSupabase(LIVE, ['Weights', 'Cardio', 'Mobility'])
    const res = await get(api, '/api/start', LIVE)
    expect(res.status).toBe(200)
    expect((await res.json()).sections).toHaveLength(3)
    expect(calls.filter(c => c.method === 'POST')).toEqual([])
  })

  it('writes no profile or sections for a token Auth refuses', async () => {
    const { api, calls } = fakeSupabase(null)
    expect((await get(api, '/api/start', LIVE)).status).toBe(401)
    expect(calls.filter(c => c.method !== 'GET')).toEqual([])
  })

  it('refuses a call with no token before touching the database', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    expect((await get(api, `/api/read/home?date=${DATE}`)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it('refuses a token Supabase Auth does not accept, and an expired one', async () => {
    const { api } = fakeSupabase(null)
    expect((await get(api, `/api/read/home?date=${DATE}`, LIVE)).status).toBe(401)
    const expired = jwt({ sub: 'login-1', exp: Date.now() / 1000 - 60 })
    expect((await get(fakeSupabase(expired).api, `/api/read/home?date=${DATE}`, expired)).status).toBe(401)
  })

  it('needs the caller to say which day it is, and a quality it knows', async () => {
    const { api } = fakeSupabase(LIVE)
    expect((await get(api, '/api/read/home', LIVE)).status).toBe(400)
    expect((await get(api, '/api/read/home?date=20-10-2026', LIVE)).status).toBe(400)
    expect((await get(api, `/api/read/adaptations?date=${DATE}&quality=vo2max`, LIVE)).status).toBe(400)
  })

  it('describes its routes as OpenAPI', async () => {
    const { api } = fakeSupabase(LIVE)
    const doc = await (await get(api, '/api/openapi.json')).json()
    expect(Object.keys(doc.paths)).toEqual([
      ...['codes', 'codes/{id}', 'passkey/start', 'passkey', 'session', 'session/renew', 'account', 'account/sessions/{id}', 'account/sessions',
        'account/confirm', 'account/confirm/{id}', 'account/email', 'account/email/{id}',
        ...['confirm/start', 'confirm', 'start'].map(p => `account/passkeys/${p}`), 'account/passkeys', 'account/passkeys/{id}', 'undo'].map(p => `/api/auth/v1/${p}`),
      '/api/read/home', '/api/view/home', '/api/view/adaptations', '/api/view/readiness', '/api/view/muscle', '/api/view/quality', '/api/view/cardio', '/api/view/cardio/progress', '/api/view/mobility', '/api/view/profile', '/api/view/week', '/api/view/weights', '/api/view/lifts', '/api/view/lift', '/api/view/muscle/lifts', '/api/view/one-rep-max', '/api/view/finish', '/api/read/adaptations', '/api/read/readiness', '/api/start', '/api/weights', '/api/weights/{id}',
      ...['cardio', 'sleep', 'bodyweight', 'donations', 'sauna', 'cold', 'sport', 'mobility'].flatMap(p => [`/api/${p}`, `/api/${p}/{id}`]),
      '/api/readiness/{date}/morning-hrv', '/api/readiness/{date}/check-in',
      '/api/plans/lifts', '/api/plans/lifts/{id}', '/api/plans/sessions', '/api/plans/sessions/{id}',
      '/api/plans/lifts/{id}/logged', '/api/plans/sessions/{id}/logged', '/api/plans/missed',
      '/api/profile', '/api/sections', '/api/sections/{key}', '/api/consent/health', '/api/sync/garmin', '/api/sync/runs/{id}', '/api/error-reports',
    ])
  })
})

describe('Home as it is printed (RFCs 0096, 0118)', () => {
  it('serves the view for a live token, on the caller\'s own last night', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const res = await get(api, `/api/view/home?date=${DATE}&lastNight=2026-10-19`, LIVE)
    expect(res.status).toBe(200)
    const view = await res.json()
    expect(view.date).toBe(DATE)
    expect(view.verdict.text).toBe('Nothing logged yet.')
    expect(view.folds.map((f: { kind: string }) => f.kind)).toEqual(['weight', 'blood'])
    expect(calls.some(c => c.url.includes('/bodyweight_logs'))).toBe(true)
    expect((await get(api, `/api/view/home?date=${DATE}`, LIVE)).status).toBe(400)
    expect((await get(fakeSupabase(null).api, `/api/view/home?date=${DATE}&lastNight=2026-10-19`, LIVE)).status).toBe(401)
  })
})

describe('Home on a planned day (RFCs 0098, 0118)', () => {
  it('lays the day\'s open plan over the map, asking only for that day\'s', async () => {
    const { api, calls } = fakeSupabase(LIVE, [], ['Quadriceps'], ['Back Squat'])
    const view = await (await get(api, `/api/view/home?date=${DATE}&lastNight=2026-10-19`, LIVE)).json()
    expect(view.plan.reached).toEqual(['Quadriceps'])
    expect(view.plan.line).toContain("Today's plan reaches quads.")
    const asked = calls.find(c => c.url.includes('/planned_exercises'))!.url
    expect(asked).toContain(`plan_date=gte.${DATE}&plan_date=lte.${DATE}`)
    expect(asked).toContain('session_exercise_id=is.null')
    const none = await (await get(fakeSupabase(LIVE).api, `/api/view/home?date=${DATE}&lastNight=2026-10-19`, LIVE)).json()
    expect(none.plan).toBeNull()
  })
})

describe('Adaptations as it is printed (RFC 0118)', () => {
  it('serves all four maps and the spectrum in one answer', async () => {
    const { api } = fakeSupabase(LIVE)
    const res = await get(api, `/api/view/adaptations?date=${DATE}`, LIVE)
    expect(res.status).toBe(200)
    const view = await res.json()
    expect(view.title).toBe('Nothing to read yet.')
    expect(Object.keys(view.maps)).toEqual(['power', 'strength', 'hypertrophy', 'muscular_endurance'])
    expect(view.spectrum.map((b: { key: string }) => b.key)).toEqual(['anaerobic_capacity', 'vo2max', 'endurance'])
    expect((await get(fakeSupabase(null).api, `/api/view/adaptations?date=${DATE}`, LIVE)).status).toBe(401)
  })
})

describe('The readiness sheet as it is printed (RFC 0118)', () => {
  it('serves the view from only the rows the sheet reads', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const res = await get(api, `/api/view/readiness?date=${DATE}`, LIVE)
    expect(res.status).toBe(200)
    const view = await res.json()
    expect(view.date).toBe(DATE)
    expect(view.log.map((r: { step: string }) => r.step)).toEqual(['sauna', 'cold', 'sleep'])
    const rest = calls.filter(c => c.url.includes('/rest/v1/'))
    expect(rest.some(c => c.url.includes('/sauna_sessions'))).toBe(true)
    expect(rest.some(c => c.url.includes('/training_sessions') || c.url.includes('/session_exercises'))).toBe(false)
    expect((await get(fakeSupabase(null).api, `/api/view/readiness?date=${DATE}`, LIVE)).status).toBe(401)
  })
})

describe('The muscle and quality sheets as they are printed (RFC 0118)', () => {
  it('serves one muscle by name, and says when there is no such muscle', async () => {
    const path = (m: string) => `/api/view/muscle?date=${DATE}&muscle=${encodeURIComponent(m)}`
    const { api } = fakeSupabase(LIVE, [], ['Upper Back / Traps'])
    const res = await get(api, path('Upper Back / Traps'), LIVE)
    expect(res.status).toBe(200)
    const view = await res.json()
    expect(view.muscle).toBe('Upper Back / Traps')
    expect(view.verdict.standing).toBe('untrained')
    expect((await get(api, path('Wings'), LIVE)).status).toBe(404)
    expect((await get(api, `/api/view/muscle?date=${DATE}`, LIVE)).status).toBe(400)
    expect((await get(fakeSupabase(null).api, path('Chest'), LIVE)).status).toBe(401)
  })

  it('serves a whole-body quality and refuses a muscle-linked one', async () => {
    const { api } = fakeSupabase(LIVE)
    const res = await get(api, `/api/view/quality?date=${DATE}&quality=vo2max`, LIVE)
    expect(res.status).toBe(200)
    expect((await res.json()).sub).toBe('Nothing on record has credited vo₂max yet.')
    expect((await get(api, `/api/view/quality?date=${DATE}&quality=strength`, LIVE)).status).toBe(400)
    expect((await get(fakeSupabase(null).api, `/api/view/quality?date=${DATE}&quality=vo2max`, LIVE)).status).toBe(401)
  })
})

describe('Cardio as it is printed (RFC 0118)', () => {
  it('serves the history and the chart from the cardio and sport logs alone', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const view = await (await get(api, `/api/view/cardio?date=${DATE}`, LIVE)).json()
    expect(view.sessions).toEqual([])
    expect(view.names.cardio).toContain('Running')
    const chart = await (await get(api, `/api/view/cardio/progress?date=${DATE}&lens=sport`, LIVE)).json()
    expect(chart.filter).toBe('All')
    expect(chart.frames.map((f: { frame: string }) => f.frame)).toEqual(['All time', 'Last 30 days', 'Last 90 days', 'This year'])
    expect(calls.some(c => /training_sessions|session_exercises|sleep/.test(c.url))).toBe(false)
    expect((await get(api, `/api/view/cardio/progress?date=${DATE}&lens=swim`, LIVE)).status).toBe(400)
    expect((await get(fakeSupabase(null).api, `/api/view/cardio?date=${DATE}`, LIVE)).status).toBe(401)
  })
})

describe('Mobility, Profile and the week as they are printed (RFC 0118)', () => {
  it('serves Mobility from the mobility log alone', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const view = await (await get(api, `/api/view/mobility?date=${DATE}`, LIVE)).json()
    expect(view).toMatchObject({ date: DATE, volume: { rows: [] }, stretches: [], sessions: [] })
    expect(calls.some(c => /training_sessions|cardio_sessions|sleep/.test(c.url))).toBe(false)
    expect((await get(fakeSupabase(null).api, `/api/view/mobility?date=${DATE}`, LIVE)).status).toBe(401)
  })

  it('serves Profile without the lifts', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const view = await (await get(api, `/api/view/profile?date=${DATE}`, LIVE)).json()
    expect(view.hrMax.status).not.toBe('')
    expect(view.readiness.methods.map((m: { method: string }) => m.method)).toEqual(['overnight_hrv', 'morning_hrv', 'check_in'])
    expect(calls.some(c => /training_sessions|session_exercises/.test(c.url))).toBe(false)
    expect((await get(fakeSupabase(null).api, `/api/view/profile?date=${DATE}`, LIVE)).status).toBe(401)
  })

  it('says what the week leaves short, and reads nothing but the plans with none', async () => {
    const planned = fakeSupabase(LIVE, [], ['Quadriceps', 'Lats'], ['Back Squat'])
    const view = await (await get(planned.api, `/api/view/week?date=${DATE}&start=2026-10-19`, LIVE)).json()
    expect(view).toMatchObject({ start: '2026-10-19', end: '2026-10-25' })
    expect(view.outlook[0]).toEqual({ text: "If you do the week's plan: ", strong: true })
    expect(planned.calls.find(c => c.url.includes('/planned_exercises'))!.url)
      .toContain(`plan_date=gte.${DATE}&plan_date=lte.2026-10-25`)

    const none = fakeSupabase(LIVE)
    expect((await (await get(none.api, `/api/view/week?date=${DATE}&start=2026-10-19`, LIVE)).json()).outlook).toBeNull()
    expect(none.calls.some(c => c.url.includes('/training_sessions'))).toBe(false)

    const past = fakeSupabase(LIVE, [], ['Quadriceps'], ['Back Squat'])
    expect((await (await get(past.api, `/api/view/week?date=${DATE}&start=2026-10-05`, LIVE)).json()).outlook).toBeNull()
    expect(past.calls.some(c => c.url.includes('/planned_exercises'))).toBe(false)
  })
})

describe('Weights as it is printed (RFC 0118)', () => {
  const post = (api: ReturnType<typeof createApi>, path: string, body: object, token = LIVE) =>
    api.request(path, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
  const lift = { date: DATE, exercise: 'Bench Press', sets: [{ weight: 60, reps: 8 }] }

  it('serves the log and the lifts there are', async () => {
    const { api, calls } = fakeSupabase(LIVE, [], [], ['Sled Push'])
    expect(await (await get(api, `/api/view/weights?date=${DATE}`, LIVE)).json())
      .toMatchObject({ date: DATE, log: [], exercises: [], oneRepMax: { upToReps: 5 } })
    expect(calls.filter(c => c.url.includes('/rest/v1/')).map(c => c.url.split('/rest/v1/')[1].split('?')[0])).toEqual(['training_sessions'])
    const { lifts, movements } = await (await get(api, `/api/view/lifts?date=${DATE}`, LIVE)).json()
    expect(lifts.find((l: { name: string }) => l.name === 'Back Squat').spellings).toContain('Squat')
    expect(movements[0].label).toBe('Legs')
    for (const path of ['weights', 'lifts', 'lift', 'muscle/lifts']) {
      const url = `/api/view/${path}?date=${DATE}&exercise=Row&muscle=Chest`
      expect((await get(fakeSupabase(null).api, url, LIVE)).status, path).toBe(401)
    }
  })

  it('reads one lift’s own entries, a name being no pattern', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const res = await get(api, `/api/view/lift?date=${DATE}&exercise=${encodeURIComponent('50% Row_1')}&entry=se1`, LIVE)
    expect(await res.json()).toMatchObject({ exercise: '50% Row_1', fills: [], bests: [], progress: { points: [] } })
    const asked = decodeURIComponent(calls.find(c => c.url.includes('/session_exercises'))!.url)
    expect(asked).toContain('training_sessions.user_id=eq.rows-owner')
    expect(asked.replace(/\+/g, ' ')).toContain('exercises.name=ilike.50\\% Row\\_1')
    expect((await get(api, `/api/view/lift?date=${DATE}`, LIVE)).status).toBe(400)
  })

  it('lists what can be logged for a muscle', async () => {
    const view = await (await get(fakeSupabase(LIVE).api, `/api/view/muscle/lifts?date=${DATE}&muscle=Chest`, LIVE)).json()
    expect(view.lifts.find((l: { name: string }) => l.name === 'Bench Press')).toEqual({ name: 'Bench Press', line: 'not logged yet', today: false, timed: false, sets: [] })
  })

  it('answers about sets still on the form, writing nothing', async () => {
    const { api, calls } = fakeSupabase(LIVE)
    const max = await post(api, '/api/view/one-rep-max', { sets: [{ weight: 100, reps: 3 }] })
    expect((await max.json()).oneRepMax).toMatchObject({ label: 'Est. 1RM', value: '≈105 kg' })
    expect(calls.some(c => c.url.includes('/rest/v1/'))).toBe(false)
    expect(await (await post(api, '/api/view/one-rep-max', { sets: [] })).json()).toEqual({ oneRepMax: null })

    const finish = await post(api, '/api/view/finish', { date: DATE, lifts: [lift] })
    expect(finish.status).toBe(200)
    expect(await finish.json()).toEqual({ date: DATE, change: null })
    expect(calls.every(c => c.method === 'GET')).toBe(true)
    expect((await post(api, '/api/view/finish', { date: DATE, lifts: [] })).status).toBe(400)

    const refused = fakeSupabase(null).api
    expect((await post(refused, '/api/view/one-rep-max', { sets: [] })).status).toBe(401)
    expect((await post(refused, '/api/view/finish', { date: DATE, lifts: [lift] })).status).toBe(401)
  })
})
