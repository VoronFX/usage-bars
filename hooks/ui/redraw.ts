import type { EngineInterface, Timer } from 'claude-code'

import type { CacheReading } from '../../types'
import { cacheLeft, TTL_MS, withCaffeine } from '../data/cache'
import { readCaffeine } from '../data/caffeine'
import { layoutOf } from '../layout'
import { readSettings } from '../settings'
import { LAST_MINUTE_STEP_MS, MINUTE_MS, PAST_BOUNDARY_MS } from '../time'
import { readView } from '../view'
import { CELLS } from './cells'

// The reset countdowns are computed while drawing, so nothing else would redraw them as time passes. Each wait is
// measured to the next wall-clock minute rather than repeated, so timer lateness never accumulates.
export async function redrawEachMinute($: EngineInterface) {
  const now = await $.clock.now()
  $.clock.after(MINUTE_MS - (now % MINUTE_MS) + PAST_BOUNDARY_MS, () => {
    $.ui.invalidate('ui.render')
    return redrawEachMinute($)
  })
}

// While the cache is warm and in the layout the panel is redrawn as often as the bar or its countdown visibly changes:
// at each of `steps` parts of its life (a whole terminal cell, or 2% of a graphical bar), at each minute the countdown
// shows, and every LAST_MINUTE_STEP_MS in its last minute, the last redraw being its expiry.
const GRAPHIC_STEPS = 50
const nextCacheRedraw = (ms: number, ttl: CacheReading['ttl'], steps: number) => {
  if (ms <= MINUTE_MS) return (ms % LAST_MINUTE_STEP_MS || LAST_MINUTE_STEP_MS) + PAST_BOUNDARY_MS
  const step = TTL_MS[ttl] / steps
  return Math.min(ms % step || step, ms % MINUTE_MS || MINUTE_MS, ms - MINUTE_MS) + PAST_BOUNDARY_MS
}
// The finest of the surfaces drawn on so far decides the steps.
let cacheSteps = CELLS
let cacheRedraw: Timer | undefined
// what the redraws were last armed for, so a render that finds it changed (caffeine moved the expiry, the layout gained
// the cache, a graphical surface drew) arms them again
let armedFor: string | undefined
const armKey = (cache: CacheReading | null, hasCache: boolean) => `${cache?.expiresAt}|${hasCache}|${cacheSteps}`

export async function armCacheRedraw($: EngineInterface) {
  const hasCache = layoutOf((await readSettings($)).order).includes('cache')
  const shown = hasCache ? await readView($) : undefined
  const cache = shown ? withCaffeine(shown.promptCache, await readCaffeine($, shown.caffeine)) : null
  const now = await $.clock.now()
  // Swapped in one synchronous step, so overlapping calls can't leave a timer of their own running.
  cacheRedraw?.cancel()
  cacheRedraw = undefined
  armedFor = armKey(cache, hasCache)
  const ms = cache ? cacheLeft(cache, now).ms : 0
  if (!cache || ms <= 0) return
  cacheRedraw = $.clock.after(nextCacheRedraw(ms, cache.ttl, cacheSteps), () => {
    $.ui.invalidate('ui.render')
    return armCacheRedraw($)
  })
}

// Called by each render with what it draws.
export function rearmCacheRedrawIfMoved($: EngineInterface, cache: CacheReading | null, hasCache: boolean, isTerminal: boolean) {
  if (!isTerminal) cacheSteps = GRAPHIC_STEPS
  if (armKey(hasCache ? cache : null, hasCache) !== armedFor) void armCacheRedraw($)
}
