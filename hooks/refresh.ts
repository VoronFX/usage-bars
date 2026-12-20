import type { EngineInterface, SessionPromptCache } from 'claude-code'

import { savePromptCache } from './data/cache'
import { refreshContext, saveContext } from './data/context'
import { adoptStoredReading, adoptStoredWindowStart } from './data/limits'
import { refreshMcp } from './data/mcp'
import { refreshUsage } from './data/usage-api'
import { loadSettings } from './settings'
import { armCacheRedraw } from './ui/redraw'

// Another session's newer settings, window start and reading reach this one within SYNC_MS.
export const SYNC_MS = 15_000
export async function syncFromStore($: EngineInterface) {
  if (await loadSettings($)) await armCacheRedraw($)
  await adoptStoredWindowStart($)
  await adoptStoredReading($)
}

export async function adoptPromptCache($: EngineInterface, cache: SessionPromptCache | undefined) {
  await savePromptCache($, cache)
  await armCacheRedraw($)
}

// The engine measures the session after each main turn. Between those the turn's requests move the cache's expiry and
// grow the context, a typed prompt adds to it, and a compaction, /clear or rewind shrinks it.
export async function refreshLive($: EngineInterface) {
  const usage = await $.session.usage({ breakdown: 'summary' })
  await adoptPromptCache($, usage.promptCache)
  await saveContext($, usage.context.breakdown)
}

// Resolves the usage request's outcome, undefined without a subscription login to ask with.
export async function refreshAll($: EngineInterface) {
  await refreshMcp($, { reset: true, probe: true })
  await refreshContext($)
  return refreshUsage($, await $.clock.now(), { force: true })
}
