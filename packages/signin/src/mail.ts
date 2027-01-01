// The emails. Plain text, no links in the codes' ones: scanners open links, and
// people should not learn to press them. The subject never holds the code,
// because a locked phone shows it.
import type { Asker } from './asker'
import type { Purpose } from './codes'

export interface Mail { to: string; subject: string; text: string }
export type SendMail = (mail: Mail) => Promise<void>

const where = (a: Pick<Asker, 'deviceName' | 'place'>) => a.deviceName + (a.place ? `, near ${a.place}` : '')

/** An app names its own device, so a stranger could write a line to somebody
 *  there. The code's email leaves the name out: only the owner has seen it. */
const asking = (a: Asker) => where(a.client === 'app' ? { ...a, deviceName: 'the Tekiō app' } : a)

const CODE = {
  sign_in: {
    subject: 'Your Tekiō sign-in code',
    does: 'sign in',
    not: 'If it was not you, do nothing. Nobody gets in without the code.',
  },
  confirm: {
    subject: 'Your Tekiō code to confirm it is you',
    does: 'confirm that it is you',
    // Only somebody who is signed in can ask for this one.
    not: 'If it was not you, somebody else is signed in to your account. Open My account in Tekiō and sign that device out.',
  },
  change_email: {
    subject: 'Your Tekiō code for a new address',
    does: 'use this address for a Tekiō account',
    not: 'If it was not you, do nothing. The address is not used without the code.',
  },
} as const satisfies Record<Purpose, object>

export const codeMail = (purpose: Purpose, to: string, code: string, asker: Asker): Mail => ({
  to,
  subject: CODE[purpose].subject,
  text: `${code.slice(0, 4)} ${code.slice(4)}

Type this code in Tekiō to ${CODE[purpose].does}. It works for 10 minutes, once, and only on the device that asked for it.

Asked from: ${asking(asker)}

${CODE[purpose].not} Never give the code to anyone who asks for it.
`,
})

const notMe = (link: string, back = 'takes this back with every change to the account after it') => `If it was not you, open this link and press "It was not me":
${link}

It signs every device out, removes the passkeys added in the last week, and ${back}. It works once, for 7 days.
`

export const newDeviceMail = (to: string, asker: Asker, link: string): Mail => ({
  to,
  subject: 'A new device signed in to your Tekiō account',
  text: `Device: ${asking(asker)}

If it was you, there is nothing to do.

${notMe(link)}`,
})

/** To the address from before the change, which is the owner's for certain. */
export const emailChangedMail = (to: string, asker: Asker, link: string): Mail => ({
  to,
  subject: 'Your Tekiō account has a new email address',
  text: `Your Tekiō account was moved from this address to another one. Codes go there from now on, and every other device was signed out.

Changed from: ${asking(asker)}

If it was you, there is nothing to do.

${notMe(link)}`,
})

export const passkeyAddedMail = (to: string, asker: Asker, link: string): Mail => ({
  to,
  subject: 'A passkey was added to your Tekiō account',
  text: `Whoever holds this passkey can sign in to your account with a finger, a face or a screen lock.

Added from: ${asking(asker)}

If it was you, there is nothing to do.

${notMe(link)}`,
})

export const passkeyRemovedMail = (to: string, asker: Asker, link: string): Mail => ({
  to,
  subject: 'A passkey was removed from your Tekiō account',
  text: `It no longer opens your account. A code to this address still does.

Removed from: ${asking(asker)}

If it was you, there is nothing to do.

${notMe(link, 'takes back every change to the account after this one. The passkey itself does not come back; add it again once you are in')}`,
})

export const deletedMail = (to: string): Mail => ({
  to,
  subject: 'Your Tekiō account was deleted',
  text: `Your Tekiō account and everything in it were deleted, as you asked. This cannot be taken back.

If it was not you, somebody could use a device you were signed in on, or read your email. Change the password of your mailbox.
`,
})

export const copiedMail = (to: string, device: { deviceName: string; place: string | null }): Mail => ({
  to,
  subject: 'We signed a device out of your Tekiō account',
  text: `An old key of one of your devices was used again, which can mean that somebody copied it. We ended that sign-in for everyone who had it.

Device: ${where(device)}

Sign in again on that device to go on. If this happens again, check the device for software you do not know.
`,
})

/** Sends through Brevo's transactional API. Its own log keeps the subject, one
 *  more reason the code is not in it. */
export function brevo(apiKey: string, from: { name: string; email: string }, fetchFn: typeof fetch = fetch): SendMail {
  return async ({ to, subject, text }) => {
    const res = await fetchFn('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sender: from, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`Brevo answered ${res.status}`)
  }
}
