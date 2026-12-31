// The emailed code (RFC 0119, handover section 2): sending one, and answering
// it. A code signs in, or confirms who is there, or proves a new address.
import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { emailAddress, networkOf, type Asker } from './asker'
import { isHeld, noteChange, undoLink } from './changes'
import { hashOf, hmacMatches, hmacOf, newCode, type HmacKeys } from './keys'
import { codeMail, newDeviceMail } from './mail'
import { Refusal } from './refusal'
import { lock, lockAddresses, type Service } from './service'
import { openSession } from './sessions'

const TRIES = 5

export type Purpose = 'sign_in' | 'confirm' | 'change_email'

/** Who may answer a code: the device that asked and, for the two that are
 *  about an account, the session it asked in. */
interface Holder { device: Buffer; sessionId: string | null }

/** Sends a code to an address, whether or not it has an account, and returns
 *  what the device answers it with. */
export async function sendCode(sql: Sql, it: Service, input: string, deviceKey: string, asker: Asker): Promise<{ id: string }> {
  const email = emailAddress(input)
  if (!email) throw new Refusal('EMAIL_NOT_VALID')
  return issueCode(sql, it, 'sign_in', email, { device: hashOf(deviceKey), sessionId: null }, asker)
}

export async function issueCode(
  sql: Sql, { hmac, send }: Service, purpose: Purpose, email: { typed: string; compared: string },
  { device, sessionId }: Holder, asker: Asker,
): Promise<{ id: string }> {
  const id = randomUUID()
  const code = newCode()
  const network = hmacOf(hmac, 'network', networkOf(asker.address))

  const to = await sql.begin(async tx => {
    // Without the locks many at once would all count before any was written.
    await lockAddresses(tx, email.compared)
    await lock(tx, `network:${network}`)
    // One query, the same for every address, so neither the answer nor its
    // time tells whether there is an account.
    const [n] = await tx<{
      stored: string | null; known: boolean; minute: number | null; hour: number; hour_wait: number | null
      net: number; net_wait: number | null; strange: number; strange_wait: number | null
    }[]>`
      with asked as (
        select *, compared = ${email.compared} as same, device_hash = ${device} as mine, network_hmac = ${network} as near
        from signin.email_challenge
        where created_at > now() - interval '1 day' and (compared = ${email.compared} or network_hmac = ${network})
      ), counted as (
        select
          ceil(extract(epoch from max(created_at) filter (where same and mine) + interval '1 minute' - now()))::int as minute,
          count(*) filter (where same and mine and created_at > now() - interval '1 hour')::int as hour,
          ceil(extract(epoch from min(created_at) filter (where same and mine and created_at > now() - interval '1 hour') + interval '1 hour' - now()))::int as hour_wait,
          count(*) filter (where near and created_at > now() - interval '1 hour')::int as net,
          ceil(extract(epoch from min(created_at) filter (where near and created_at > now() - interval '1 hour') + interval '1 hour' - now()))::int as net_wait,
          count(*) filter (where same and not known_device)::int as strange,
          ceil(extract(epoch from min(created_at) filter (where same and not known_device) + interval '1 day' - now()))::int as strange_wait
        from asked
      )
      select counted.*,
        (select typed from signin.account_email where compared = ${email.compared}) as stored,
        exists (
          select from signin.session s join signin.account_email e using (account_id)
          where e.compared = ${email.compared} and s.device_hash = ${device}
        ) as known
      from counted`
    const wait = Math.max(
      n.minute ?? 0,
      n.hour >= 5 ? n.hour_wait! : 0,
      n.net >= 30 ? n.net_wait! : 0,
      // The owner's own devices are not held back by what strangers used up.
      !n.known && n.strange >= 20 ? n.strange_wait! : 0,
    )
    if (wait > 0) throw new Refusal('TOO_MANY_CODES', { waitSeconds: wait })

    await tx`update signin.email_challenge set closed_at = now() where device_hash = ${device} and closed_at is null`
    await tx`
      insert into signin.email_challenge (id, purpose, typed, compared, code_hmac, device_hash, session_id, known_device, network_hmac)
      values (${id}, ${purpose}, ${email.typed}, ${email.compared},
        ${hmacOf(hmac, 'code', id, purpose, email.compared, code)}, ${device}, ${sessionId}, ${n.known}, ${network})`
    // To the address the account holds, not to the spelling in the request.
    return n.stored ?? email.typed
  })

  try {
    await send(codeMail(purpose, to, code, asker))
  } catch (e) {
    console.error('Sign-in: the email was not sent.', e instanceof Error ? e.message : '')
    await sql`update signin.email_challenge set closed_at = now() where id = ${id}`
    throw new Refusal('EMAIL_NOT_SENT')
  }
  return { id }
}

