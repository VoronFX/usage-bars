import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CacheReading, ContextReading, DemoData, DemoState, McpServer, PromptMark, Reading, WindowStart } from '../types'
import { readPromptCache } from './data/cache'
import { readContext } from './data/context'
import { readReading, readWindowStart } from './data/limits'
import { readMcp } from './data/mcp'
import { readPromptMarks } from './data/prompt-marks'

const demo = atom({ plugin: 'usage-bars', key: 'demo' } as const, null)

// A demo an older version left in the session's state, without `data`, is no demo.
export async function demoOf($: EngineInterface) {
  const shown = await read($, demo)
  return shown && typeof shown.data === 'object' && shown.data !== null ? shown : null
}
export async function isDemo($: EngineInterface) {
  return (await demoOf($)) !== null
}
export async function setDemo($: EngineInterface, shown: DemoState | null) {
  await update($, demo, () => shown)
}

// What the panel draws: the live values, or a demo's sample in their place. The hooks keep the live ones up to date
// either way, and other plugins (cache-caffeine reads `reading`) only ever see those.
export type View = {
  reading: Reading | null
  windowStart: WindowStart | null
  promptStart: PromptMark | null
  promptEnd: PromptMark | null
  context: ContextReading | null
  contextStart: number | null
  mcp: McpServer[]
  promptCache: CacheReading | null
  caffeine?: DemoData['caffeine']
  isSample?: true
}

export async function readView($: EngineInterface): Promise<View> {
  const shown = await demoOf($)
  if (shown) return { ...shown.data, isSample: true }
  const [r, ws, marks, ctx, servers, cache] = await Promise.all([
    readReading($),
    readWindowStart($),
    readPromptMarks($),
    readContext($),
    readMcp($),
    readPromptCache($),
  ])
  return {
    reading: r,
    windowStart: ws,
    promptStart: marks.start,
    promptEnd: marks.end,
    context: ctx,
    contextStart: marks.contextStart,
    mcp: servers,
    promptCache: cache,
  }
}
