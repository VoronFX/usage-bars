export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

export type Reading = { limits: Limit[]; at: number }

/**
 * The weekly percentage when the 5h window ending at `fiveHourResetsAt` began, so the week bar can set apart what
 * that window added. `weekResetsAt` is the week it was measured in: a week that resets mid-window starts again at 0.
 */
export type WindowStart = { fiveHourResetsAt: string; weekResetsAt: string; weekPercent: number }

/**
 * The 5h percentage when this session's last prompt started or ended, so the 5h bar can set apart what it used.
 * `fiveHourResetsAt` is the window it was measured in, absent when none was open: a later window starts again at 0.
 */
export type PromptMark = { fiveHourResetsAt?: string; percent: number }

/** Why a server the session tried to join isn't connected, as `$.mcp.connect` reports it: `auth` waits on sign-in. */
export type McpProblem = 'failed' | 'auth'

/**
 * One MCP server, `name` in the tools' spelling (`claude_ai_Gmail`): connected while it has tools; seen earlier and
 * gone now, or failed to join, is `isConnected: false`, with `problem` when the engine reports one.
 */
export type McpServer = { name: string; tools: number; isConnected: boolean; problem?: McpProblem }

/**
 * One /context category row: `id` is the engine's category id (`messages`), absent where the engine sends none; `color`
 * is its theme key. Deferred rows are dropped since they sit outside the window.
 */
export type ContextSegment = { id?: string; name: string; tokens: number; color: string; kind: 'used' | 'free' | 'buffer' }

/** Measured against the compaction window `max`, as /context does, so `percent` matches it. */
export type ContextReading = { segments: ContextSegment[]; used: number; max: number; percent: number }

/**
 * The session's prompt cache: when it expires unless a request reads it first (`$.clock.now()`'s milliseconds),
 * absent while nothing is cached, and how long it lives after a request.
 */
export type CacheReading = { expiresAt?: number; ttl: '5m' | '1h' }

/** What a demo shows in place of the session's own values; `caffeine` stands in for the cache-caffeine plugin's `view`. */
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

/** The sample `/usage-bars demo` shows. */
export type DemoState = { name: string; data: DemoData }

/** What `/usage-bars layout` places. */
export type Section = '5h' | 'week' | 'fable' | 'cache' | 'context' | 'categories' | 'mcp' | 'caffeine'

/**
 * One word of a stored layout: a section, or `|` to start the next column (typed as `c` or `|`). A section repeated
 * down a column or across a row spans those cells.
 */
export type OrderToken = Section | '|'

/** Which palette the graphical bars use: the mod can't detect the editor theme, so `/usage-bars theme` sets it. */
export type Theme = 'dark' | 'light'

/**
 * How the context bar is coloured: `single` in the limit bars' colour, what the last prompt added bright; `category`
 * one fixed colour per category; `dialog` by position, as the /context dialog does.
 */
export type ContextColors = 'single' | 'category' | 'dialog'

/**
 * How the cache bar moves: `drain` shrinks from full as the cache ages and reads `cold` once it has expired; `fill`
 * grows from empty and reads `expired` at the end. Both are empty and `cold` before anything is cached.
 */
export type CacheMode = 'drain' | 'fill'

/** What `/usage-bars` sets. An empty `order` is the default layout. */
export type Settings = { order: OrderToken[]; theme: Theme; contextColors: ContextColors; fade: boolean; cacheMode: CacheMode }

/** What the cache-caffeine plugin is doing, as its `view` (the VoronFX fork) or its `brew` (the original) says. */
export type CaffeineStatus = 'off' | 'on' | 'waiting' | 'warm' | 'poke' | 'paused' | 'cold'

/** The stretch of a bar drawn bright, in percent of the bar; the fill outside it is drawn faint. */
export type Span = { from: number; to: number }

/**
 * One limit as an app draws it. `section` is the layout section that draws it; a limit without one (a spend limit) is
 * drawn under the panel's grid. `span` is the stretch drawn bright; absent, all of the fill is bright. `resetsIn` is
 * the countdown as of the render. `isMissing`: the layout places it, but no reading has it yet.
 */
export type PanelLimit = {
  kind: string
  label: string
  section?: Section
  percentUsed?: number
  resetsAt?: string
  resetsIn?: string
  span?: Span
  isMissing?: true
}

/**
 * The panel's state as data, for an app that draws it itself or reads its figures. `layout` is the layout the panel
 * draws, `|` starting each column and a section repeated where it spans (see OrderToken); `sections` lists its sections
 * in order, each once. `limits` holds every limit known, whatever the layout, in the panel's order. Context segments
 * keep their order: `dialog` colours them by position. `context.span`, in percent of the window, is the stretch the
 * `single` bar draws bright; absent, all of it is bright. With fading off no bar carries a span. `isStale`: the
 * limits' reading is over 5 minutes old, and the panel greys them.
 */
export type PanelData = {
  layout: OrderToken[]
  sections: Section[]
  limits: PanelLimit[]
  isStale?: true
  contextColors: ContextColors
  context: {
    percent: number
    used: number
    max: number
    span?: Span
    segments: Omit<ContextSegment, 'color'>[]
  } | null
  mcp: { name: string; isConnected: boolean; problem?: McpProblem; text: string }[]
  caffeine: { status: CaffeineStatus; text: string }
  /**
   * `percentLeft` of the cache's life and `text`, the time left, `cold` or `expired`, as of the render; null before a
   * reading. `percentFilled` is the share the bar draws filled in its `mode`.
   */
  cache: {
    ttl: '5m' | '1h'
    expiresAt?: number
    mode: CacheMode
    percentLeft: number
    percentFilled: number
    text: string
  } | null
}

/**
 * A mod's answer when an app renders a component with `props.modData` set to the envelope version it reads, the number
 * 1: one Text holding this object as JSON, in place of the component's boxes. Each mod answers in its own row of the
 * area above the prompt. `modData` is the envelope's version, `plugin` names the mod, and `version` is the
 * version of the shape of `data`, which is the mod's own.
 */
export type ModData<Plugin extends string, Version extends number, Data> = {
  modData: 1
  plugin: Plugin
  version: Version
  data: Data
}

/** What usage-bars answers for AbovePrompt. */
export type UsageBarsModData = ModData<'usage-bars', 2, PanelData>

declare module 'claude-code' {
  interface PluginState {
    'usage-bars': {
      /** Public: other mods may read it. Fields are only added; a breaking change moves it to a new key. */
      reading: Reading | null
      /** Public, as `reading` is. */
      windowStart: WindowStart | null
      promptStart: PromptMark | null
      /** Null while the prompt runs. */
      promptEnd: PromptMark | null
      /** The main turn ended while subagents still worked: the end is set when the last of them finishes. */
      promptEndPending: boolean
      /** A background task's notification is starting a main turn: it resumes the last prompt rather than a new one. */
      notificationTurn: boolean
      mcp: McpServer[]
      /** Servers the session joined or tried to, as /mcp names them (`claude.ai Gmail`), to ask after their status. */
      mcpListed: string[]
      context: ContextReading | null
      /** Context tokens in use when this session's last prompt started, or since a compaction during it. */
      contextStart: number | null
      /** Null until the session reports its prompt cache. */
      promptCache: CacheReading | null
      settings: Settings
      /** While set, the panel shows its sample in place of the live values, which go on being kept; settings changes aren't saved. */
      demo: DemoState | null
    }
  }
}
