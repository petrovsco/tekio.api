// Our own sign-in's routes (RFC 0119), and the step before every other route
// that turns a session of ours into the one-minute token the database reads
// who is asking from.
//
// A browser keeps its keys in cookies no script can read; an app sends them in
// headers. Which of the two asks is told by what browsers add to a request by
// themselves, and a key is only ever taken from, and given to, its own place.
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import {
  answerCode, sendCode, accountOf, endOthers, renewKey, sessionOf, signOut,
  changeEmail, confirm, deleteAccount, sendChangeCode, sendConfirmCode, undo,
  addPasskey, confirmWithPasskey, removePasskey, renamePasskey, signInWithPasskey, startConfirm, startPasskey, startSignIn,
  browserName, plainWords, databaseTokens, isKey, newKey, Refusal,
  type Asker, type SendMail, type Service, type Session, type Settings,
} from '@tekio/signin'
import { json } from './schemas'

type Sql = Parameters<typeof sessionOf>[0]

export interface SignInConfig {
  settings: Settings
  send: SendMail
  /** Runs `use` with a connection as the role `signin_service`. */
  database<T>(use: (sql: Sql) => Promise<T>): Promise<T>
  /** The header the server's own proxy writes the client's address in. Any
   *  other header is the client's word. */
  addressHeader: string
}

/** The service could not be asked, which says nothing about the session. */
class Unavailable extends Error {}

const SESSION = '__Host-session'
const DEVICE = '__Host-device'
const COOKIE = { path: '/', httpOnly: true, secure: true, sameSite: 'Strict' } as const
const DAY = 86_400

const RefusalBody = z.object({
  error: z.string(),
  code: z.string().openapi({ description: 'Why, for the app to put in its own words.' }),
  triesLeft: z.number().int().optional(),
  waitSeconds: z.number().int().optional(),
}).openapi('SignInRefusal')
const no = (description: string) => json(description, RefusalBody)
const always = { 403: no('NOT_ALLOWED: another site asked, or a key came in the wrong place.'), 503: no('UNAVAILABLE: the sign-in did not answer. The session, if any, stands.') }
const signedInOnly = { ...always, 401: no('SIGNED_OUT: the session has ended.') }
const freshOnly = {
  ...signedInOnly,
  403: no('FRESH_SIGN_IN_NEEDED: ask “Is it you?” with a code to the account’s address, then ask for this again. Or NOT_ALLOWED, as elsewhere.'),
}
const sending = { 429: no('TOO_MANY_CODES, with the seconds to wait.'), 502: no('EMAIL_NOT_SENT') }

const NewKey = z.object({
  sessionKey: z.string().optional().openapi({ description: 'An app’s session key. A browser gets it in a cookie instead.' }),
}).openapi('SessionKey')

const tags = ['Sign-in']

const sendRoute = createRoute({
  method: 'post', path: '/auth/v1/codes', tags,
  summary: 'Email a sign-in code. The answer is the same whether or not the address has an account.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ email: z.string().max(320) }) } } } },
  responses: {
    200: json('Sent.', z.object({
      id: z.string().openapi({ description: 'What the code is answered with.' }),
      deviceKey: z.string().optional().openapi({ description: 'For an app that sent none: its own key from now on, sent back as X-Device-Key.' }),
    })),
    400: no('EMAIL_NOT_VALID'), 429: no('TOO_MANY_CODES, with the seconds to wait.'), 502: no('EMAIL_NOT_SENT'), ...always,
  },
})

const answerRoute = createRoute({
  method: 'post', path: '/auth/v1/codes/{id}', tags,
  summary: 'Answer a code, on the device that asked for it. Opens the account the first time.',
  request: {
    params: z.object({ id: z.uuid() }),
    body: { required: true, content: { 'application/json': { schema: z.object({ code: z.string().max(40).openapi({ description: '8 digits; spaces and dashes do not matter.' }) }) } } },
  },
  responses: {
    200: json('Signed in.', NewKey), 400: no('WRONG_CODE, with the tries left.'), 410: no('CODE_ENDED'),
    409: no('EMAIL_TAKEN: an account was moved away from this address in the last 7 days, and can still come back to it.'), ...always,
  },
})

