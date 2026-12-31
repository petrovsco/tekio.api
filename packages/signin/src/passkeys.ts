// Passkeys (RFC 0119, handover section 3): finger, face or screen lock as the
// quick way back in. A passkey signs a random challenge of ours together with
// the site's own address, so a false page gets nothing it could use.
import { randomBytes } from 'node:crypto'
import type {
  AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { Sql, TransactionSql } from 'postgres'
import { addressOf, needFresh } from './account'
import { networkOf, plainWords, type Asker } from './asker'
import { noteChange, undoLink } from './changes'
import { hashOf, hmacOf } from './keys'
import { passkeyAddedMail, passkeyRemovedMail } from './mail'
import { Refusal } from './refusal'
import { lock, type Service } from './service'
import { enter, tellOfDevice, type Session } from './sessions'

/** Loaded when a passkey is used and not before: it is a third of the whole
 *  Worker, and every start would wait for it. */
const webauthn = () => import('@simplewebauthn/server')

const MOST = 10
const NAME = 'Tekiō'
/** What phones and computers make today: ES256, and RS256 for Windows Hello. */
const ALGORITHMS = [-7, -257]

type Purpose = 'sign_in' | 'confirm' | 'add'
interface Holder { device: Buffer; sessionId: string | null }

const refused = () => new Refusal('PASSKEY_REFUSED')

const holder = (session: Session): Holder => ({ device: session.device, sessionId: session.id })

/** 256 random bits, of which only the hash is kept. */
async function newChallenge(sql: Sql, { hmac }: Service, purpose: Purpose, { device, sessionId }: Holder, asker: Asker): Promise<Uint8Array<ArrayBuffer>> {
  const challenge = new Uint8Array(randomBytes(32))
  const network = hmacOf(hmac, 'network', networkOf(asker.address))
  await sql.begin(async tx => {
    await lock(tx, `network:${network}`)
    // The sign-in screen asks for one as it opens, so a home needs many.
    const [{ asked, wait }] = await tx<{ asked: number; wait: number | null }[]>`
      select count(*)::int as asked, ceil(extract(epoch from min(created_at) + interval '1 hour' - now()))::int as wait
      from signin.passkey_challenge where network_hmac = ${network} and created_at > now() - interval '1 hour'`
    if (asked >= 200) throw new Refusal('TOO_MANY_TRIES', { waitSeconds: wait! })
    await tx`
      insert into signin.passkey_challenge (hash, purpose, device_hash, session_id, network_hmac)
      values (${hashOf(Buffer.from(challenge).toString('base64url'))}, ${purpose}, ${device}, ${sessionId}, ${network})`
  })
  return challenge
}

/** Takes the challenge an answer is for, whatever comes of the answer: it is
 *  gone from here on. Refuses one of another device, session or purpose. */
async function takeChallenge(sql: Sql, purpose: Purpose, { device, sessionId }: Holder, clientData: string): Promise<string> {
  let challenge: unknown
  try { ({ challenge } = JSON.parse(Buffer.from(clientData, 'base64url').toString()) as { challenge?: unknown }) } catch { throw refused() }
  if (typeof challenge !== 'string') throw refused()
  const [taken] = await sql<{ in_time: boolean }[]>`
    delete from signin.passkey_challenge
    where hash = ${hashOf(challenge)} and purpose = ${purpose} and device_hash = ${device} and session_id is not distinct from ${sessionId}::uuid
    returning expires_at > now() as in_time`
  if (!taken?.in_time) throw refused()
  return challenge
}

/** A browser may answer from the site, an app from the key it is signed with,
 *  and neither from the other's place. */
const originsFor = (it: Service, client: 'web' | 'app') => (client === 'web' ? it.passkeys.sites : it.passkeys.apps)

interface Used { id: string; accountId: string; counter: number; next: number }

/** Whose passkey answered, once its signature, the site, the finger or face and
 *  the counter are right. Counts nothing yet. */
async function check(sql: Sql, it: Service, response: AuthenticationResponseJSON, challenge: string, client: 'web' | 'app', only?: string): Promise<Used> {
  const [p] = await sql<{ id: string; account_id: string; public_key: Buffer; counter: number; handle: Buffer }[]>`
    select p.id, p.account_id, p.public_key, p.counter::float8 as counter, a.passkey_handle as handle
    from signin.passkey p join signin.account a on a.id = p.account_id
    where p.credential_id = ${Buffer.from(response.id, 'base64url')} and a.status = 'active'`
  if (!p) throw refused()
  // "Is it you?" is not a way to become somebody else.
  if (only && p.account_id !== only) throw refused()
  // One that was asked for by name may leave the handle out.
  const handle = response.response.userHandle
  if (handle ? handle !== p.handle.toString('base64url') : !only) throw refused()

  const { verifyAuthenticationResponse } = await webauthn()
  const answer = await verifyAuthenticationResponse({
    response, expectedChallenge: challenge, expectedOrigin: originsFor(it, client), expectedRPID: it.passkeys.domain,
    credential: { id: response.id, publicKey: new Uint8Array(p.public_key), counter: p.counter },
    requireUserVerification: true,
  }).catch(() => { throw refused() })
  if (!answer.verified) throw refused()
  return { id: p.id, accountId: p.account_id, counter: p.counter, next: answer.authenticationInfo.newCounter }
}

/** Counts the use. Of two answers at once with one count, the second is late;
 *  so is one whose passkey was removed while it was looked at. */
async function count(tx: TransactionSql, used: Used): Promise<void> {
  const counted = await tx`
    update signin.passkey set counter = ${used.next}, last_used_at = now()
    where id = ${used.id} and counter = ${used.counter} returning id`
  if (!counted.length) throw refused()
}

/** What the browser asks a passkey with. It names none, because a list would
 *  tell a stranger which addresses have one. */
export async function startSignIn(sql: Sql, it: Service, deviceKey: string, asker: Asker): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const challenge = await newChallenge(sql, it, 'sign_in', { device: hashOf(deviceKey), sessionId: null }, asker)
  const { generateAuthenticationOptions } = await webauthn()
  return generateAuthenticationOptions({ rpID: it.passkeys.domain, challenge, userVerification: 'required', timeout: 300_000 })
}

