import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  Register,
  RenderChildren,
  SessionContextBreakdown,
  SessionPromptCache,
  SessionRateLimit,
  Timer,
} from 'claude-code'

import type {
  CacheMode,
  CacheReading,
  ContextColors,
  DemoData,
  ContextReading,
  ContextSegment,
  Limit,
  McpProblem,
  McpServer,
  OrderToken,
  PromptMark,
  Reading,
  RemoteLimit,
  RemoteView,
  Section,
  Settings,
  Theme,
  WindowStart,
} from '../types'
import { DEMOS, demoData } from './demo'

const reading = atom({ plugin: 'usage-bars', key: 'reading' } as const, null)
const windowStart = atom({ plugin: 'usage-bars', key: 'windowStart' } as const, null)
const promptStart = atom({ plugin: 'usage-bars', key: 'promptStart' } as const, null)
const promptEnd = atom({ plugin: 'usage-bars', key: 'promptEnd' } as const, null)
const promptEndPending = atom({ plugin: 'usage-bars', key: 'promptEndPending' } as const, false)
const notificationTurn = atom({ plugin: 'usage-bars', key: 'notificationTurn' } as const, false)
const mcp = atom({ plugin: 'usage-bars', key: 'mcp' } as const, [])
const mcpListed = atom({ plugin: 'usage-bars', key: 'mcpListed' } as const, [])
const context = atom({ plugin: 'usage-bars', key: 'context' } as const, null)
const contextStart = atom({ plugin: 'usage-bars', key: 'contextStart' } as const, null)
const promptCache = atom({ plugin: 'usage-bars', key: 'promptCache' } as const, null)
const DEFAULT_SETTINGS: Settings = { order: [], theme: 'dark', contextColors: 'single', fade: true, cacheMode: 'drain' }
const settings = atom({ plugin: 'usage-bars', key: 'settings' } as const, DEFAULT_SETTINGS)
const demo = atom({ plugin: 'usage-bars', key: 'demo' } as const, null)

// Writes only when the value would change: every write redraws the atom's readers, the panel among them. The state
// library wants each atom named where it's read and updated, so callers pass the value read and the update; `next`
// goes to update itself, which applies it again to a value another write changed meanwhile. Resolves whether it wrote.
const changeWith = async <T,>(
  current: T,
  next: (current: T) => T,
  apply: (next: (current: T) => T) => Promise<unknown>,
) => {
  if (next(current) === current) return false
  await apply(next)
  return true
}
const whenChanged = <T,>(
  current: T,
  value: T,
  apply: (next: (current: T) => T) => Promise<unknown>,
  isSame: (a: T, b: T) => boolean = Object.is,
) => changeWith(current, c => (isSame(c, value) ? c : value), apply)
const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// The settings live in the shared store so they survive restarts and reach every open session within SYNC_MS.
const SETTINGS_KEY = 'settings'
const THEMES: Theme[] = ['dark', 'light']
const CONTEXT_COLORS: ContextColors[] = ['single', 'category', 'dialog']
const CACHE_MODES: CacheMode[] = ['drain', 'fill']
const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme)
const isContextColors = (value: unknown): value is ContextColors => CONTEXT_COLORS.includes(value as ContextColors)
const isCacheMode = (value: unknown): value is CacheMode => CACHE_MODES.includes(value as CacheMode)
const SECTIONS: Section[] = ['5h', 'week', 'fable', 'cache', 'context', 'categories', 'mcp', 'caffeine']
// What an empty `order` draws.
const DEFAULT_LAYOUT: OrderToken[] = ['5h', 'week', 'mcp', '|', 'context', 'categories', 'categories']
// A layout saved before spans existed may break their rules (a section written twice apart); it draws the default.
const layoutOf = (saved: readonly OrderToken[]) => (saved.length > 0 && !layoutProblem(saved) ? saved : DEFAULT_LAYOUT)
const isSection = (value: unknown): value is Section => SECTIONS.includes(value as Section)
const isOrderToken = (value: unknown): value is OrderToken => value === '|' || isSection(value)
const sameList = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((s, i) => s === b[i])

// A value from the store or from an older version, each setting checked and an unknown one read as its default.
const toSettings = (value: unknown): Settings => {
  const saved = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof Settings, unknown>>
  return {
    order: Array.isArray(saved.order) ? saved.order.filter(isOrderToken) : DEFAULT_SETTINGS.order,
    theme: isTheme(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme,
    contextColors: isContextColors(saved.contextColors) ? saved.contextColors : DEFAULT_SETTINGS.contextColors,
    fade: typeof saved.fade === 'boolean' ? saved.fade : DEFAULT_SETTINGS.fade,
    cacheMode: isCacheMode(saved.cacheMode) ? saved.cacheMode : DEFAULT_SETTINGS.cacheMode,
  }
}
const sameSettings = (a: Settings, b: Settings) =>
  sameList(a.order, b.order) &&
  a.theme === b.theme &&
  a.contextColors === b.contextColors &&
  a.fade === b.fade &&
  a.cacheMode === b.cacheMode
const readSettings = async ($: EngineInterface) => toSettings(await read($, settings))

// A demo an older version left in the session's state, without `data`, is no demo.
const demoOf = async ($: EngineInterface) => {
  const shown = await read($, demo)
  return shown && typeof shown.data === 'object' && shown.data !== null ? shown : null
}
const isDemo = async ($: EngineInterface) => (await demoOf($)) !== null

// What a command changes is written onto the settings in the store, not onto this session's copy, which may be up to
// SYNC_MS older: another session's newer change to another setting stands. A demo is for trying things out: settings
// changed during it apply until it ends, and the store's don't replace them.
const saveSettings = async ($: EngineInterface, change: Partial<Settings>) => {
  const isTrial = await isDemo($)
  const base = isTrial ? await readSettings($) : toSettings((await $.store.get(SETTINGS_KEY)) ?? (await readSettings($)))
  const next = { ...base, ...change }
  if (!isTrial) await $.store.set(SETTINGS_KEY, next)
  await changeWith(
    await read($, settings),
    current => (sameSettings(toSettings(current), next) ? current : next),
    apply => update($, settings, apply),
  )
  await armCacheRedraw($)
  return next
}

// Versions before 0.20 kept each setting under a key of its own; their values are taken over once.
const loadSettings = async ($: EngineInterface) => {
  if (await isDemo($)) return
  let saved = await $.store.get(SETTINGS_KEY)
  if (saved === undefined) {
    const keys = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]
    saved = Object.fromEntries(await Promise.all(keys.map(async key => [key, await $.store.get(key)])))
    await $.store.set(SETTINGS_KEY, toSettings(saved))
  }
  const next = toSettings(saved)
  const before = await readSettings($)
  if (sameSettings(before, next)) return
  await update($, settings, () => next)
  if (!sameList(before.order, next.order)) await armCacheRedraw($)
}

const HELP = `/usage-bars                     this help (also /usage-bars help)
/usage-bars layout              show the layout and the other settings
/usage-bars layout <words>…     set the layout
/usage-bars layout reset        go back to the default layout
/usage-bars theme dark|light    colours for a dark or light editor theme (default dark)
/usage-bars context single|category|dialog
                                how the context bar is coloured (default single):
                                  single    one colour, as the limit bars
                                  category  a fixed colour per category, messages blue
                                  dialog    by position, as the /context dialog does
/usage-bars fade on|off         draw the fill outside a bar's bright span faint (default on)
/usage-bars cache drain|fill    how the cache bar moves (default drain):
                                  drain     shrinks as the cache ages, "cold" once expired
                                  fill      grows as the cache ages, "expired" once full
/usage-bars refresh             re-read MCP servers, context and usage limits now
/usage-bars demo [<name>|off]   show sample data instead of this session's (list the
                                samples, show one, or go back); settings changed
                                meanwhile aren't saved

Writing a layout
  Each word is one row. "c" (or "|") starts the next column.
  Repeat a section down a column to give it more rows, or on the same row of
  neighbouring columns to make it span them. Only the sections you list are shown.

Sections
  5h           5-hour limit and the time until it resets; only what your last
               prompt used is bright
  week         weekly limit and the time until it resets; what was used before
               the current 5h window is fainter
  fable        Fable limit ("—" until Claude Code reports it)
  cache        the prompt cache's time left, of its 5m or 1h life; empty and
               "cold" before anything is cached
  context      context window, with percent and used/max tokens; in single
               colour only what your last prompt added is bright
  categories   context categories, largest first; more rows show more of them
  mcp          MCP servers: connected, failed, needs sign-in or disconnected
  caffeine     the cache-caffeine plugin: on or off and for how long; on the
               VoronFX fork also the next poke or a pause, and the last poke
               (switch it with /caffeine)
  A limit with no section of its own (a spend limit) gets a row under the panel.

Examples
  layout 5h week mcp c context categories categories      (the default)
    5h      Context
    Week    categories
    MCP     categories

  layout context 5h week c context categories mcp
    Context ──────────────
    5h      categories
    Week    MCP

  layout 5h context categories c week context categories
    5h      Week
    Context ──────────────
    categories ───────────

  layout context categories
    Context
    categories`

const describeSettings = (current: Settings, demoName?: string) => {
  const effective = layoutOf(current.order)
  const isSetAside = current.order.length > 0 && effective === DEFAULT_LAYOUT
  const notInLayout = SECTIONS.filter(s => !effective.includes(s))
  return [
    `Layout: ${effective.join(' ')}${current.order.length > 0 && !isSetAside ? '' : ' (default)'}.`,
    ...(isSetAside ? [`The saved layout "${current.order.join(' ')}" breaks the span rules, so the default is drawn.`] : []),
    ...(notInLayout.length > 0 ? [`Not shown: ${notInLayout.join(', ')}.`] : []),
    `Theme: ${current.theme}.`,
    `Context bar: ${current.contextColors}.`,
    `Fading: ${current.fade ? 'on' : 'off'}.`,
    `Cache bar: ${current.cacheMode}.`,
    ...(demoName ? [`Demo: ${demoName} (settings aren't saved until "/usage-bars demo off").`] : []),
    'Run "/usage-bars help" for how to change it.',
  ].join(' ')
}

