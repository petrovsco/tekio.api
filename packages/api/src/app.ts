// The API (RFC 0094 step 2c): one door for every client. Routes follow the
// product, not the tables, and each is declared with its schema, so the
// OpenAPI description at /api/openapi.json comes from the same definitions the
// requests are checked against.
import { OpenAPIHono } from '@hono/zod-openapi'
import { PostgrestClient } from '@supabase/postgrest-js'
import {
  KnownError, HEALTH_CONSENT, homeRead, homeView, adaptationsView, readinessView, muscleView, qualityView, cardioView, cardioProgressView, mobilityView, profileView, weightsView, finishView, oneRepMaxView, adaptationsRead, readinessRead, profileHrMax, type ReadRows, type ExposureBout, type MobilityEntry,
  type NewSportFlags, type SessionPlanPatch,
} from '@tekio/core'
import * as rows from '@tekio/db'
import {
  loadReadRows, saveWeightEntry, updateWeightEntry, deleteWeightEntry, loadOwnWeightSets, ownsRow, ownsRows, type WriteDb,
} from '@tekio/db'
import { bearer, tokenUserId, tokenAccepted } from './auth'
import { signInRoutes, type SignInConfig } from './signIn'
import {
  homeRoute, adaptationsRoute, readinessRoute, homeViewRoute, adaptationsViewRoute, readinessViewRoute,
  muscleViewRoute, qualityViewRoute, cardioViewRoute, cardioProgressRoute, mobilityViewRoute, profileViewRoute, weekViewRoute,
  weightsViewRoute, liftsViewRoute, liftViewRoute, muscleLiftsViewRoute, oneRepMaxRoute, finishViewRoute,
} from './reads'
import { startRoute } from './start'
import {
  profileRoute, sectionsRoute, sectionShownRoute, lastSyncRoute, requestSyncRoute, syncRunRoute, errorReportRoute,
} from './settings'
import { logWeightRoute, editWeightRoute, deleteWeightRoute } from './weights'
import {
  cardioRoutes, sportRoutes, sleepRoutes, saunaRoutes, coldRoutes, bodyweightRoutes, donationRoutes, mobilityRoutes,
  morningHrvRoute, checkInRoute, type CaptureRoutes,
} from './capture'
import {
  healthConsentRoute, giveHealthConsentRoute, withdrawHealthConsentRoute, allHealth, heartRateIn, ConsentNeeded,
  SYNC_NEEDS_CONSENT, type HealthIn,
} from './consent'
import { planLiftRoutes, planSessionRoutes, groupLiftsRoute, liftLoggedRoute, sessionLoggedRoute, pruneMissedRoute } from './plans'

export interface ApiConfig {
  supabaseUrl: string
  anonKey: string
  /** Written to `origin` on the rows a write creates: null in production,
   *  else the build that wrote them (tekio.rfcs/rfcs/done/0037-row-origin-tagging.md). */
  origin: string | null
  /** Our own sign-in (RFC 0119). Without it only Supabase's tokens are taken. */
  signIn?: SignInConfig
  /** Where the API's own calls go; a test passes a fake. */
  fetch?: typeof fetch
}

