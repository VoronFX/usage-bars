import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

export const SEED: Record<string, unknown> = {
  reading: {
    limits: [
      { kind: 'five_hour', percentUsed: 40, resetsAt: '2030-01-01T00:00:00Z' },
      { kind: 'seven_day', percentUsed: 18, resetsAt: '2030-01-01T00:00:00Z' },
    ],
    at: 0,
  },
  mcp: [{ name: 'cw', tools: 3, isConnected: true }],
  context: {
    segments: [
      { id: 'system_prompt', name: 'System prompt', tokens: 20000, color: 'promptBorder', kind: 'used' },
      { id: 'messages', name: 'Messages', tokens: 64000, color: 'purple_FOR_SUBAGENTS_ONLY', kind: 'used' },
      { id: 'free_space', name: 'Free space', tokens: 83000, color: 'inactive', kind: 'free' },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, color: 'inactive', kind: 'buffer' },
    ],
    used: 84000,
    max: 200000,
    percent: 42,
  },
  order: [],
}

type Address = { key: string; value?: unknown }

// Seeds name each setting as a key of its own; the mod keeps them together under `settings`.
export const DEFAULT_SETTINGS = { order: [], theme: 'dark', contextColors: 'single', fade: true, cacheMode: 'drain' }

const withSettings = (seed: Record<string, unknown>) => {
  const state: Record<string, unknown> = { ...seed }
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in state) settings[key] = state[key]
    delete state[key]
  }
  return { ...state, settings }
}

export const savedSetting = (store: Map<string, unknown>, key: string) => (store.get('settings') as Record<string, unknown> | undefined)?.[key]

export const shownSetting = (state: Map<string, unknown>, key: string) => (state.get('settings') as Record<string, unknown>)[key]

// The test runtime has timers; the mod's types leave them out.
export const sleep = (ms: number) =>
  new Promise<void>(resolve => (globalThis as unknown as { setTimeout: (fn: () => void, ms: number) => void }).setTimeout(resolve, ms))

// State and store kept in memory, so a command's writes reach the next drawing.
export const backend = (on: On, seed: Record<string, unknown>) => {
  const state = new Map<string, unknown>(Object.entries(withSettings(seed)))
  const store = new Map<string, unknown>()
  const written: string[] = []
  on('state.get', (_, e) => ({ value: { value: state.get((e as Address).key) ?? null, version: 1 } }))
  on('state.set', (_, e) => {
    written.push((e as Address).key)
    state.set((e as Address).key, (e as Address).value)
    return { value: { isSet: true, version: 1 } }
  })
  on('store.get', (_, e) => ({ value: store.get((e as Address).key) }))
  on('store.set', (_, e) => {
    store.set((e as Address).key, (e as Address).value)
    return { value: undefined }
  })
  on('clock.now', () => ({ value: 0 }))
  return { state, store, written }
}

export const ABOVE_PROMPT = { plugin: 'usage-bars', component: 'AbovePrompt', props: { hasSurvey: false } }

export const mount = ($: Engine, surface: 'vscode' | 'terminal') =>
  $.ui.mount({ ...ABOVE_PROMPT, surface } as never)

export const FIVE_HOUR_RESET = '2030-01-01T05:00:00Z'

export const WEEK_RESET = '2030-01-05T00:00:00Z'

export const IN_WINDOW: Record<string, unknown> = {
  ...SEED,
  order: ['week'],
  reading: {
    limits: [
      { kind: 'five_hour', percentUsed: 40, resetsAt: FIVE_HOUR_RESET },
      { kind: 'seven_day', percentUsed: 18, resetsAt: WEEK_RESET },
    ],
    at: 0,
  },
  windowStart: { fiveHourResetsAt: FIVE_HOUR_RESET, weekResetsAt: WEEK_RESET, weekPercent: 10 },
}

// The engine's own parts of a session start, faked so the hook runs; only the zero-delay timer, the start-up refresh,
// runs its callback.
export const startSession = async ($: Engine, on: On, usage: { status: number; body?: unknown }) => {
  const fetched: { url: string; init: { auth?: string; headers?: Record<string, string> } }[] = []
  on('session.start', () => ({ cwd: '' }))
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('command.register', () => ({ value: { command: 'usage-bars' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('tool.list', () => ({ value: [] }))
  on('clock.every', () => ({ deny: 'no repeating timers in tests' }))
  on('clock.after', (_, e) => ((e as { ms: number }).ms === 0 ? { value: undefined } : { deny: 'only the start-up refresh runs' }))
  on('session.authorize', () => ({ value: { handle: 'credential', kind: 'bearer' } }))
  on('session.id', () => ({ value: 'session-1' }))
  on('http.fetch', (_, e) => {
    fetched.push(e as never)
    const { status, body } = usage
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body ?? {}) } }
  })
  await $.session.start({ cwd: '' } as never)
  // The timer callback runs after its dispatch resolves.
  await sleep(50)
  return fetched
}

export const VIEW = {
  status: 'off',
  until: 0,
  pokeAt: 0,
  warmUntil: 0,
  paused: '',
  resumesAt: 0,
  pokes: 0,
  pokedAt: 0,
  pokedBy: '',
  wakeAt: 0,
}

export const breakdown = (messages: number) => ({
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 20000, color: 'promptBorder', isDeferred: false, kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: messages, color: 'purple_FOR_SUBAGENTS_ONLY', isDeferred: false, kind: 'used' },
  ],
  totalTokens: 20000 + messages,
  rawMaxTokens: 200000,
  percentage: Math.round(((20000 + messages) / 200000) * 100),
})

export const usageWith = (messages: number, promptCache?: { expiresAt: number; ttl: '5m' }) => ({
  value: {
    startedAt: 0,
    context: { window: 200000, breakdown: breakdown(messages) as never },
    rateLimits: [],
    ...(promptCache ? { promptCache: { isWarm: true, ...promptCache } } : {}),
  },
})
