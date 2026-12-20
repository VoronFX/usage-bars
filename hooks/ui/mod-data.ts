import type {
  CacheMode,
  CacheReading,
  ContextColors,
  ContextReading,
  Limit,
  McpServer,
  OrderToken,
  PanelLimit,
  Span,
  UsageBarsModData,
} from '../../types'
import { cacheView } from '../data/cache'
import type { Caffeine } from '../data/caffeine'
import { caffeineText } from '../data/caffeine'
import { labelOf, ORDER, sectionOf } from '../data/limits'
import { displayName, serverText } from '../data/mcp'
import { isSection } from '../layout'
import { untilReset } from '../time'

// An app that draws the panel itself (a phone remote for VS Code, say) renders AbovePrompt with `props.modData` set to
// the envelope version it reads, and gets the state as data. Box props are validated, so the data goes out as JSON in a single
// Text. The shape is UsageBarsModData in types/index.d.ts; bump DATA_VERSION on breaking changes to it.
const DATA_VERSION = 2
export const isDataRequest = (props: object) => typeof (props as { modData?: unknown }).modData === 'number'

type PanelDataInput = {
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

// Every limit known, whatever the layout: an app may want the figures rather than the panel. A limit the layout places
// but no reading has yet (Fable) comes as missing. Each names its section, so an app drawing the panel picks those in
// `sections`, and those without one, which the panel draws under its grid.
export const modData = (input: PanelDataInput): UsageBarsModData => {
  const { tokens, limits, spanOf, ctx, contextColors, contextSpan, cache, cacheMode, servers, caffeine, isStale, now } = input
  const sections = [...new Set(tokens.filter(isSection))]
  const isRead = (kind: string) => limits.some(l => l.kind === kind)
  const isPlaced = (kind: string) => sections.some(section => section === sectionOf(kind))
  const kinds = [
    ...ORDER.filter(kind => isRead(kind) || isPlaced(kind)),
    ...limits.map(l => l.kind).filter(kind => !ORDER.includes(kind)),
  ]
  const panelLimits = kinds.map((kind): PanelLimit => {
    const label = labelOf(kind)
    const section = sectionOf(kind)
    const head = { kind, label, ...(section ? { section } : {}) }
    const limit = limits.find(l => l.kind === kind)
    if (!limit) return { ...head, isMissing: true }
    const span = spanOf(kind)
    return {
      ...head,
      percentUsed: limit.percentUsed,
      ...(limit.resetsAt ? { resetsAt: limit.resetsAt, resetsIn: untilReset(limit.resetsAt, now) } : {}),
      ...(span ? { span } : {}),
    }
  })
  return {
    modData: 1,
    plugin: 'usage-bars',
    version: DATA_VERSION,
    data: {
      layout: [...tokens],
      sections,
      limits: panelLimits,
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
    },
  }
}