export async function signInWithPasskey(sql: Sql, it: Service, response: AuthenticationResponseJSON, deviceKey: string, asker: Asker): Promise<{ key: string }> {
  const device = hashOf(deviceKey)
  const challenge = await takeChallenge(sql, 'sign_in', { device, sessionId: null }, response.response.clientDataJSON)
  const used = await check(sql, it, response, challenge, asker.client)
  const { key, news } = await sql.begin(async tx => {
    // "It was not me" takes passkeys away under the same lock.
    await lock(tx, `account:${used.accountId}`)
    await count(tx, used)
    const [{ typed }] = await tx<{ typed: string }[]>`select typed from signin.account_email where account_id = ${used.accountId}`
    return enter(tx, { id: used.accountId, typed }, device, asker, 'passkey')
  })
  await tellOfDevice(it, news, asker)
  return { key }
}

const mine = (sql: Sql, session: Session) => sql<{ credential_id: Buffer; transports: string }[]>`
  select credential_id, transports from signin.passkey where account_id = ${session.accountId}`

const named = (rows: { credential_id: Buffer; transports: string }[]) => rows.map(p => ({
  id: p.credential_id.toString('base64url'), ...(p.transports ? { transports: p.transports.split(',') } : {}),
}))

/** "Is it you?" with a passkey of this account. */
export async function startConfirm(sql: Sql, it: Service, session: Session, asker: Asker): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const allowCredentials = named(await mine(sql, session))
  if (!allowCredentials.length) throw refused()
  const challenge = await newChallenge(sql, it, 'confirm', holder(session), asker)
  const { generateAuthenticationOptions } = await webauthn()
  return generateAuthenticationOptions({ rpID: it.passkeys.domain, challenge, allowCredentials, userVerification: 'required', timeout: 300_000 })
}

export async function confirmWithPasskey(sql: Sql, it: Service, session: Session, response: AuthenticationResponseJSON): Promise<void> {
  const challenge = await takeChallenge(sql, 'confirm', holder(session), response.response.clientDataJSON)
  const used = await check(sql, it, response, challenge, session.client, session.accountId)
  await sql.begin(async tx => {
    await lock(tx, `account:${session.accountId}`)
    await count(tx, used)
    await tx`update signin.session set proven_at = now(), proof = 'passkey' where id = ${session.id} and ended_at is null`
    await tx`insert into signin.security_event (account_id, session_id, kind) values (${session.accountId}, ${session.id}, 'confirmed')`
  })
}

/** What the browser makes a passkey with: for the person of the session, never
 *  for one the request names. The proof is asked for here; the challenge then
 *  belongs to this session, so its answer needs no other. */