/** Counts a try and looks at the code. Returns the address it proved; the
 *  caller uses the code up with `useUp`, in the transaction of what it is for. */
export async function tryCode(
  sql: Sql, hmac: HmacKeys, purpose: Purpose, id: string, input: string, { device, sessionId }: Holder,
): Promise<{ typed: string; compared: string }> {
  // The try is counted before the code is looked at, in one statement of its
  // own, so many answers at once get no more than five.
  const [c] = await sql<{ typed: string; compared: string; code_hmac: string; tries: number }[]>`
    update signin.email_challenge set tries = tries + 1
    where id = ${id} and purpose = ${purpose} and device_hash = ${device} and session_id is not distinct from ${sessionId}::uuid
      and closed_at is null and expires_at > now() and tries < ${TRIES}
    returning typed, compared, code_hmac, tries`
  if (!c) throw new Refusal('CODE_ENDED')
  if (!hmacMatches(hmac, c.code_hmac, 'code', id, purpose, c.compared, input.replace(/[\s-]/g, ''))) {
    throw new Refusal('WRONG_CODE', { triesLeft: TRIES - c.tries })
  }
  return c
}

/** Used once: of two right answers at once, one closes it. */
export async function useUp(tx: TransactionSql, id: string): Promise<void> {
  const closed = await tx`
    update signin.email_challenge set closed_at = now() where id = ${id} and closed_at is null returning id`
  if (!closed.length) throw new Refusal('CODE_ENDED')
}

/** Answers a sign-in code: the right one opens a session, and the account if
 *  there is none yet. */
export async function answerCode(
  sql: Sql, it: Service, id: string, input: string, deviceKey: string, asker: Asker,
): Promise<{ key: string }> {
  const device = hashOf(deviceKey)
  const c = await tryCode(sql, it.hmac, 'sign_in', id, input, { device, sessionId: null })

  const { key, news } = await sql.begin(async tx => {
    // It also holds two devices that prove one new address at once.
    await lockAddresses(tx, c.compared)
    await useUp(tx, id)
    const [found] = await tx<{ id: string; status: string; typed: string; seen: boolean }[]>`
      select a.id, a.status, e.typed, exists (
        select from signin.session s
        where s.account_id = a.id and s.device_hash = ${device} and s.ended_why is distinct from 'undone'
      ) as seen
      from signin.account a join signin.account_email e on e.account_id = a.id
      where e.compared = ${c.compared}`
    if (found) {
      if (found.status !== 'active') throw new Refusal('CODE_ENDED')
      const opened = await openSession(tx, found.id, device, asker)
      return { ...opened, news: found.seen ? null : { to: found.typed, undo: await noteChange(tx, found.id, 'new_device') } }
    }
    // An account was moved away from this address and can still come back to it.
    if (await isHeld(tx, c.compared)) throw new Refusal('EMAIL_TAKEN')
    const [made] = await tx<{ id: string }[]>`insert into signin.account default values returning id`
    await tx`insert into signin.account_email (account_id, typed, compared) values (${made.id}, ${c.typed}, ${c.compared})`
    await tx`insert into signin.security_event (account_id, kind) values (${made.id}, 'account_created')`
    return { ...await openSession(tx, made.id, device, asker), news: null }
  })

  // The person is in, whether or not the email goes out.
  if (news) {
    await it.send(newDeviceMail(news.to, asker, undoLink(it, news.undo)))
      .catch(e => console.error('Sign-in: a new device was not told about.', e instanceof Error ? e.message : ''))
  }
  return { key }
}