export function createApi(config: ApiConfig) {
  const fetchFn = config.fetch ?? fetch
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: 'Invalid request.' }, 400)
    },
  }).basePath('/api')

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', {
    type: 'http', scheme: 'bearer', description: 'The Supabase access token of a signed-in session.',
  })

  // Before every other route: a session of ours becomes a token the rest of
  // the API and the database read as they read Supabase's.
  const signIn = signInRoutes(app, config.signIn)

  /** The caller as the database sees them: a client sending their own token,
   *  and the id their rows are filed under. Null for a missing or malformed
   *  token; `accepted` is Supabase Auth's word on a well-formed one. */
  function caller(authorization: string | undefined): { db: WriteDb; accepted: Promise<boolean> } | null {
    const token = bearer(authorization)
    const userId = token && tokenUserId(token)
    if (!token || !userId) return null
    const client = new PostgrestClient(`${config.supabaseUrl}/rest/v1`, {
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}` },
      fetch: fetchFn,
    })
    return {
      db: { client, userId, origin: config.origin, catalogue: () => import('@tekio/core/catalogue') },
      accepted: signIn.signed(token).then(ours => ours || tokenAccepted(config.supabaseUrl, config.anonKey, token, fetchFn)),
    }
  }

  /** The caller's rows, or null when the token is refused. The rows load while
   *  Auth checks the token, so the check costs no extra round trip. */
  async function loadedFor<T>(authorization: string | undefined, load: (db: WriteDb) => Promise<T>): Promise<T | null> {
    const who = caller(authorization)
    if (!who) return null
    const loaded = load(who.db)
    if (!(await who.accepted)) {
      loaded.catch(() => {})
      return null
    }
    return loaded
  }

  const rowsFor = (authorization: string | undefined, date: string): Promise<ReadRows | null> =>
    loadedFor(authorization, db => loadReadRows(db, date))

  /** `why` back when it waits for the person's yes to keeping health data
   *  (RFC 0120), or null when there is nothing to wait for. */
  const waiting = async (db: WriteDb, why: string | null): Promise<string | null> =>
    why && !(await rows.healthConsentGiven(db, HEALTH_CONSENT.version)) ? why : null

  /** The caller, for a write: nothing is written before Auth accepts the token,
   *  nor health data before the person's yes. `health` is what to say without
   *  one, or null when the write carries none. */
  async function writerFor(authorization: string | undefined, health: string | null = null): Promise<WriteDb | null> {
    const w = await writerChecking(authorization, db => waiting(db, health))
    if (w?.found) throw new ConsentNeeded(w.found)
    return w && w.db
  }

  /** The caller, for an edit or a delete, with the read that says the target
   *  is theirs made while Auth checks the token, so the check costs no round
   *  trip of its own. Nothing is written before both have answered. */
  async function writerChecking<T>(
    authorization: string | undefined,
    check: (db: WriteDb) => Promise<T>,
  ): Promise<{ db: WriteDb; found: T } | null> {
    const who = caller(authorization)
    if (!who) return null
    const found = check(who.db)
    if (!(await who.accepted)) {
      found.catch(() => {})
      return null
    }
    return { db: who.db, found: await found }
  }

  const refused = { error: 'Sign in again: no valid access token.' }
  const missing = { error: 'No such lift of yours.' }

  app.openapi(homeRoute, async c => {
    const { date } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    return rows ? c.json(homeRead(rows, date), 200) : c.json(refused, 401)
  })

  // The latest weigh-in loads beside the rows, for the weight tile, and the
  // day's open plans with the names they may be written under, for the plan's
  // layer. That layer needs the lift catalogue, so only a planned day loads it.
  app.openapi(homeViewRoute, async c => {
    const { date, lastNight } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), async db => {
      const [read, bodyweight, plans, aliases] = await Promise.all([
        loadReadRows(db, date), rows.loadBodyweight(db), rows.loadOpenPlans(db, date), rows.loadExerciseAliases(db),
      ])
      const plan = plans.length > 0
        ? (await db.catalogue()).planPreview({ ...read, plans, aliases, date })
        : null
      return homeView(homeRead(read, date), read, lastNight, bodyweight[0] ?? null, plan)
    })
    return loaded ? c.json(loaded, 200) : c.json(refused, 401)
  })

  app.openapi(adaptationsViewRoute, async c => {
    const { date } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    return rows ? c.json(adaptationsView(rows, date), 200) : c.json(refused, 401)
  })

  // Only what the sheet reads loads, not every row: its readings, this week's
  // sauna and cold, and the profile's method and week start.
  app.openapi(readinessViewRoute, async c => {
    const { date } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), db => Promise.all([
      rows.loadSleep(db), rows.loadReadinessInputs(db), rows.loadExposure(db, 'sauna_sessions'),
      rows.loadExposure(db, 'cold_sessions'), rows.loadProfile(db),
    ]))
    if (!loaded) return c.json(refused, 401)
    const [sleep, readinessInputs, sauna, cold, profile] = loaded
    return c.json(readinessView({
      sleep, readinessInputs, sauna, cold,
      readinessMethod: profile.readinessMethod, weekStartDay: profile.weekStartDay,
    }, date), 200)
  })

  app.openapi(muscleViewRoute, async c => {
    const { date, muscle } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    if (!rows) return c.json(refused, 401)
    if (!rows.muscleGroups.some(g => g.name === muscle)) return c.json({ error: 'No such muscle.' }, 404)
    return c.json(muscleView(rows, muscle, date), 200)
  })

  app.openapi(qualityViewRoute, async c => {
    const { date, quality } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    return rows ? c.json(qualityView(rows, quality, date), 200) : c.json(refused, 401)
  })

  app.openapi(cardioViewRoute, async c => {
    const { date } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), db =>
      Promise.all([rows.loadCardio(db), rows.loadSports(db), rows.loadProfile(db)]))
    if (!loaded) return c.json(refused, 401)
    const [cardio, sports, profile] = loaded
    return c.json(cardioView({ cardio, sports, hrMax: profileHrMax(profile, date) }, date), 200)
  })

  app.openapi(cardioProgressRoute, async c => {
    const { date, lens, filter } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), db =>
      Promise.all([rows.loadCardio(db), rows.loadSports(db), rows.loadSportTypes(db), rows.loadProfile(db)]))
    if (!loaded) return c.json(refused, 401)
    const [cardio, sports, sportTypes, { weekStartDay }] = loaded
    return c.json(cardioProgressView({ cardio, sports, sportTypes, weekStartDay }, lens, filter, date), 200)
  })

  app.openapi(mobilityViewRoute, async c => {
    const { date } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), db =>
      Promise.all([rows.loadMobility(db), rows.loadProfile(db)]))
    if (!loaded) return c.json(refused, 401)
    const [mobility, { weekStartDay }] = loaded
    return c.json(mobilityView({ mobility, weekStartDay }, date), 200)
  })

  app.openapi(profileViewRoute, async c => {
    const { date } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), db => Promise.all([
      rows.loadCardio(db), rows.loadSports(db), rows.loadSleep(db), rows.loadReadinessInputs(db), rows.loadProfile(db),
    ]))
    if (!loaded) return c.json(refused, 401)
    const [cardio, sports, sleep, readinessInputs, profile] = loaded
    return c.json(profileView({ cardio, sports, sleep, readinessInputs, profile }, date), 200)
  })

  app.openapi(weekViewRoute, async c => {
    const { date, start } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), async db => {
      const { weekAhead, weekView } = await db.catalogue()
      const ahead = weekAhead(start, date)
      const plans = ahead ? await rows.loadOpenPlans(db, ahead.from, ahead.to) : []
      // Nothing left to do: no row but the plans is read.
      const [read, aliases] = plans.length > 0
        ? await Promise.all([loadReadRows(db, date), rows.loadExerciseAliases(db)])
        : [{ weights: [], exerciseMuscles: [], muscleGroups: [] }, []]
      return weekView({ ...read, plans, aliases }, start, date)
    })
    return loaded ? c.json(loaded, 200) : c.json(refused, 401)
  })

  app.openapi(weightsViewRoute, async c => {
    const { date } = c.req.valid('query')
    const weights = await loadedFor(c.req.header('authorization'), db => rows.loadWeights(db))
    return weights ? c.json(weightsView(weights, date), 200) : c.json(refused, 401)
  })

  // The plans say whether a lift never logged is a hold, so every open one loads.
  app.openapi(liftsViewRoute, async c => {
    const { date } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), async db => {
      const [catalogue, weights, exerciseMuscles, aliases, plans] = await Promise.all([
        db.catalogue(), rows.loadWeights(db), rows.loadExerciseMuscleLinks(db), rows.loadExerciseAliases(db), rows.loadPlans(db),
      ])
      return catalogue.liftsView({ weights, exerciseMuscles, aliases, plans }, date)
    })
    return loaded ? c.json(loaded, 200) : c.json(refused, 401)
  })

  app.openapi(liftViewRoute, async c => {
    const { date, exercise, entry } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), async db => {
      const [catalogue, log, exercises] = await Promise.all([db.catalogue(), rows.loadLiftLog(db, exercise), rows.loadExercises(db)])
      return catalogue.liftView({ log, exerciseAdaptations: rows.exerciseAdaptationMap(exercises) }, exercise, date, entry)
    })
    return loaded ? c.json(loaded, 200) : c.json(refused, 401)
  })

  app.openapi(muscleLiftsViewRoute, async c => {
    const { date, muscle } = c.req.valid('query')
    const loaded = await loadedFor(c.req.header('authorization'), async db => {
      const [catalogue, weights, exerciseMuscles] = await Promise.all([
        db.catalogue(), rows.loadWeights(db), rows.loadExerciseMuscleLinks(db),
      ])
      return catalogue.muscleLiftsView({ weights, exerciseMuscles }, muscle, date)
    })
    return loaded ? c.json(loaded, 200) : c.json(refused, 401)
  })

  // Reads no row, but answers only a signed-in caller, like every route.
  app.openapi(oneRepMaxRoute, async c => {
    if (!(await writerFor(c.req.header('authorization')))) return c.json(refused, 401)
    return c.json({ oneRepMax: oneRepMaxView(c.req.valid('json').sets) }, 200)
  })

  app.openapi(finishViewRoute, async c => {
    const { date, lifts } = c.req.valid('json')
    const loaded = await loadedFor(c.req.header('authorization'), db =>
      Promise.all([rows.loadWeights(db), rows.loadExerciseMuscleLinks(db), rows.loadMuscleGroups(db)]))
    if (!loaded) return c.json(refused, 401)
    const [weights, exerciseMuscles, muscleGroups] = loaded
    return c.json(finishView({ weights, exerciseMuscles, muscleGroups }, lifts, date), 200)
  })

  app.openapi(adaptationsRoute, async c => {
    const { date, quality } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    return rows ? c.json(adaptationsRead(rows, quality, date), 200) : c.json(refused, 401)
  })

  app.openapi(readinessRoute, async c => {
    const { date } = c.req.valid('query')
    const rows = await rowsFor(c.req.header('authorization'), date)
    return rows ? c.json(readinessRead(rows, date), 200) : c.json(refused, 401)
  })

  // The rows load while Auth checks the token; the profile and the sections,
  // which may write their defaults first, start once it has said yes.
  app.openapi(startRoute, async c => {
    const who = caller(c.req.header('authorization'))
    if (!who) return c.json(refused, 401)
    const start = rows.loadStartRows(who.db)
    if (!(await who.accepted)) {
      start.catch(() => {})
      return c.json(refused, 401)
    }
    const [loaded, settings] = await Promise.all([start, rows.loadStartSettings(who.db)])
    return c.json({ ...loaded, ...settings }, 200)
  })

  app.openapi(logWeightRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    const { pattern, ...entry } = c.req.valid('json')
    return c.json(await saveWeightEntry(db, entry, pattern), 201)
  })

  // An edit or a delete first checks the lift is the caller's own: the
  // policies still allow more than that until the lock (RFC 0003), and the
  // check costs the edit nothing, because it reads the sets the edit compares.
  app.openapi(editWeightRoute, async c => {
    const { id } = c.req.valid('param')
    const w = await writerChecking(c.req.header('authorization'), db => loadOwnWeightSets(db, id))
    if (!w) return c.json(refused, 401)
    if (!w.found) return c.json(missing, 404)
    await updateWeightEntry(w.db, id, c.req.valid('json'), w.found)
    return c.body(null, 204)
  })

  app.openapi(deleteWeightRoute, async c => {
    const { id } = c.req.valid('param')
    const w = await writerChecking(c.req.header('authorization'), db => loadOwnWeightSets(db, id))
    if (!w) return c.json(refused, 401)
    if (!w.found) return c.json(missing, 404)
    await deleteWeightEntry(w.db, id)
    return c.body(null, 204)
  })

  /** The three routes of a log that is one row each. Edits and deletes ask
   *  first whether the row is the caller's, as the weights routes do. */
  function capture<B>(
    r: CaptureRoutes,
    table: string,
    ops: {
      save(db: WriteDb, body: B): Promise<unknown>
      replace(db: WriteDb, id: string, body: B): Promise<void>
      remove(db: WriteDb, id: string): Promise<void>
      health?: HealthIn<B>
    },
  ) {
    const health = (b: B) => ops.health?.(b) ?? null
    const gone = { error: `No such ${r.what} of yours.` }
    app.openapi(r.log, async c => {
      const body = c.req.valid('json') as B
      const db = await writerFor(c.req.header('authorization'), health(body))
      if (!db) return c.json(refused, 401)
      return c.json(await ops.save(db, body) as never, 201)
    })
    app.openapi(r.replace, async c => {
      const { id } = c.req.valid('param')
      const body = c.req.valid('json') as B
      const w = await writerChecking(c.req.header('authorization'), db =>
        Promise.all([ownsRow(db, table, id), waiting(db, health(body))]))
      if (!w) return c.json(refused, 401)
      const [own, why] = w.found
      if (!own) return c.json(gone, 404)
      if (why) throw new ConsentNeeded(why)
      await ops.replace(w.db, id, body)
      return c.body(null, 204)
    })
    app.openapi(r.remove, async c => {
      const { id } = c.req.valid('param')
      const w = await writerChecking(c.req.header('authorization'), db => ownsRow(db, table, id))
      if (!w) return c.json(refused, 401)
      if (!w.found) return c.json(gone, 404)
      await ops.remove(w.db, id)
      return c.body(null, 204)
    })
  }

  const plain = <B>(
    save: (db: WriteDb, b: B) => Promise<unknown>, replace: (db: WriteDb, id: string, b: B) => Promise<void>,
    remove: (db: WriteDb, id: string) => Promise<void>, health: HealthIn<B>,
  ) => ({ save, replace, remove, health })

  capture(cardioRoutes, 'cardio_sessions', plain(rows.saveCardioEntry, rows.updateCardioEntry, rows.deleteCardioEntry, heartRateIn))
  capture(sleepRoutes, 'sleep_logs', plain(rows.saveSleepEntry, rows.updateSleepEntry, rows.deleteSleepEntry, allHealth))
  capture(bodyweightRoutes, 'bodyweight_logs', plain(rows.saveBodyweightEntry, rows.updateBodyweightEntry, rows.deleteBodyweightEntry, allHealth))
  capture(donationRoutes, 'blood_donations', plain(rows.saveDonationEntry, rows.updateDonationEntry, rows.deleteDonationEntry, allHealth))
  for (const [r, table] of [[saunaRoutes, 'sauna_sessions'], [coldRoutes, 'cold_sessions']] as const) {
    capture<Omit<ExposureBout, 'id'>>(r, table, {
      save: (db, b) => rows.saveExposure(db, table, b),
      replace: (db, id, b) => rows.updateExposure(db, table, id, b),
      remove: (db, id) => rows.deleteExposure(db, table, id),
      health: allHealth,
    })
  }
  // A sport arrives by name; one typed for the first time is created with the
  // flags sent beside it. An unrated session is stored unrated, as the app does.
  type SportBody = Omit<rows.SportEntryInput, 'quality'> & { quality?: rows.SportEntryInput['quality']; newSport?: NewSportFlags }
  const sport = ({ newSport, ...b }: SportBody) => [{ ...b, quality: b.quality ?? 0 } as rows.SportEntryInput, newSport] as const
  capture<SportBody>(sportRoutes, 'sport_sessions', {
    save: (db, b) => rows.saveSportEntry(db, ...sport(b)),
    replace: (db, id, b) => rows.updateSportEntry(db, id, ...sport(b)),
    remove: rows.deleteSportEntry,
    health: heartRateIn,
  })

  // A session's minutes are the sum of its stretches, as the app counts them.
  const withMinutes = (b: Omit<MobilityEntry, 'id' | 'duration'>) => ({ ...b, duration: b.exercises.reduce((s, e) => s + e.duration, 0) })
  capture<Omit<MobilityEntry, 'id' | 'duration'>>(mobilityRoutes, 'mobility_sessions', {
    save: (db, b) => rows.saveMobilityEntry(db, withMinutes(b)),
    replace: (db, id, b) => rows.updateMobilityEntry(db, id, withMinutes(b)),
    remove: rows.deleteMobilityEntry,
  })

  // One row a day, filed under the caller: nothing to own-check, the upsert
  // can only touch the caller's own day.
  app.openapi(morningHrvRoute, async c => {
    const db = await writerFor(c.req.header('authorization'), allHealth())
    if (!db) return c.json(refused, 401)
    return c.json(await rows.saveMorningHrv(db, c.req.valid('param').date, c.req.valid('json').ms), 200)
  })
  app.openapi(checkInRoute, async c => {
    const db = await writerFor(c.req.header('authorization'), allHealth())
    if (!db) return c.json(refused, 401)
    return c.json(await rows.saveCheckIn(db, c.req.valid('param').date, c.req.valid('json')), 200)
  })

  // Plans: written as the app writes them, with who planned them.
  type LiftPlan = Parameters<typeof rows.savePlan>[1] & { plannedBy: 'user' | 'agent'; supersetId?: string | null }
  capture<LiftPlan>(planLiftRoutes, 'planned_exercises', {
    save: (db, { plannedBy, supersetId, ...plan }) => rows.savePlan(db, { ...plan, supersetId: supersetId ?? undefined }, plannedBy),
    replace: (db, id, { plannedBy: _, ...plan }) => rows.updatePlan(db, id, plan),
    remove: rows.deletePlan,
  })
  type SessionPlan = SessionPlanPatch & { plannedBy: 'user' | 'agent' }
  capture<SessionPlan>(planSessionRoutes, 'planned_sessions', {
    save: (db, { plannedBy, ...plan }) => rows.saveSessionPlan(db, plan, plannedBy),
    replace: (db, id, { plannedBy: _, ...plan }) => rows.updateSessionPlan(db, id, plan),
    remove: rows.deleteSessionPlan,
  })

  const noPlan = { error: 'No such planned item of yours.' }
  app.openapi(groupLiftsRoute, async c => {
    const { ids, ...patch } = c.req.valid('json')
    const w = await writerChecking(c.req.header('authorization'), db => ownsRows(db, 'planned_exercises', ids))
    if (!w) return c.json(refused, 401)
    if (!w.found) return c.json(noPlan, 404)
    await rows.patchPlans(w.db, ids, patch)
    return c.body(null, 204)
  })
  app.openapi(liftLoggedRoute, async c => {
    const { id } = c.req.valid('param')
    const w = await writerChecking(c.req.header('authorization'), db => ownsRow(db, 'planned_exercises', id))
    if (!w) return c.json(refused, 401)
    if (!w.found) return c.json(noPlan, 404)
    await rows.markPlanLogged(w.db, id, c.req.valid('json').entryId)
    return c.body(null, 204)
  })
  app.openapi(sessionLoggedRoute, async c => {
    const { id } = c.req.valid('param')
    const w = await writerChecking(c.req.header('authorization'), db => rows.ownSessionPlanKind(db, id))
    if (!w) return c.json(refused, 401)
    if (!w.found) return c.json(noPlan, 404)
    await rows.markSessionPlanLogged(w.db, id, w.found, c.req.valid('json').entryId)
    return c.body(null, 204)
  })

  // Missed plans of both kinds, filed under the caller: nothing to own-check.
  app.openapi(pruneMissedRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    const { before } = c.req.valid('query')
    await Promise.all([rows.pruneMissedPlans(db, before), rows.pruneMissedSessionPlans(db, before)])
    return c.body(null, 204)
  })

  // Settings, filed under the caller: nothing to own-check.
  app.openapi(profileRoute, async c => {
    const patch = c.req.valid('json')
    const db = await writerFor(c.req.header('authorization'), patch.hrMax?.value != null ? allHealth() : null)
    if (!db) return c.json(refused, 401)
    await rows.updateProfile(db, patch)
    return c.body(null, 204)
  })
  app.openapi(sectionsRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    await rows.saveSections(db, c.req.valid('json'))
    return c.body(null, 204)
  })
  app.openapi(sectionShownRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    await rows.setSectionShown(db, c.req.valid('param').key, c.req.valid('json').showInMenu)
    return c.body(null, 204)
  })

  // The yes to keeping health data (RFC 0120), filed under the caller.
  app.openapi(healthConsentRoute, async c => {
    const loaded = await loadedFor(c.req.header('authorization'), async db =>
      ({ at: await rows.healthConsentGiven(db, HEALTH_CONSENT.version) }))
    if (!loaded) return c.json(refused, 401)
    return c.json({ ...HEALTH_CONSENT, given: loaded.at ? { at: loaded.at } : null }, 200)
  })
  app.openapi(giveHealthConsentRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    if (c.req.valid('json').version !== HEALTH_CONSENT.version) throw new KnownError('This text has changed. Open it again and read it before you agree.')
    return c.json({ ...HEALTH_CONSENT, given: { at: await rows.giveHealthConsent(db, HEALTH_CONSENT.version) } }, 200)
  })
  app.openapi(withdrawHealthConsentRoute, async c => {
    const db = await writerFor(c.req.header('authorization'))
    if (!db) return c.json(refused, 401)
    await rows.withdrawHealthConsent(db)
    return c.body(null, 204)
  })

  app.openapi(lastSyncRoute, async c => {
    // Wrapped: a run of null is an answer, not a refusal.
    const run = await loadedFor(c.req.header('authorization'), async db => ({ run: await rows.loadLastGarminSync(db) }))
    return run === null ? c.json(refused, 401) : c.json(run.run, 200)
  })
  app.openapi(requestSyncRoute, async c => {
    const db = await writerFor(c.req.header('authorization'), SYNC_NEEDS_CONSENT)
    if (!db) return c.json(refused, 401)
    return c.json(await rows.requestGarminSync(db), 200)
  })
  app.openapi(syncRunRoute, async c => {
    const { id } = c.req.valid('param')
    const run = await loadedFor(c.req.header('authorization'), async db => ({ run: await rows.loadSyncRun(db, id) }))
    if (run === null) return c.json(refused, 401)
    return run.run ? c.json(run.run, 200) : c.json({ error: 'No such run of yours.' }, 404)
  })

  // A report goes through with whatever token came with it, or none: the
  // database function is the only way into the table and reads nothing back,
  // and a forged token is refused by the database itself.
  app.openapi(errorReportRoute, async c => {
    const token = bearer(c.req.header('authorization')) ?? config.anonKey
    const client = new PostgrestClient(`${config.supabaseUrl}/rest/v1`, {
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}` },
      fetch: fetchFn,
    })
    const { signature, payload } = c.req.valid('json')
    await rows.sendErrorReport(client, signature, payload)
    return c.body(null, 204)
  })

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Tekiō API', version: '0' },
  })

  // An entry refused for what it holds says why, as the app's own screens do.
  // Any other failure says nothing about the rows behind it.
  app.onError((err, c) => signIn.refusal(err, c) ?? (err instanceof ConsentNeeded
    ? c.json({ error: err.message, code: 'CONSENT_NEEDED' }, 403)
    : err instanceof KnownError
      ? c.json({ error: err.message }, 400)
      : c.json({ error: 'Something went wrong.' }, 500)))
  app.notFound(c => c.json({ error: 'No such route.' }, 404))

  return app
}
