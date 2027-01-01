// The emails' two forms and the way they are sent (RFC 0119).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asHtml, asText } from '../../packages/signin/src/layout'
import { brevo, codeMail, copiedMail, deletedMail, emailChangedMail, newDeviceMail, passkeyAddedMail, passkeyRemovedMail } from '../../packages/signin/src/mail'
import type { Asker } from '../../packages/signin/src/asker'

const TO = 'some+one@example.test'
const LINK = 'https://app.test/undo#key_123'
const asker: Asker = { client: 'web', deviceKey: null, deviceName: 'Chrome, Linux', place: 'Sofia BG', address: null }
const codes = (['sign_in', 'confirm', 'change_email'] as const).map(purpose => codeMail(purpose, TO, '48216073', asker))
const undoable = [newDeviceMail, emailChangedMail, passkeyAddedMail, passkeyRemovedMail].map(make => make(TO, asker, LINK))
const all = [...codes, ...undoable, deletedMail(TO), copiedMail(TO, asker)]

/** What a person reads of the HTML. */
const read = (html: string) => html.replace(/<style>[\s\S]*?<\/style>|<title>.*?<\/title>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ')

describe('the emails', () => {
  it('say the same in both forms', () => {
    for (const m of all) {
      const seen = read(m.html)
      const lines = m.text.split('\n').filter(l => l && !l.startsWith('https:') && !l.startsWith('If it was not you, open this link'))
      for (const line of lines) expect(seen, m.subject).toContain(line.replace(/^([A-Z][a-z]+(?: [a-z]+)?): /, '$1 '))
    }
  })

  it('hold no link beside a code, and never the code in the subject', () => {
    for (const m of codes) {
      expect(m.text.startsWith('4821 6073\n')).toBe(true)
      expect(read(m.html)).toContain('4821 6073')
      expect(m.html).not.toMatch(/<a |href/)
      expect(m.text).not.toMatch(/https?:/)
      expect(m.subject).not.toMatch(/\d/)
    }
  })

  it('load nothing but the mark', () => {
    for (const m of all) {
      expect([...m.html.matchAll(/src="([^"]+)"/g)].map(x => x[1])).toEqual(['https://tekio.fyi/apple-touch-icon.png'])
      expect(m.html).not.toMatch(/url\(|<script|<link/)
    }
  })

  it('lead to the undo in both forms', () => {
    for (const m of undoable) {
      expect(m.html).toContain(`href="${LINK}"`)
      expect(m.text).toContain(`\n${LINK}\n`)
    }
  })

  it('leave out what is not known', () => {
    const m = newDeviceMail(TO, { ...asker, place: null }, LINK)
    expect(m.text + read(m.html)).not.toMatch(/Near|null|undefined/)
  })

  it('show a value as words, never as markup', () => {
    const bad = `<img src=x onerror="a('b')">&`
    const letter = { label: bad, title: bad, says: [bad], facts: [[bad, bad]] as [string, string][], then: [bad], small: bad, button: { text: bad, link: `https://app.test/"${bad}`, does: bad } }
    const html = asHtml(bad, letter)
    expect(html.match(/<img/g)).toHaveLength(1)
    expect(html).not.toContain('onerror="')
    expect(read(html)).toContain(bad)
    expect(asText(letter)).toContain(bad)
  })
})

describe('sending through Brevo', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const sender = (answer: (method: string) => Response | Promise<Response>) => {
    const calls: { method: string; url: string; body?: Record<string, unknown> }[] = []
    const send = brevo('k', { name: 'Tekiō', email: 'no-reply@mail.test' }, async (url, init) => {
      calls.push({ method: init!.method!, url: String(url), body: init!.body ? JSON.parse(String(init!.body)) : undefined })
      return answer(init!.method!)
    })
    return { calls, send }
  }

  it('lifts an "Unsubscribe" before a code, and only then', async () => {
    const { calls, send } = sender(m => new Response(null, { status: m === 'DELETE' ? 404 : 201 }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await send(codes[0])
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'DELETE https://api.brevo.com/v3/smtp/blockedContacts/some%2Bone%40example.test',
      'POST https://api.brevo.com/v3/smtp/email',
    ])
    expect(calls[1].body).toMatchObject({
      to: [{ email: TO, contactPixelTrackingConsent: false }], subject: codes[0].subject, textContent: codes[0].text, htmlContent: codes[0].html,
    })
    calls.length = 0
    for (const m of all.slice(codes.length)) await send(m)
    expect(new Set(calls.map(c => c.method))).toEqual(new Set(['POST']))
    expect(logged).not.toHaveBeenCalled()
  })

  it('sends the code when the unblock fails, and logs no address', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const fail of [() => new Response(null, { status: 403 }), () => Promise.reject(new Error(`no route to ${TO}`))]) {
      const { calls, send } = sender(m => m === 'DELETE' ? fail() : new Response(null, { status: 201 }))
      await send(codes[0])
      expect(calls).toHaveLength(2)
    }
    expect(logged).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/example\.test/)
  })

  it('fails when the email itself was refused', async () => {
    const { send } = sender(m => new Response(null, { status: m === 'DELETE' ? 204 : 400 }))
    await expect(send(codes[0])).rejects.toThrow('400')
  })
})
