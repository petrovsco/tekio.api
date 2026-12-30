// @vitest-environment node
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApi } from '@tekio/api'
import { databaseTokens, readSettings } from '@tekio/signin'
import { hasDatabase, startDatabase } from './database'

// RFC 0119 step 1: what somebody would try against the sign-in, through its
// real routes and a real PostgreSQL. Each must fail to get through. Every
// address, key and place here is invented.

const SITE = 'https://app.test'
const jwk = { ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), kid: 'test' }
const raw = { hmacKeys: `1:${randomBytes(32).toString('base64')}`, databaseKey: JSON.stringify(jwk), origins: SITE }

type Db = Awaited<ReturnType<typeof startDatabase>>
interface Mail { to: string; subject: string; text: string }

describe.skipIf(!hasDatabase)('attacks on the sign-in', () => {
  let db: Db
  let mails: Mail[] = []
  let mailWorks = true
  let databaseWorks = true
  let restCalls: string[] = []
  let authCalls = 0

  const api = createApi({
    supabaseUrl: 'http://supabase.test', anonKey: 'anon', origin: null,
    fetch: async (input, init) => {
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      if (String(input).includes('/auth/v1/user')) { authCalls++; return new Response('{}', { status: 401 }) }
      restCalls.push(auth)
      return new Response('[]', { headers: { 'Content-Type': 'application/json' } })
    },
    signIn: {
      settings: readSettings(raw),
      send: async m => { if (!mailWorks) throw new Error('down'); mails.push(m) },
      addressHeader: 'x-test-address',
      database: use => { if (!databaseWorks) return Promise.reject(new Error('down')); return use(db.sql) },
    },
  })

  /** A browser with its cookies, or an installed app with its keys. */
  class Device {
    cookies = new Map<string, string>()
    key?: string
    deviceKey?: string
    address: string
    kind: 'web' | 'app'
    extra: Record<string, string> = {}
    constructor(kind: 'web' | 'app' = 'web', address = `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250)).join('.')}`) {
      this.kind = kind
      this.address = address
    }
    async ask(method: string, path: string, body?: object) {
      const headers: Record<string, string> = { 'x-test-address': this.address }
      if (body) headers['content-type'] = 'application/json'
      if (this.kind === 'web') {
        if (method !== 'GET') headers.origin = SITE
        headers['sec-fetch-site'] = 'same-origin'
        headers['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36'
        if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
      } else {
        if (this.key) headers.authorization = `Bearer ${this.key}`
        if (this.deviceKey) headers['x-device-key'] = this.deviceKey
      }
      Object.assign(headers, this.extra)
      const res = await api.request(`${SITE}/api${path}`, { method, headers, body: body && JSON.stringify(body) })
      for (const line of res.headers.getSetCookie()) {
        const [, name, value] = line.match(/^([^=]+)=([^;]*)/)!
        if (/Max-Age=0/.test(line)) this.cookies.delete(name)
        else this.cookies.set(name, value)
      }
      const text = await res.text()
      const json = (text && JSON.parse(text)) || {}
      if (json.deviceKey) this.deviceKey = json.deviceKey
      return { status: res.status, json, headers: res.headers, text }
    }
    code = (email: string) => this.ask('POST', '/auth/v1/codes', { email })
    answer = (id: string, code: string) => this.ask('POST', `/auth/v1/codes/${id}`, { code })
    session = () => this.ask('GET', '/auth/v1/session')
    /** A second holder of the same keys. */
    copy() {
      const d = new Device(this.kind, this.address)
      d.cookies = new Map(this.cookies)
      d.key = this.key
      d.deviceKey = this.deviceKey
      return d
    }
    async signIn(email: string) {
      const { json } = await this.code(email)
      const r = await this.answer(json.id, lastCode())
      expect(r.status).toBe(200)
      if (r.json.sessionKey) this.key = r.json.sessionKey
      return r
    }
    get sessionKey() { return this.kind === 'web' ? this.cookies.get('__Host-session')! : this.key! }
  }

  const lastCode = () => mails.at(-1)!.text.slice(0, 9)
  const wrong = (code: string) => String((Number(code.replace(' ', '')) + 1) % 100_000_000).padStart(8, '0')
  let n = 0
  const someone = () => `person${++n}@example.test`

  /** Makes every session's key old enough to renew. */
  const nextDay = () => db.root`update signin.session_key set made_at = made_at - interval '21 hours'`
  const aMinuteLater = () => db.root`update signin.session_key set replaced_at = replaced_at - interval '2 minutes' where state = 'old'`

  beforeAll(async () => { db = await startDatabase() }, 180_000)
  afterAll(async () => { await db?.stop() })
  beforeEach(() => { mails = []; mailWorks = true; databaseWorks = true; restCalls = []; authCalls = 0 })

  describe('the code', () => {
    it('signs in, opens one account per address, and finds it again', async () => {
      const email = someone()
      const a = new Device()
      const first = await a.signIn(email)
      expect(first.json).toEqual({})
      const cookie = first.headers.getSetCookie().find(l => l.startsWith('__Host-session='))!
      for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) expect(cookie).toContain(part)
      const b = new Device('app')
      await b.signIn(email.toUpperCase())
      expect(b.key).toMatch(/^tka1_/)
      expect((await b.session()).json.userId).toBe((await a.session()).json.userId)
    })

    it('ends after five tries, the right one included', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      for (const left of [4, 3, 2, 1, 0]) {
        expect((await d.answer(json.id, wrong(lastCode()))).json).toMatchObject({ code: 'WRONG_CODE', triesLeft: left })
      }
      expect((await d.answer(json.id, lastCode())).json.code).toBe('CODE_ENDED')
    })

    it('gives many answers at once no more than five tries', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      const all = await Promise.all(Array.from({ length: 40 }, () => d.copy().answer(json.id, wrong(lastCode()))))
      expect(all.filter(r => r.json.code === 'WRONG_CODE')).toHaveLength(5)
      expect(all.filter(r => r.json.code === 'CODE_ENDED')).toHaveLength(35)
    })

    it('works once, also when the right answer comes many times at once', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      const all = await Promise.all(Array.from({ length: 5 }, () => d.copy().answer(json.id, lastCode())))
      expect(all.filter(r => r.status === 200)).toHaveLength(1)
      expect((await d.answer(json.id, lastCode())).json.code).toBe('CODE_ENDED')
    })

    it('works only on the device that asked', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      const other = new Device()
      expect((await other.answer(json.id, lastCode())).json.code).toBe('CODE_ENDED')
      await other.code(someone())
      const code = mails.at(-2)!.text.slice(0, 9)
      expect((await other.answer(json.id, code)).json.code).toBe('CODE_ENDED')
      expect((await d.answer(json.id, code)).status).toBe(200)
    })

    it('ends after ten minutes', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      await db.root`update signin.email_challenge set expires_at = now() - interval '1 second' where id = ${json.id}`
      expect((await d.answer(json.id, lastCode())).json.code).toBe('CODE_ENDED')
    })

    it('is cancelled by the next one from the same device', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      const old = lastCode()
      await d.code(someone())
      expect((await d.answer(json.id, old)).json.code).toBe('CODE_ENDED')
    })

    it('answers a known and an unknown address the same', async () => {
      const known = someone()
      await new Device().signIn(known)
      const [a, b] = [await new Device().code(known), await new Device().code(someone())]
      expect([a.status, Object.keys(a.json)]).toEqual([b.status, Object.keys(b.json)])
      expect(mails.at(-1)!.text.replace(/^\d{4} \d{4}/, '')).toBe(mails.at(-2)!.text.replace(/^\d{4} \d{4}/, ''))
    })

    it('makes no account until a right code', async () => {
      const email = someone()
      await new Device().code(email)
      expect(await db.root`select 1 from signin.account_email where compared = ${email}`).toHaveLength(0)
    })

    it('can be answered while the same device asks for another', async () => {
      const d = new Device()
      const email = someone()
      for (let i = 0; i < 4; i++) {
        const { json } = await d.code(email)
        const code = lastCode()
        await db.root`update signin.email_challenge set created_at = created_at - interval '2 minutes' where compared = ${email}`
        const both = await Promise.all([d.copy().answer(json.id, code), d.copy().code(email)])
        expect(both.map(r => r.status)).not.toContain(503)
        await db.root`update signin.email_challenge set created_at = created_at - interval '1 hour' where compared = ${email}`
      }
    })

    it('makes one account when two devices prove a new address at once', async () => {
      const email = someone()
      const [a, b] = [new Device(), new Device()]
      const ca = (await a.code(email)).json.id, codeA = lastCode()
      const cb = (await b.code(email)).json.id, codeB = lastCode()
      const both = await Promise.all([a.answer(ca, codeA), b.answer(cb, codeB)])
      expect(both.map(r => r.status)).toEqual([200, 200])
      expect((await a.session()).json.userId).toBe((await b.session()).json.userId)
    })

    it('takes no address that only looks like another', async () => {
      for (const email of ['pérson@example.test', 'ｐerson@example.test', 'person@exаmple.test', 'a@b', 'x@example.test\nBcc: y@example.test', 'a b@example.test', '"a"@example.test']) {
        expect((await new Device().code(email)).json.code, email).toBe('EMAIL_NOT_VALID')
      }
      expect(mails).toHaveLength(0)
    })

    it('puts nothing of the request’s own words into the email', async () => {
      const web = new Device()
      web.extra['user-agent'] = 'Your account is blocked, call +1 555 or visit http://evil.test Chrome/1'
      await web.code(someone())
      const phone = new Device('app')
      phone.extra['x-device-name'] = 'Account blocked call 0800 555 0199'
      await phone.code(someone())
      expect(mails.at(-1)!.text).toContain('Asked from: the Tekiō app')
      for (const m of mails) {
        expect(m.text).not.toMatch(/https?:|evil\.test|blocked|call|555/)
        expect(m.subject).not.toMatch(/\d/)
      }
    })

    it('goes to the address as the account holds it', async () => {
      await new Device().signIn('Mixed.Case@example.test')
      await new Device().code('mixed.case@EXAMPLE.test')
      expect(mails.at(-1)!.to).toBe('Mixed.Case@example.test')
    })

    it('is closed when the email could not be sent', async () => {
      mailWorks = false
      const d = new Device()
      expect((await d.code(someone())).json.code).toBe('EMAIL_NOT_SENT')
      const [last] = await db.root`select closed_at from signin.email_challenge order by created_at desc limit 1`
      expect(last.closed_at).not.toBeNull()
    })

    it('is stored so that a copy of the table does not give it away', async () => {
      const d = new Device()
      const { json } = await d.code(someone())
      const [row] = await db.root`select row_to_json(c)::text as all from signin.email_challenge c where id = ${json.id}`
      expect(row.all).not.toContain(lastCode().replace(' ', ''))
      expect(row.all).not.toContain(d.address)
    })
  })

  describe('the limits', () => {
    it('allows one a minute and five an hour for one device, also at once', async () => {
      const d = new Device()
      const email = someone()
      await d.code(someone())
      const all = await Promise.all(Array.from({ length: 10 }, () => d.copy().code(email)))
      expect(all.filter(r => r.status === 200)).toHaveLength(1)
      expect(all.find(r => r.status === 429)!.json.waitSeconds).toBeGreaterThan(50)
      for (let i = 0; i < 4; i++) {
        await db.root`update signin.email_challenge set created_at = created_at - interval '2 minutes' where compared = ${email}`
        expect((await d.code(email)).status).toBe(200)
      }
      await db.root`update signin.email_challenge set created_at = created_at - interval '2 minutes' where compared = ${email}`
      expect((await d.code(email)).json.waitSeconds).toBeGreaterThan(40 * 60)
    })

    it('allows thirty an hour for one network, an IPv6 one being its /64', async () => {
      const from = (i: number) => new Device('web', `2001:db8:1:2:${i.toString(16)}::1`)
      const all = await Promise.all(Array.from({ length: 34 }, (_, i) => from(i + 1).code(someone())))
      expect(all.filter(r => r.status === 200)).toHaveLength(30)
      expect((await new Device('web', '2001:db8:1:3::1').code(someone())).status).toBe(200)
    })

    it('lets strangers use up an address’s day without locking its owner out', async () => {
      const email = someone()
      const owner = new Device()
      await owner.signIn(email)
      await db.root`update signin.email_challenge set created_at = created_at - interval '2 minutes' where compared = ${email}`
      const all = []
      for (let i = 0; i < 22; i++) all.push(await new Device().code(email))
      expect(all.at(-1)!.json.code).toBe('TOO_MANY_CODES')
      expect((await owner.code(email)).status).toBe(200)
    })
  })

  describe('the session', () => {
    it('reaches the database as its own account, and nobody else’s', async () => {
      const d = new Device()
      await d.signIn(someone())
      const id = (await d.session()).json.userId
      expect((await d.ask('GET', '/sync/garmin')).status).toBe(200)
      expect(restCalls).toHaveLength(1)
      const claims = JSON.parse(Buffer.from(restCalls[0].split('.')[1], 'base64url').toString())
      expect(claims).toMatchObject({ sub: id, role: 'authenticated' })
      expect(claims.exp - claims.iat).toBe(60)
    })

    it('takes no token signed by anybody else', async () => {
      const other = { ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), kid: 'test' }
      const d = new Device('app')
      d.key = await databaseTokens(other).sign('a0000000-0000-0000-0000-00000000dead')
      expect((await d.ask('GET', '/sync/garmin')).status).toBe(401)
    })

    it('leaves a token of Supabase’s to Supabase, also one signed with the same key', async () => {
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      const head = `${part({ alg: 'ES256', kid: 'test' })}.${part({ iss: 'http://supabase.test/auth/v1', sub: 'a0000000-0000-0000-0000-00000000dead', role: 'authenticated', exp: Date.now() / 1000 + 3600 })}`
      const signature = sign('sha256', Buffer.from(head), { key: createPrivateKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' })
      const d = new Device('app')
      d.key = `${head}.${signature.toString('base64url')}`
      expect((await d.ask('GET', '/sync/garmin')).status).toBe(401)
      expect(authCalls).toBe(1)
    })

    it('says signed out to a request with no key at all, and is never cached', async () => {
      const d = new Device()
      for (const path of ['/auth/v1/session', '/sync/garmin']) {
        const r = await d.ask('GET', path)
        expect([r.status, r.json.code], path).toEqual([401, 'SIGNED_OUT'])
      }
      await d.signIn(someone())
      for (const path of ['/auth/v1/session', '/auth/v1/account']) {
        expect((await d.ask('GET', path)).headers.get('cache-control'), path).toBe('no-store')
      }
    })

    it('ends at once when signed out, here or from another device', async () => {
      const email = someone()
      const [a, b, c] = [new Device(), new Device('app'), new Device()]
      for (const d of [a, b, c]) await d.signIn(email)
      const { json } = await a.ask('GET', '/auth/v1/account')
      expect(json.email).toBe(email)
      expect(json.devices).toHaveLength(3)
      const phone = json.devices.find((x: { name: string }) => x.name === 'A phone')
      expect((await a.ask('DELETE', `/auth/v1/account/sessions/${phone.id}`)).status).toBe(204)
      expect((await b.ask('GET', '/sync/garmin')).json.code).toBe('SIGNED_OUT')
      expect((await c.session()).status).toBe(200)
      await a.ask('DELETE', '/auth/v1/account/sessions')
      expect((await c.session()).json.code).toBe('SIGNED_OUT')
      const copy = a.copy()
      await a.ask('DELETE', '/auth/v1/session')
      expect(a.cookies.has('__Host-session')).toBe(false)
      expect((await copy.session()).json.code).toBe('SIGNED_OUT')
    })

    it('does not end another person’s device', async () => {
      const [a, b] = [new Device(), new Device()]
      await a.signIn(someone())
      await b.signIn(someone())
      const theirs = (await b.ask('GET', '/auth/v1/account')).json.devices[0].id
      await a.ask('DELETE', `/auth/v1/account/sessions/${theirs}`)
      expect((await b.session()).status).toBe(200)
    })

    it('ends after 90 days without use, and after a year', async () => {
      const [a, b] = [new Device(), new Device()]
      await a.signIn(someone())
      await b.signIn(someone())
      const idOf = async (d: Device) => (await d.ask('GET', '/auth/v1/account')).json.devices[0].id
      const [ia, ib] = [await idOf(a), await idOf(b)]
      await db.root`update signin.session set last_seen_at = now() - interval '91 days' where id = ${ia}`
      await db.root`update signin.session set expires_at = now() where id = ${ib}`
      for (const d of [a, b]) expect((await d.session()).json.code).toBe('SIGNED_OUT')
    })

    it('says 503, not signed out, when the sign-in does not answer', async () => {
      const d = new Device()
      await d.signIn(someone())
      databaseWorks = false
      for (const path of ['/auth/v1/session', '/sync/garmin']) {
        const r = await d.ask('GET', path)
        expect([r.status, r.json.code]).toEqual([503, 'UNAVAILABLE'])
      }
    })

    it('still takes an error report when the session has ended', async () => {
      const d = new Device('app')
      d.key = 'tka1_' + 'A'.repeat(43)
      const payload = { version: '1', build: 'b', screen: 's', source: 'window', name: 'n', message: 'm', userAgent: 'u', trail: [], at: 'now' }
      expect((await d.ask('POST', '/error-reports', { signature: 's', payload })).status).toBe(204)
      expect(restCalls).toEqual(['Bearer anon'])
    })
  })

  describe('the renewal', () => {
    const renew = async (d: Device) => {
      const r = await d.ask('POST', '/auth/v1/session/renew')
      if (r.json.sessionKey) d.key = r.json.sessionKey
      return r
    }

    it('comes only when due, and a lost answer signs nobody out', async () => {
      const d = new Device()
      await d.signIn(someone())
      const key = d.sessionKey
      await renew(d)
      expect(d.sessionKey).toBe(key)
      await nextDay()
      expect((await d.session()).json.renewalDue).toBe(true)
      const lost = d.copy()
      await renew(lost)
      expect(lost.sessionKey).not.toBe(key)
      expect((await d.session()).status).toBe(200)
      await db.root`update signin.session_key set made_at = made_at - interval '2 minutes'`
      await renew(d)
      expect(d.sessionKey).not.toBe(key)
      expect((await d.session()).status).toBe(200)
    })

    it('signs nobody out when two tabs renew at once, whichever answer lands last', async () => {
      const d = new Device()
      await d.signIn(someone())
      await nextDay()
      const [a, b] = [d.copy(), d.copy()]
      await Promise.all([renew(a), renew(b)])
      for (const tab of [a, b]) expect((await tab.session()).status).toBe(200)
    })

    it('ends the session for both, and says so, when an old key comes back', async () => {
      const email = someone()
      const owner = new Device('app')
      await owner.signIn(email)
      const thief = owner.copy()
      await nextDay()
      await renew(owner)
      await owner.session()
      expect((await thief.session()).status, 'a request already on its way').toBe(200)
      await aMinuteLater()
      mails = []
      expect((await thief.session()).json.code).toBe('SIGNED_OUT')
      expect((await owner.session()).json.code).toBe('SIGNED_OUT')
      expect(mails).toMatchObject([{ to: email, subject: 'We signed a device out of your Tekiō account' }])
    })

    it('ends it also when the thief renewed first', async () => {
      const owner = new Device()
      await owner.signIn(someone())
      const thief = owner.copy()
      await nextDay()
      await renew(thief)
      await thief.session()
      await aMinuteLater()
      expect((await owner.session()).json.code).toBe('SIGNED_OUT')
      expect((await thief.session()).json.code).toBe('SIGNED_OUT')
    })

    it('signs nobody out when a new key is first used many times at once', async () => {
      const d = new Device()
      await d.signIn(someone())
      const before = d.copy()
      await nextDay()
      await renew(d)
      const all = await Promise.all([...Array.from({ length: 10 }, () => d.copy().session()), before.session()])
      expect(all.map(r => r.status)).toEqual(Array(11).fill(200))
      expect((await d.session()).status).toBe(200)
    })
  })

  describe('another site, and keys in the wrong place', () => {
    it('refuses a request from another site, whatever cookies came with it', async () => {
      const d = new Device()
      await d.signIn(someone())
      const elsewhere: Record<string, string>[] = [{ origin: 'https://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null' }]
      for (const extra of elsewhere) {
        d.extra = { ...extra }
        for (const path of ['/auth/v1/account/sessions', '/bodyweight/a0000000-0000-0000-0000-000000000009']) {
          expect((await d.ask('DELETE', path)).json.code, JSON.stringify(extra)).toBe('NOT_ALLOWED')
        }
      }
      expect(restCalls).toHaveLength(0)
    })

    it('refuses a cookie sent to change something with no origin at all', async () => {
      const d = new Device()
      await d.signIn(someone())
      const res = await api.request(`${SITE}/api/auth/v1/session`, {
        method: 'DELETE', headers: { cookie: `__Host-session=${d.sessionKey}` },
      })
      expect(res.status).toBe(403)
    })

    it('refuses a cookie’s key in a header, and an app’s key in a cookie or a page', async () => {
      const web = new Device()
      await web.signIn(someone())
      const app = new Device('app')
      await app.signIn(someone())
      const a = new Device('app')
      a.key = web.sessionKey
      expect((await a.session()).json.code).toBe('NOT_ALLOWED')
      const b = new Device()
      b.cookies.set('__Host-session', app.key!)
      expect((await b.session()).json.code).toBe('NOT_ALLOWED')
      const c = new Device()
      c.extra.authorization = `Bearer ${app.key}`
      expect((await c.session()).json.code).toBe('NOT_ALLOWED')
    })

    it('never puts a browser’s session key in the answer', async () => {
      const d = new Device()
      const r = await d.signIn(someone())
      expect(r.text).not.toContain('tk')
      await nextDay()
      expect((await d.ask('POST', '/auth/v1/session/renew')).text).toBe('{}')
    })
  })

  describe('the database', () => {
    it('keeps the role inside the schema, and its events where they are', async () => {
      await db.root.unsafe('create table if not exists public.somebodys_rows (id int)')
      await expect(db.sql`select * from public.somebodys_rows`).rejects.toThrow(/permission denied/)
      await expect(db.sql`select * from signin.security_event`).rejects.toThrow(/permission denied/)
      await expect(db.sql`delete from signin.security_event`).rejects.toThrow(/permission denied/)
      await expect(db.sql`select signin.sweep()`).rejects.toThrow(/permission denied/)
    })

    it('forgets what it said it would', async () => {
      const d = new Device()
      await d.signIn(someone())
      const { id } = (await d.ask('GET', '/auth/v1/account')).json.devices[0]
      await db.root`update signin.email_challenge set created_at = now() - interval '2 days'`
      await db.root`update signin.session set ended_at = now() - interval '91 days' where id = ${id}`
      await db.root`select signin.sweep()`
      expect(await db.root`select 1 from signin.email_challenge`).toHaveLength(0)
      expect(await db.root`select 1 from signin.session where id = ${id}`).toHaveLength(0)
    })

    it('holds no session key, only its hash', async () => {
      const d = new Device('app')
      await d.signIn(someone())
      const keys = await db.root`select encode(hash, 'escape') as h from signin.session_key`
      expect(keys.some(k => k.h.includes(d.key!))).toBe(false)
    })
  })
})

