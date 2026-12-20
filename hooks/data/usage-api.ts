import type { EngineInterface } from 'claude-code'

import type { Limit } from '../../types'
import { FUTURE_SLACK_MS, MINUTE_MS } from '../time'
import { readCaffeine } from './caffeine'
import { readReading, saveReading } from './limits'

// Readings arrive with this session's API responses and, through the store, other sessions'. While every session is
// idle none arrive, though the plan may be in use elsewhere (claude.ai, another machine), so once the newest reading is
// STALE_MS old one session asks the endpoint Claude Code's /usage reads. A claim in the store keeps the other open
// sessions from asking too.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const USAGE_BETA = 'oauth-2025-04-20'
// The windows the endpoint reports as the response headers do; its other keys (per-model weekly windows, extra
// usage) have no bar.
const FETCHED_KINDS = ['five_hour', 'seven_day']
const STALE_MS = 2 * MINUTE_MS
// Overnight, with no prompt in any session for IDLE_AFTER_MS, the endpoint is asked every IDLE_STALE_MS instead,
// unless cache-caffeine is on (it pauses by these figures while you're away), the session is open in Claude's mobile
// app, or an app draws the panel from its data (noteAppWatching). Typing alone can't end it: mods hear no keystrokes in VS Code.
const IDLE_AFTER_MS = 2 * 60 * MINUTE_MS
const IDLE_STALE_MS = 15 * MINUTE_MS
const ACTIVE_KEY = 'lastActiveAt'
// After a failed request: a window opened moments ago may not have refreshed its credential yet.
const RETRY_MS = 30_000
const RATE_LIMITED_MS = 10 * MINUTE_MS
const CLAIM_KEY = 'fetchClaimedUntil'

type UsageWindow = { utilization?: unknown; resets_at?: unknown } | null | undefined

// `utilization` is a percentage; a window that isn't running has no `resets_at`.
const parseUsage = (text: string): Limit[] => {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return []
  }
  if (typeof body !== 'object' || body === null) return []
  return FETCHED_KINDS.flatMap(kind => {
    const window = (body as Record<string, UsageWindow>)[kind]
    if (!window || typeof window.utilization !== 'number') return []
    const resetsAt = typeof window.resets_at === 'string' ? { resetsAt: window.resets_at } : {}
    return [{ kind, percentUsed: window.utilization, ...resetsAt }]
  })
}

// Resolves the HTTP status, 0 when the request didn't complete, and whether the response had figures to save.
async function fetchUsage($: EngineInterface, auth: string) {
  try {
    const response = await $.http.fetch(USAGE_URL, { auth, headers: { 'anthropic-beta': USAGE_BETA } })
    const limits = response.ok ? parseUsage(response.text) : []
    if (limits.length > 0) await saveReading($, { limits, at: await $.clock.now() })
    return { status: response.status, isSaved: limits.length > 0 }
  } catch {
    return { status: 0, isSaved: false }
  }
}

// Plan windows exist only behind a subscription login; an API key or another provider has none to ask about, and is
// asked again only after RATE_LIMITED_MS, or at once by `force`.
let noSubscriptionUntil = 0
export async function refreshUsage($: EngineInterface, now: number, { force = false } = {}) {
  if (force) noSubscriptionUntil = 0
  if (now < noSubscriptionUntil) return undefined
  const credential = await $.session.authorize()
  if (credential?.kind !== 'bearer') {
    noSubscriptionUntil = now + RATE_LIMITED_MS
    return undefined
  }
  await $.store.set(CLAIM_KEY, now + STALE_MS)
  const result = await fetchUsage($, credential.handle)
  if (result.status === 429) await $.store.set(CLAIM_KEY, now + RATE_LIMITED_MS)
  else if (result.status < 200 || result.status >= 300) await $.store.set(CLAIM_KEY, now + RETRY_MS)
  return result
}

// A prompt, or an app asking for the panel's data, in any session; written at most once a minute.
let activeNotedAt = -Infinity
export async function noteActivity($: EngineInterface) {
  const now = await $.clock.now()
  if (now - activeNotedAt < MINUTE_MS) return
  activeNotedAt = now
  await $.store.set(ACTIVE_KEY, now)
}

async function staleAfter($: EngineInterface, now: number) {
  const activeAt = await $.store.get(ACTIVE_KEY)
  const isIdle = typeof activeAt === 'number' && now - activeAt > IDLE_AFTER_MS && activeAt <= now + FUTURE_SLACK_MS
  if (!isIdle) return STALE_MS
  if ((await readCaffeine($)).status !== 'off') return STALE_MS
  if ((await $.session.surfaces()).includes('mobile')) return STALE_MS
  return IDLE_STALE_MS
}

export async function refreshIfStale($: EngineInterface) {
  const now = await $.clock.now()
  const newest = await readReading($)
  const age = newest && newest.at <= now + FUTURE_SLACK_MS ? now - newest.at : Infinity
  if (age < STALE_MS || (age < IDLE_STALE_MS && (await staleAfter($, now)) === IDLE_STALE_MS)) return
  const claimedUntil = await $.store.get(CLAIM_KEY)
  // A claim is never longer than RATE_LIMITED_MS; a longer one comes from a clock that ran ahead.
  if (typeof claimedUntil === 'number' && now < claimedUntil && claimedUntil <= now + RATE_LIMITED_MS) return
  await refreshUsage($, now)
}

// An app drawing the panel from its data counts as someone looking: it keeps the limits fresh. It asks at the redraw
// rate, so this runs at most once a minute.
let appNotedAt = -Infinity
export function noteAppWatching($: EngineInterface, now: number) {
  if (now - appNotedAt < MINUTE_MS) return
  appNotedAt = now
  $.clock.after(0, async () => {
    await noteActivity($)
    await refreshIfStale($)
  })
}
