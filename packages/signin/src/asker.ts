// What a request says about who sends it, turned into words of our own. A
// stranger chooses the address, the user agent and the device's name, so
// nothing of theirs goes into somebody's mailbox as it came.
import { isIPv4, isIPv6 } from 'node:net'

export interface Asker {
  client: 'web' | 'app'
  /** The device's own key, when it has one already. */
  deviceKey: string | null
  deviceName: string
  place: string | null
  /** The client's address, from the server's own proxy. */
  address: string | null
}

/** An address as typed and as compared, or null when it is not one we take:
 *  plain ASCII only. Dots and `+tags` stay, they may be another mailbox. */
export function emailAddress(input: string): { typed: string; compared: string } | null {
  const typed = input.trim()
  if (typed.length > 254 || !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(typed)) return null
  if (/^\.|\.\.|\.@/.test(typed)) return null
  return { typed, compared: typed.toLowerCase() }
}

/** The network a limit counts: an IPv4 address, or an IPv6 /64, since one
 *  home or phone holds a whole /64 of those. */
export function networkOf(address: string | null): string {
  const a = address?.trim() ?? ''
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped && isIPv4(mapped[1])) return mapped[1]
  if (isIPv4(a)) return a
  if (!isIPv6(a)) return 'unknown'
  const [head, tail] = a.toLowerCase().split('%')[0].split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return full.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':') + '::/64'
}

const pick = (ua: string, names: [RegExp, string][]) => names.find(([re]) => re.test(ua))?.[1]

/** "Chrome, Windows" from a user agent, in our words only. */
export function browserName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? ''
  const browser = pick(ua, [
    [/Edg(A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'],
    [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
  ])
  const system = pick(ua, [
    [/Android/, 'Android'], [/iPhone|iPod/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'], [/Mac OS X|Macintosh/, 'Mac'], [/Linux/, 'Linux'],
  ])
  return [browser ?? 'A browser', system].filter(Boolean).join(', ')
}

/** A name or a place with everything but letters, digits and a few signs taken
 *  out: no line breaks, no links, nothing long. */
export function plainWords(text: string | null | undefined, max = 40): string | null {
  const clean = (text ?? '').normalize('NFC').replace(/[^\p{L}\p{N} ()'-]/gu, ' ').replace(/\s+/g, ' ').trim()
  return clean ? [...clean].slice(0, max).join('').trim() : null
}