const sessionRoute = createRoute({
  method: 'get', path: '/auth/v1/session', tags,
  summary: 'Whether this device is signed in, and whether its key is due for renewal.',
  responses: { 200: json('Signed in.', z.object({ userId: z.string(), renewalDue: z.boolean() })), ...signedInOnly },
})

const renewRoute = createRoute({
  method: 'post', path: '/auth/v1/session/renew', tags,
  summary: 'A new session key, when one is due. The old one works until the new one is used; an app saves the new one first.',
  responses: { 200: json('The new key, or nothing when it is not time.', NewKey), ...signedInOnly },
})

const signOutRoute = createRoute({
  method: 'delete', path: '/auth/v1/session', tags,
  summary: 'Sign this device out.',
  responses: { 204: { description: 'Signed out.' }, ...signedInOnly },
})

const accountRoute = createRoute({
  method: 'get', path: '/auth/v1/account', tags,
  summary: 'The account’s address, its passkeys and the devices signed in to it.',
  responses: {
    200: json('The account.', z.object({
      email: z.string(),
      devices: z.array(z.object({
        id: z.string(), name: z.string(), place: z.string().nullable(),
        signedInAt: z.string(), lastSeenAt: z.string(), thisOne: z.boolean(),
      })),
      passkeys: z.array(z.object({ id: z.string(), name: z.string(), addedAt: z.string(), lastUsedAt: z.string().nullable() })),
    }).openapi('Account')),
    ...signedInOnly,
  },
})

const endOneRoute = createRoute({
  method: 'delete', path: '/auth/v1/account/sessions/{id}', tags,
  summary: 'Sign one other device out.',
  request: { params: z.object({ id: z.uuid() }) },
  responses: { 204: { description: 'Done.' }, ...signedInOnly },
})

const endAllRoute = createRoute({
  method: 'delete', path: '/auth/v1/account/sessions', tags,
  summary: 'Sign every other device out.',
  responses: { 204: { description: 'Done.' }, ...signedInOnly },
})

const Sent = z.object({ id: z.string().openapi({ description: 'What the code is answered with.' }) }).openapi('SentCode')
const answered = {
  params: z.object({ id: z.uuid() }),
  body: { required: true, content: { 'application/json': { schema: z.object({ code: z.string().max(40).openapi({ description: '8 digits; spaces and dashes do not matter.' }) }) } } },
}

const askConfirmRoute = createRoute({
  method: 'post', path: '/auth/v1/account/confirm', tags,
  summary: '“Is it you?”: email a code to the account’s own address.',
  responses: { 200: json('Sent.', Sent), ...sending, ...signedInOnly },
})

const confirmRoute = createRoute({
  method: 'post', path: '/auth/v1/account/confirm/{id}', tags,
  summary: 'Answer it. For 10 minutes from now the account can be changed on this device.',
  request: answered,
  responses: { 204: { description: 'It is them.' }, 400: no('WRONG_CODE, with the tries left.'), 410: no('CODE_ENDED'), ...signedInOnly },
})

const askEmailRoute = createRoute({
  method: 'post', path: '/auth/v1/account/email', tags,
  summary: 'Email a code to the address the account should move to.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ email: z.string().max(320) }) } } } },
  responses: {
    200: json('Sent.', Sent), 400: no('EMAIL_NOT_VALID'), 409: no('EMAIL_TAKEN: it is the account’s address already.'), ...sending, ...freshOnly,
  },
})

const changeEmailRoute = createRoute({
  method: 'post', path: '/auth/v1/account/email/{id}', tags,
  summary: 'Answer it: the account moves to that address, every other device is signed out, and the old address is told, with a way to take it back.',
  request: answered,
  responses: {
    204: { description: 'Moved.' }, 400: no('WRONG_CODE, with the tries left.'), 410: no('CODE_ENDED'),
    409: no('EMAIL_TAKEN: another account has the address, or had it in the last 7 days.'),
    502: no('EMAIL_NOT_SENT: the old address could not be told, so nothing was changed.'), ...signedInOnly,
  },
})