export async function startPasskey(sql: Sql, it: Service, session: Session, asker: Asker): Promise<PublicKeyCredentialCreationOptionsJSON> {
  needFresh(session)
  const existing = await mine(sql, session)
  if (existing.length >= MOST) throw new Refusal('TOO_MANY_PASSKEYS')
  const [{ handle }] = await sql<{ handle: Buffer }[]>`
    update signin.account set passkey_handle = coalesce(passkey_handle, ${randomBytes(32)})
    where id = ${session.accountId} returning passkey_handle as handle`
  const { typed } = await addressOf(sql, session)
  const challenge = await newChallenge(sql, it, 'add', holder(session), asker)
  const { generateRegistrationOptions } = await webauthn()
  return generateRegistrationOptions({
    rpName: NAME, rpID: it.passkeys.domain, userID: new Uint8Array(handle), userName: typed, userDisplayName: typed, challenge,
    attestationType: 'none', supportedAlgorithmIDs: ALGORITHMS, excludeCredentials: named(existing), timeout: 300_000,
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
}

export async function addPasskey(sql: Sql, it: Service, session: Session, response: RegistrationResponseJSON, asker: Asker): Promise<{ id: string; name: string }> {
  const challenge = await takeChallenge(sql, 'add', holder(session), response.response.clientDataJSON)
  const { verifyRegistrationResponse } = await webauthn()
  const made = await verifyRegistrationResponse({
    response, expectedChallenge: challenge, expectedOrigin: originsFor(it, session.client), expectedRPID: it.passkeys.domain,
    requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS,
  }).catch(() => { throw refused() })
  if (!made.verified) throw refused()
  const { id, publicKey, counter, transports } = made.registrationInfo.credential
  const hints = (transports ?? []).filter(t => /^[a-z-]{1,20}$/.test(t)).slice(0, 8).join(',')

  return sql.begin(async tx => {
    await lock(tx, `account:${session.accountId}`)
    // "It was not me" may have ended the session while this one waited.
    const alive = await tx`select 1 from signin.session where id = ${session.id} and ended_at is null for update`
    if (!alive.length) throw new Refusal('SIGNED_OUT')
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from signin.passkey where account_id = ${session.accountId}`
    if (n >= MOST) throw new Refusal('TOO_MANY_PASSKEYS')
    const [added] = await tx<{ id: string; name: string }[]>`
      insert into signin.passkey (account_id, credential_id, public_key, counter, transports, name)
      values (${session.accountId}, ${Buffer.from(id, 'base64url')}, ${Buffer.from(publicKey)}, ${counter}, ${hints}, ${asker.deviceName})
      on conflict (credential_id) do nothing returning id, name`
    if (!added) throw refused()
    const key = await noteChange(tx, session.accountId, 'passkey_added')
    await tx`insert into signin.security_event (account_id, session_id, kind) values (${session.accountId}, ${session.id}, 'passkey_added')`
    // Inside: it opens the account for good, so its owner has to be told.
    try {
      await it.send(passkeyAddedMail((await addressOf(tx, session)).typed, asker, undoLink(it, key)))
    } catch (e) {
      console.error('Sign-in: the email was not sent.', e instanceof Error ? e.message : '')
      throw new Refusal('EMAIL_NOT_SENT')
    }
    return added
  })
}

export async function renamePasskey(sql: Sql, session: Session, id: string, input: string): Promise<void> {
  const name = plainWords(input)
  if (!name) throw new Refusal('NAME_NOT_VALID')
  await sql`update signin.passkey set name = ${name} where id = ${id} and account_id = ${session.accountId}`
}

/** The person may have lost the phone it is on, so it is gone at once, and no
 *  link brings it back: whoever holds it may be why it was removed. */
export async function removePasskey(sql: Sql, it: Service, session: Session, id: string, asker: Asker): Promise<void> {
  needFresh(session)
  const news = await sql.begin(async tx => {
    await lock(tx, `account:${session.accountId}`)
    const gone = await tx`delete from signin.passkey where id = ${id} and account_id = ${session.accountId} returning id`
    if (!gone.length) return null
    const key = await noteChange(tx, session.accountId, 'passkey_removed')
    await tx`insert into signin.security_event (account_id, session_id, kind) values (${session.accountId}, ${session.id}, 'passkey_removed')`
    return { to: (await addressOf(tx, session)).typed, undo: key }
  })
  if (news) {
    await it.send(passkeyRemovedMail(news.to, asker, undoLink(it, news.undo)))
      .catch(e => console.error('Sign-in: a removed passkey was not told about.', e instanceof Error ? e.message : ''))
  }
}
