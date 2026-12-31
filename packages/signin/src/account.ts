// What changes the account (RFC 0119, handover sections 5 and 6). Each needs a
// proof from the last 10 minutes that it is the person, not only a session.
import type { Sql, TransactionSql } from 'postgres'
import { emailAddress, type Asker } from './asker'
import { isHeld, noteChange, undoLink } from './changes'
import { issueCode, tryCode, useUp } from './codes'
import { deletedMail, emailChangedMail } from './mail'
import { Refusal } from './refusal'
import { lock, lockAddresses, type Service } from './service'
import type { Session } from './sessions'

export const needFresh = (session: Session) => { if (!session.fresh) throw new Refusal('FRESH_SIGN_IN_NEEDED') }

const holder = (session: Session) => ({ device: session.device, sessionId: session.id })

export const addressOf = async (sql: Sql | TransactionSql, session: Session) =>
  (await sql<{ typed: string; compared: string }[]>`
    select typed, compared from signin.account_email where account_id = ${session.accountId}`)[0]

/** "Is it you?": a code to the account's own address, never to one the request
 *  names. */
export async function sendConfirmCode(sql: Sql, it: Service, session: Session, asker: Asker): Promise<{ id: string }> {
  return issueCode(sql, it, 'confirm', await addressOf(sql, session), holder(session), asker)
}

export async function confirm(sql: Sql, it: Service, session: Session, id: string, input: string): Promise<void> {
  await tryCode(sql, it.hmac, 'confirm', id, input, holder(session))
  await sql.begin(async tx => {
    await useUp(tx, id)
    await tx`update signin.session set proven_at = now(), proof = 'code' where id = ${session.id} and ended_at is null`
    await tx`insert into signin.security_event (account_id, session_id, kind) values (${session.accountId}, ${session.id}, 'confirmed')`
  })
}

/** A code to the new address. The proof is asked for here, before anything is
 *  sent; the code then belongs to this session, so its answer needs no other. */
export async function sendChangeCode(sql: Sql, it: Service, session: Session, input: string, asker: Asker): Promise<{ id: string }> {
  needFresh(session)
  const email = emailAddress(input)
  if (!email) throw new Refusal('EMAIL_NOT_VALID')
  // Their own address: no secret from them, and nothing to change.
  if (email.compared === (await addressOf(sql, session)).compared) throw new Refusal('EMAIL_TAKEN')
  return issueCode(sql, it, 'change_email', email, holder(session), asker)
}

/** Moves the account to the address the code proved, and signs every other
 *  device out. */
export async function changeEmail(sql: Sql, it: Service, session: Session, id: string, input: string, asker: Asker): Promise<void> {
  const next = await tryCode(sql, it.hmac, 'change_email', id, input, holder(session))
  await sql.begin(async tx => {
    await lock(tx, `account:${session.accountId}`)
    const old = await addressOf(tx, session)
    await lockAddresses(tx, old.compared, next.compared)
    await useUp(tx, id)
    // "It was not me" may have ended the session while this one waited.
    const alive = await tx`select 1 from signin.session where id = ${session.id} and ended_at is null for update`
    if (!alive.length) throw new Refusal('SIGNED_OUT')
    const used = await tx`select 1 from signin.account_email where compared = ${next.compared}`
    // Said only now: whoever typed the code reads that mailbox.
    if (used.length || await isHeld(tx, next.compared, session.accountId)) throw new Refusal('EMAIL_TAKEN')

    await tx`
      update signin.account_email set typed = ${next.typed}, compared = ${next.compared}, verified_at = now()
      where account_id = ${session.accountId}`
    await tx`
      update signin.session set ended_at = now(), ended_why = 'email_changed'
      where account_id = ${session.accountId} and id <> ${session.id} and ended_at is null`
    const key = await noteChange(tx, session.accountId, 'email', old)
    await tx`insert into signin.security_event (account_id, session_id, kind) values (${session.accountId}, ${session.id}, 'email_changed')`
    // Inside, so that no account is moved without its owner being told.
    try {
      await it.send(emailChangedMail(old.typed, asker, undoLink(it, key)))
    } catch (e) {
      console.error('Sign-in: the email was not sent.', e instanceof Error ? e.message : '')
      throw new Refusal('EMAIL_NOT_SENT')
    }
  })
}

/** Deletes the account and every row filed under it, at once and for good. */
export async function deleteAccount(sql: Sql, it: Service, session: Session): Promise<void> {
  needFresh(session)
  const { typed } = await sql.begin(async tx => {
    await lock(tx, `account:${session.accountId}`)
    const email = await addressOf(tx, session)
    // Gone already, by another of the person's own requests.
    if (!email) throw new Refusal('SIGNED_OUT')
    await lockAddresses(tx, email.compared)
    // The database looks the proof up once more, by itself.
    const [{ done }] = await tx<{ done: boolean }[]>`select signin.delete_account(${session.id}) as done`
    if (!done) throw new Refusal('FRESH_SIGN_IN_NEEDED')
    return email
  })
  await it.send(deletedMail(typed)).catch(() => {})
}
