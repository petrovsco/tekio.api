// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createApi } from '@tekio/api'
import { HEALTH_CONSENT } from '@tekio/core'
import { hasDatabase, startTables } from './signin/database'

// RFC 0120: health data is written only with the person's yes to the words of
// now, and taking it back erases every reading and leaves the training. The
// first part runs against a fake Supabase, the second on a real PostgreSQL with
// every migration. Every row, id and reading is invented.

const URL_ = 'http://supabase.test'
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const LIVE = `${b64({ alg: 'HS256' })}.${b64({ sub: 'login-1', exp: Date.now() / 1000 + 3600 })}.sig`
const DATE = '2026-10-21'
const AT = '2026-10-01T08:00:00+00:00'

/** The version the person said yes to, or null; every write is recorded. */
function fakeSupabase(agreed: string | null) {
  const writes: Array<{ method: string; path: string; body: unknown }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const json = (body: unknown, status = 200) =>
      new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/auth/v1/user')) return json({ id: 'login-1' }, new Headers(init?.headers).get('authorization') === `Bearer ${LIVE}` ? 200 : 401)
    const path = url.split('/rest/v1/')[1].split('?')[0]
    if (method === 'GET' && path === 'health_consents') {
      expect(url).toContain('user_id=eq.login-1')
      expect(url).toContain('ended_at=is.null')
      return json(url.includes(`version=eq.${agreed}`) ? { given_at: AT } : null)
    }
    if (method === 'GET') return json([{ id: 'own-1' }])
    writes.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (path === 'rpc/give_health_consent') return json(AT)
    return json(path.startsWith('rpc/') ? null : { id: 'new' }, path.startsWith('rpc/') ? 204 : 201)
  }
  return { api: createApi({ supabaseUrl: URL_, anonKey: 'anon', origin: 'staging', fetch: fakeFetch }), writes }
}

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown, token = LIVE) =>
  api.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

const HEALTH: Array<[string, string, unknown]> = [
  ['POST', '/api/sleep', { date: DATE, hours: 7 }],
  ['PUT', '/api/sleep/own-1', { date: DATE, hours: 7 }],
  ['POST', '/api/sauna', { date: DATE, duration: 15 }],
  ['POST', '/api/cold', { date: DATE, duration: 3 }],
  ['POST', '/api/bodyweight', { date: DATE, weight: 80.5 }],
  ['POST', '/api/donations', { date: DATE, type: 'Full Blood' }],
  ['PUT', `/api/readiness/${DATE}/morning-hrv`, { ms: 55 }],
  ['PUT', `/api/readiness/${DATE}/check-in`, { energy: 4, soreness: 3, sleepQuality: 4, stress: 3, mood: 5 }],
  ['POST', '/api/cardio', { date: DATE, type: 'Running', duration: 30, avgHr: 150 }],
  ['PUT', '/api/cardio/own-1', { date: DATE, type: 'Running', duration: 30, avgHr: 150 }],
  ['POST', '/api/sport', { date: DATE, sport: 'Squash', duration: 60, avgHr: 150 }],
  ['PATCH', '/api/profile', { hrMax: { value: 188, source: 'typed' } }],
  ['POST', '/api/sync/garmin', undefined],
]