// `/usage-bars <verb> <word>` for the settings that take one word.
const choiceOf = (verb: string | undefined, word: string): Partial<Settings> | undefined => {
  if (verb === 'theme' && isTheme(word)) return { theme: word }
  if (verb === 'context' && isContextColors(word)) return { contextColors: word }
  if (verb === 'fade' && (word === 'on' || word === 'off')) return { fade: word === 'on' }
  if (verb === 'cache' && isCacheMode(word)) return { cacheMode: word }
  return undefined
}

const runCommand = async ($: EngineInterface, args: string) => {
  const [verb, ...rest] = args.replace(/\|/g, ' | ').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const current = await readSettings($)
  const demoName = (await demoOf($))?.name
  const apply = async (change: Partial<Settings>) => describeSettings(await saveSettings($, change), demoName)
  const [word] = rest

  if (verb === undefined) return HELP
  if (verb === 'demo' && rest.length <= 1) return runDemo($, word)
  if (verb === 'refresh' && rest.length === 0) return refreshAll($)
  const choice = rest.length === 1 && word !== undefined ? choiceOf(verb, word) : undefined
  if (choice) return apply(choice)
  if (verb !== 'layout') return HELP
  if (rest.length === 0) return describeSettings(current, demoName)

  let next: OrderToken[]
  if (rest.length === 1 && rest[0] === 'reset') {
    next = []
  } else {
    // "c" is a column break too: quicker to type than "|".
    const words = rest.map(word => (word === 'c' ? '|' : word))
    const unknown = words.filter(word => !isOrderToken(word))
    if (unknown.length > 0) return `Unknown section: ${unknown.join(', ')}. Sections: ${SECTIONS.join(', ')}.`
    next = words.filter(isOrderToken)
    const problem = layoutProblem(next)
    if (problem) return `Layout not changed: ${problem}`
  }

  return apply({ order: next })
}

const DEMO_NAMES = Object.keys(DEMOS)
const runDemo = async ($: EngineInterface, name: string | undefined) => {
  if (name === 'off') {
    if (!(await isDemo($))) return 'No demo is on.'
    await update($, demo, () => null)
    await loadSettings($)
    await armCacheRedraw($)
    return "Demo off: back to this session's data and your saved settings."
  }
  const chosen = name !== undefined && Object.hasOwn(DEMOS, name) ? DEMOS[name] : undefined
  if (!name || !chosen) {
    const list = DEMO_NAMES.map(demoName => `${demoName} (${DEMOS[demoName]?.description})`).join('; ')
    return `${name ? `No demo "${name}". ` : ''}Demos: ${list}. Run "/usage-bars demo <name>" to show one and "/usage-bars demo off" to go back.`
  }
  const data = demoData(chosen, await $.clock.now())
  await update($, demo, () => ({ name, data }))
  await armCacheRedraw($)
  return `Showing the ${name} demo: ${chosen.description}. Settings changed now aren't saved; "/usage-bars demo off" goes back.`
}

