// @vitest-environment node
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApi } from '@tekio/api'
import { databaseTokens, readSettings } from '@tekio/signin'
import { hasDatabase, startDatabase } from './database'

// RFC 0119: what somebody would try against the sign-in, through its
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
      database: use => { if (!databaseWorks) return Promise.reject(new Error('down')); return db.connect(use) },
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
        // Without the code: one of its own may hold 555.
        expect(m.text.replace(/^\d{4} \d{4}\n/, '')).not.toMatch(/https?:|evil\.test|blocked|call|555|^\d/)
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

  /** Past the 10 minutes a proof lasts, and the minute between two codes. */
  const aWhileLater = async () => {
    await db.root`update signin.session set proven_at = proven_at - interval '11 minutes'`
    await db.root`update signin.email_challenge set created_at = created_at - interval '2 minutes'`
  }
  const undoKey = (m = mails.at(-1)!) => m.text.match(/https:\/\/app\.test\/undo#(\S+)/)![1]
  const press = (key: string) => new Device().ask('POST', '/auth/v1/undo', { key })
  const accountOf = async (d: Device) => (await d.session()).json.userId as string
  /** "Is it you?", answered from the mailbox. */
  const itIsMe = async (d: Device) => {
    const { json } = await d.ask('POST', '/auth/v1/account/confirm')
    return d.ask('POST', `/auth/v1/account/confirm/${json.id}`, { code: lastCode() })
  }
  /** Moves the account, and returns the last answer. The code comes before the
   *  email to the old address. */
  const move = async (d: Device, email: string) => {
    const { json } = await d.ask('POST', '/auth/v1/account/email', { email })
    return d.ask('POST', `/auth/v1/account/email/${json.id}`, { code: lastCode() })
  }

  describe('“Is it you?”', () => {
    it('is asked before the account is changed, and before any code goes out', async () => {
      const d = new Device()
      await d.signIn(someone())
      const id = await accountOf(d)
      await aWhileLater()
      mails = []
      for (const r of [await d.ask('POST', '/auth/v1/account/email', { email: someone() }), await d.ask('DELETE', '/auth/v1/account')]) {
        expect([r.status, r.json.code]).toEqual([403, 'FRESH_SIGN_IN_NEEDED'])
      }
      expect(mails).toHaveLength(0)
      expect((await itIsMe(d)).status).toBe(204)
      expect((await d.ask('POST', '/auth/v1/account/email', { email: someone() })).status).toBe(200)
      expect(await accountOf(d)).toBe(id)
      await aWhileLater()
      expect((await d.ask('DELETE', '/auth/v1/account')).json.code).toBe('FRESH_SIGN_IN_NEEDED')
    })

    it('sends its code to the account’s address, whatever the request says', async () => {
      const email = someone()
      const d = new Device()
      await d.signIn(email)
      await aWhileLater()
      await d.ask('POST', '/auth/v1/account/confirm', { email: 'thief@example.test' })
      expect(mails.at(-1)!.to).toBe(email)
      expect(mails.at(-1)!.subject).not.toMatch(/\d/)
    })

    it('takes no code of another kind, another session or another person', async () => {
      const email = someone()
      const [d, other, stranger] = [new Device(), new Device('app'), new Device()]
      for (const x of [d, other]) await x.signIn(email)
      await stranger.signIn(someone())
      await aWhileLater()
      const { json } = await d.ask('POST', '/auth/v1/account/confirm')
      const code = lastCode()
      for (const x of [other, stranger]) {
        expect((await x.ask('POST', `/auth/v1/account/confirm/${json.id}`, { code })).json.code).toBe('CODE_ENDED')
      }
      // Nor does it sign anybody in, or move the account.
      expect((await d.answer(json.id, code)).json.code).toBe('CODE_ENDED')
      expect((await d.ask('POST', `/auth/v1/account/email/${json.id}`, { code })).json.code).toBe('CODE_ENDED')
      expect((await d.ask('POST', `/auth/v1/account/confirm/${json.id}`, { code })).status).toBe(204)
      expect((await d.ask('POST', `/auth/v1/account/confirm/${json.id}`, { code })).json.code).toBe('CODE_ENDED')

      await aWhileLater()
      const signIn = (await d.code(email)).json.id
      expect((await d.ask('POST', `/auth/v1/account/confirm/${signIn}`, { code: lastCode() })).json.code).toBe('CODE_ENDED')
    })

    it('gives many answers at once no more than five tries', async () => {
      const d = new Device()
      await d.signIn(someone())
      await aWhileLater()
      const { json } = await d.ask('POST', '/auth/v1/account/confirm')
      const code = wrong(lastCode())
      const all = await Promise.all(Array.from({ length: 20 }, () => d.copy().ask('POST', `/auth/v1/account/confirm/${json.id}`, { code })))
      expect(all.filter(r => r.json.code === 'WRONG_CODE')).toHaveLength(5)
      expect((await d.ask('DELETE', '/auth/v1/account')).json.code).toBe('FRESH_SIGN_IN_NEEDED')
    })
  })

  describe('changing the email', () => {
    it('does not pass to the next person who signs in on the same device', async () => {
      const d = new Device()
      await d.signIn(someone())
      const { json } = await d.ask('POST', '/auth/v1/account/email', { email: someone() })
      const code = lastCode()
      const mine = someone()
      await d.signIn(mine)
      // The new code closed the old one; the session is what holds without that.
      await db.root`update signin.email_challenge set closed_at = null where id = ${json.id}`
      expect((await d.ask('POST', `/auth/v1/account/email/${json.id}`, { code })).json.code).toBe('CODE_ENDED')
      expect((await d.ask('GET', '/auth/v1/account')).json.email).toBe(mine)
    })

    it('moves the account, signs the other devices out, and tells the old address', async () => {
      const [old, next] = [someone(), someone()]
      const [d, other] = [new Device(), new Device('app')]
      for (const x of [d, other]) await x.signIn(old)
      const id = await accountOf(d)
      mails = []
      expect((await move(d, next)).status).toBe(204)
      expect(mails.map(m => m.to)).toEqual([next, old])
      expect(mails[1].text).not.toContain(next)
      expect((await other.session()).json.code).toBe('SIGNED_OUT')
      expect(await accountOf(d)).toBe(id)
      const later = new Device()
      await later.signIn(next)
      expect(await accountOf(later)).toBe(id)
    })

    it('says that an address is taken only to whoever reads its mailbox', async () => {
      const [mine, theirs] = [someone(), someone()]
      await new Device().signIn(theirs)
      const d = new Device()
      await d.signIn(mine)
      const taken = await d.ask('POST', '/auth/v1/account/email', { email: theirs })
      const code = lastCode()
      expect([taken.status, Object.keys(taken.json)]).toEqual([200, ['id']])
      expect((await d.ask('POST', `/auth/v1/account/email/${taken.json.id}`, { code: wrong(code) })).json.code).toBe('WRONG_CODE')
      expect((await d.ask('POST', `/auth/v1/account/email/${taken.json.id}`, { code })).json.code).toBe('EMAIL_TAKEN')
      expect((await d.ask('GET', '/auth/v1/account')).json.email).toBe(mine)
    })

    it('gives an address to one of two accounts that prove it at once', async () => {
      const next = someone()
      const both = [new Device(), new Device()]
      const ids: string[] = []
      const codes: string[] = []
      for (const d of both) {
        await d.signIn(someone())
        ids.push((await d.ask('POST', '/auth/v1/account/email', { email: next })).json.id)
        codes.push(lastCode())
      }
      const all = await Promise.all(both.map((d, i) => d.ask('POST', `/auth/v1/account/email/${ids[i]}`, { code: codes[i] })))
      expect(all.map(r => r.status).sort()).toEqual([204, 409])
    })

    it('does not happen when the old address cannot be told', async () => {
      const [old, next] = [someone(), someone()]
      const d = new Device()
      await d.signIn(old)
      const { json } = await d.ask('POST', '/auth/v1/account/email', { email: next })
      const code = lastCode()
      mailWorks = false
      expect((await d.ask('POST', `/auth/v1/account/email/${json.id}`, { code })).json.code).toBe('EMAIL_NOT_SENT')
      expect((await d.ask('GET', '/auth/v1/account')).json.email).toBe(old)
      mailWorks = true
      expect((await d.ask('POST', `/auth/v1/account/email/${json.id}`, { code })).status).toBe(204)
    })

    it('keeps the old address for the account for 7 days', async () => {
      const old = someone()
      const d = new Device()
      await d.signIn(old)
      const id = await accountOf(d)
      await move(d, someone())
      const stranger = new Device()
      const { json } = await stranger.code(old)
      expect((await stranger.answer(json.id, lastCode())).json.code).toBe('EMAIL_TAKEN')
      const mover = new Device()
      await mover.signIn(someone())
      await aWhileLater()
      await itIsMe(mover)
      expect((await move(mover, old)).json.code).toBe('EMAIL_TAKEN')
      // Its own account may go back to it.
      await aWhileLater()
      await itIsMe(d)
      expect((await move(d, old)).status).toBe(204)
      await aWhileLater()
      await itIsMe(d)
      await move(d, someone())
      await db.root`update signin.account_change set expires_at = now() where account_id = ${id}`
      await aWhileLater()
      const free = new Device()
      await free.signIn(old)
      expect(await accountOf(free)).not.toBe(id)
    })
  })

  describe('“It was not me”', () => {
    it('tells the owner of a new device, once, in no words of the device’s own', async () => {
      const email = someone()
      const d = new Device()
      await d.signIn(email)
      expect(mails).toHaveLength(1)
      const phone = new Device('app')
      phone.extra = { 'x-device-name': 'Call this number' }
      await phone.signIn(email)
      expect(mails).toHaveLength(3)
      expect(mails[2].to).toBe(email)
      expect(mails[2].text).toContain('the Tekiō app')
      expect(mails[2].text).not.toContain('Call')
      await aWhileLater()
      await phone.signIn(email)
      expect(mails).toHaveLength(4)
    })

    it('takes a changed email back and signs every device out, once', async () => {
      const [old, next] = [someone(), someone()]
      const [owner, thief] = [new Device(), new Device()]
      await owner.signIn(old)
      const id = await accountOf(owner)
      await thief.signIn(old)
      expect((await move(thief, next)).status).toBe(204)
      const key = undoKey()
      const all = await Promise.all(Array.from({ length: 5 }, () => press(key)))
      expect(all.map(r => r.status).sort()).toEqual([200, 410, 410, 410, 410])
      expect(all.find(r => r.status === 200)!.json).toEqual({ email: old })
      expect((await thief.session()).json.code).toBe('SIGNED_OUT')
      expect((await press(key)).json.code).toBe('UNDO_ENDED')
      await aWhileLater()
      await owner.signIn(old)
      expect(await accountOf(owner)).toBe(id)
      // The thief's address is nobody's now, and leads to an empty account.
      await thief.signIn(next)
      expect(await accountOf(thief)).not.toBe(id)
    })

    it('does not let the thief’s own link win over the owner’s', async () => {
      const old = someone()
      const thief = new Device()
      await thief.signIn(old)
      await move(thief, someone())
      const owners = undoKey()
      await aWhileLater()
      await itIsMe(thief)
      await move(thief, someone())
      const thiefs = undoKey()
      expect((await press(owners)).json).toEqual({ email: old })
      expect((await press(thiefs)).json.code).toBe('UNDO_ENDED')
      expect(await db.root`select 1 from signin.account_email where compared = ${old}`).toHaveLength(1)
    })

    it('still lets the owner win when the thief pressed first', async () => {
      const [old, second] = [someone(), someone()]
      const thief = new Device()
      await thief.signIn(old)
      await move(thief, second)
      const owners = undoKey()
      await aWhileLater()
      await itIsMe(thief)
      await move(thief, someone())
      expect((await press(undoKey())).json).toEqual({ email: second })
      expect((await press(owners)).json).toEqual({ email: old })
    })

    it('takes back with a new device all that was changed after it', async () => {
      const old = someone()
      const [owner, thief] = [new Device(), new Device()]
      await owner.signIn(old)
      await thief.signIn(old)
      const key = undoKey()
      await move(thief, someone())
      expect((await press(key)).json).toEqual({ email: old })
      expect((await thief.session()).json.code).toBe('SIGNED_OUT')
    })

    it('leaves the account with its owner when it is pressed while the thief moves it', async () => {
      for (let i = 0; i < 8; i++) {
        const old = someone()
        const [owner, thief] = [new Device(), new Device()]
        await owner.signIn(old)
        const id = await accountOf(owner)
        await thief.signIn(old)
        const key = undoKey()
        const { json } = await thief.ask('POST', '/auth/v1/account/email', { email: someone() })
        const code = lastCode()
        const [undone, moved] = await Promise.all([press(key), thief.ask('POST', `/auth/v1/account/email/${json.id}`, { code })])
        expect(undone.status).toBe(200)
        expect([204, 401]).toContain(moved.status)
        const [now] = await db.root`select compared from signin.account_email where account_id = ${id}`
        expect(now.compared).toBe(old)
        expect(await db.root`select 1 from signin.session where account_id = ${id} and ended_at is null`).toHaveLength(0)
      }
    })

    it('ends after 7 days', async () => {
      const d = new Device()
      const email = someone()
      await d.signIn(email)
      await move(d, someone())
      await db.root`update signin.account_change set expires_at = now() where old_compared = ${email}`
      expect((await press(undoKey())).json.code).toBe('UNDO_ENDED')
      expect((await d.session()).status).toBe(200)
    })

    it('is not pressed by another site, and its key is stored only as a hash', async () => {
      const d = new Device()
      await d.signIn(someone())
      await move(d, someone())
      const key = undoKey()
      const evil = new Device()
      evil.extra = { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' }
      expect((await evil.ask('POST', '/auth/v1/undo', { key })).json.code).toBe('NOT_ALLOWED')
      const rows = await db.root`select c::text as row from signin.account_change c`
      expect(rows.some(r => r.row.includes(key.slice(5)))).toBe(false)
      for (const bad of ['', 'x', key.slice(0, -1), d.sessionKey]) expect((await press(bad)).json.code).toBe('UNDO_ENDED')
    })
  })

  describe('deleting the account', () => {
    // The shapes that matter: rows that go with the profile, rows nothing ties
    // to it, a log that points to a catalogue, and the login of Supabase Auth.
    const APP = `
      create table public.user_profiles (id uuid primary key);
      create table public.exercises (id int primary key, user_id uuid references public.user_profiles on delete cascade);
      create table public.mobility_sessions (id int primary key, user_id uuid not null references public.user_profiles on delete cascade);
      create table public.mobility_exercises (session_id int references public.mobility_sessions on delete cascade, exercise_id int references public.exercises);
      create table public.cold_sessions (user_id uuid not null);
      create schema auth;
      create table auth.users (id uuid primary key, raw_app_meta_data jsonb);`
    const drop = `drop schema if exists auth cascade;
      drop table if exists public.mobility_exercises, public.mobility_sessions, public.exercises, public.cold_sessions, public.user_profiles`
    beforeAll(async () => { await db.root.unsafe(drop); await db.root.unsafe(APP) })
    afterAll(async () => { await db.root.unsafe(drop) })

    const fill = async (id: string, at: number) => {
      await db.root`insert into public.user_profiles values (${id})`
      await db.root`insert into public.exercises values (${at}, ${id}), (${at + 1}, null)`
      await db.root`insert into public.mobility_sessions values (${at}, ${id})`
      await db.root`insert into public.mobility_exercises values (${at}, ${at}), (${at}, ${at + 1})`
      await db.root`insert into public.cold_sessions values (${id})`
      await db.root`insert into auth.users values (gen_random_uuid(), ${db.root.json({ user_id: id })})`
    }
    const rows = async () => Object.fromEntries(await Promise.all(
      ['public.user_profiles', 'public.exercises', 'public.mobility_sessions', 'public.mobility_exercises', 'public.cold_sessions', 'auth.users']
        .map(async t => [t.split('.')[1], (await db.root.unsafe(`select 1 from ${t}`)).length])))

    it('leaves no row of theirs in any table, and every row of everybody else', async () => {
      const [mine, next] = [someone(), someone()]
      const [d, other] = [new Device(), new Device()]
      await d.signIn(mine)
      await other.signIn(someone())
      const [id, theirs] = [await accountOf(d), await accountOf(other)]
      await fill(id, 10)
      await fill(theirs, 20)
      await move(d, next)
      mails = []
      expect((await d.ask('DELETE', '/auth/v1/account')).status).toBe(204)
      expect(d.cookies.has('__Host-session')).toBe(false)
      expect(mails.map(m => m.to)).toEqual([next])

      expect(await rows()).toEqual({ user_profiles: 1, exercises: 3, mobility_sessions: 1, mobility_exercises: 2, cold_sessions: 1, users: 1 })
      for (const t of ['account_email', 'session', 'account_change', 'security_event']) {
        expect(await db.root.unsafe(`select 1 from signin.${t} where account_id = '${id}'`)).toHaveLength(0)
      }
      expect(await db.root`select 1 from signin.account where id = ${id}`).toHaveLength(0)
      expect(await db.root`select 1 from signin.email_challenge where compared in (${mine}, ${next})`).toHaveLength(0)
      expect((await other.session()).json.userId).toBe(theirs)

      // The address is free, and opens a new account.
      const again = new Device()
      await again.signIn(next)
      expect(await accountOf(again)).not.toBe(id)
    })

    it('is refused by the database too, without a proof or with an ended session', async () => {
      const d = new Device()
      await d.signIn(someone())
      const id = await accountOf(d)
      const session = (await d.ask('GET', '/auth/v1/account')).json.devices[0].id
      const byHand = async () => (await db.sql`select signin.delete_account(${session}) as done`)[0].done
      await aWhileLater()
      expect(await byHand()).toBe(false)
      await db.root`update signin.session set proven_at = now(), ended_at = now() where id = ${session}`
      expect(await byHand()).toBe(false)
      expect(await db.root`select 1 from signin.account where id = ${id}`).toHaveLength(1)
    })

    it('happens once when it is asked for twice at once', async () => {
      const d = new Device()
      await d.signIn(someone())
      mails = []
      const all = await Promise.all([d.copy(), d.copy(), d.copy()].map(x => x.ask('DELETE', '/auth/v1/account')))
      expect(all.map(r => r.status).sort()).toEqual([204, 401, 401])
      expect(mails).toHaveLength(1)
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