const deleteRoute = createRoute({
  method: 'delete', path: '/auth/v1/account', tags,
  summary: 'Delete the account and everything in it, at once and for good.',
  responses: { 204: { description: 'Deleted.' }, ...freshOnly },
})

const undoRoute = createRoute({
  method: 'post', path: '/auth/v1/undo', tags,
  summary: '“It was not me”, from the link in an email: takes that change back with every later one, removes the passkeys of the week before it, and signs every device out.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ key: z.string().max(100).openapi({ description: 'What stands after the # in the link.' }) }) } } } },
  responses: {
    200: json('Taken back.', z.object({ email: z.string().openapi({ description: 'The address the account has from now on, where the link was sent.' }) })),
    410: no('UNDO_ENDED: used already, or older than 7 days.'), ...always,
  },
})

// A passkey's own words are fixed by WebAuthn, so they pass as they are. The
// browser and Android each have a call that takes the options and gives the
// answer, both as this JSON.
const Options = z.looseObject({ challenge: z.string() }).openapi('PasskeyOptions', {
  description: 'For the browser’s or Android’s own passkey call, as they are. Good for 5 minutes, once, on this device.',
})
const long = z.string().max(20_000)
const credential = { id: z.string().max(1400), rawId: z.string().max(1400), type: z.literal('public-key'), clientExtensionResults: z.object({}), authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional() }
const PasskeyAnswer = z.object({
  ...credential, response: z.object({ clientDataJSON: long, authenticatorData: long, signature: long, userHandle: z.string().max(200).optional() }),
}).openapi('PasskeyAnswer')
const NewPasskey = z.object({
  ...credential, response: z.object({ clientDataJSON: long, attestationObject: long, transports: z.array(z.string().max(40)).max(20).optional() }),
}).openapi('NewPasskey')
const passkeyBody = <T extends z.ZodType>(schema: T) => ({ body: { required: true, content: { 'application/json': { schema } } } } as const)
const tooMany = no('TOO_MANY_TRIES, with the seconds to wait.')
const notIt = no('PASSKEY_REFUSED: not a passkey of ours, or an answer that came too late or twice.')

const startSignInRoute = createRoute({
  method: 'post', path: '/auth/v1/passkey/start', tags,
  summary: 'What to ask a passkey with, before anything is pressed.',
  responses: {
    200: json('The options.', z.object({
      options: Options,
      deviceKey: z.string().optional().openapi({ description: 'For an app that sent none: its own key from now on, sent back as X-Device-Key.' }),
    })),
    429: tooMany, ...always,
  },
})

const passkeyRoute = createRoute({
  method: 'post', path: '/auth/v1/passkey', tags,
  summary: 'Sign in with a passkey, on the device that asked for the options.',
  request: passkeyBody(PasskeyAnswer),
  responses: { 200: json('Signed in.', NewKey), 400: notIt, ...always },
})

const startConfirmRoute = createRoute({
  method: 'post', path: '/auth/v1/account/passkeys/confirm/start', tags,
  summary: '“Is it you?”: what to ask one of the account’s own passkeys with.',
  responses: { 200: json('The options.', Options), 400: no('PASSKEY_REFUSED: the account has none.'), 429: tooMany, ...signedInOnly },
})

const confirmPasskeyRoute = createRoute({
  method: 'post', path: '/auth/v1/account/passkeys/confirm', tags,
  summary: 'Answer it. For 10 minutes from now the account can be changed on this device.',
  request: passkeyBody(PasskeyAnswer),
  responses: { 204: { description: 'It is them.' }, 400: notIt, ...signedInOnly },
})

const startPasskeyRoute = createRoute({
  method: 'post', path: '/auth/v1/account/passkeys/start', tags,
  summary: 'What to make a new passkey with.',
  responses: { 200: json('The options.', Options), 409: no('TOO_MANY_PASSKEYS: the account has ten.'), 429: tooMany, ...freshOnly },
})