// What the panel draws: the live values, or a demo's sample in their place. The hooks keep the live ones up to date
// either way, and other plugins (cache-caffeine reads `reading`) only ever see those.
type View = {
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
const readView = async ($: EngineInterface): Promise<View> => {
  const shown = await demoOf($)
  if (shown) return { ...shown.data, isSample: true }
  const [r, ws, ps, pe, ctx, cs, servers, cache] = await Promise.all([
    read($, reading),
    read($, windowStart),
    read($, promptStart),
    read($, promptEnd),
    read($, context),
    read($, contextStart),
    read($, mcp),
    read($, promptCache),
  ])
  return {
    reading: r,
    windowStart: ws,
    promptStart: ps,
    promptEnd: pe,
    context: ctx,
    contextStart: cs,
    mcp: servers,
    promptCache: cache,
  }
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
const refreshContext = async ($: EngineInterface) => saveContext($, (await $.session.usage({ breakdown: 'summary' })).context.breakdown)

// The engine measures the session after each main turn. Between those the turn's requests move the cache's expiry and
// grow the context, a typed prompt adds to it, and a compaction, /clear or rewind shrinks it.
const refreshLive = async ($: EngineInterface) => {
  const usage = await $.session.usage({ breakdown: 'summary' })
  await savePromptCache($, usage.promptCache)
  await saveContext($, usage.context.breakdown)
}

const saveContext = async ($: EngineInterface, window: SessionContextBreakdown | undefined) => {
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
  // Within a prompt the context only grows; it shrinks when compacted (or cleared, or rewound), and what the prompt
  // adds from then on is counted from there.
  const start = await read($, contextStart)
  if (start !== null && fresh.used < start) {
    await update($, contextStart, () => fresh.used)
    await savePromptMarks($)
  }
}

const compactTokens = (n: number) =>
  n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`

// Not real servers worth watching: the editor bridge and tools registered by mods.
const MCP_HIDDEN = new Set(['claude-vscode', 'plugin-authoring'])

// `mcp__<server>__<tool>` -> server; a plugin's server `plugin_<plugin>_<name>` shows as `<name>`.
const serverOf = (tool: string) => {
  const rest = tool.slice('mcp__'.length)
  const end = rest.lastIndexOf('__')
  return end > 0 ? rest.slice(0, end) : rest
}
const displayName = (server: string) => server.match(/^plugin_[^_]+_(.+)$/)?.[1] ?? server

// /mcp names a server `claude.ai Gmail` or `plugin:context7:context7`; its tools spell it `claude_ai_Gmail`,
// `plugin_context7_context7`.
const toolSpelling = (server: string) => server.replace(/[^A-Za-z0-9_-]/g, '_')
const isMcpProblem = (reason: string): reason is McpProblem => reason === 'failed' || reason === 'auth'

// A mod can't list the session's servers, so the `mcp.connect` hook notes each one the engine joins, and
// `$.mcp.connect` reports how a noted one stands without dialing it again. Only servers without tools are asked: the
// rest are connected. Asking may wait on a server still dialing, so it runs off the turn hooks, one at a time: a call
// made while one runs gets that one's answer.
let probing: Promise<Map<string, McpProblem>> | undefined
const probeMcp = ($: EngineInterface, connected: ReadonlyMap<string, number>) => {
  probing ??= (async () => {
    const problems = new Map<string, McpProblem>()
    const unanswered = ((await read($, mcpListed)) ?? []).filter(server => {
      const name = toolSpelling(server)
      return !connected.has(name) && !MCP_HIDDEN.has(name)
    })
    await Promise.all(
      unanswered.map(async server => {
        const result = await $.mcp.connect(server).catch(() => null)
        if (result && !result.isConnected && isMcpProblem(result.reason)) problems.set(toolSpelling(server), result.reason)
      }),
    )
    return problems
  })().finally(() => {
    probing = undefined
  })
  return probing
}

const isSameServer = (a: McpServer, b: McpServer | undefined) =>
  a.name === b?.name && a.isConnected === b.isConnected && a.tools === b.tools && a.problem === b.problem

// A server with tools is connected; one seen earlier in the session that lost them is down; one that failed to join
// shows once `probe` asks after it, and keeps its problem until asked again. `reset` forgets servers seen earlier, so
// one removed from the session drops out instead of reading "disconnected". Resolves whether the list changed.
const refreshMcp = async ($: EngineInterface, { reset = false, probe = false } = {}) => {
  const counts = new Map<string, number>()
  for (const tool of await $.tool.list()) {
    if (!tool.mcp) continue
    const server = serverOf(tool.name)
    if (!MCP_HIDDEN.has(server)) counts.set(server, (counts.get(server) ?? 0) + 1)
  }
  const problems = probe ? await probeMcp($, counts) : undefined
  return changeWith(
    await read($, mcp),
    previous => {
      const problemOf = (name: string) => (problems ? problems.get(name) : previous.find(s => s.name === name)?.problem)
      const seen = new Set([...(reset ? [] : previous.map(s => s.name)), ...counts.keys(), ...(problems?.keys() ?? [])])
      const next: McpServer[] = [...seen]
        .map(name => {
          const problem = counts.has(name) ? undefined : problemOf(name)
          return { name, tools: counts.get(name) ?? 0, isConnected: counts.has(name), ...(problem ? { problem } : {}) }
        })
        .sort((a, b) => displayName(a.name).localeCompare(displayName(b.name)))
      const isSame = next.length === previous.length && next.every((s, i) => isSameServer(s, previous[i]))
      return isSame ? previous : next
    },
    apply => update($, mcp, apply),
  )
}

const MCP_PROBLEM_TEXT: Record<McpProblem, string> = { failed: 'failed', auth: 'needs sign-in' }
const serverText = (server: McpServer) =>
  server.isConnected
    ? displayName(server.name)
    : `${displayName(server.name)} (${server.problem ? MCP_PROBLEM_TEXT[server.problem] : 'disconnected'})`

const STORE_KEY = 'lastReading'
const CELLS = 12
// The Fable limit is the window the usage dialog labels "Fable limit". Claude Code doesn't always report it to mods,
// so its row is drawn with '—' until a reading has it.
const FABLE_KIND = 'seven_day_overage_included'
const LABELS: Record<string, string> = { five_hour: '5h', seven_day: 'Week', [FABLE_KIND]: 'Fable', spend_limit: 'Spend' }
const ORDER = ['five_hour', 'seven_day', FABLE_KIND, 'spend_limit']
// Limits without a section (a gateway's spend limit) are always shown.
const SECTION_OF_KIND: Record<string, Section> = { five_hour: '5h', seven_day: 'week', [FABLE_KIND]: 'fable' }
// Kinds come from readings, the shared store's included: one named like an Object property (`constructor`) is a kind
// like any other.
const labelOf = (kind: string) => (Object.hasOwn(LABELS, kind) ? (LABELS[kind] ?? kind) : kind)
const sectionOf = (kind: string) => (Object.hasOwn(SECTION_OF_KIND, kind) ? SECTION_OF_KIND[kind] : undefined)

const bar = (percent: number, span: Span | undefined, width: number) => {
  const barCells = (p: number) => Math.max(0, Math.min(width, Math.round((p / 100) * width)))
  const filled = barCells(percent)
  const from = span ? Math.min(filled, barCells(span.from)) : 0
  const to = span ? Math.min(filled, Math.max(from, barCells(span.to))) : filled
  return {
    before: '█'.repeat(from),
    span: '█'.repeat(to - from),
    after: '█'.repeat(filled - to),
    empty: '░'.repeat(width - filled),
  }
}

// The VS Code /context dialog ignores the categories' theme keys and colours each non-empty, non-deferred row by its
// position among them with the webview's chart palette (--app-chart-1..8), Free space's slot included though it
// isn't drawn. A mod's Box can't use CSS variables (they drew transparent), and the mod API doesn't say whether the
// editor theme is light or dark, so each palette holds Dark+'s or Light+'s values and /usage-bars theme picks one.
// `categories` is the category colour mode's: the same chart colours, fixed to the engine's category ids, with
// messages, the largest category in a long conversation, in the limit bars' blue; `other` is for a buffer or a
// category this table doesn't know.
type Palette = {
  chart: string[]
  categories: Record<string, string>
  other: string
  track: string
  fill: string
  fillHigh: string
  stale: string
}
const PALETTES: Record<Theme, Palette> = {
  dark: {
    chart: ['#d18616', '#3794ff', '#89d185', '#cca700', '#b180d7', '#f14c4c', '#11a8cd', '#cccccc'],
    categories: {
      system_prompt: '#d18616',
      system_tools: '#89d185',
      mcp_tools: '#11a8cd',
      mcp_instructions: '#11a8cd',
      custom_agents: '#f14c4c',
      memory_files: '#cca700',
      skills: '#b180d7',
      messages: '#0e70c0',
    },
    other: '#cccccc',
    track: '#7f7f7f66', // --vscode-widget-border fallback
    fill: '#0e70c0', // --vscode-progressBar-background
    fillHigh: '#d97757', // --app-claude-orange
    stale: '#8b8b8b',
  },
  light: {
    chart: ['#d18616', '#1a85ff', '#388a34', '#bf8803', '#652d90', '#e51400', '#0598bc', '#616161'],
    categories: {
      system_prompt: '#d18616',
      system_tools: '#388a34',
      mcp_tools: '#0598bc',
      mcp_instructions: '#0598bc',
      custom_agents: '#e51400',
      memory_files: '#bf8803',
      skills: '#652d90',
      messages: '#0e70c0',
    },
    other: '#616161',
    track: '#cecece', // Light+ --vscode-input-border
    fill: '#0e70c0',
    fillHigh: '#d97757',
    stale: '#a6a6a6',
  },
}
const dialogFill = (palette: Palette, segment: ContextSegment, index: number) =>
  segment.kind === 'free' ? palette.track : (palette.chart[index % palette.chart.length] ?? palette.track)
const categoryFill = (palette: Palette, segment: ContextSegment) =>
  segment.kind === 'free' ? palette.track : ((segment.id && palette.categories[segment.id]) ?? palette.other)

const CONTEXT_CELLS = 20
// The cells every bar row shares, so bars in one column start and end at the same place. Cells count monospace
// characters, exact in the terminal. The panel's proportional font draws a label at its own width: W and M wider
// than a cell ("Week" overflowed 4 cells), f, i, l, t and r about half of one ("Caffeine" in 8 cells, the widest
// label in its column, pushed every bar in it right). So a label is counted by an estimate per letter, rounded up.
// Digits are narrower than a cell, so the figures fit their character counts: "100%", and "6d 23h" or "153k/1M".
const letterCells = (letter: string) =>
  /[WMmw]/.test(letter) ? 1.5 : /[fijlrtI1 ]/.test(letter) ? 0.5 : /[A-Z]/.test(letter) ? 1.1 : 1
const labelCells = (label: string, isTerminal: boolean) =>
  isTerminal ? label.length : Math.ceil([...label].reduce((cells, letter) => cells + letterCells(letter), 0))
const PERCENT_CELLS = 4
const DETAIL_CELLS = 7
const CELL_CHAR: Record<ContextSegment['kind'], string> = { used: '█', buffer: '▒', free: '░' }

// Cumulative rounding so the cells always add up to CONTEXT_CELLS and a small row is never rounded away twice.
const contextCells = (ctx: ContextReading, colorOf: (segment: ContextSegment, index: number) => string) => {
  const cells: { color: string; kind: ContextSegment['kind'] }[] = []
  let tokensSoFar = 0
  for (const [index, segment] of ctx.segments.entries()) {
    tokensSoFar += segment.tokens
    const end = Math.min(CONTEXT_CELLS, Math.round((tokensSoFar / ctx.max) * CONTEXT_CELLS))
    while (cells.length < end) cells.push({ color: colorOf(segment, index), kind: segment.kind })
  }
  while (cells.length < CONTEXT_CELLS) cells.push({ color: 'inactive', kind: 'free' })
  return cells
}

const colorFor = (percent: number) => (percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'success')

// Graphical surfaces (VS Code, desktop, mobile) draw the bar from Boxes, styled like the extension's own
// "Account & usage" dialog: a thin track in the input-border color, a progress-bar fill, Claude orange from 80%.
// Not an Svg: the VS Code webview rasterizes an Svg in a shared queue, shows its alt text when that runs past a
// second, and bans that exact source for 5 minutes when it runs past two (a busy or backgrounded window does it).
// The bar then sat as text until the percentage moved. Boxes are plain DOM and always draw.
// Bars stretch to fill the row; this is the floor a narrow panel squeezes them to.
const MIN_BAR_WIDTH = 6
// Box heights are in line heights on these surfaces: about 6px against an 18px line.
const BAR_HEIGHT = 0.34
// A segment's height, a line, centred on the track and cut to it: the extension's new look rounds every Box with a
// background by 4px, which made each segment a pill. Taller than the track by more than that at either edge, the
// rounded corners fall outside what the track shows.
const SEGMENT_HEIGHT = 1
// Text's visual center sits below its line box's center. The row centers each item's margin box, so a top margin
// moves the bar down by half of it: about 1px.
const BAR_NUDGE = 0.11
// Height of every graphical row but the last, in line heights: 0.88 of the 18px line is about 16px (0.75 was too tight).
const ROW_HEIGHT = 0.88
// Space between grid columns, in cells.
const COLUMN_GAP = 1
const CLEAR = '#00000000'
const HIGH_AT = 80
// Alpha appended to the fill outside a bar's bright span (see limitRow): darker on a dark theme, paler on a light one,
// and still the fill's hue, unlike the grey track.
const FAINT_ALPHA = '80'

// The cache-caffeine plugin's session state, read to show it; it draws its own switch only in the terminal and the
// desktop app. Not a `dependencies` entry, which would make usage-bars require it, so its contract isn't typed here
// and the shape is checked instead. The VoronFX fork publishes `view`, what it is doing; the original only `brew`,
// written once it's switched, so no value (a new session, or the plugin not installed) reads as off.
type CaffeineStatus = 'off' | 'on' | 'waiting' | 'warm' | 'poke' | 'paused' | 'cold'
// `warmUntil` counts the fork's pokes, which Claude Code's own cache figure does not see; `pokedAt` is its last poke.
type Caffeine = {
  status: CaffeineStatus
  until: number
  pokeAt: number
  paused: string
  wakeAt: number
  warmUntil: number
  pokedAt: number
  isForked: boolean
}
const CAFFEINE_OFF: Caffeine = {
  status: 'off',
  until: 0,
  pokeAt: 0,
  paused: '',
  wakeAt: 0,
  warmUntil: 0,
  pokedAt: 0,
  isForked: false,
}
const CAFFEINE_VIEW = { plugin: 'cache-caffeine', key: 'view' }
const CAFFEINE_BREW = { plugin: 'cache-caffeine', key: 'brew' }
const CAFFEINE_STATUSES: CaffeineStatus[] = ['off', 'waiting', 'warm', 'poke', 'paused', 'cold']
// A time another plugin wrote: one a Date can't hold (NaN, 1e300) reads as none, as an absent one does.
const timeOr0 = (value: unknown) => (typeof value === 'number' && Math.abs(value) <= 8.64e15 ? value : 0)

type Loose = Record<string, unknown> | null | undefined
// `shown`: a demo's stand-in for the plugin's view.
const readCaffeine = async ($: EngineInterface, shown?: Loose): Promise<Caffeine> => {
  const view = shown ?? ((await $.state.get(CAFFEINE_VIEW as never).catch(() => ({}))) as { value?: Loose }).value
  if (view && CAFFEINE_STATUSES.includes(view.status as CaffeineStatus)) {
    return {
      status: view.status as CaffeineStatus,
      until: timeOr0(view.until),
      pokeAt: timeOr0(view.pokeAt),
      paused: typeof view.paused === 'string' ? view.paused : '',
      wakeAt: timeOr0(view.wakeAt),
      warmUntil: timeOr0(view.warmUntil),
      pokedAt: timeOr0(view.pokedAt),
      isForked: view.pokedBy === 'fork',
    }
  }
  const brew = ((await $.state.get(CAFFEINE_BREW as never).catch(() => ({}))) as { value?: Loose }).value
  return brew && typeof brew.isOn === 'boolean'
    ? { ...CAFFEINE_OFF, status: brew.isOn ? 'on' : 'off', until: timeOr0(brew.until) }
    : CAFFEINE_OFF
}

// The row's words: what it's doing, then how long it stays on and a booked wake.
const caffeineText = (state: Caffeine, now: number) => {
  const inSpan = (at: number) => untilTime(at, now)
  const head: Record<CaffeineStatus, string> = {
    off: 'off',
    on: 'on',
    waiting: 'on · waits for a reply',
    warm: 'on · warm',
    poke: state.pokeAt > now ? `on · poke in ${inSpan(state.pokeAt)}` : 'on · poking',
    paused: `paused · ${state.paused}`,
    cold: 'on · cache cold',
  }
  const left = state.status !== 'off' && state.until > now ? `${inSpan(state.until)} left` : ''
  const wake = state.wakeAt > now ? `wake in ${inSpan(state.wakeAt)}` : ''
  const poked =
    state.status !== 'off' && state.pokedAt && state.pokedAt <= now
      ? `${state.isForked ? 'forked' : 'poked'} ${agoText(now - state.pokedAt)} ago`
      : ''
  return [head[state.status], poked, left, wake].filter(Boolean).join(' · ')
}

const agoText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const caffeineColor = (status: CaffeineStatus) =>
  status === 'off' ? undefined : status === 'paused' || status === 'cold' ? 'warning' : 'success'

const untilReset = (resetsAt: string | undefined, now: number) => (resetsAt ? untilTime(Date.parse(resetsAt), now) : '')

const untilTime = (at: number, now: number) => {
  // Snapped to its minute and the remainder rounded up, so the shown minutes tick over at each wall-clock minute
  // start, when the minute redraw lands, whatever second the time falls on.
  const ms = Math.round(at / 60_000) * 60_000 - now
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'now'
  const minutes = Math.ceil(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

const toLimits = (rateLimits: SessionRateLimit[]): Limit[] =>
  rateLimits
    .map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

// The Fable row is drawn before any reading has the Fable window.
type LimitView = Limit & { isMissing?: true }

const isLimit = (value: unknown): value is Limit => {
  const limit = value as Limit
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof limit.kind === 'string' &&
    Number.isFinite(limit.percentUsed) &&
    (limit.resetsAt === undefined || typeof limit.resetsAt === 'string')
  )
}
// Every session writes to the store and so did every earlier version: limits are checked one by one, and a reading
// dated past now (a clock that ran ahead, a config copied from another machine) is none, as it would stop every
// newer reading from replacing it.
const FUTURE_SLACK_MS = 60_000
const readingOf = (value: unknown, now: number): Reading | null => {
  const saved = value as Reading
  if (typeof value !== 'object' || value === null || !Array.isArray(saved.limits) || !Number.isFinite(saved.at)) return null
  if (saved.at > now + FUTURE_SLACK_MS) return null
  return { limits: saved.limits.filter(isLimit), at: saved.at }
}

// A session only measures its own requests, so an idle one keeps showing what it saw last while other sessions
// spend the same plan. Every session saves its readings to the shared store; adopt a newer one from there.
const SYNC_MS = 15_000
const syncFromStore = async ($: EngineInterface) => {
  await loadSettings($)
  const savedStart = await $.store.get(WINDOW_START_KEY)
  if (isWindowStart(savedStart)) await adoptWindowStart($, savedStart)
  await adoptStoredReading($)
}

const adoptStoredReading = async ($: EngineInterface) => {
  const saved = readingOf(await $.store.get(STORE_KEY), await $.clock.now())
  if (!saved) return
  await changeWith(
    await read($, reading),
    current =>
      !current ? saved : current.at >= saved.at ? current : { limits: mergeLimits(current.limits, saved.limits, saved.at), at: saved.at },
    apply => update($, reading, apply),
  )
}

// The reset countdowns are computed while drawing, so nothing else would redraw them as time passes. Each wait is
// measured to the next wall-clock minute rather than repeated, so timer lateness never accumulates; the small offset
// keeps a slightly early firing from landing just before the boundary.
const MINUTE_MS = 60_000
const PAST_BOUNDARY_MS = 50
const redrawEachMinute = async ($: EngineInterface) => {
  const now = await $.clock.now()
  $.clock.after(MINUTE_MS - (now % MINUTE_MS) + PAST_BOUNDARY_MS, () => {
    $.ui.invalidate('ui.render')
    return redrawEachMinute($)
  })
}

// The cache bar is the share of the prompt cache's life still ahead, Claude orange once HIGH_AT percent of it is gone.
// Before the session's first response nothing is cached, which reads as cold.
const TTL_MS: Record<CacheReading['ttl'], number> = { '5m': 5 * MINUTE_MS, '1h': 60 * MINUTE_MS }
const toCacheReading = (cache: SessionPromptCache | undefined): CacheReading | null =>
  cache ? { ttl: cache.ttl, ...(cache.expiresAt !== undefined ? { expiresAt: cache.expiresAt } : {}) } : null

const cacheLeft = (cache: CacheReading | null, now: number) => {
  const ms = cache?.expiresAt === undefined ? 0 : Math.max(0, cache.expiresAt - now)
  return { ms, percent: cache ? Math.min(100, (ms / TTL_MS[cache.ttl]) * 100) : 0 }
}
// cache-caffeine's fork pokes read the cache outside the main thread, so Claude Code's figure misses them; the later
// of the two is when the cache runs out.
const withCaffeine = (cache: CacheReading | null, caffeine: Caffeine): CacheReading | null =>
  cache && caffeine.status !== 'off' && caffeine.warmUntil > (cache.expiresAt ?? 0)
    ? { ...cache, expiresAt: caffeine.warmUntil }
    : cache

// In its last minute the countdown steps by LAST_MINUTE_STEP_MS, as its redraws do.
const LAST_MINUTE_STEP_MS = 5000
const countdownText = (ms: number) =>
  ms >= MINUTE_MS ? `${Math.ceil(ms / MINUTE_MS)}m` : `${(Math.ceil(ms / LAST_MINUTE_STEP_MS) * LAST_MINUTE_STEP_MS) / 1000}s`

// `drain` fills the bar with the share of the cache's life ahead, `fill` with the share gone, full and `expired` once
// it has run out. With nothing cached both are empty and cold.
const cacheView = (cache: CacheReading | null, mode: CacheMode, now: number) => {
  const { ms, percent } = cacheLeft(cache, now)
  const isFilling = mode === 'fill' && cache?.expiresAt !== undefined
  return {
    percentLeft: percent,
    percentFilled: isFilling ? 100 - percent : percent,
    text: ms > 0 ? countdownText(ms) : isFilling ? 'expired' : 'cold',
  }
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
const armCacheRedraw = async ($: EngineInterface) => {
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

const savePromptCache = async ($: EngineInterface, cache: SessionPromptCache | undefined) => {
  const next = toCacheReading(cache)
  await changeWith(
    await read($, promptCache),
    current => (current?.ttl === next?.ttl && current?.expiresAt === next?.expiresAt ? current : next),
    apply => update($, promptCache, apply),
  )
  await armCacheRedraw($)
}

// Claude Code doesn't report every window in every reading (a reading with only `seven_day` hid the 5h bar), so a
// window missing from the fresh one keeps its last value; once its reset has passed it reads 0% until reported again.
const expire = (limit: Limit, at: number): Limit =>
  limit.resetsAt !== undefined && Date.parse(limit.resetsAt) <= at ? { kind: limit.kind, percentUsed: 0 } : limit

// Use within a window only grows, but the response headers and the usage endpoint round it differently, and another
// session's reading may be older in substance than its timestamp: a fresh figure a little lower for the same reset
// would move the bar back. The higher one stands until the window resets. A limit reset by hand keeps its reset time
// and drops far below what any rounding or lag explains, so a drop past HOLD_SLACK is taken as it reads.
const HOLD_SLACK = 5
const wasResetByHand = (before: Limit, after: Limit) =>
  sameReset(before.resetsAt, after.resetsAt) && before.percentUsed - after.percentUsed > HOLD_SLACK

const holdHighest = (limit: Limit, previous: readonly Limit[]): Limit => {
  const before = previous.find(l => l.kind === limit.kind)
  return before && before.percentUsed > limit.percentUsed && sameReset(before.resetsAt, limit.resetsAt) && !wasResetByHand(before, limit)
    ? { ...limit, percentUsed: before.percentUsed }
    : limit
}

const mergeLimits = (previous: readonly Limit[], fresh: readonly Limit[], at: number): Limit[] => {
  const reported = new Set(fresh.map(l => l.kind))
  const carried = previous.filter(l => !reported.has(l.kind)).map(l => expire(l, at))
  return [...fresh.map(l => holdHighest(l, previous)), ...carried].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
}

const WINDOW_START_KEY = 'windowStart'
// One window's reset time can differ by seconds between readings; two 5h windows' resets are at least 5h apart.
const SAME_RESET_MS = 30 * 60_000
const sameReset = (a: string | undefined, b: string | undefined) =>
  a !== undefined && b !== undefined && Math.abs(Date.parse(a) - Date.parse(b)) < SAME_RESET_MS

const isWindowStart = (value: unknown): value is WindowStart =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as WindowStart).fiveHourResetsAt === 'string' &&
  typeof (value as WindowStart).weekResetsAt === 'string' &&
  typeof (value as WindowStart).weekPercent === 'number'

const isSameStart = (a: WindowStart | null, b: WindowStart | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.fiveHourResetsAt === b.fiveHourResetsAt &&
    a.weekResetsAt === b.weekResetsAt &&
    a.weekPercent === b.weekPercent)

const adoptWindowStart = async ($: EngineInterface, start: WindowStart | null) =>
  whenChanged(await read($, windowStart), start, apply => update($, windowStart, apply), isSameStart)

// A 5h window opens with the first request after the previous one closed, so the last weekly figure read before a new
// window shows up is the week as it stood when that window began. Without one from the same week (first run, or the
// week reset since) the first figure inside the window stands in, which can only understate what the window added.
const nextWindowStart = (saved: WindowStart | null, previous: readonly Limit[], fresh: readonly Limit[]): WindowStart | null => {
  const fiveHour = fresh.find(l => l.kind === 'five_hour')
  const week = fresh.find(l => l.kind === 'seven_day')
  if (!fiveHour?.resetsAt || !week?.resetsAt) return saved
  if (saved && sameReset(saved.fiveHourResetsAt, fiveHour.resetsAt)) {
    const savedWeek = { kind: 'seven_day', percentUsed: saved.weekPercent, resetsAt: saved.weekResetsAt }
    const isSameWeek = sameReset(saved.weekResetsAt, week.resetsAt) && !wasResetByHand(savedWeek, week)
    // A week that reset inside this window was all used inside it.
    return isSameWeek ? saved : { ...saved, weekResetsAt: week.resetsAt, weekPercent: 0 }
  }
  const before = previous.find(l => l.kind === 'seven_day')
  const weekPercent =
    before && sameReset(before.resetsAt, week.resetsAt) && !wasResetByHand(before, week) ? before.percentUsed : week.percentUsed
  return { fiveHourResetsAt: fiveHour.resetsAt, weekResetsAt: week.resetsAt, weekPercent }
}

// Kept in the shared store like the readings, so every session splits the week bar at the same place.
const saveWindowStart = async ($: EngineInterface, previous: readonly Limit[], fresh: readonly Limit[]) => {
  const stored = await $.store.get(WINDOW_START_KEY)
  const saved = isWindowStart(stored) ? stored : null
  const next = nextWindowStart(saved, previous, fresh)
  if (!isSameStart(saved, next)) await $.store.set(WINDOW_START_KEY, next)
  await adoptWindowStart($, next)
}

// The share of the week used before the current 5h window; undefined when unknown, and the bar is one colour.
const weekBeforeWindow = (limits: readonly Limit[], start: WindowStart | null, now: number): number | undefined => {
  const week = limits.find(l => l.kind === 'seven_day')
  const fiveHour = limits.find(l => l.kind === 'five_hour')
  if (!week || !fiveHour || !start || !sameReset(start.weekResetsAt, week.resetsAt)) return undefined
  // No 5h window is open, so nothing in the week belongs to one.
  if (!fiveHour.resetsAt || Date.parse(fiveHour.resetsAt) <= now) return week.percentUsed
  if (!sameReset(start.fiveHourResetsAt, fiveHour.resetsAt)) return undefined
  return Math.min(start.weekPercent, week.percentUsed)
}

// The latest 5h figure: at a prompt's start, the last reading before its first request, which holds everything used
// before it; at its end, the reading of its last response. Per session, as prompts are.
const fiveHourMark = async ($: EngineInterface): Promise<PromptMark | null> => {
  const fiveHour = (await read($, reading))?.limits.find(l => l.kind === 'five_hour')
  return fiveHour
    ? { ...(fiveHour.resetsAt ? { fiveHourResetsAt: fiveHour.resetsAt } : {}), percent: fiveHour.percentUsed }
    : null
}

// What the limit bars show: a window whose reset has passed since the reading is empty now, whatever it last read;
// the week bar is bright from the current 5h window's start, the 5h bar over this session's last prompt.
const limitsNow = (shown: View, now: number, isFading: boolean) => {
  const limits: Limit[] = (shown.reading?.limits ?? []).map(l => expire(l, now))
  if (!isFading) return { limits, spanOf: (_kind: string): Span | undefined => undefined }
  const weekBefore = weekBeforeWindow(limits, shown.windowStart, now)
  const week = limits.find(l => l.kind === 'seven_day')
  const weekSpan = weekBefore !== undefined && week ? { from: weekBefore, to: week.percentUsed } : undefined
  const fiveHourSpan = fiveHourPromptSpan(limits, shown.promptStart, shown.promptEnd)
  const spanOf = (kind: string) => (kind === 'seven_day' ? weekSpan : kind === 'five_hour' ? fiveHourSpan : undefined)
  return { limits, spanOf }
}

// Where a mark sits on the current 5h bar. One from an earlier window sits at the start: all of this one came after.
const markPosition = (mark: PromptMark, fiveHour: Limit) =>
  sameReset(mark.fiveHourResetsAt, fiveHour.resetsAt) ? Math.min(mark.percent, fiveHour.percentUsed) : 0

// The stretch of a bar to draw bright, in percent of the limit; the fill outside it is drawn faint.
type Span = { from: number; to: number }

// What this session's last prompt used of the 5h window: from its start to its end, or to now while it runs. What
// other sessions use after it ends falls past `to`. Before the first prompt none of the fill is this session's.
const fiveHourPromptSpan = (limits: readonly Limit[], start: PromptMark | null, end: PromptMark | null): Span | undefined => {
  const fiveHour = limits.find(l => l.kind === 'five_hour')
  if (!fiveHour) return undefined
  if (!start) return { from: 0, to: 0 }
  const from = markPosition(start, fiveHour)
  return { from, to: end ? Math.max(from, markPosition(end, fiveHour)) : fiveHour.percentUsed }
}

// What this session's last prompt added to the context. The context is the session's own, so no one adds to it after
// the prompt ends. Before the first prompt none of it is the prompt's.
const contextPromptSpan = (ctx: ContextReading, start: number | null): Span => {
  if (start === null || ctx.max <= 0) return { from: 0, to: 0 }
  return { from: Math.min(ctx.percent, (start / ctx.max) * 100), to: ctx.percent }
}

// The marks are kept in the store too, under the session's id: $.state came back empty after /reload-plugins, and a
// resumed session runs in a new process. A mark older than a 5h window sits at 0 on any current bar, so it's dropped.
const PROMPT_MARKS_KEY = 'promptMarks'
const MARKS_KEPT_MS = 6 * 60 * MINUTE_MS
type SavedMarks = { start: PromptMark | null; end: PromptMark | null; contextStart?: number | null; at: number }

const isMarkOrNull = (value: unknown): value is PromptMark | null =>
  value === null || (typeof value === 'object' && typeof (value as PromptMark).percent === 'number')
const isSavedMarks = (value: unknown): value is SavedMarks =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SavedMarks).at === 'number' &&
  isMarkOrNull((value as SavedMarks).start) &&
  isMarkOrNull((value as SavedMarks).end)
const savedMarksOf = (stored: unknown): [string, SavedMarks][] =>
  typeof stored === 'object' && stored !== null
    ? Object.entries(stored).filter((entry): entry is [string, SavedMarks] => isSavedMarks(entry[1]))
    : []

const savePromptMarks = async ($: EngineInterface) => {
  const now = await $.clock.now()
  const marks: SavedMarks = {
    start: await read($, promptStart),
    end: await read($, promptEnd),
    contextStart: await read($, contextStart),
    at: now,
  }
  const kept = savedMarksOf(await $.store.get(PROMPT_MARKS_KEY)).filter(
    ([, saved]) => now - saved.at < MARKS_KEPT_MS && saved.at <= now + FUTURE_SLACK_MS,
  )
  await $.store.set(PROMPT_MARKS_KEY, { ...Object.fromEntries(kept), [await $.session.id()]: marks })
}

const setPromptMarks = async ($: EngineInterface, start: PromptMark | null, end: PromptMark | null) => {
  await whenChanged(await read($, promptStart), start, apply => update($, promptStart, apply), sameJson)
  await whenChanged(await read($, promptEnd), end, apply => update($, promptEnd, apply), sameJson)
  await savePromptMarks($)
}

// Whether any of the session's agents is still at work, leaving out the one whose turn just ended. An idle teammate
// waits for a message and isn't.
const isAgentWorking = async ($: EngineInterface, except?: string) =>
  (await $.agent.list().catch(() => [])).some(
    agent => agent.id !== except && (agent.status === 'pending' || agent.status === 'running' || agent.status === 'waiting'),
  )

// A flag never written, or kept by an older version, can read as null: it stands for false.
const setPromptEndPending = async ($: EngineInterface, value: boolean) => {
  if (((await read($, promptEndPending)) === true) !== value) await update($, promptEndPending, () => value)
}
const setNotificationTurn = async ($: EngineInterface, value: boolean) => {
  if (((await read($, notificationTurn)) === true) !== value) await update($, notificationTurn, () => value)
}

// A swapped-in conversation (/resume, /clear, /rewind, /branch) has marks of its own, or none yet.
const swapPromptMarks = async ($: EngineInterface) => {
  await whenChanged(await read($, promptStart), null, apply => update($, promptStart, apply))
  await whenChanged(await read($, promptEnd), null, apply => update($, promptEnd, apply))
  await whenChanged(await read($, contextStart), null, apply => update($, contextStart, apply))
  await setPromptEndPending($, false)
  await setNotificationTurn($, false)
  await restorePromptMarks($)
}

const restorePromptMarks = async ($: EngineInterface) => {
  if (await read($, promptStart)) return
  const id = await $.session.id()
  const saved = savedMarksOf(await $.store.get(PROMPT_MARKS_KEY)).find(([sessionId]) => sessionId === id)?.[1]
  if (!saved) return
  await update($, promptStart, () => saved.start)
  await update($, promptEnd, () => saved.end)
  await update($, contextStart, () => (typeof saved.contextStart === 'number' ? saved.contextStart : null))
}

const saveReading = async ($: EngineInterface, measured: Reading) => {
  const previous = (await read($, reading))?.limits ?? []
  const fresh: Reading = { limits: mergeLimits(previous, measured.limits, measured.at), at: measured.at }
  await update($, reading, () => fresh)
  const saved = readingOf(await $.store.get(STORE_KEY), await $.clock.now())
  if (!saved || saved.at <= fresh.at) await $.store.set(STORE_KEY, fresh)
  await saveWindowStart($, previous, fresh.limits)
}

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
// unless cache-caffeine is on (it pauses by these figures while you're away) or a phone is drawing the panel. Typing
// alone can't end it: mods hear no keystrokes in VS Code.
const IDLE_AFTER_MS = 2 * 60 * MINUTE_MS
const IDLE_STALE_MS = 15 * MINUTE_MS
const ACTIVE_KEY = 'lastActiveAt'
// A reading older than this greys the limit bars, so a stale figure isn't taken for a fresh one.
const SHOWN_STALE_MS = 5 * MINUTE_MS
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
const fetchUsage = async ($: EngineInterface, auth: string) => {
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
// asked again only after RATE_LIMITED_MS.
let noSubscriptionUntil = 0
const refreshUsage = async ($: EngineInterface, now: number) => {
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

// A prompt, or a phone asking to draw, in any session; written at most once a minute.
let activeNotedAt = -Infinity
let remoteNotedAt = -Infinity
const noteActivity = async ($: EngineInterface) => {
  const now = await $.clock.now()
  if (now - activeNotedAt < MINUTE_MS) return
  activeNotedAt = now
  await $.store.set(ACTIVE_KEY, now)
}

const staleAfter = async ($: EngineInterface, now: number) => {
  const activeAt = await $.store.get(ACTIVE_KEY)
  const isIdle = typeof activeAt === 'number' && now - activeAt > IDLE_AFTER_MS && activeAt <= now + FUTURE_SLACK_MS
  if (!isIdle) return STALE_MS
  if ((await readCaffeine($)).status !== 'off') return STALE_MS
  if ((await $.session.surfaces()).includes('mobile')) return STALE_MS
  return IDLE_STALE_MS
}

const refreshIfStale = async ($: EngineInterface) => {
  const now = await $.clock.now()
  const newest = await read($, reading)
  const age = newest && newest.at <= now + FUTURE_SLACK_MS ? now - newest.at : Infinity
  if (age < STALE_MS || (age < IDLE_STALE_MS && (await staleAfter($, now)) === IDLE_STALE_MS)) return
  const claimedUntil = await $.store.get(CLAIM_KEY)
  // A claim is never longer than RATE_LIMITED_MS; a longer one comes from a clock that ran ahead.
  if (typeof claimedUntil === 'number' && now < claimedUntil && claimedUntil <= now + RATE_LIMITED_MS) return
  await refreshUsage($, now)
}

const refreshAll = async ($: EngineInterface) => {
  noSubscriptionUntil = 0
  await refreshMcp($, { reset: true, probe: true })
  await refreshContext($)
  const result = await refreshUsage($, await $.clock.now())
  const usage =
    result === undefined
      ? 'Usage limits: no subscription login to ask with.'
      : result.isSaved
        ? 'Usage limits refreshed.'
        : `Usage limits not refreshed (${
            result.status === 0
              ? 'request failed'
              : result.status >= 200 && result.status < 300
                ? 'the response had no 5h or weekly figures'
                : `HTTP ${result.status}`
          }); showing the last reading.`
  return `MCP servers and context refreshed. ${usage}`
}

// The layout is a grid: each "|" starts a column, each word is one row of it. A section written in consecutive rows
// of a column, or on the same row of neighbouring columns, spans those cells.
type Cell = Section | null
type Grid = Cell[][] // [row][column]
type Rect = { r0: number; r1: number; c0: number; c1: number } // half-open
type LayoutNode =
  | { kind: 'leaf'; section: Cell; rect: Rect }
  | { kind: 'bands'; children: LayoutNode[] }
  | { kind: 'stripes'; children: { node: LayoutNode; c0: number; c1: number }[] }

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)

const toGrid = (tokens: readonly OrderToken[]): Grid => {
  const columns: Section[][] = [[]]
  for (const token of tokens) {
    if (token === '|') columns.push([])
    else columns[columns.length - 1]?.push(token)
  }
  const used = columns.filter(column => column.length > 0)
  const rows = Math.max(0, ...used.map(column => column.length))
  return range(0, rows).map(r => used.map(column => column[r] ?? null))
}

const spanProblem = (grid: Grid): string | undefined => {
  const boxes = new Map<Section, Rect & { count: number }>()
  grid.forEach((row, r) =>
    row.forEach((section, c) => {
      if (!section) return
      const box = boxes.get(section)
      boxes.set(
        section,
        box
          ? {
              r0: Math.min(box.r0, r),
              r1: Math.max(box.r1, r + 1),
              c0: Math.min(box.c0, c),
              c1: Math.max(box.c1, c + 1),
              count: box.count + 1,
            }
          : { r0: r, r1: r + 1, c0: c, c1: c + 1, count: 1 },
      )
    }),
  )
  for (const [section, box] of boxes) {
    if ((box.r1 - box.r0) * (box.c1 - box.c0) !== box.count) {
      return `"${section}" doesn't form a rectangle. A section spans by being repeated in consecutive rows of one column, or on the same row of neighbouring columns.`
    }
  }
  return undefined
}

