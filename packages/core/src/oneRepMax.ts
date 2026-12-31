// The one-rep max a set supports, and how it is said (RFCs 0067, 0118). Moved
// out of the web app: the formula and its window are grounded, so they live in
// one place and every client asks for the answer.
import type { LiftSet } from './types'

/**
 * The highest rep count an estimate is offered from. Deliberately conservative:
 * the published windows are 4–6 (Dohoney 2002), 4–10 (Roberts 2025) and "under
 * 10" (Mayhew 2008, LeSuer 1997), so nothing in the literature objects to 5 and
 * nothing puts the honest ceiling below it. Set on 2026-09-09 under a standing
 * rule that the window may be narrowed by evidence, never widened.
 * Below this, a 1-rep set is a *measured* max and is never estimated.
 * See tekio.rfcs/rfcs/done/0067-ground-1rm-estimator.md#grounding
 */
export const ONE_RM_REP_MAX = 5

/**
 * Brzycki M, JOPERD 1993;64(1):88–90 — a strength coach's article rather than a
 * validation study, but independently validated since (LeSuer 1997, Reynolds
 * 2006, Mayhew 2008), with a small bias that varies by exercise. Chosen over
 * Epley on 2026-09-09 because it is the conservative of the two inside the
 * window: below 10 reps it never claims a higher max, and at exactly 10 the two
 * are algebraically identical. Averaging them — which Tekiō did until then — is
 * an estimator nobody has published or tested.
 * Valid only for a set taken to failure; the caller enforces that.
 * See tekio.rfcs/rfcs/done/0067-ground-1rm-estimator.md#grounding
 */
function brzycki1RM(weight: number, reps: number): number {
  return (weight * 36) / (37 - reps)
}

/**
 * Plates come in 2.5 kg pairs, and a *tested* 1RM moves ~3 % from day to day in
 * a trained lifter (Grgic 2020) — larger than the gap between rep-max formulas.
 * An estimate printed to the kilogram would claim a precision the measurement
 * itself does not have. See tekio.rfcs/rfcs/done/0067-ground-1rm-estimator.md#grounding
 */
const toPlate = (kg: number): number => Math.round(kg / 2.5) * 2.5

/** A one-rep max the app is willing to state, and how it knows it. */
export type OneRM =
  | { kind: 'measured'; kg: number }
  | { kind: 'estimated'; kg: number; fromReps: number }

/**
 * The 1RM a single set supports, or `null` when it supports none. A single rep
 * is the max itself and is reported as measured; 2 to `ONE_RM_REP_MAX` reps are
 * estimated; anything heavier on reps returns nothing rather than a number the
 * formula cannot stand behind.
 */
export function oneRM(weight: number, reps: number): OneRM | null {
  if (!(weight > 0) || !(reps >= 1)) return null
  if (reps === 1) return { kind: 'measured', kg: weight }
  if (reps > ONE_RM_REP_MAX) return null
  return { kind: 'estimated', kg: toPlate(brzycki1RM(weight, reps)), fromReps: reps }
}

/**
 * The best 1RM a group of sets supports. Ties go to the measured one: a set
 * actually lifted for a single rep outranks an estimate of the same size.
 */
export function bestOneRM(sets: LiftSet[]): OneRM | null {
  let best: OneRM | null = null
  for (const s of sets) {
    // A hold's one rep is not a single to failure (RFC 0107).
    if (s.seconds != null) continue
    const c = oneRM(s.weight, s.reps)
    if (!c) continue
    if (!best || c.kg > best.kg || (c.kg === best.kg && c.kind === 'measured')) best = c
  }
  return best
}

/** The answer as it is printed. */
export interface OneRepMaxView {
  label: string
  /** "≈102.5 kg", or "100 kg" for a measured one. */
  value: string
  /** Where the number comes from and how far to trust it. */
  note: string
}

/** The best one-rep max these sets support, taken to failure; null for none. */
export function oneRepMaxView(sets: LiftSet[]): OneRepMaxView | null {
  const best = bestOneRM(sets)
  if (!best) return null
  return best.kind === 'measured'
    ? { label: '1RM', value: `${best.kg} kg`, note: 'Measured — a single rep to failure is the max itself.' }
    : {
        label: 'Est. 1RM',
        value: `≈${best.kg} kg`,
        note: `Brzycki, from ${best.fromReps} reps. A tested max moves about 3 % day to day, so this is rounded to the plate.`,
      }
}