const addPasskeyRoute = createRoute({
  method: 'post', path: '/auth/v1/account/passkeys', tags,
  summary: 'Add the passkey that was made. The account’s address is told, with a way to take it back.',
  request: passkeyBody(NewPasskey),
  responses: {
    200: json('Added.', z.object({ id: z.string(), name: z.string() })), 400: notIt, 409: no('TOO_MANY_PASSKEYS: the account has ten.'),
    502: no('EMAIL_NOT_SENT: the owner could not be told, so nothing was added.'), ...signedInOnly,
  },
})

const renamePasskeyRoute = createRoute({
  method: 'patch', path: '/auth/v1/account/passkeys/{id}', tags,
  summary: 'Give a passkey another name.',
  request: { params: z.object({ id: z.uuid() }), body: { required: true, content: { 'application/json': { schema: z.object({ name: z.string().max(200) }) } } } },
  responses: { 204: { description: 'Done.' }, 400: no('NAME_NOT_VALID: no letter or digit in it.'), ...signedInOnly },
})

const removePasskeyRoute = createRoute({
  method: 'delete', path: '/auth/v1/account/passkeys/{id}', tags,
  summary: 'Remove a passkey. It opens nothing from now on, and the account’s address is told.',
  request: { params: z.object({ id: z.uuid() }) },
  responses: { 204: { description: 'Removed.' }, ...freshOnly },
})