// Splits the grid into bands (rows) wherever no span crosses between them, else into stripes (columns), and recurses,
// so rows stay level across columns. Null when spans interlock and no straight cut exists (a pinwheel).
const splitGrid = (grid: Grid, rect: Rect): LayoutNode | null => {
  const id = (r: number, c: number) => grid[r]?.[c] ?? `empty ${r} ${c}`
  const { r0, r1, c0, c1 } = rect
  const first = id(r0, c0)
  if (range(r0, r1).every(r => range(c0, c1).every(c => id(r, c) === first))) {
    return { kind: 'leaf', section: grid[r0]?.[c0] ?? null, rect }
  }
  const rowCuts = range(r0 + 1, r1).filter(k => range(c0, c1).every(c => id(k - 1, c) !== id(k, c)))
  if (rowCuts.length > 0) {
    const edges = [r0, ...rowCuts, r1]
    const children = range(0, edges.length - 1).map(i => splitGrid(grid, { r0: edges[i] ?? r0, r1: edges[i + 1] ?? r1, c0, c1 }))
    return children.every(child => child !== null) ? { kind: 'bands', children: children as LayoutNode[] } : null
  }
  const columnCuts = range(c0 + 1, c1).filter(k => range(r0, r1).every(r => id(r, k - 1) !== id(r, k)))
  if (columnCuts.length > 0) {
    const edges = [c0, ...columnCuts, c1]
    const children = range(0, edges.length - 1).map(i => {
      const from = edges[i] ?? c0
      const to = edges[i + 1] ?? c1
      const node = splitGrid(grid, { r0, r1, c0: from, c1: to })
      return node ? { node, c0: from, c1: to } : null
    })
    return children.every(child => child !== null)
      ? { kind: 'stripes', children: children as { node: LayoutNode; c0: number; c1: number }[] }
      : null
  }
  return null
}

