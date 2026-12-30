// The emailed code (RFC 0119, handover section 2): asking for one, and
// answering it.
import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { emailAddress, networkOf, type Asker } from './asker'
import { hashOf, hmacMatches, hmacOf, newCode, type HmacKeys } from './keys'
import { codeMail, type SendMail } from './mail'
import { Refusal } from './refusal'
import { openSession } from './sessions'

const TRIES = 5

/** Holds everybody else who wants the same thing until this transaction ends. */
const lock = (tx: TransactionSql, what: string) => tx`select pg_advisory_xact_lock(hashtextextended(${what}, 119))`

/** Sends a code to an address, whether or not it has an account, and returns
 *  what the device answers it with. */
export async function sendCode(
  sql: Sql, hmac: HmacKeys, send: SendMail, input: string, deviceKey: string, asker: Asker,
): Promise<{ id: string }> {
  const email = emailAddress(input)
  if (!email) throw new Refusal('EMAIL_NOT_VALID')
  const id = randomUUID()
  const code = newCode()
  const device = hashOf(deviceKey)
  const network = hmacOf(hmac, 'network', networkOf(asker.address))

  const to = await sql.begin(async tx => {
    // Always in this order, so two requests never wait for each other. Without
    // the locks many at once would all count before any had been written.
    await lock(tx, `address:${email.compared}`)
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
      insert into signin.email_challenge (id, purpose, typed, compared, code_hmac, device_hash, known_device, network_hmac)
      values (${id}, 'sign_in', ${email.typed}, ${email.compared},
        ${hmacOf(hmac, 'code', id, 'sign_in', email.compared, code)}, ${device}, ${n.known}, ${network})`
    // To the address the account holds, not to the spelling in the request.
    return n.stored ?? email.typed
  })

  try {
    await send(codeMail(to, code, asker))
  } catch (e) {
    console.error('Sign-in: the email was not sent.', e instanceof Error ? e.message : '')
    await sql`update signin.email_challenge set closed_at = now() where id = ${id}`
    throw new Refusal('EMAIL_NOT_SENT')
  }
  return { id }
}

/** Answers a code: the right one opens a session, and the account if there is
 *  none yet. */
export async function answerCode(
  sql: Sql, hmac: HmacKeys, id: string, input: string, deviceKey: string, asker: Asker,
): Promise<{ key: string }> {
  const device = hashOf(deviceKey)
  // The try is counted before the code is looked at, in one statement of its
  // own, so many answers at once get no more than five.
  const [c] = await sql<{ typed: string; compared: string; code_hmac: string; tries: number }[]>`
    update signin.email_challenge set tries = tries + 1
    where id = ${id} and purpose = 'sign_in' and device_hash = ${device}
      and closed_at is null and expires_at > now() and tries < ${TRIES}
    returning typed, compared, code_hmac, tries`
  if (!c) throw new Refusal('CODE_ENDED')
  if (!hmacMatches(hmac, c.code_hmac, 'code', id, 'sign_in', c.compared, input.replace(/[\s-]/g, ''))) {
    throw new Refusal('WRONG_CODE', { triesLeft: TRIES - c.tries })
  }

  return sql.begin(async tx => {
    // The address first, as in `sendCode`, or the two could wait for each
    // other. It also holds two devices that prove one new address at once.
    await lock(tx, `address:${c.compared}`)
    // Used once: of two right answers at once, one closes it.
    const closed = await tx`
      update signin.email_challenge set closed_at = now() where id = ${id} and closed_at is null returning id`
    if (!closed.length) throw new Refusal('CODE_ENDED')
    let [account] = await tx<{ id: string; status: string }[]>`
      select a.id, a.status from signin.account a join signin.account_email e on e.account_id = a.id
      where e.compared = ${c.compared}`
    if (!account) {
      ;[account] = await tx<{ id: string; status: string }[]>`insert into signin.account default values returning id, status`
      await tx`insert into signin.account_email (account_id, typed, compared) values (${account.id}, ${c.typed}, ${c.compared})`
      await tx`insert into signin.security_event (account_id, kind) values (${account.id}, 'account_created')`
    }
    if (account.status !== 'active') throw new Refusal('CODE_ENDED')
    return openSession(tx, account.id, device, asker)
  })
}