export function signInRoutes(app: OpenAPIHono, config: SignInConfig | undefined) {
  const tokens = config && databaseTokens(config.settings.databaseKey)

  const on = (): SignInConfig => {
    if (!config) throw new Unavailable()
    return config
  }

  const service = (): Service => {
    const { settings, send } = on()
    const { hmac, origins, passkeyDomain, androidApps } = settings
    return { hmac, send, site: origins[0], passkeys: { domain: passkeyDomain, sites: origins, apps: androidApps } }
  }

  /** Runs on the sign-in's database. Only a Refusal is an answer; any other
   *  failure must never look like one, or a fault would sign people out. */
  const using = <T>(use: (sql: Sql) => Promise<T>): Promise<T> =>
    on().database(use).catch(e => {
      if (e instanceof Refusal) throw e
      // Never the error whole: Postgres puts the row's values beside the message.
      console.error('Sign-in: no answer.', e instanceof Error ? e.message : '')
      throw new Unavailable()
    })

  /** 'web' for anything a browser sent: it adds one of these by itself, and no
   *  page can take them off. */
  const clientOf = (c: Context): 'web' | 'app' =>
    c.req.header('origin') !== undefined || c.req.header('sec-fetch-site') !== undefined ? 'web' : 'app'

  /** Refuses another site's request, however it got the cookie sent along. */
  function sameSite(c: Context) {
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin') throw new Refusal('NOT_ALLOWED')
    const origin = c.req.header('origin')
    if (origin !== undefined && !on().settings.origins.includes(origin)) throw new Refusal('NOT_ALLOWED')
    if (origin === undefined && !['GET', 'HEAD'].includes(c.req.method)) throw new Refusal('NOT_ALLOWED')
  }

  /** The session key a request carries, or null for none. */
  function keyOf(c: Context): string | null {
    const sent = c.req.header('authorization')?.match(/^Bearer\s+(tk\w1_\S*)$/i)?.[1]
    if (sent) {
      // A cookie's key in a header, or a page holding an app's key.
      if (!isKey('app', sent) || clientOf(c) === 'web') throw new Refusal('NOT_ALLOWED')
      return sent
    }
    const cookie = getCookie(c, SESSION)
    if (cookie === undefined) return null
    sameSite(c)
    if (!isKey('web', cookie)) throw new Refusal('NOT_ALLOWED')
    return cookie
  }

  async function signedIn<T>(c: Context, use: (sql: Sql, session: Session, key: string) => Promise<T>): Promise<T> {
    const key = keyOf(c)
    if (!key) throw new Refusal('SIGNED_OUT')
    return using(async sql => use(sql, await sessionOf(sql, on().send, key), key))
  }

  function asker(c: Context): Asker {
    const client = clientOf(c)
    if (client === 'web') sameSite(c)
    const key = client === 'web' ? getCookie(c, DEVICE) : c.req.header('x-device-key')
    // Cloudflare's own word on where the address is; absent elsewhere.
    const cf = (c.req.raw as { cf?: { city?: string; country?: string } }).cf
    return {
      client,
      deviceKey: isKey('device', key) ? key : null,
      deviceName: client === 'web'
        ? browserName(c.req.header('user-agent'))
        : plainWords(c.req.header('x-device-name')) ?? 'A phone',
      place: plainWords([cf?.city, cf?.country].filter(Boolean).join(' ')),
      address: c.req.header(on().addressHeader) ?? null,
    }
  }

  /** Gives a key to whoever asked: a cookie to a browser, the body to an app. */
  function give(c: Context, client: 'web' | 'app', key: string): { sessionKey?: string } {
    if (client === 'app') return { sessionKey: key }
    setCookie(c, SESSION, key, { ...COOKIE, maxAge: 90 * DAY })
    return {}
  }

  app.use('/auth/v1/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })

  /** The answer to a refusal, or null for any other error. */
  function refusal(err: Error, c: Context): Response | null {
    if (err instanceof Unavailable) return c.json({ error: 'The sign-in did not answer. Try again.', code: 'UNAVAILABLE' }, 503)
    if (!(err instanceof Refusal)) return null
    return c.json({ error: 'The sign-in said no.', code: err.code, ...err.detail }, err.status)
  }

  if (config) {
    app.use('*', async (c, next) => {
      const path = c.req.path.replace(/^\/api/, '')
      // The sign-in's own routes read the session themselves.
      if (path.startsWith('/auth/v1/')) return next()
      let token: string | null = null
      // A Supabase token goes on as it came, while both sign-ins are in use.
      const theirs = /^Bearer\s+(?!tk\w1_|\s)/i.test(c.req.header('authorization') ?? '')
      if (!theirs) {
        try {
          if (keyOf(c)) token = await signedIn(c, async (_, s) => tokens!.sign(s.accountId))
        } catch (e) {
          // An error is reported from wherever the app is, signed in or not.
          if (path !== '/error-reports') throw e
        }
        const headers = new Headers(c.req.raw.headers)
        headers.delete('cookie')
        headers.delete('authorization')
        if (token) headers.set('authorization', `Bearer ${token}`)
        c.req.raw = new Request(c.req.raw, { headers })
      }
      await next()
      // With no key at all a device is as signed out as with an ended one.
      if (!theirs && !token && c.res.status === 401) c.res = refusal(new Refusal('SIGNED_OUT'), c)!
    })
  }

  app.openapi(sendRoute, async c => {
    const a = asker(c)
    const deviceKey = a.deviceKey ?? newKey('device')
    const { id } = await using(sql => sendCode(sql, service(), c.req.valid('json').email, deviceKey, a))
    if (a.client === 'web') setCookie(c, DEVICE, deviceKey, { ...COOKIE, maxAge: 400 * DAY })
    return c.json({ id, ...(a.client === 'app' && !a.deviceKey ? { deviceKey } : {}) }, 200)
  })

  app.openapi(answerRoute, async c => {
    const a = asker(c)
    if (!a.deviceKey) throw new Refusal('CODE_ENDED')
    const { key } = await using(sql =>
      answerCode(sql, service(), c.req.valid('param').id, c.req.valid('json').code, a.deviceKey!, a))
    return c.json(give(c, a.client, key), 200)
  })

  app.openapi(startSignInRoute, async c => {
    const a = asker(c)
    const deviceKey = a.deviceKey ?? newKey('device')
    const options = await using(sql => startSignIn(sql, service(), deviceKey, a))
    if (a.client === 'web') setCookie(c, DEVICE, deviceKey, { ...COOKIE, maxAge: 400 * DAY })
    return c.json({ options: { ...options }, ...(a.client === 'app' && !a.deviceKey ? { deviceKey } : {}) }, 200)
  })
  app.openapi(passkeyRoute, async c => {
    const a = asker(c)
    if (!a.deviceKey) throw new Refusal('PASSKEY_REFUSED')
    const { key } = await using(sql => signInWithPasskey(sql, service(), c.req.valid('json'), a.deviceKey!, a))
    return c.json(give(c, a.client, key), 200)
  })

  app.openapi(sessionRoute, async c =>
    c.json(await signedIn(c, async (_, s) => ({ userId: s.accountId, renewalDue: s.renewalDue })), 200))

  app.openapi(renewRoute, async c => {
    const renewed = await signedIn(c, async (sql, s, key) => ({ client: s.client, next: await renewKey(sql, s, key) }))
    return c.json(renewed.next ? give(c, renewed.client, renewed.next.key) : {}, 200)
  })

  app.openapi(signOutRoute, async c => {
    await signedIn(c, signOut)
    deleteCookie(c, SESSION, COOKIE)
    return c.body(null, 204)
  })

  app.openapi(accountRoute, async c => c.json(await signedIn(c, accountOf), 200))
  app.openapi(endOneRoute, async c => {
    await signedIn(c, (sql, s) => endOthers(sql, s, c.req.valid('param').id))
    return c.body(null, 204)
  })
  app.openapi(endAllRoute, async c => {
    await signedIn(c, (sql, s) => endOthers(sql, s))
    return c.body(null, 204)
  })

  app.openapi(askConfirmRoute, async c => {
    const a = asker(c)
    return c.json(await signedIn(c, (sql, s) => sendConfirmCode(sql, service(), s, a)), 200)
  })
  app.openapi(confirmRoute, async c => {
    await signedIn(c, (sql, s) => confirm(sql, service(), s, c.req.valid('param').id, c.req.valid('json').code))
    return c.body(null, 204)
  })
  app.openapi(askEmailRoute, async c => {
    const a = asker(c)
    return c.json(await signedIn(c, (sql, s) => sendChangeCode(sql, service(), s, c.req.valid('json').email, a)), 200)
  })
  app.openapi(changeEmailRoute, async c => {
    const a = asker(c)
    await signedIn(c, (sql, s) => changeEmail(sql, service(), s, c.req.valid('param').id, c.req.valid('json').code, a))
    return c.body(null, 204)
  })
  app.openapi(startConfirmRoute, async c => {
    const a = asker(c)
    return c.json({ ...await signedIn(c, (sql, s) => startConfirm(sql, service(), s, a)) }, 200)
  })
  app.openapi(confirmPasskeyRoute, async c => {
    await signedIn(c, (sql, s) => confirmWithPasskey(sql, service(), s, c.req.valid('json')))
    return c.body(null, 204)
  })
  app.openapi(startPasskeyRoute, async c => {
    const a = asker(c)
    return c.json({ ...await signedIn(c, (sql, s) => startPasskey(sql, service(), s, a)) }, 200)
  })
  app.openapi(addPasskeyRoute, async c => {
    const a = asker(c)
    return c.json(await signedIn(c, (sql, s) => addPasskey(sql, service(), s, c.req.valid('json'), a)), 200)
  })
  app.openapi(renamePasskeyRoute, async c => {
    await signedIn(c, (sql, s) => renamePasskey(sql, s, c.req.valid('param').id, c.req.valid('json').name))
    return c.body(null, 204)
  })
  app.openapi(removePasskeyRoute, async c => {
    const a = asker(c)
    await signedIn(c, (sql, s) => removePasskey(sql, service(), s, c.req.valid('param').id, a))
    return c.body(null, 204)
  })
  app.openapi(deleteRoute, async c => {
    await signedIn(c, (sql, s) => deleteAccount(sql, service(), s))
    deleteCookie(c, SESSION, COOKIE)
    return c.body(null, 204)
  })
  app.openapi(undoRoute, async c => {
    asker(c) // Another site's page may not press it.
    return c.json(await using(sql => undo(sql, c.req.valid('json').key)), 200)
  })

  return {
    /** Whether a token is one this server made for the request in hand. */
    signed: async (token: string): Promise<boolean> => (tokens ? tokens.signed(token) : false),
    refusal,
  }
}