describe('health data and the yes it waits for', () => {
  it.each(HEALTH)('%s %s writes nothing before it, and says so', async (method, path, body) => {
    for (const agreed of [null, 'older-words']) {
      const { api, writes } = fakeSupabase(agreed)
      const res = await send(api, method, path, body)
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ code: 'CONSENT_NEEDED', error: expect.stringMatching(/agree|your yes/) })
      expect(writes).toEqual([])
    }
  })

  it.each(HEALTH)('%s %s is written after it', async (method, path, body) => {
    const { api, writes } = fakeSupabase(HEALTH_CONSENT.version)
    expect((await send(api, method, path, body)).status).not.toBe(403)
    expect(writes.length).toBeGreaterThan(0)
  })

  it('is never asked for by training, nor by taking an entry out', async () => {
    for (const [method, path, body] of [
      ['POST', '/api/cardio', { date: DATE, type: 'Running', duration: 30 }],
      ['PUT', '/api/cardio/own-1', { date: DATE, type: 'Running', duration: 30 }],
      ['POST', '/api/mobility', { date: DATE, exercises: [{ name: 'Hip flexor stretch', duration: 5 }] }],
      ['PATCH', '/api/profile', { weekStartDay: 'sunday', hrMax: { value: null, source: 'typed' } }],
      ['DELETE', '/api/sleep/own-1', undefined],
    ] as const) {
      const { api, writes } = fakeSupabase(null)
      expect((await send(api, method, path, body)).status, path).not.toBe(403)
      expect(writes.length, path).toBeGreaterThan(0)
    }
  })

  it('sends a call with a bad token to sign in, not to the question', async () => {
    const { api } = fakeSupabase(null)
    expect((await send(api, 'POST', '/api/sleep', { date: DATE, hours: 7 }, `${LIVE}x`)).status).toBe(401)
  })

  it('gives the words with the yes that stands, and records the words read', async () => {
    const before = fakeSupabase(null)
    expect(await (await send(before.api, 'GET', '/api/consent/health')).json()).toEqual({ ...HEALTH_CONSENT, given: null })
    const given = await send(before.api, 'PUT', '/api/consent/health', { version: HEALTH_CONSENT.version })
    expect(await given.json()).toEqual({ ...HEALTH_CONSENT, given: { at: AT } })
    expect(before.writes).toEqual([
      { method: 'POST', path: 'rpc/give_health_consent', body: { p_version: HEALTH_CONSENT.version, p_origin: 'staging' } },
    ])
    const after = fakeSupabase(HEALTH_CONSENT.version)
    expect((await (await send(after.api, 'GET', '/api/consent/health')).json()).given).toEqual({ at: AT })
  })

  it('takes no yes to words that have changed since', async () => {
    const { api, writes } = fakeSupabase(null)
    const res = await send(api, 'PUT', '/api/consent/health', { version: 'older-words' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/changed/)
    expect(writes).toEqual([])
  })

  it('takes a yes back in one call to the database', async () => {
    const { api, writes } = fakeSupabase(HEALTH_CONSENT.version)
    expect((await send(api, 'DELETE', '/api/consent/health')).status).toBe(204)
    expect(writes.map(w => w.path)).toEqual(['rpc/withdraw_health_consent'])
  })
})

