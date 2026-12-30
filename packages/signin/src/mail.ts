// The emails. Plain text, no links in the code's one: scanners open links, and
// people should not learn to press them. The subject never holds the code,
// because a locked phone shows it.
import type { Asker } from './asker'

export interface Mail { to: string; subject: string; text: string }
export type SendMail = (mail: Mail) => Promise<void>

const where = (a: Pick<Asker, 'deviceName' | 'place'>) => a.deviceName + (a.place ? `, near ${a.place}` : '')

/** An app names its own device, so a stranger could write a line to somebody
 *  there. The code's email leaves the name out: only the owner has seen it. */
const asking = (a: Asker) => where(a.client === 'app' ? { ...a, deviceName: 'the Tekiō app' } : a)

export const codeMail = (to: string, code: string, asker: Asker): Mail => ({
  to,
  subject: 'Your Tekiō sign-in code',
  text: `${code.slice(0, 4)} ${code.slice(4)}

Type this code in Tekiō to sign in. It works for 10 minutes, once, and only on the device that asked for it.

Asked from: ${asking(asker)}

If it was not you, do nothing. Nobody gets in without the code. Never give it to anyone who asks for it.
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