const layoutProblem = (tokens: readonly OrderToken[]): string | undefined => {
  const grid = toGrid(tokens)
  const problem = spanProblem(grid)
  if (problem) return problem
  const width = grid[0]?.length ?? 0
  if (grid.length > 0 && !splitGrid(grid, { r0: 0, r1: grid.length, c0: 0, c1: width })) {
    return 'These spans interlock, so the layout has no straight row or column to split along. Make one span shorter.'
  }
  return undefined
}

// VSCRC (a VS Code remote for Android) asks for this component with `props.vscrc` set and draws the panel natively on
// the phone. Box props are validated, so the state goes out as JSON in a single Text. The shape is RemoteView in
// types/index.d.ts; bump REMOTE_VIEW_VERSION on breaking changes.
const REMOTE_VIEW_VERSION = 1
const isRemoteRender = (props: object) => Boolean((props as { vscrc?: unknown }).vscrc)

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
const remoteView = (input: RemoteViewInput): RemoteView => {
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)

    await $.command.register({
      name: 'usage-bars',
      description: 'Show or set the usage-bars layout and look, or refresh what it shows',
      argumentHint:
        '[layout <section>… c <section>… | layout reset | theme dark|light | context single|category|dialog | fade on|off | cache drain|fill | refresh | demo [<name>|off] | help]',
      immediate: true,
    })

    await syncFromStore($)
    await restorePromptMarks($)
    // Before this session's first response the engine's figures may be old, so they stand in only when nothing else
    // is known, dated 0 so that the refresh replaces them.
    const { rateLimits, promptCache: cache } = await $.session.usage()
    if (rateLimits.length > 0 && !(await read($, reading))) {
      await saveReading($, { limits: toLimits(rateLimits), at: 0 })
    }
    await savePromptCache($, cache)
    $.clock.every(SYNC_MS, async () => {
      await syncFromStore($)
      await refreshIfStale($)
      // The context changes with no response to measure on a compaction, /clear or rewind, which have hooks of their
      // own, and when a server brings or takes away tools.
      if (await refreshMcp($, { probe: true })) await refreshContext($)
    })
    // Not awaited here: the request would hold up the session's start, and so would listing the tools and asking after
    // a server still dialing.
    $.clock.after(0, () => refreshIfStale($))
    $.clock.after(0, async () => {
      await refreshMcp($, { probe: true })
      await refreshContext($)
    })
    redrawEachMinute($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      await saveReading($, { limits: toLimits(e.rateLimits), at: await $.clock.now() })
    }
    if (e.changed.includes('promptCache')) await savePromptCache($, e.promptCache)

    const result = await next(e)
    if (e.changed.includes('context')) await refreshContext($)
    return result
  })

  // A compaction, /clear or rewind raises no `session.measure` until the next response. The conversation is swapped
  // once the hooks return, so the refresh waits for that.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.trigger !== 'precompute' && e.agentId === undefined && !result.skip) {
      $.clock.after(0, () => refreshLive($))
    }
    return result
  })

  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (!result.skip) {
      await swapPromptMarks($)
      $.clock.after(0, () => refreshLive($))
    }
    return result
  })

  // Off the step, so the next request doesn't wait on the reading.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined) $.clock.after(0, () => refreshLive($))
    return result
  })

  // The engine raises this for each server it joins by itself, at the session's start and on /mcp; `next` answers
  // before the dial, so this only notes the name. A server a hook beneath holds back isn't noted, so asking after it
  // never brings it in.
  on('mcp.connect', async ($, e, next) => {
    const result = await next(e)
    const answer = result.value
    if (answer && (answer.isConnected || isMcpProblem(answer.reason))) {
      await update($, mcpListed, listed => (listed?.includes(e.server) ? listed : [...(listed ?? []), e.server])).catch(() => undefined)
    }
    return result
  })

  // When background subagents finish after the main turn, their notification starts a main turn of its own. It has
  // text, as a typed prompt does, so only its origin tells it apart. Only one that starts a turn (submitted while the
  // session is idle, no `turnId`) is marked; one delivered into a running turn starts none.
  on('prompt.submit', async ($, e, next) => {
    const startsNotificationTurn = e.origin.kind === 'task-notification' && e.turnId === undefined
    if (startsNotificationTurn) await update($, notificationTurn, () => true)
    const result = await next(e)
    if (startsNotificationTurn && result.drop !== undefined) await update($, notificationTurn, () => false)
    return result
  })

  // A subagent's first request waits on this hook, and nothing here concerns a subagent. On the main loop only what the
  // prompt's start mark needs runs ahead of the request: the newest reading, other sessions' included.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    await adoptStoredReading($)
    // Typed prompts only move the start: a continuation is part of the prompt that started it, and runs again. So are a
    // background task's notification, and a prompt sent while the last one's subagents still work: the span goes on
    // from where that one began.
    const current = await read($, promptStart)
    const isNotification = (await read($, notificationTurn)) === true
    const isLastStillWorking = current !== null && ((await read($, promptEndPending)) === true || (await isAgentWorking($)))
    const isNewPrompt = e.text !== '' && !isNotification && !isLastStillWorking
    const start = isNewPrompt ? await fiveHourMark($) : current
    if (isNewPrompt) {
      const used = (await read($, context))?.used ?? null
      await whenChanged(await read($, contextStart), used, apply => update($, contextStart, apply))
    }
    await setNotificationTurn($, false)
    await setPromptEndPending($, false)
    await setPromptMarks($, start, null)
    // After `contextStart` is taken, so the prompt's own text counts as what it added. Servers also connect and drop
    // between turns (/mcp, /reload-plugins).
    $.clock.after(0, async () => {
      if (isNewPrompt) await noteActivity($)
      await syncFromStore($)
      await refreshMcp($)
      await refreshLive($)
    })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // A subagent still at work when the main turn ends (a background one, or one sent to the background) is part of
    // the prompt, so the end waits for the last of them.
    const endPrompt = async () => {
      await setPromptEndPending($, false)
      await setPromptMarks($, await read($, promptStart), await fiveHourMark($))
    }
    if (e.agentId === undefined) {
      if (await isAgentWorking($)) await setPromptEndPending($, true)
      else await endPrompt()
    } else if ((await read($, promptEndPending)) === true && !(await isAgentWorking($, e.agentId))) {
      await endPrompt()
    }
    return result
  })

  on('command.run', { command: 'usage-bars' }, async ($, e) => ({ text: await runCommand($, e.args) }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const isRemote = isRemoteRender(e.props)
    const [shown, current, now] = await Promise.all([readView($), readSettings($), $.clock.now()])
    const { mcp: servers, context: ctx } = shown
    if (!isRemote && (e.props.hasSurvey || (!shown.reading && servers.length === 0 && !ctx))) {
      return next(e)
    }
    // A phone drawing the panel counts as someone looking: it keeps the limits fresh. It draws at the redraw rate, so
    // this runs at most once a minute.
    if (isRemote && now - remoteNotedAt >= MINUTE_MS) {
      remoteNotedAt = now
      $.clock.after(0, async () => {
        await noteActivity($)
        await refreshIfStale($)
      })
    }
    const tokens = layoutOf(current.order)
    const isTerminal = e.surface === 'terminal'
    if (!isTerminal) cacheSteps = GRAPHIC_STEPS
    // Read only when shown: reading it makes its changes redraw the panel.
    const caffeine = tokens.includes('cache') || tokens.includes('caffeine') ? await readCaffeine($, shown.caffeine) : CAFFEINE_OFF
    const { fade: isFading, contextColors: colorMode, cacheMode: cacheBarMode } = current
    const cache = withCaffeine(shown.promptCache, caffeine)
    const hasCache = tokens.includes('cache')
    if (armKey(hasCache ? cache : null, hasCache) !== armedFor) void armCacheRedraw($)
    const { limits, spanOf } = limitsNow(shown, now, isFading)
    const isStale = !shown.isSample && shown.reading !== null && now - shown.reading.at > SHOWN_STALE_MS
    const contextSpan = ctx && isFading && colorMode === 'single' ? contextPromptSpan(ctx, shown.contextStart) : undefined
    const { Box, Text } = $.ui.resolve(e)
    if (isRemote) {
      const view = remoteView({
        tokens,
        limits,
        spanOf,
        ctx,
        contextColors: colorMode,
        contextSpan,
        cache,
        cacheMode: cacheBarMode,
        servers,
        caffeine,
        isStale,
        now,
      })
      return <Text>{JSON.stringify(view)}</Text>
    }

    const palette = PALETTES[current.theme]

    // Cells line labels, bars and figures up down each column. A minimum, not a fixed width: the panel's proportional
    // font makes text like "2h 13m" wider than its character count, and a fixed width wrapped it onto a second line.
    const cell = (minWidth: number, text: string, dim = false, key?: string) => (
      <Box key={key} minWidth={minWidth} flexShrink={0}>
        <Text dimColor={dim} wrap="truncate-end">{text}</Text>
      </Box>
    )

    // `borderStyle="round"` is the only way to round a Box's corners on graphical surfaces. The border is transparent
    // and the outer Box only clips: the webview sizes Boxes content-box, so a visible border would add 2px outside
    // BAR_HEIGHT. Segments sit side by side inside it, none drawn over another, on one line so that they centre on it.
    const track = (children: RenderChildren) => (
      <Box
        width={0}
        flexGrow={1}
        flexShrink={1}
        minWidth={MIN_BAR_WIDTH}
        height={BAR_HEIGHT}
        marginTop={BAR_NUDGE}
        flexWrap="nowrap"
        alignItems="center"
        borderStyle="round"
        borderColor={CLEAR}
        overflow="hidden"
      >
        {children}
      </Box>
    )

    // `span`: the stretch drawn bright (the current 5h window for the week, the last prompt for the 5h window and the
    // context); the fill before and after it is drawn faint. Without one the whole fill is bright.
    // `urgency` decides the colour, Claude orange from HIGH_AT: how much is used, or for the cache how much of its life
    // is gone. `isGrey`: the figure is stale.
    const spanBar = (percentUsed: number, span: Span | undefined, terminalCells: number, urgency = percentUsed, isGrey = false) => {
      if (isTerminal) {
        const color = isGrey ? 'inactive' : colorFor(urgency)
        const cells = bar(percentUsed, span, terminalCells)
        return (
          <Text color={color}>
            <Text color={color} dimColor>{cells.before}</Text>
            {cells.span}
            <Text color={color} dimColor>{cells.after}</Text>
            {cells.empty}
          </Text>
        )
      }
      const filled = Math.max(0, Math.min(100, Math.round(percentUsed)))
      const from = span ? Math.max(0, Math.min(filled, Math.round(span.from))) : 0
      const to = span ? Math.max(from, Math.min(filled, Math.round(span.to))) : filled
      const fill = isGrey ? palette.stale : Math.round(urgency) >= HIGH_AT ? palette.fillHigh : palette.fill
      const faint = `${fill}${FAINT_ALPHA}`
      return track([
        from > 0 ? <Box key="before" width={`${from}%`} height={SEGMENT_HEIGHT} backgroundColor={faint} /> : null,
        to > from ? <Box key="fill" width={`${to - from}%`} height={SEGMENT_HEIGHT} backgroundColor={fill} /> : null,
        filled > to ? <Box key="after" width={`${filled - to}%`} height={SEGMENT_HEIGHT} backgroundColor={faint} /> : null,
        <Box key="rest" flexGrow={1} height={SEGMENT_HEIGHT} backgroundColor={palette.track} />,
      ])
    }

    const limitRow = (limit: LimitView, labelCells: number, span?: Span) => {
      const label = cell(labelCells, labelOf(limit.kind), true)
      if (limit.isMissing) {
        return (
          <Box key={limit.kind} flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
            {label}
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text dimColor>—</Text>
            </Box>
          </Box>
        )
      }
      // The dialog floors the percentage; match it so both show the same number.
      const percent = `${Math.floor(limit.percentUsed)}%`
      return (
        <Box key={limit.kind} flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
          {label}
          {spanBar(limit.percentUsed, span, CELLS, limit.percentUsed, isStale)}
          {cell(PERCENT_CELLS, percent, isStale)}
          {cell(DETAIL_CELLS, untilReset(limit.resetsAt, now), true)}
        </Box>
      )
    }

    // A category's colour in the bar and the legend. In single-colour mode the legend takes the category colours, which
    // stay put, unlike the dialog's, which move as categories come and go. The terminal's dialog colours are the
    // categories' theme keys, as its /context draws them.
    const categoryColor = (segment: ContextSegment, index: number) =>
      colorMode === 'dialog'
        ? isTerminal
          ? segment.color
          : dialogFill(palette, segment, index)
        : isTerminal && segment.kind === 'free'
          ? segment.color
          : categoryFill(palette, segment)

    const categoryBar = (ctx: ContextReading) =>
      isTerminal ? (
        <Text>
          {contextCells(ctx, categoryColor).map(c => (
            <Text color={c.color} dimColor={c.kind === 'free'}>{CELL_CHAR[c.kind]}</Text>
          ))}
        </Text>
      ) : (
        // Sized by flexGrow in thousandths of the window: the webview refuses a fractional percentage width and a
        // flexGrow over 10000, and whole percentages would round small rows away.
        track(
          ctx.segments.map((segment, i) => (
            <Box
              key={`seg-${i}`}
              width={0}
              flexGrow={Math.min(10000, Math.round((segment.tokens / ctx.max) * 1000))}
              height={SEGMENT_HEIGHT}
              backgroundColor={categoryColor(segment, i)}
            />
          )),
        )
      )

    const contextRow = (ctx: ContextReading, labelCells: number) => (
      <Box key="context" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
        {cell(labelCells, 'Context', true)}
        {colorMode === 'single' ? spanBar(ctx.percent, contextSpan, CONTEXT_CELLS) : categoryBar(ctx)}
        {cell(PERCENT_CELLS, `${ctx.percent}%`)}
        {cell(DETAIL_CELLS, `${compactTokens(ctx.used)}/${compactTokens(ctx.max)}`, true)}
      </Box>
    )

    const cacheRow = (labelCells: number) => {
      const { percentLeft, percentFilled, text } = cacheView(cache, cacheBarMode, now)
      return (
        <Box key="cache" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
          {cell(labelCells, 'Cache', true)}
          {spanBar(percentFilled, undefined, CELLS, 100 - percentLeft)}
          {cell(PERCENT_CELLS, text, text === 'cold')}
          {cell(DETAIL_CELLS, cache ? `of ${cache.ttl}` : '', true)}
        </Box>
      )
    }

    const caffeineRow = (state: Caffeine, labelCells: number) => {
      const isOff = state.status === 'off'
      return (
        <Box key="caffeine" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
          {cell(labelCells, 'Caffeine', true)}
          <Text color={caffeineColor(state.status)} dimColor={isOff}>●</Text>
          <Box flexShrink={1} minWidth={0}>
            <Text dimColor={isOff} wrap="truncate-end">{caffeineText(state, now)}</Text>
          </Box>
        </Box>
      )
    }

    const mcpRow = (labelCells: number) => (
      <Box key="mcp" flexDirection="row" flexWrap="nowrap" gap={1}>
        {cell(labelCells, 'MCP', true)}
        <Box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={1}>
          {servers.map(server => (
            <Box key={`mcp-${server.name}`} flexDirection="row" gap={1} flexShrink={0}>
              <Text color={server.isConnected ? 'success' : 'error'}>●</Text>
              <Text dimColor={server.isConnected}>{serverText(server)}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    )

    // The /context dialog's legend, largest category first, in exactly `lines` lines: what doesn't fit is cut off, so
    // the smallest go first. Free space is left out as the dialog leaves it out; each swatch is its category's colour
    // (categoryColor). It starts at the column's left edge, not under the bar, to fit more categories per line.
    // Its lines are packed as tightly as the other rows (ROW_HEIGHT each, the last a full line so its text isn't
    // clipped), so it stays level with the column beside it.
    const categoriesRow = (ctx: ContextReading, lines: number) => {
      const entries = ctx.segments
        .map((segment, index) => ({ segment, index }))
        .filter(({ segment }) => segment.kind !== 'free')
        .sort((a, b) => b.segment.tokens - a.segment.tokens)
      return (
        <Box key="categories" flexDirection="row" flexWrap="nowrap">
          <Box
            flexDirection="row"
            flexWrap="wrap"
            columnGap={2}
            flexGrow={1}
            flexShrink={1}
            minWidth={0}
            height={isTerminal ? lines : (lines - 1) * ROW_HEIGHT + 1}
            overflow="hidden"
          >
            {entries.map(({ segment, index }) => (
              <Box
                key={`category-${index}`}
                flexDirection="row"
                gap={1}
                flexShrink={0}
                alignItems="flex-start"
                height={isTerminal ? undefined : ROW_HEIGHT}
              >
                {/* A glyph, not a Box: it sits on the text line by itself, where a Box sized in line heights stretched
                    and sat off the text's centre. */}
                <Text color={categoryColor(segment, index)}>●</Text>
                <Text dimColor>{segment.name}</Text>
                <Text>{compactTokens(segment.tokens)}</Text>
                <Text dimColor>{`${((segment.tokens / ctx.max) * 100).toFixed(1)}%`}</Text>
              </Box>
            ))}
          </Box>
        </Box>
      )
    }

    // What each section draws, given its column's label width and the rows its cell spans; a section with nothing to
    // show (no context yet, no MCP servers) has none and its cells stay empty.
    type Block = { label: string; draw: (labelCells: number, rows: number) => RenderChildren }
    const limitBlock = (kind: string): Block => {
      const limit: LimitView = limits.find(l => l.kind === kind) ?? { kind, percentUsed: 0, isMissing: true }
      return { label: labelOf(kind), draw: labelCells => limitRow(limit, labelCells, spanOf(kind)) }
    }
    const blockOf = (section: Section): Block | null => {
      switch (section) {
        case '5h':
          return limitBlock('five_hour')
        case 'week':
          return limitBlock('seven_day')
        case 'fable':
          return limitBlock(FABLE_KIND)
        case 'cache':
          return { label: 'Cache', draw: cells => cacheRow(cells) }
        case 'context':
          return ctx ? { label: 'Context', draw: cells => contextRow(ctx, cells) } : null
        case 'categories':
          return ctx ? { label: '', draw: (_, rows) => categoriesRow(ctx, rows) } : null
        case 'mcp':
          return servers.length > 0 ? { label: 'MCP', draw: cells => mcpRow(cells) } : null
        case 'caffeine':
          return { label: 'Caffeine', draw: cells => caffeineRow(caffeine, cells) }
      }
    }
    const blocks = new Map<Section, Block>()
    for (const section of SECTIONS) {
      const block = blockOf(section)
      if (block) blocks.set(section, block)
    }

    // A section with nothing to show yet (MCP before its servers connect, context before the first response) keeps its
    // cells, empty: the panel's height depends on the layout alone. While Claude works the extension freezes the
    // height of the area above the prompt, so a row appearing mid-turn pushed the frame's bottom edge out of view.
    const grid = toGrid(tokens).map(row => row.map(cell => (cell && blocks.has(cell) ? cell : null)))
    // Windows with no section of their own (a gateway's spend limit) get full-width rows under the grid.
    const extraLimits = limits.filter(l => sectionOf(l.kind) === undefined)
    const width = grid[0]?.length ?? 0
    const hasContent = grid.some(row => row.some(cell => cell !== null)) || extraLimits.length > 0
    if (!hasContent) return next(e)
    const root = grid.length > 0 ? splitGrid(grid, { r0: 0, r1: grid.length, c0: 0, c1: width }) : null

    // Labels line up down each grid column, spanning sections included, so every bar starting in a column starts at
    // the same x: the column's label cell fits the longest label of the sections that start in it.
    const firstColumn = new Map<Section, number>()
    grid.forEach(row => row.forEach((cell, c) => cell && !firstColumn.has(cell) && firstColumn.set(cell, c)))
    const labelCellsAt = range(0, Math.max(width, 1)).map(c =>
      Math.max(
        0,
        ...[...firstColumn].filter(([, at]) => at === c).map(([section]) => labelCells(blocks.get(section)?.label ?? '', isTerminal)),
      ),
    )

    // Graphical rows are a full text line tall but each cell gets ROW_HEIGHT per row, so the next starts sooner, the
    // text overflowing downward into the gap (a negative margin was ignored there). Inside, the content box is as tall
    // as its text and clips what doesn't fit: the categories or MCP list past its rows, a bar squeezed past its width.
    // Column boxes share the width by span alone, and the space between columns is padding on each cell that doesn't
    // end at the right edge. Padding on the column boxes was taken out before the width was shared, so a row split in
    // three put its boundaries a gap's share off from a row split in two. The terminal only has whole rows.
    const rowsHeight = (rows: number) => (isTerminal ? rows : rows * ROW_HEIGHT)
    const contentHeight = (rows: number) => (isTerminal ? rows : (rows - 1) * ROW_HEIGHT + 1)
    const drawNode = (node: LayoutNode, key: string): RenderChildren => {
      if (node.kind === 'leaf') {
        const rows = node.rect.r1 - node.rect.r0
        const block = node.section ? blocks.get(node.section) : undefined
        return (
          <Box key={key} flexDirection="column" height={rowsHeight(rows)} paddingRight={node.rect.c1 < width ? COLUMN_GAP : 0}>
            {block ? (
              <Box flexDirection="column" height={contentHeight(rows)} overflow="hidden">
                {block.draw(labelCellsAt[node.rect.c0] ?? 0, rows)}
              </Box>
            ) : null}
          </Box>
        )
      }
      if (node.kind === 'bands') {
        return (
          <Box key={key} flexDirection="column">
            {node.children.map((child, i) => drawNode(child, `${key}.${i}`))}
          </Box>
        )
      }
      return (
        <Box key={key} flexDirection="row" flexWrap="nowrap">
          {node.children.map(({ node: child, c0, c1 }) => (
            <Box
              key={`column-${c0}`}
              flexDirection="column"
              width={0}
              flexGrow={c1 - c0}
              flexShrink={1}
              minWidth={0}
            >
              {drawNode(child, `${key}.${c0}`)}
            </Box>
          ))}
        </Box>
      )
    }

    // The panel is a whole number of lines tall. Packed rows make its natural height fractional (3 rows: 2.76 lines),
    // and where that fraction lands decides whether the frame's inside, rounded to a pixel, paints over the frame's
    // bottom border line: it did for some layouts and not others. Rounding up to a whole line keeps the edge in every
    // layout, at the cost of up to a line's fraction of blank space under the last row. The root clips: the last
    // row's text runs past its packed box into that space, and nothing may run past the root.
    const lines = grid.length + extraLimits.length
    const panelHeight = isTerminal ? undefined : Math.ceil(lines > 0 ? (lines - 1) * ROW_HEIGHT + 1 : 0)
    return (
      <Box key={`grid-${width}-columns`} width="100%" height={panelHeight} flexDirection="column" overflow="hidden">
        {root ? drawNode(root, 'cell') : null}
        {extraLimits.map(limit => (
          <Box key={`extra-${limit.kind}`} height={rowsHeight(1)}>
            {limitRow(limit, labelCellsAt[0] ?? 0)}
          </Box>
        ))}
      </Box>
    )
  })
}