describe.skipIf(!hasDatabase)('the record of it in the database', () => {
  const ME = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'
  const ERASED = ['sleep_logs', 'readiness_inputs', 'bodyweight_logs', 'sauna_sessions', 'cold_sessions', 'blood_donations']
  let db: Awaited<ReturnType<typeof startTables>>

  beforeAll(async () => {
    db = await startTables()
    for (const id of [ME, OTHER]) {
      await db.sql`insert into user_profiles (id, units, progression_model, timezone, week_start_day, hr_max_override, hr_max_source, birth_date)
        values (${id}, 'metric', 'volume', 'UTC', 'monday', 188, 'typed', '1990-01-01')`
      await db.sql`insert into sleep_logs (user_id, log_date, duration_hours) values (${id}, ${DATE}, 7)`
      await db.sql`insert into readiness_inputs (user_id, log_date, morning_hrv) values (${id}, ${DATE}, 55)`
      await db.sql`insert into bodyweight_logs (user_id, log_date, weight) values (${id}, ${DATE}, 80)`
      await db.sql`insert into sauna_sessions (user_id, session_date, duration_minutes) values (${id}, ${DATE}, 15)`
      await db.sql`insert into cold_sessions (user_id, session_date, duration_minutes) values (${id}, ${DATE}, 3)`
      await db.sql`insert into blood_donations (user_id, donation_date, donation_type) values (${id}, ${DATE}, 'full_blood')`
      await db.sql`insert into cardio_sessions (user_id, session_date, activity_type, duration_minutes, distance_km, avg_heart_rate, max_heart_rate,
          zone_distribution, aerobic_te, anaerobic_te, training_effect_label, training_load)
        values (${id}, ${DATE}, 'running', 30, 5, 150, 170, '[1,2,3,4,5]', 3, 1, 'TEMPO', 90)`
      const [sport] = await db.sql`insert into sport_types (name, user_id) values (${`Squash ${id}`}, ${id}) returning id`
      await db.sql`insert into sport_sessions (user_id, sport_type_id, session_date, quality, duration_minutes, avg_heart_rate, max_heart_rate,
          zone_distribution, aerobic_te, anaerobic_te, training_effect_label, training_load)
        values (${id}, ${sport.id}, ${DATE}, 4, 60, 150, 170, '[1,2,3,4,5]', 3, 1, 'TEMPO', 90)`
      await db.sql`insert into mobility_sessions (user_id, session_date, total_duration) values (${id}, ${DATE}, 10)`
      await db.sql`insert into training_sessions (user_id, session_date) values (${id}, ${DATE})`
    }
  }, 60_000)
  afterAll(() => db?.stop())

  const give = (id: string, version: string) => db.as(id, async tx => (await tx`select public.give_health_consent(${version}, 'staging') as at`)[0].at as Date)
  const count = async (table: string, id: string) => Number((await db.sql`select count(*) from ${db.sql(table)} where user_id = ${id}`)[0].count)

  it('holds one yes at a time, and keeps the older ones as they were', async () => {
    const first = await give(ME, 'words-1')
    expect(await give(ME, 'words-1')).toEqual(first)
    await give(ME, 'words-2')
    await give(OTHER, 'words-1')
    expect(await db.sql`select version, ended_at is null as stands, origin from health_consents where user_id = ${ME} order by id`)
      .toMatchObject([{ version: 'words-1', stands: false, origin: 'staging' }, { version: 'words-2', stands: true }])
  })

  it('shows a person their own record, and lets nobody write one by hand', async () => {
    expect((await db.as(OTHER, tx => tx`select user_id from health_consents`)).map(r => r.user_id)).toEqual([OTHER])
    await expect(db.as(ME, tx => tx`insert into health_consents (user_id, version) values (${ME}, 'words-3')`)).rejects.toThrow(/permission denied/)
    await expect(db.as(ME, tx => tx`update health_consents set given_at = '2020-01-01'`)).rejects.toThrow(/permission denied/)
    await expect(db.as(null, tx => tx`select * from health_consents`)).rejects.toThrow(/permission denied/)
    await expect(db.as(null, tx => tx`select public.give_health_consent('words-1')`)).rejects.toThrow(/permission denied/)
    await expect(db.as(null, tx => tx`select public.withdraw_health_consent()`)).rejects.toThrow(/permission denied/)
  })

  it('erases the person\'s health data and nobody else\'s, and leaves the training', async () => {
    await db.as(ME, tx => tx`select public.withdraw_health_consent()`)
    for (const table of ERASED) expect([table, await count(table, ME), await count(table, OTHER)]).toEqual([table, 0, 1])
    for (const table of ['cardio_sessions', 'sport_sessions']) {
      const read = (id: string) => db.sql`select duration_minutes, avg_heart_rate, max_heart_rate, zone_distribution, aerobic_te, anaerobic_te,
        training_effect_label, training_load from ${db.sql(table)} where user_id = ${id}`
      const [mine] = await read(ME)
      const { duration_minutes, ...heart } = mine
      expect(Number(duration_minutes)).toBeGreaterThan(0)
      expect(Object.values(heart).every(v => v === null), table).toBe(true)
      expect((await read(OTHER))[0].avg_heart_rate).toBe(150)
    }
    for (const table of ['mobility_sessions', 'training_sessions']) expect(await count(table, ME)).toBe(1)
    expect(await db.sql`select hr_max_override, hr_max_source, birth_date is not null as born from user_profiles order by id`)
      .toMatchObject([{ hr_max_override: null, hr_max_source: null, born: true }, { hr_max_override: 188 }])
    expect(await db.sql`select count(*)::int as n from health_consents where user_id = ${ME} and ended_at is null`).toMatchObject([{ n: 0 }])
    expect(await db.sql`select count(*)::int as n from health_consents where user_id = ${OTHER} and ended_at is null`).toMatchObject([{ n: 1 }])
  })
})
