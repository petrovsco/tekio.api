// The emails. No links in the codes' ones: scanners open links, and people
// should not learn to press them. The subject never holds the code, because a
// locked phone shows it.
import type { Asker } from './asker'
import type { Purpose } from './codes'
import { asHtml, asText, type Letter } from './layout'

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
  /** Somebody asked for this one and waits for it. */
  isAskedFor?: boolean
}
export type SendMail = (mail: Mail) => Promise<void>

const mail = (to: string, subject: string, letter: Letter): Mail => ({ to, subject, text: asText(letter), html: asHtml(subject, letter) })

/** An app names its own device, so a stranger could write a line to somebody
 *  there. Only the owner sees that name, in the account. */
const deviceOf = (a: Asker) => a.client === 'app' ? 'the Tekiō app' : a.deviceName

const facts = (what: string, name: string, place: string | null): [string, string][] => [[what, name], ...(place ? [['Near', place] as [string, string]] : [])]

const NEVER = 'Never give it to anyone who asks.'
const CODE = {
  sign_in: {
    subject: 'Your Tekiō sign-in code',
    label: 'Sign-in code',
    does: 'sign in',
    small: `If it was not you, do nothing. Nobody gets in without the code. ${NEVER}`,
  },
  confirm: {
    subject: 'Your Tekiō code to confirm it is you',
    label: 'Code to confirm it is you',
    does: 'confirm that it is you',
    // Only somebody who is signed in can ask for this one.
    then: ['If it was not you, somebody else is signed in to your account. Open My account in Tekiō and sign that device out.'],
    small: `The code is for you only. ${NEVER}`,
  },
  change_email: {
    subject: 'Your Tekiō code for a new address',
    label: 'Code for a new address',
    does: 'use this address for a Tekiō account',
    small: `If it was not you, do nothing. The address is not used without the code. ${NEVER}`,
  },
} as const satisfies Record<Purpose, object>

export function codeMail(purpose: Purpose, to: string, code: string, asker: Asker): Mail {
  const { subject, label, does, small, ...rest } = CODE[purpose]
  return {
    ...mail(to, subject, {
      label,
      title: `${code.slice(0, 4)} ${code.slice(4)}`,
      isCode: true,
      says: [`Type this code in Tekiō to ${does}. It works once, only on the device that asked for it.`],
      facts: [['Works for', '10 minutes'], ['Asked from', deviceOf(asker) + (asker.place ? `, near ${asker.place}` : '')]],
      then: 'then' in rest ? [...rest.then] : [],
      small,
    }),
    isAskedFor: true,
  }
}

const IF_YOU = ['If it was you, there is nothing to do.']
const notMe = (link: string, back = 'takes this back with every change to the account after it') => ({
  text: 'It was not me', link,
  does: `It signs every device out, removes the passkeys added in the last week, and ${back}. It works once, for 7 days.`,
})

export const newDeviceMail = (to: string, asker: Asker, link: string): Mail => mail(to, 'A new device signed in to your Tekiō account', {
  label: 'New device',
  title: 'A new device signed in to your account',
  facts: facts('Device', deviceOf(asker), asker.place),
  then: IF_YOU,
  button: notMe(link),
})

/** To the address from before the change, which is the owner's for certain. */
export const emailChangedMail = (to: string, asker: Asker, link: string): Mail => mail(to, 'Your Tekiō account has a new email address', {
  label: 'New address',
  title: 'Your account has a new email address',
  says: ['Your Tekiō account was moved from this address to another one. Codes go there from now on, and every other device was signed out.'],
  facts: facts('Changed from', deviceOf(asker), asker.place),
  then: IF_YOU,
  button: notMe(link),
})

export const passkeyAddedMail = (to: string, asker: Asker, link: string): Mail => mail(to, 'A passkey was added to your Tekiō account', {
  label: 'New passkey',
  title: 'A passkey was added to your account',
  says: ['Whoever holds this passkey can sign in to your account with a finger, a face or a screen lock.'],
  facts: facts('Added from', deviceOf(asker), asker.place),
  then: IF_YOU,
  button: notMe(link),
})

export const passkeyRemovedMail = (to: string, asker: Asker, link: string): Mail => mail(to, 'A passkey was removed from your Tekiō account', {
  label: 'Passkey removed',
  title: 'A passkey was removed from your account',
  says: ['It no longer opens your account. A code to this address still does.'],
  facts: facts('Removed from', deviceOf(asker), asker.place),
  then: IF_YOU,
  button: notMe(link, 'takes back every change to the account after this one. The passkey itself does not come back; add it again once you are in'),
})

export const deletedMail = (to: string): Mail => mail(to, 'Your Tekiō account was deleted', {
  label: 'Account deleted',
  title: 'Your account was deleted',
  says: ['Your Tekiō account and everything in it were deleted, as you asked. This cannot be taken back.'],
  then: ['If it was not you, somebody could use a device you were signed in on, or read your email. Change the password of your mailbox.'],
})

export const copiedMail = (to: string, { deviceName, place }: { deviceName: string; place: string | null }): Mail => mail(to, 'We signed a device out of your Tekiō account', {
  label: 'Signed out',
  title: 'We signed a device out of your account',
  says: ['An old key of one of your devices was used again, which can mean that somebody copied it. We ended that sign-in for everyone who had it.'],
  facts: facts('Device', deviceName, place),
  then: ['Sign in again on that device to go on. If this happens again, check the device for software you do not know.'],
})

const BREVO = 'https://api.brevo.com/v3/smtp'

/** Sends through Brevo's transactional API. Its own log keeps the subject, one
 *  more reason the code is not in it. */
export function brevo(apiKey: string, from: { name: string; email: string }, fetchFn: typeof fetch = fetch): SendMail {
  const headers = { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' }

  /** Brevo puts an "Unsubscribe" on every email, and whoever presses it gets no
   *  code any more, with no error for us to see. Asking for a code takes that
   *  back. The same call for every address, so its time tells nothing. */
  async function unblock(email: string): Promise<void> {
    try {
      const res = await fetchFn(`${BREVO}/blockedContacts/${encodeURIComponent(email)}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(3_000) })
      // 404: it was not blocked, which is nearly always.
      if (!res.ok && res.status !== 404) console.error(`Sign-in: Brevo answered ${res.status} to an unblock.`)
    } catch {
      console.error('Sign-in: Brevo did not answer an unblock.')
    }
  }

  return async ({ to, subject, text, html, isAskedFor }) => {
    if (isAskedFor) await unblock(to)
    const res = await fetchFn(`${BREVO}/email`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sender: from,
        // No record of who opened what, where the Brevo account has that choice on.
        to: [{ email: to, contactPixelTrackingConsent: false }],
        subject, textContent: text, htmlContent: html,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`Brevo answered ${res.status}`)
  }
}
