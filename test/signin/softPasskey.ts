// A passkey made of software, for the sign-in's tests. It answers like a phone
// would, and lies wherever a test tells it to.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest()
const number = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); b.writeUIntBE(n, 0, bytes); return b }
const bytes = (b: Buffer) => Buffer.concat([Buffer.from([0x59]), number(b.length, 2), b])
const text = (t: string) => Buffer.concat([Buffer.from([0x60 + t.length]), Buffer.from(t)])

export interface Lie {
  origin?: string
  domain?: string
  /** What the person did: nothing, or a touch without a finger, face or lock. */
  verified?: boolean
  challenge?: string
  handle?: string | null
  counter?: number
  type?: string
  /** Signs with another key. */
  forged?: boolean
}
export interface Asked { challenge: string; user?: { id: string }; rp?: { id: string }; rpId?: string }

export class SoftPasskey {
  readonly id = randomBytes(16)
  counter = 0
  handle = ''
  private readonly key: KeyObject
  private readonly cose: Buffer
  private readonly site: string

  constructor(site: string, kind: 'ES256' | 'RS256' = 'ES256') {
    this.site = site
    if (kind === 'ES256') {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      const { x, y } = publicKey.export({ format: 'jwk' })
      this.key = privateKey
      this.cose = Buffer.concat([
        Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(y!, 'base64url'),
      ])
    } else {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
      this.key = privateKey
      this.cose = Buffer.concat([
        Buffer.from('a401030339010020', 'hex'), bytes(Buffer.from(publicKey.export({ format: 'jwk' }).n!, 'base64url')), Buffer.from('2143010001', 'hex'),
      ])
    }
  }

  private said(type: string, asked: Asked, lie: Lie) {
    return Buffer.from(JSON.stringify({
      type: lie.type ?? type, challenge: lie.challenge ?? asked.challenge, origin: lie.origin ?? this.site, crossOrigin: false,
    }))
  }

  private about(domain: string, lie: Lie, made?: Buffer) {
    const flags = 0x01 | (lie.verified === false ? 0 : 0x04) | (made ? 0x40 : 0)
    return Buffer.concat([sha256(lie.domain ?? domain), Buffer.from([flags]), number(lie.counter ?? this.counter, 4), made ?? Buffer.alloc(0)])
  }

  private get named() {
    return { id: this.id.toString('base64url'), rawId: this.id.toString('base64url'), type: 'public-key', clientExtensionResults: {} }
  }

  /** What a browser gives back after making this one. */
  make(asked: Asked, lie: Lie = {}) {
    this.handle = asked.user!.id
    const data = this.about(asked.rp!.id, lie, Buffer.concat([Buffer.alloc(16), number(this.id.length, 2), this.id, this.cose]))
    const attestationObject = Buffer.concat([
      Buffer.from([0xa3]), text('fmt'), text('none'), text('attStmt'), Buffer.from([0xa0]), text('authData'), bytes(data),
    ])
    return {
      ...this.named,
      response: {
        clientDataJSON: this.said('webauthn.create', asked, lie).toString('base64url'),
        attestationObject: attestationObject.toString('base64url'), transports: ['internal', 'hybrid', 'No, <b>this</b>'],
      },
    }
  }

  /** What a browser gives back after a finger on it. */
  answer(asked: Asked, lie: Lie = {}) {
    const said = this.said('webauthn.get', asked, lie)
    const data = this.about(asked.rpId!, lie)
    const key = lie.forged ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey : this.key
    const handle = lie.handle === undefined ? this.handle : lie.handle
    return {
      ...this.named,
      response: {
        clientDataJSON: said.toString('base64url'), authenticatorData: data.toString('base64url'),
        signature: sign('sha256', Buffer.concat([data, sha256(said)]), key).toString('base64url'),
        ...(handle === null ? {} : { userHandle: handle }),
      },
    }
  }
}
