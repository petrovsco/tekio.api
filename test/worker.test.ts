// @vitest-environment node
import { describe, it, expect } from 'vitest'
import worker from '../worker'

// The Cloudflare Worker in front of the API: every route and method reaches
// Hono as it came, with nothing listed by hand that could fall behind.

describe('the Cloudflare Worker', () => {
  it('answers with the API, over HTTPS only', async () => {
    const r = await worker.fetch(new Request('https://api.test/api/openapi.json'))
    expect(r.status).toBe(200)
    expect(r.headers.get('Strict-Transport-Security')).toBe('max-age=63072000')
    expect(Object.keys((await r.json()).paths)).toContain('/api/view/home')
  })

  it('sends plain HTTP to HTTPS', async () => {
    const r = await worker.fetch(new Request('http://api.test/api/start?a=1'))
    expect(r.status).toBe(308)
    expect(r.headers.get('Location')).toBe('https://api.test/api/start?a=1')
  })

  it('passes a write on, and refuses it without a token', async () => {
    const r = await worker.fetch(new Request('https://api.test/api/bodyweight', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"date":"2026-10-20","weight":70}',
    }))
    expect([400, 401]).toContain(r.status)
  })
})
