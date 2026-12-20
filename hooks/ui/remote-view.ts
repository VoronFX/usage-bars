import type {
  CacheMode,
  CacheReading,
  ContextColors,
  ContextReading,
  Limit,
  McpServer,
  OrderToken,
  RemoteLimit,
  RemoteView,
  Span,
} from '../../types'
import { cacheView } from '../data/cache'
import type { Caffeine } from '../data/caffeine'
import { caffeineText } from '../data/caffeine'
import { labelOf, ORDER, sectionOf } from '../data/limits'
import { displayName, serverText } from '../data/mcp'
import { isSection } from '../layout'
import { untilReset } from '../time'

// VSCRC (a VS Code remote for Android) asks for this component with `props.vscrc` set and draws the panel natively on
// the phone. Box props are validated, so the state goes out as JSON in a single Text. The shape is RemoteView in
// types/index.d.ts; bump REMOTE_VIEW_VERSION on breaking changes.
const REMOTE_VIEW_VERSION = 1
export const isRemoteRender = (props: object) => Boolean((props as { vscrc?: unknown }).vscrc)

type RemoteViewInput = {
  tokens: readonly OrderToken[]
  limits: readonly Limit[]
  spanOf: (kind: string) => Span | undefined
  ctx: ContextReading | null
  contextColors: ContextColors
  contextSpan: Span | undefined
  cache: CacheReading | null
  cacheMode: CacheMode
  servers: readonly McpServer[]
  caffeine: Caffeine
  isStale: boolean
  now: number
}

// The limits the panel draws: those the layout places, then windows without a section of their own (a spend limit).
export const remoteView = (input: RemoteViewInput): RemoteView => {
  const { tokens, limits, spanOf, ctx, contextColors, contextSpan, cache, cacheMode, servers, caffeine, isStale, now } = input
  const sections = [...new Set(tokens.filter(isSection))]
  const placedKinds = ORDER.filter(kind => {
    const section = sectionOf(kind)
    return section !== undefined && sections.includes(section)
  })
  const extraKinds = limits.map(l => l.kind).filter(kind => sectionOf(kind) === undefined)
  const remoteLimits = [...placedKinds, ...extraKinds].map((kind): RemoteLimit => {
    const label = labelOf(kind)
    const limit = limits.find(l => l.kind === kind)
    if (!limit) return { kind, label, isMissing: true }
    const span = spanOf(kind)
    return {
      kind,
      label,
      percentUsed: limit.percentUsed,
      ...(limit.resetsAt ? { resetsAt: limit.resetsAt, resetsIn: untilReset(limit.resetsAt, now) } : {}),
      ...(span ? { span } : {}),
    }
  })
  return {
    vscrc: 'usage-bars',
    v: REMOTE_VIEW_VERSION,
    sections,
    limits: remoteLimits,
    ...(isStale ? { isStale: true as const } : {}),
    contextColors,
    context: ctx
      ? {
          percent: ctx.percent,
          used: ctx.used,
          max: ctx.max,
          ...(contextSpan ? { span: contextSpan } : {}),
          segments: ctx.segments.map(({ id, name, tokens: segmentTokens, kind }) => ({
            ...(id ? { id } : {}),
            name,
            tokens: segmentTokens,
            kind,
          })),
        }
      : null,
    mcp: servers.map(server => ({
      name: displayName(server.name),
      isConnected: server.isConnected,
      ...(server.problem ? { problem: server.problem } : {}),
      text: serverText(server),
    })),
    caffeine: { status: caffeine.status, text: caffeineText(caffeine, now) },
    cache: cache ? { ...cache, mode: cacheMode, ...cacheView(cache, cacheMode, now) } : null,
  }
}
