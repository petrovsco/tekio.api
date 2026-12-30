import { describe, it, expect } from 'vitest'
import { fmtDate, profileView, type CardioEntry, type SleepEntry, type UserProfile } from '@tekio/core'

// RFC 0118 step 4: Profile, written once for every client. Every number below
// is invented.

const ON = '2026-09-06'
const PROFILE: UserProfile = {
  weekStartDay: 'monday', hrMaxStored: null, hrMaxSource: null, birthDate: null, readinessMethod: null,
}
const ride = (id: string, date: string, maxHr: number): CardioEntry =>
  ({ id, date, type: 'Cycling', duration: 40, maxHr })
const PEAKS = [ride('a', '2026-09-05', 188), ride('b', '2026-08-01', 187)]
const view = (profile: Partial<UserProfile> = {}, rows: { cardio?: CardioEntry[]; sleep?: SleepEntry[] } = {}) =>
  profileView({ cardio: [], sports: [], sleep: [], readinessInputs: [], ...rows, profile: { ...PROFILE, ...profile } }, ON)

describe('max heart rate', () => {
  it('asks for a number when there is none', () => {
    expect(view().hrMax).toEqual({
      status: 'No number yet — add your birth date, or type a max heart rate from another device or a test. '
        + 'Until then a typed average heart rate on a manual session is not read.',
      birthDate: null, measured: null, proposal: null,
    })
  })

  it('estimates from the age, and says it is an estimate', () => {
    const { status, birthDate, measured } = view({ birthDate: '1986-01-01' }).hrMax
    expect(status).toMatch(/^Estimated 180 bpm from your age \(208 − 0\.7 × age, about ±10 bpm for one person\)/)
    expect(status).toContain('is read against it; set the watch to it too.')
    expect([birthDate, measured]).toEqual(['1986-01-01', null])
  })

  it('names a typed number, and a tracker peak with the session that set it', () => {
    expect(view({ hrMaxStored: 185, hrMaxSource: 'typed' }).hrMax.status).toMatch(/^Using 185 bpm you typed\. /)
    expect(view({ hrMaxStored: 188, hrMaxSource: 'tracker' }, { cardio: PEAKS }).hrMax.status)
      .toMatch(/^Using 188 bpm from your tracker \(Cycling, yesterday\)\. /)
    expect(view({ hrMaxStored: 190, hrMaxSource: 'tracker' }, { cardio: PEAKS }).hrMax.status)
      .toMatch(/^Using 190 bpm from your tracker\. /)
  })

  it('reads a number with no source as none, as the reads do', () => {
    expect(view({ hrMaxStored: 185 }).hrMax).toMatchObject({ measured: null, status: expect.stringMatching(/^No number yet/) })
  })

  it('offers a repeated peak until it is accepted or matched', () => {
    expect(view({}, { cardio: PEAKS }).hrMax.proposal).toEqual({
      value: 188, text: 'Your tracker recorded 188 bpm twice in the last 24 months (Cycling, yesterday).',
    })
    expect(view({ hrMaxStored: 186, hrMaxSource: 'typed' }, { cardio: PEAKS }).hrMax.proposal).toBeNull()
    expect(view({}, { cardio: [PEAKS[0]] }).hrMax.proposal).toBeNull()
  })
})

describe('the readiness method', () => {
  it('lists the three, best first, and picks none with nothing to read', () => {
    const { readiness } = view()
    expect(readiness).toMatchObject({ picked: false, connect: null })
    expect(readiness.status).toMatch(/^Nothing to read yet\./)
    expect(readiness.methods.map(m => [m.label, m.tag.text, m.tag.tone, m.chosen])).toEqual([
      ['Overnight HRV', 'Not connected', 'plain', false], ['Morning HRV', '1 min', 'plain', false], ['Check-in', '5 taps', 'plain', false],
    ])
  })

  it('says how to connect when overnight HRV is picked with nothing connected', () => {
    const { readiness } = view({ readinessMethod: 'overnight_hrv' })
    expect(readiness.status).toBe('No verdict yet: overnight HRV has no watch or ring connected.')
    expect(readiness.picked).toBe(true)
    expect(readiness.methods[0]).toMatchObject({ chosen: true, tag: { text: 'Not connected', tone: 'signal' } })
    expect(readiness.connect?.sources.map(s => s.state)).toEqual(['Daily sync', 'Not yet'])
  })

  it('counts the readings towards a first verdict', () => {
    const { readiness } = view({ readinessMethod: 'check_in' })
    expect(readiness.status).toBe('Reading check-in, picked by you. Baseline: 0 of 14 readings, no verdict until then.')
  })
})

describe('a date inside a sentence', () => {
  it('lowercases only the words', () => {
    expect(fmtDate(ON, ON, { midSentence: true })).toBe('today')
    expect(fmtDate('2026-08-01', ON, { midSentence: true })).toBe('1 Aug')
  })
})
