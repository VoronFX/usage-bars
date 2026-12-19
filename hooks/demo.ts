import type { CacheReading, ContextReading, ContextSegment, McpServer, PromptMark, Reading, WindowStart } from '../types'

// Sample data for /usage-bars demo: a way to try layouts and colours without a busy session, and what the README's
// previews are taken from. Times are offsets from when the demo starts, each half a minute short: countdowns round up,
// so they read the offset itself until the next minute starts, whatever second the demo starts on.
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SLACK = -MINUTE / 2

type DemoLimit = { kind: string; percentUsed: number; resetsIn: number }
type Demo = {
  description: string
  limits: DemoLimit[]
  /** The week's percentage when the current 5h window began. */
  weekAtWindowStart: number
  /** The 5h percentage at the last prompt's start and end. */
  prompt: { start: number; end: number }
  context: { segments: ContextSegment[]; max: number; atPromptStart: number }
  mcp: McpServer[]
  cache: { ttl: CacheReading['ttl']; leftMs: number }
  /** The cache-caffeine fork's `view`, its times as offsets. */
  caffeine: { status: string; paused?: string; until?: number; pokeAt?: number; wakeAt?: number; pokedAgo?: number; pokedBy?: string }
}

const segment = (id: string, name: string, tokens: number, color: string, kind: ContextSegment['kind'] = 'used'): ContextSegment => ({
  id,
  name,
  tokens,
  color,
  kind,
})

const SEGMENTS: ContextSegment[] = [
  segment('system_prompt', 'System prompt', 6_200, 'promptBorder'),
  segment('system_tools', 'System tools', 17_800, 'inactive'),
  segment('mcp_tools', 'MCP tools', 9_400, 'cyan_FOR_SUBAGENTS_ONLY'),
  segment('custom_agents', 'Custom agents', 1_100, 'permission'),
  segment('memory_files', 'Memory files', 4_300, 'claude'),
  segment('skills', 'Skills', 3_600, 'warning'),
  segment('messages', 'Messages', 318_000, 'purple_FOR_SUBAGENTS_ONLY'),
  segment('free_space', 'Free space', 606_600, 'promptBorder', 'free'),
  segment('autocompact_buffer', 'Autocompact buffer', 33_000, 'inactive', 'buffer'),
]

const MCP: McpServer[] = [
  { name: 'atlassian', tools: 31, isConnected: true },
  { name: 'plugin_context7_context7', tools: 2, isConnected: true },
  { name: 'github', tools: 0, isConnected: false, problem: 'failed' },
]

export const DEMOS: Record<string, Demo> = {
  sample: {
    description: 'mid-afternoon: a warm cache, caffeine keeping it warm',
    limits: [
      { kind: 'five_hour', percentUsed: 35, resetsIn: 3 * HOUR + 29 * MINUTE },
      { kind: 'seven_day', percentUsed: 57, resetsIn: 3 * DAY + 6 * HOUR },
      { kind: 'seven_day_overage_included', percentUsed: 12, resetsIn: 3 * DAY + 6 * HOUR },
    ],
    weekAtWindowStart: 49,
    prompt: { start: 29, end: 35 },
    context: { segments: SEGMENTS, max: 1_000_000, atPromptStart: 301_000 },
    mcp: MCP,
    cache: { ttl: '1h', leftMs: 42 * MINUTE },
    caffeine: { status: 'poke', pokeAt: 38 * MINUTE, pokedAgo: 22 * MINUTE, pokedBy: 'fork' },
  },
  expired: {
    description: 'late in the window: the 5h limit nearly spent, the cache expired, caffeine paused',
    limits: [
      { kind: 'five_hour', percentUsed: 93, resetsIn: HOUR + 12 * MINUTE },
      { kind: 'seven_day', percentUsed: 71, resetsIn: 3 * DAY + 2 * HOUR },
      { kind: 'seven_day_overage_included', percentUsed: 18, resetsIn: 3 * DAY + 2 * HOUR },
    ],
    weekAtWindowStart: 49,
    prompt: { start: 88, end: 93 },
    context: { segments: SEGMENTS, max: 1_000_000, atPromptStart: 301_000 },
    mcp: MCP,
    cache: { ttl: '1h', leftMs: -10 * MINUTE },
    caffeine: {
      status: 'paused',
      paused: '5h limit 93%',
      wakeAt: HOUR + 12 * MINUTE,
    },
  },
}

export type DemoData = {
  reading: Reading
  windowStart: WindowStart
  promptStart: PromptMark
  promptEnd: PromptMark
  context: ContextReading
  contextStart: number
  mcp: McpServer[]
  promptCache: CacheReading
  caffeine: Record<string, unknown>
}

const at = (now: number, offset: number | undefined) => (offset === undefined ? 0 : now + offset + SLACK)

export const demoData = (demo: Demo, now: number): DemoData => {
  const resetOf = (kind: string) => {
    const limit = demo.limits.find(l => l.kind === kind)
    return new Date(at(now, limit?.resetsIn ?? 0)).toISOString()
  }
  const fiveHourResetsAt = resetOf('five_hour')
  const used = demo.context.segments.filter(s => s.kind === 'used').reduce((sum, s) => sum + s.tokens, 0)
  const { caffeine } = demo
  return {
    reading: {
      limits: demo.limits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: new Date(at(now, l.resetsIn)).toISOString() })),
      at: now,
    },
    windowStart: { fiveHourResetsAt, weekResetsAt: resetOf('seven_day'), weekPercent: demo.weekAtWindowStart },
    promptStart: { fiveHourResetsAt, percent: demo.prompt.start },
    promptEnd: { fiveHourResetsAt, percent: demo.prompt.end },
    context: {
      segments: demo.context.segments,
      used,
      max: demo.context.max,
      percent: Math.round((used / demo.context.max) * 100),
    },
    contextStart: demo.context.atPromptStart,
    mcp: demo.mcp,
    promptCache: { ttl: demo.cache.ttl, expiresAt: now + demo.cache.leftMs + SLACK },
    caffeine: {
      status: caffeine.status,
      paused: caffeine.paused ?? '',
      until: at(now, caffeine.until),
      pokeAt: at(now, caffeine.pokeAt),
      wakeAt: at(now, caffeine.wakeAt),
      warmUntil: 0,
      pokedAt: caffeine.pokedAgo === undefined ? 0 : now - caffeine.pokedAgo,
      pokedBy: caffeine.pokedBy ?? '',
    },
  }
}
