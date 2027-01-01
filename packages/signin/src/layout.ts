// How every email looks (RFC 0119), in the app's own language
// (`tekio.rfcs/design-system.md`): paper ground, one card, hairlines, ink. The
// plain text and the HTML are made from the same words, so they cannot differ.

export interface Letter {
  /** What the card is about, in two or three words. */
  label: string
  /** The code, or what happened. */
  title: string
  isCode?: boolean
  says?: string[]
  facts?: [name: string, value: string][]
  then?: string[]
  /** In the plain text it is its address. */
  button?: { text: string; link: string; does: string }
  small?: string
}

export function asText({ title, says = [], facts = [], then = [], button, small }: Letter): string {
  return [
    title,
    ...says,
    facts.map(([name, value]) => `${name}: ${value}`).join('\n'),
    ...then,
    button && `If it was not you, open this link and press "${button.text}":\n${button.link}`,
    button?.does,
    small,
  ].filter(Boolean).join('\n\n') + '\n'
}

// On the public site, because the app's own addresses may stand behind a
// password. A PNG: Gmail shows no SVG.
const MARK = 'https://tekio.fyi/apple-touch-icon.png'
const SANS = "font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif"

const escaped = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const p = (text: string, style = 'margin:0 0 12px') => `<p class="ink" style="${SANS};font-size:15px;line-height:1.45;color:#1a1a1a;${style}">${escaped(text)}</p>`

const row = ([name, value]: [string, string]) => `<tr>
<td class="soft line" style="${SANS};border-top:1px solid #eeeeec;padding:10px 12px 10px 0;font-size:13px;color:#6b6b6b;vertical-align:top;white-space:nowrap">${escaped(name)}</td>
<td class="ink line" align="right" style="${SANS};border-top:1px solid #eeeeec;padding:10px 0;font-size:13px;color:#1a1a1a">${escaped(value)}</td>
</tr>`

/** Tables and inline styles, because that is what mailboxes keep. The dark
 *  colours are for the ones that ask; Gmail makes its own. */
export function asHtml(subject: string, { label, title, isCode, says = [], facts = [], then = [], button, small }: Letter): string {
  const below = [
    ...then.map(t => p(t)),
    button && p(`If it was not you, press the button, then "${button.text}" on the page it opens. ${button.does}`, 'margin:0 0 16px'),
    button && `<p style="margin:0"><a class="ink edge" href="${escaped(button.link)}" style="${SANS};display:inline-block;border:2px solid #1a1a1a;border-radius:3px;padding:11px 18px;font-size:15px;font-weight:600;color:#1a1a1a;text-decoration:none">${escaped(button.text)}</a></p>`,
    small && `<p class="soft" style="${SANS};margin:0;font-size:13px;line-height:1.45;color:#6b6b6b">${escaped(small)}</p>`,
  ].filter(Boolean).join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<title>${escaped(subject)}</title>
<style>
@media (prefers-color-scheme: dark) {
.paper { background: #242322 !important }
.card { background: #1f1f1f !important; border-color: #434341 !important }
.ink { color: #e8e8e8 !important }
.edge { border-color: #e8e8e8 !important }
.soft { color: #a9a9a9 !important }
.line { border-color: #353533 !important }
}
</style>
</head>
<body class="paper" style="margin:0;background:#faf9f7">
<table class="paper" role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#faf9f7"><tr><td align="center" style="padding:20px 14px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;text-align:left">
<tr><td style="padding:0 0 14px"><table role="presentation" cellspacing="0" cellpadding="0"><tr>
<td><img src="${MARK}" width="44" height="44" alt="" style="display:block;border:0;border-radius:7px"></td>
<td class="ink" style="${SANS};padding-left:10px;font-size:17px;font-weight:700;letter-spacing:.14em;color:#1a1a1a">TEKIŌ</td>
</tr></table></td></tr>
<tr><td class="card" style="background:#ffffff;border:1px solid #e2e2e0;border-radius:3px;padding:18px 16px">
<p style="${SANS};margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#8a8a8a">${escaped(label)}</p>
<p class="ink" style="${SANS};margin:0 0 16px;font-weight:700;color:#1a1a1a;${isCode ? 'font-size:34px;line-height:1.1;letter-spacing:.04em;white-space:nowrap' : 'font-size:19px;line-height:1.25;letter-spacing:-.01em'}">${escaped(title)}</p>
${says.map(t => p(t)).join('\n')}
${facts.length ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
${facts.map(row).join('\n')}
</table>` : ''}
${below && `<div class="line" style="border-top:1px solid #eeeeec;padding-top:12px">
${below}
</div>`}
</td></tr>
</table>
</td></tr></table>
</body>
</html>
`
}
