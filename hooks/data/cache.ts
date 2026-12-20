import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionPromptCache } from 'claude-code'

import type { CacheMode, CacheReading } from '../../types'
import { changeWith } from '../change'
import { countdownText, MINUTE_MS } from '../time'
import type { Caffeine } from './caffeine'

const promptCache = atom({ plugin: 'usage-bars', key: 'promptCache' } as const, null)

export async function readPromptCache($: EngineInterface) {
  return read($, promptCache)
}

// The cache bar is the share of the prompt cache's life still ahead. Before the session's first response nothing is
// cached, which reads as cold.
export const TTL_MS: Record<CacheReading['ttl'], number> = { '5m': 5 * MINUTE_MS, '1h': 60 * MINUTE_MS }
const toCacheReading = (cache: SessionPromptCache | undefined): CacheReading | null =>
  cache ? { ttl: cache.ttl, ...(cache.expiresAt !== undefined ? { expiresAt: cache.expiresAt } : {}) } : null

export const cacheLeft = (cache: CacheReading | null, now: number) => {
  const ms = cache?.expiresAt === undefined ? 0 : Math.max(0, cache.expiresAt - now)
  return { ms, percent: cache ? Math.min(100, (ms / TTL_MS[cache.ttl]) * 100) : 0 }
}
// cache-caffeine's fork pokes read the cache outside the main thread, so Claude Code's figure misses them; the later
// of the two is when the cache runs out.
export const withCaffeine = (cache: CacheReading | null, caffeine: Caffeine): CacheReading | null =>
  cache && caffeine.status !== 'off' && caffeine.warmUntil > (cache.expiresAt ?? 0)
    ? { ...cache, expiresAt: caffeine.warmUntil }
    : cache

// `drain` fills the bar with the share of the cache's life ahead, `fill` with the share gone, full and `expired` once
// it has run out. With nothing cached both are empty and cold.
export const cacheView = (cache: CacheReading | null, mode: CacheMode, now: number) => {
  const { ms, percent } = cacheLeft(cache, now)
  const isFilling = mode === 'fill' && cache?.expiresAt !== undefined
  return {
    percentLeft: percent,
    percentFilled: isFilling ? 100 - percent : percent,
    text: ms > 0 ? countdownText(ms) : isFilling ? 'expired' : 'cold',
  }
}

export async function savePromptCache($: EngineInterface, cache: SessionPromptCache | undefined) {
  const next = toCacheReading(cache)
  await changeWith(
    await read($, promptCache),
    current => (current?.ttl === next?.ttl && current?.expiresAt === next?.expiresAt ? current : next),
    apply => update($, promptCache, apply),
  )
}
