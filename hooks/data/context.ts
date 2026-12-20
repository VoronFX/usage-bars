import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionContextBreakdown } from 'claude-code'

import type { ContextReading, ContextSegment, Span } from '../../types'
import { changeWith } from '../change'
import { lowerContextStart } from './prompt-marks'

const context = atom({ plugin: 'usage-bars', key: 'context' } as const, null)

export async function readContext($: EngineInterface) {
  return read($, context)
}

const isSameSegment = (a: ContextSegment, b: ContextSegment | undefined) =>
  b !== undefined && a.id === b.id && a.name === b.name && a.tokens === b.tokens && a.color === b.color && a.kind === b.kind
const isSameContext = (a: ContextReading, b: ContextReading | null) =>
  b !== null &&
  a.used === b.used &&
  a.max === b.max &&
  a.percent === b.percent &&
  a.segments.length === b.segments.length &&
  a.segments.every((s, i) => isSameSegment(s, b.segments[i]))

// 'summary' estimates locally from the last response; 'full' would send a token-count request per tool and memory
// file on every turn, as /context does.
export async function refreshContext($: EngineInterface) {
  await saveContext($, (await $.session.usage({ breakdown: 'summary' })).context.breakdown)
}

export async function saveContext($: EngineInterface, window: SessionContextBreakdown | undefined) {
  if (!window) return
  const segments: ContextSegment[] = []
  for (const { id, name, tokens, color, kind } of window.categories) {
    if (kind !== 'deferred' && tokens > 0) segments.push({ ...(id ? { id } : {}), name, tokens, color, kind })
  }
  const fresh: ContextReading = {
    segments,
    used: window.totalTokens,
    max: window.rawMaxTokens,
    percent: window.percentage,
  }
  await changeWith(
    await read($, context),
    current => (isSameContext(fresh, current) ? current : fresh),
    apply => update($, context, apply),
  )
  await lowerContextStart($, fresh.used)
}

// What this session's last prompt added to the context. The context is the session's own, so no one adds to it after
// the prompt ends. Before the first prompt none of it is the prompt's.
export const contextPromptSpan = (ctx: ContextReading, start: number | null): Span => {
  if (start === null || ctx.max <= 0) return { from: 0, to: 0 }
  return { from: Math.min(ctx.percent, (start / ctx.max) * 100), to: ctx.percent }
}

export const compactTokens = (n: number) =>
  n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`