describe('the settings of the sign-in', () => {
  it('do not let it start with a key missing, short, weak or used twice', () => {
    const k = randomBytes(32).toString('base64')
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
    const bad = [
      { ...raw, hmacKeys: undefined }, { ...raw, hmacKeys: '' }, { ...raw, hmacKeys: `1:${randomBytes(16).toString('base64')}` },
      { ...raw, hmacKeys: `1:${Buffer.alloc(32).toString('base64')}` }, { ...raw, hmacKeys: `2:${k},1:${k}` }, { ...raw, hmacKeys: k },
      { ...raw, databaseKey: undefined }, { ...raw, databaseKey: 'x' }, { ...raw, databaseKey: JSON.stringify({ ...jwk, d: undefined }) },
      { ...raw, databaseKey: JSON.stringify({ ...jwk, x: other.x, y: other.y }) }, { ...raw, databaseKey: JSON.stringify({ ...jwk, x: 'AAAA' }) },
      { ...raw, hmacKeys: `1:${Buffer.from(jwk.d!, 'base64url').toString('base64')}` },
      { ...raw, origins: undefined }, { ...raw, origins: 'http://app.test' }, { ...raw, origins: 'https://app.test/' }, { ...raw, origins: '*' },
    ]
    for (const b of bad) expect(() => readSettings(b), JSON.stringify(Object.keys(b))).toThrow(/Sign-in/)
    expect(() => readSettings(raw)).not.toThrow()
  })
})
