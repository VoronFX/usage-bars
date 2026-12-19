import { expect, test } from 'claude-code/testing'
import type { On, UsageUnit } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const SEED: Record<string, unknown> = {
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
const DEFAULT_SETTINGS = { order: [], theme: 'dark', contextColors: 'single', fade: true, cacheMode: 'drain' }
const withSettings = (seed: Record<string, unknown>) => {
  const state: Record<string, unknown> = { ...seed }
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in state) settings[key] = state[key]
    delete state[key]
  }
  return { ...state, settings }
}
const savedSetting = (store: Map<string, unknown>, key: string) => (store.get('settings') as Record<string, unknown> | undefined)?.[key]
const shownSetting = (state: Map<string, unknown>, key: string) => (state.get('settings') as Record<string, unknown>)[key]
// The test runtime has timers; the mod's types leave them out.
const sleep = (ms: number) =>
  new Promise<void>(resolve => (globalThis as unknown as { setTimeout: (fn: () => void, ms: number) => void }).setTimeout(resolve, ms))

// State as an atom reads it: a key never written is null.
const atomValue = (state: Map<string, unknown>, key: string) => state.get(key) ?? null

// State and store kept in memory, so a command's writes reach the next drawing.
const backend = (on: On, seed: Record<string, unknown>) => {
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

const ABOVE_PROMPT = { plugin: 'usage-bars', component: 'AbovePrompt', props: { hasSurvey: false } }
const mount = ($: Engine, surface: 'vscode' | 'terminal') =>
  $.ui.mount({ ...ABOVE_PROMPT, surface } as never)
// The grid's root is keyed with its column count.
const columnCount = async (ui: Awaited<ReturnType<typeof mount>>) => {
  for (let count = 1; count <= 6; count++) {
    if (await ui.find({ key: `grid-${count}-columns` })) return count
  }
  return 0
}

for (const surface of ['vscode', 'terminal'] as const) {
  test(`the default layout draws in two columns on ${surface}`, async ($, on) => {
    backend(on, SEED)
    const ui = await mount($, surface)
    for (const expected of ['Context', '42%', '84k/200k', '5h', 'Week', 'Messages', '64k', 'MCP']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    // Fable isn't in the default layout; the categories leave out Free space, as the /context dialog does.
    for (const absent of ['Fable', 'Free space']) {
      expect((await ui.find({ type: 'Text', text: absent }))?.text).toBe(undefined)
    }
    expect(await columnCount(ui)).toBe(2)
    await ui.unmount()
  })

  test(`a Fable row without data reads "—" on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['fable'] })
    const ui = await mount($, surface)
    for (const expected of ['Fable', '—']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    await ui.unmount()
  })

  test(`a layout with "|" and two-line categories draws as written on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['week', '5h', '|', 'context', 'categories', 'categories', '|', 'mcp'] })
    const ui = await mount($, surface)
    for (const expected of ['Week', '5h', 'Context', 'Messages', 'System prompt', 'MCP']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    // Fable isn't in the layout, so it isn't drawn.
    expect((await ui.find({ type: 'Text', text: 'Fable' }))?.text).toBe(undefined)
    expect(await columnCount(ui)).toBe(3)
    await ui.unmount()
  })
}

test('a layout without "|" is one column', async ($, on) => {
  backend(on, { ...SEED, order: ['context', 'categories'] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(1)
  await ui.unmount()
})

test('one section per column puts everything on one row', async ($, on) => {
  backend(on, { ...SEED, order: ['context', '|', '5h', '|', 'week', '|', 'mcp'] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(4)
  await ui.unmount()
})

for (const surface of ['vscode', 'terminal'] as const) {
  test(`a section repeated across a row spans the columns on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['5h', 'categories', '|', 'week', 'categories'] })
    const ui = await mount($, surface)
    for (const expected of ['5h', 'Week', 'Messages']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    expect(await columnCount(ui)).toBe(2)
    await ui.unmount()
  })
}

// The extension freezes the area's height while Claude works, so a row appearing mid-turn would push the frame's
// bottom edge out of view: an empty section keeps its place.
test('a section with nothing to show yet keeps its rows and columns', async ($, on) => {
  backend(on, { ...SEED, order: ['context', '|', 'mcp', 'mcp'], mcp: [] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(2)
  expect((await ui.find({ type: 'Text', text: 'MCP' }))?.text).toBe(undefined)
  await ui.unmount()
})

test('a reported Fable window draws as a bar', async ($, on) => {
  const fable = { kind: 'seven_day_overage_included', percentUsed: 12, resetsAt: '2030-01-01T00:00:00Z' }
  backend(on, { ...SEED, reading: { limits: [fable], at: 0 }, order: ['fable'] })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ type: 'Text', text: '12%' }))?.text).toBe('12%')
  expect((await ui.find({ type: 'Text', text: '—' }))?.text).toBe(undefined)
  await ui.unmount()
})

test('a window missing from a fresh reading keeps its last value', async ($, on) => {
  const { state } = backend(on, SEED)
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [{ kind: 'seven_day', percentUsed: 20, resetsAt: '2030-01-01T00:00:00Z' }],
    changed: ['rateLimits'],
  } as never)
  const saved = state.get('reading') as { limits: { kind: string; percentUsed: number }[] }
  expect(saved.limits.map(l => `${l.kind} ${l.percentUsed}`)).toEqual(['five_hour 40', 'seven_day 20'])
})

test('a lower figure for the same window keeps the higher one, a new window takes its own', async ($, on) => {
  const { state } = backend(on, SEED)
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  const measure = (fiveHour: number, resetsAt: string) =>
    $.session.measure({
      context: { window: 200000 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: fiveHour, resetsAt },
        { kind: 'seven_day', percentUsed: 17.6, resetsAt: '2030-01-01T00:00:00Z' },
      ],
      changed: ['rateLimits'],
    } as never)
  const percents = () => (state.get('reading') as { limits: { percentUsed: number }[] }).limits.map(l => l.percentUsed)

  await measure(39.6, '2030-01-01T00:00:10Z')
  expect(percents()).toEqual([40, 18])
  await measure(41, '2030-01-01T00:00:00Z')
  expect(percents()).toEqual([41, 18])
  await measure(2, '2030-01-01T05:00:00Z')
  expect(percents()).toEqual([2, 18])
})

test('a limit reset by hand, keeping its reset time, drops to what it reads', async ($, on) => {
  const { state } = backend(on, SEED)
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [{ kind: 'seven_day', percentUsed: 1, resetsAt: '2030-01-01T00:00:00Z' }],
    changed: ['rateLimits'],
  } as never)
  const saved = state.get('reading') as { limits: { kind: string; percentUsed: number }[] }
  expect(saved.limits.map(l => `${l.kind} ${l.percentUsed}`)).toEqual(['five_hour 40', 'seven_day 1'])
})

test('/usage-bars changes and reports the layout', async ($, on) => {
  const { store } = backend(on, SEED)
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''

  expect(await run('layout')).toBe(
    'Layout: 5h week mcp | context categories categories (default). Not shown: fable, cache, caffeine. Theme: dark. Context bar: single. Fading: on. Cache bar: drain. Run "/usage-bars help" for how to change it.',
  )

  expect(await run('layout week 5h|context categories categories | mcp')).toBe(
    'Layout: week 5h | context categories categories | mcp. Not shown: fable, cache, caffeine. Theme: dark. Context bar: single. Fading: on. Cache bar: drain. Run "/usage-bars help" for how to change it.',
  )
  expect(savedSetting(store, 'order')).toEqual(['week', '5h', '|', 'context', 'categories', 'categories', '|', 'mcp'])
  expect(await run('layout reset')).toContain('(default).')
  expect(savedSetting(store, 'order')).toEqual([])

  // "c" is a column break, like "|".
  expect(await run('layout 5h c week')).toContain('Layout: 5h | week.')
  expect(savedSetting(store, 'order')).toEqual(['5h', '|', 'week'])
  expect(await run('layout 5h categories | week categories')).toContain('Layout: 5h categories | week categories.')
  expect(await run('layout 5h categories | categories week')).toContain(
    'Layout not changed: "categories" doesn\'t form a rectangle.',
  )
  // A pinwheel: four spans around a centre, no straight line to split along.
  expect(await run('layout 5h fable fable | 5h mcp context | week week context')).toContain(
    'Layout not changed: These spans interlock',
  )
  expect(savedSetting(store, 'order')).toEqual(['5h', 'categories', '|', 'week', 'categories'])

  expect(await run('layout week bogus')).toContain('Unknown section: bogus.')
  expect(await run('')).toContain('Writing a layout')
  // Help, and anything else that isn't a layout, shows the help.
  for (const other of ['help', 'hide fable', 'show all', 'columns 2', 'row']) {
    expect(await run(other)).toContain('Writing a layout')
  }
})

test('/usage-bars theme switches the bar palette', async ($, on) => {
  const { store } = backend(on, SEED)
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''

  expect(await run('theme light')).toContain('Theme: light.')
  expect(savedSetting(store, 'theme')).toBe('light')
  // The light palette's track is Light+'s input border, not the dark theme's translucent grey.
  const ui = await mount($, 'vscode')
  const fills = (await ui.findAll({ type: 'Box' })).map(box => box.props.backgroundColor)
  expect(fills).toContain('#cecece')
  expect(fills).not.toContain('#7f7f7f66')
  await ui.unmount()

  expect(await run('theme dark')).toContain('Theme: dark.')
  expect(await run('theme blue')).toContain('Writing a layout')
  expect(savedSetting(store, 'theme')).toBe('dark')
})

const FIVE_HOUR_RESET = '2030-01-01T05:00:00Z'
const WEEK_RESET = '2030-01-05T00:00:00Z'
const IN_WINDOW: Record<string, unknown> = {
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

test('the week bar draws what the current 5h window added apart from the rest', async ($, on) => {
  backend(on, IN_WINDOW)
  const ui = await mount($, 'vscode')
  const before = await ui.find({ key: 'before' })
  const added = await ui.find({ key: 'fill' })
  expect([before?.props.width, before?.props.backgroundColor]).toEqual(['10%', '#0e70c080'])
  expect([added?.props.width, added?.props.backgroundColor]).toEqual(['8%', '#0e70c0'])
  await ui.unmount()
})

test('the terminal week bar dims the cells used before the current 5h window', async ($, on) => {
  backend(on, IN_WINDOW)
  const ui = await mount($, 'terminal')
  // 10% and 18% of 12 cells: 1 cell from before the window, 1 added in it.
  const dim = (await ui.findAll({ type: 'Text' })).filter(t => t.props.dimColor && t.text === '█')
  expect(dim.length).toBe(1)
  await ui.unmount()
})

test('a week start for another 5h window leaves the week bar one colour', async ($, on) => {
  backend(on, { ...IN_WINDOW, windowStart: { fiveHourResetsAt: '2029-12-31T20:00:00Z', weekResetsAt: WEEK_RESET, weekPercent: 10 } })
  const ui = await mount($, 'vscode')
  expect(await ui.find({ key: 'before' })).toBe(undefined)
  expect((await ui.find({ key: 'fill' }))?.props.width).toBe('18%')
  await ui.unmount()
})

test('a new 5h window starts from the last weekly figure read before it', async ($, on) => {
  const { store } = backend(on, {
    ...IN_WINDOW,
    reading: {
      limits: [
        { kind: 'five_hour', percentUsed: 90, resetsAt: '2029-12-31T20:00:00Z' },
        { kind: 'seven_day', percentUsed: 18, resetsAt: WEEK_RESET },
      ],
      at: 0,
    },
    windowStart: null,
  })
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  const measure = (fiveHour: number, week: number, weekReset = WEEK_RESET) =>
    $.session.measure({
      context: { window: 200000 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: fiveHour, resetsAt: FIVE_HOUR_RESET },
        { kind: 'seven_day', percentUsed: week, resetsAt: weekReset },
      ],
      changed: ['rateLimits'],
    } as never)

  await measure(5, 20)
  expect(store.get('windowStart')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, weekResetsAt: WEEK_RESET, weekPercent: 18 })
  // Later readings in the same window keep where it began.
  await measure(30, 25)
  expect((store.get('windowStart') as { weekPercent: number }).weekPercent).toBe(18)
  // A week that resets inside the window was all used inside it.
  await measure(35, 2, '2030-01-08T00:00:00Z')
  expect(store.get('windowStart')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, weekResetsAt: '2030-01-08T00:00:00Z', weekPercent: 0 })
})

test('a week reset by hand inside the 5h window was all used inside it', async ($, on) => {
  const { store } = backend(on, IN_WINDOW)
  store.set('windowStart', { fiveHourResetsAt: FIVE_HOUR_RESET, weekResetsAt: WEEK_RESET, weekPercent: 18 })
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 45, resetsAt: FIVE_HOUR_RESET },
      { kind: 'seven_day', percentUsed: 1, resetsAt: WEEK_RESET },
    ],
    changed: ['rateLimits'],
  } as never)
  expect(store.get('windowStart')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, weekResetsAt: WEEK_RESET, weekPercent: 0 })
})

test('the 5h bar draws what the last prompt added apart from the rest', async ($, on) => {
  backend(on, { ...IN_WINDOW, order: ['5h'], promptStart: { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 } })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ key: 'before' }))?.props.width).toBe('30%')
  expect((await ui.find({ key: 'fill' }))?.props.width).toBe('10%')
  await ui.unmount()
})

test('a 5h window opened after the last prompt was all added since', async ($, on) => {
  backend(on, { ...IN_WINDOW, order: ['5h'], promptStart: { fiveHourResetsAt: '2029-12-31T20:00:00Z', percent: 90 } })
  const ui = await mount($, 'vscode')
  expect(await ui.find({ key: 'before' })).toBe(undefined)
  expect((await ui.find({ key: 'fill' }))?.props.width).toBe('40%')
  await ui.unmount()
})

test('what is used after the last prompt ended is drawn faint after its span', async ($, on) => {
  backend(on, {
    ...IN_WINDOW,
    order: ['5h'],
    promptStart: { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 },
    promptEnd: { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 35 },
  })
  const ui = await mount($, 'vscode')
  const widths = await Promise.all(['before', 'fill', 'after'].map(async key => (await ui.find({ key }))?.props.width))
  expect(widths).toEqual(['30%', '5%', '5%'])
  expect((await ui.find({ key: 'after' }))?.props.backgroundColor).toBe('#0e70c080')
  await ui.unmount()
})

test('a prompt that ended in an earlier 5h window leaves the whole fill faint', async ($, on) => {
  const earlier = { fiveHourResetsAt: '2029-12-31T20:00:00Z', percent: 90 }
  backend(on, { ...IN_WINDOW, order: ['5h'], promptStart: earlier, promptEnd: earlier })
  const ui = await mount($, 'vscode')
  expect(await ui.find({ key: 'fill' })).toBe(undefined)
  expect((await ui.find({ key: 'after' }))?.props.width).toBe('40%')
  await ui.unmount()
})

test('a typed prompt marks the span start, its end marks the end, a continuation reopens it', async ($, on) => {
  const { state } = backend(on, IN_WINDOW)
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.list', () => ({ value: [] }))
  const mark = { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 }

  await $.turn.start({ text: '', turnId: 't0' } as never)
  expect(atomValue(state, 'promptStart')).toBe(null)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  expect([atomValue(state, 'promptStart'), atomValue(state, 'promptEnd')]).toEqual([mark, null])
  await $.turn.complete({ text: '', answer: '', turnId: 't1', reason: 'completed', durationMs: 1, isAborted: false } as never)
  expect(atomValue(state, 'promptEnd')).toEqual(mark)
  await $.turn.start({ text: '', turnId: 't2' } as never)
  expect([atomValue(state, 'promptStart'), atomValue(state, 'promptEnd')]).toEqual([mark, null])
})

test('a terminal bar with no split known dims none of its cells', async ($, on) => {
  backend(on, { ...IN_WINDOW, order: ['week'], windowStart: null })
  const ui = await mount($, 'terminal')
  const dim = (await ui.findAll({ type: 'Text' })).filter(t => t.props.dimColor && t.text?.includes('█'))
  expect(dim.length).toBe(0)
  await ui.unmount()
})

test('a window whose reset has passed reads 0% until a new reading comes', async ($, on) => {
  backend(on, {
    ...SEED,
    order: ['5h'],
    reading: { limits: [{ kind: 'five_hour', percentUsed: 70, resetsAt: '1969-12-31T23:00:00Z' }], at: -1 },
  })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ type: 'Text', text: '0%' }))?.text).toBe('0%')
  expect((await ui.find({ type: 'Text', text: '70%' }))?.text).toBe(undefined)
  await ui.unmount()
})

// The engine's own parts of a session start, faked so the hook runs; only the zero-delay timer, the start-up refresh,
// runs its callback.
const startSession = async ($: Engine, on: On, usage: { status: number; body?: unknown }) => {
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

test('with no recent reading a session asks the usage endpoint', async ($, on) => {
  const { state, store } = backend(on, { ...SEED, reading: null })
  const fetched = await startSession($, on, {
    status: 200,
    body: {
      five_hour: { utilization: 55, resets_at: FIVE_HOUR_RESET },
      seven_day: { utilization: 30, resets_at: WEEK_RESET },
      seven_day_opus: { utilization: 99, resets_at: null },
    },
  })
  expect(fetched.map(f => [f.url, f.init.auth, f.init.headers?.['anthropic-beta']])).toEqual([
    ['https://api.anthropic.com/api/oauth/usage', 'credential', 'oauth-2025-04-20'],
  ])
  const saved = state.get('reading') as { limits: { kind: string; percentUsed: number }[] }
  expect(saved.limits.map(l => `${l.kind} ${l.percentUsed}`)).toEqual(['five_hour 55', 'seven_day 30'])
  expect(store.get('fetchClaimedUntil')).toBe(120_000)
})

test('a failed request is retried sooner', async ($, on) => {
  const { store } = backend(on, { ...SEED, reading: null })
  await startSession($, on, { status: 401 })
  expect(store.get('fetchClaimedUntil')).toBe(30_000)
})

test('a session whose reading is recent does not ask', async ($, on) => {
  backend(on, SEED)
  expect(await startSession($, on, { status: 200 })).toEqual([])
})

test('before the first prompt the whole 5h fill is faint', async ($, on) => {
  backend(on, { ...IN_WINDOW, order: ['5h'] })
  const ui = await mount($, 'vscode')
  expect(await ui.find({ key: 'fill' })).toBe(undefined)
  expect((await ui.find({ key: 'after' }))?.props.width).toBe('40%')
  await ui.unmount()
})

test('the prompt marks are saved per session and restored when the state comes back empty', async ($, on) => {
  const { state, store } = backend(on, IN_WINDOW)
  const start = { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 }
  const end = { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 35 }
  store.set('promptMarks', {
    'session-1': { start, end, at: 0 },
    other: { start: end, end: null, at: 0 },
    expired: { start, end, at: -7 * 3_600_000 },
  })
  await startSession($, on, { status: 200 })
  expect([atomValue(state, 'promptStart'), atomValue(state, 'promptEnd')]).toEqual([start, end])

  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  expect(Object.keys(store.get('promptMarks') as object).sort()).toEqual(['other', 'session-1'])
  expect((store.get('promptMarks') as Record<string, { end: unknown }>)['session-1']?.end).toBe(null)
})


test('the caffeine section reads "off" while cache-caffeine has written no state', async ($, on) => {
  backend(on, { ...SEED, order: ['caffeine', '|', 'context'] })
  const ui = await mount($, 'vscode')
  for (const text of ['Caffeine', 'off']) {
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  }
  await ui.unmount()
})

for (const [brew, expected] of [
  [{ isOn: true, until: 90 * 60_000 }, 'on · 1h 30m left'],
  [{ isOn: true, until: 0 }, 'on'],
  [{ isOn: false, until: 0 }, 'off'],
] as const) {
  test(`the caffeine section reads "${expected}"`, async ($, on) => {
    backend(on, { ...SEED, order: ['caffeine'], brew })
    const ui = await mount($, 'vscode')
    for (const text of ['Caffeine', expected]) {
      expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
    }
    await ui.unmount()
  })
}

const VIEW = {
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
for (const [view, expected] of [
  [{ ...VIEW, status: 'poke', pokeAt: 40 * 60_000, pokedAt: -8 * 60_000, pokedBy: 'fork' }, 'on · poke in 40m · forked 8m ago'],
  [{ ...VIEW, status: 'poke', pokeAt: 40 * 60_000, pokedAt: -75 * 60_000, pokedBy: 'turn' }, 'on · poke in 40m · poked 1h 15m ago'],
  [{ ...VIEW, status: 'poke', pokeAt: 40 * 60_000 }, 'on · poke in 40m'],
  [{ ...VIEW, status: 'poke', pokeAt: 40 * 60_000, until: 90 * 60_000 }, 'on · poke in 40m · 1h 30m left'],
  [{ ...VIEW, status: 'paused', paused: '5h limit 93%' }, 'paused · 5h limit 93%'],
  [{ ...VIEW, status: 'cold' }, 'on · cache cold'],
  [{ ...VIEW, status: 'waiting' }, 'on · waits for a reply'],
  [{ ...VIEW, status: 'off', wakeAt: 120 * 60_000 }, 'off · wake in 2h 0m'],
] as const) {
  test(`the caffeine section reads the fork's view as "${expected}"`, async ($, on) => {
    backend(on, { ...SEED, order: ['caffeine'], view, brew: { isOn: false, until: 0 } })
    const ui = await mount($, 'vscode')
    expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    await ui.unmount()
  })
}

test('column boxes carry no padding, so rows with different splits line up', async ($, on) => {
  backend(on, { ...SEED, order: ['5h', 'week', '|', '5h', 'week', '|', 'context', 'mcp', '|', 'context', 'categories'] })
  const ui = await mount($, 'vscode')
  const boxes = await ui.findAll({ type: 'Box' })
  const columns = boxes.filter(box => String(box.props.key ?? '').startsWith('column-'))
  expect(columns.length > 0).toBe(true)
  expect(columns.filter(box => box.props.paddingRight).length).toBe(0)
  await ui.unmount()
})

test('the 5h span stays open while a subagent works past the main turn, and closes when it finishes', async ($, on) => {
  const { state } = backend(on, IN_WINDOW)
  let agents = [{ id: 'a1', status: 'running' }]
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: agents as never }))
  const complete = (turnId: string, agentId?: string) =>
    $.turn.complete({ text: '', answer: '', turnId, agentId, reason: 'completed', durationMs: 1, isAborted: false } as never)

  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await complete('t1')
  expect([atomValue(state, 'promptEnd'), state.get('promptEndPending')]).toEqual([null, true])
  // The agent's own turn ends while it still lists as running.
  await complete('a1-turn', 'a1')
  expect(atomValue(state, 'promptEnd')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 })
  expect(state.get('promptEndPending')).toBe(false)

  agents = []
  await $.turn.start({ text: 'again', turnId: 't2' } as never)
  await complete('t2')
  expect(atomValue(state, 'promptEnd')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 })
})

test('a prompt sent while the last one’s subagents still work keeps the span’s start', async ($, on) => {
  const earlier = { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 }
  const { state } = backend(on, { ...IN_WINDOW, promptStart: earlier, promptEnd: null, promptEndPending: true })
  let agents = [{ id: 'a1', status: 'running' }]
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('tool.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: agents as never }))

  await $.turn.start({ text: 'meanwhile', turnId: 't2' } as never)
  expect(atomValue(state, 'promptStart')).toEqual(earlier)

  agents = []
  state.set('promptEndPending', false)
  await $.turn.start({ text: 'later', turnId: 't3' } as never)
  expect(atomValue(state, 'promptStart')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 })
})

test('the main turn a background task’s notification starts keeps the span’s start', async ($, on) => {
  const earlier = { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 }
  const { state } = backend(on, { ...IN_WINDOW, promptStart: earlier, promptEnd: earlier })
  on('prompt.submit', (_, e) => ({ text: (e as { text: string }).text }))
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: [] }))
  const notification = '<task-notification>agent finished</task-notification>'

  await $.prompt.submit({ text: notification, origin: { kind: 'task-notification' }, wait: false } as never)
  await $.turn.start({ text: notification, turnId: 't2' } as never)
  expect([atomValue(state, 'promptStart'), atomValue(state, 'promptEnd'), state.get('notificationTurn')]).toEqual([earlier, null, false])
  await $.turn.complete({ text: '', answer: '', turnId: 't2', reason: 'completed', durationMs: 1, isAborted: false } as never)
  expect(atomValue(state, 'promptEnd')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 })

  await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false } as never)
  await $.turn.start({ text: 'next', turnId: 't3' } as never)
  expect(atomValue(state, 'promptStart')).toEqual({ fiveHourResetsAt: FIVE_HOUR_RESET, percent: 40 })
})

test('a server that failed to connect is listed with its problem', async ($, on) => {
  // A test can't raise `mcp.connect` as the engine does, so the servers it noted are seeded.
  const { state } = backend(on, { ...SEED, order: ['mcp'], mcp: [], mcpListed: ['cw', 'claude.ai Broken', 'plugin:x:login', 'off'] })
  const status: Record<string, { isConnected: true; server: string } | { isConnected: false; reason: string; message: string }> = {
    'claude.ai Broken': { isConnected: false, reason: 'failed', message: '' },
    'plugin:x:login': { isConnected: false, reason: 'auth', message: '' },
    off: { isConnected: false, reason: 'disabled', message: '' },
  }
  const asked: string[] = []
  on('mcp.connect', (_, e) => {
    const { server } = e as { server: string }
    asked.push(server)
    return { value: status[server] as never }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('tool.list', () => ({ value: [{ name: 'mcp__cw__search', description: '', mcp: true }] }))
  on('session.authorize', () => ({ value: undefined as never }))

  await $.command.run({ command: 'usage-bars', args: 'refresh' } as never)
  expect(state.get('mcp')).toEqual([
    { name: 'claude_ai_Broken', tools: 0, isConnected: false, problem: 'failed' },
    { name: 'cw', tools: 1, isConnected: true },
    { name: 'plugin_x_login', tools: 0, isConnected: false, problem: 'auth' },
  ])
  // A server with tools is connected without asking.
  expect(asked.sort()).toEqual(['claude.ai Broken', 'off', 'plugin:x:login'])
  const ui = await mount($, 'vscode')
  for (const text of ['claude_ai_Broken (failed)', 'login (needs sign-in)', 'cw']) {
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  }
  await ui.unmount()
})

test('/usage-bars refresh asks for usage at once and drops servers no longer in the session', async ($, on) => {
  const { state } = backend(on, {
    ...SEED,
    mcp: [
      { name: 'cw', tools: 3, isConnected: true },
      { name: 'gone', tools: 0, isConnected: false },
    ],
  })
  const fetched: unknown[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('tool.list', () => ({ value: [{ name: 'mcp__cw__search', description: '', mcp: true }] }))
  on('session.authorize', () => ({ value: { handle: 'credential', kind: 'bearer' } }))
  on('http.fetch', (_, e) => {
    fetched.push(e)
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ five_hour: { utilization: 55, resets_at: FIVE_HOUR_RESET } }) } }
  })
  const text = (await $.command.run({ command: 'usage-bars', args: 'refresh' } as never)).text ?? ''
  expect(text).toBe('MCP servers and context refreshed. Usage limits refreshed.')
  expect(fetched.length).toBe(1)
  expect(state.get('mcp')).toEqual([{ name: 'cw', tools: 1, isConnected: true }])
})

test('a VSCRC render answers with the panel state as JSON', async ($, on) => {
  backend(on, { ...SEED, order: ['5h', 'fable', '|', 'context', 'categories', 'categories', 'mcp'] })
  const ui = await $.ui.mount({ ...ABOVE_PROMPT, props: { hasSurvey: false, vscrc: 1 }, surface: 'vscode' } as never)
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts.length).toBe(1)
  const view = JSON.parse(texts[0]?.text ?? '')
  expect([view.vscrc, view.v, view.sections]).toEqual(['usage-bars', 1, ['5h', 'fable', 'context', 'categories', 'mcp']])
  // The week isn't in the layout; Fable is, without a reading. Before the session's first prompt nothing is bright.
  expect(view.limits.map((l: { kind: string }) => l.kind)).toEqual(['five_hour', 'seven_day_overage_included'])
  expect(view.limits[0]).toMatchObject({ label: '5h', percentUsed: 40, resetsAt: '2030-01-01T00:00:00Z', span: { from: 0, to: 0 } })
  expect(view.limits[1]).toEqual({ kind: 'seven_day_overage_included', label: 'Fable', isMissing: true })
  expect(view.context).toMatchObject({ percent: 42, used: 84000, max: 200000 })
  expect(view.context.segments[1]).toEqual({ id: 'messages', name: 'Messages', tokens: 64000, kind: 'used' })
  // Single colour by default; before the session's first prompt none of the context is bright.
  expect([view.contextColors, view.context.span]).toEqual(['single', { from: 0, to: 0 }])
  expect(view.mcp).toEqual([{ name: 'cw', isConnected: true, text: 'cw' }])
  expect(view.caffeine).toEqual({ status: 'off', text: 'off' })
  expect(view.cache).toBe(null)
  await ui.unmount()
})

const CONTEXT_ONLY: Record<string, unknown> = { ...SEED, order: ['context', 'categories'] }
const backgrounds = async (ui: Awaited<ReturnType<typeof mount>>) =>
  (await ui.findAll({ type: 'Box' })).map(box => box.props.backgroundColor).filter(Boolean)

test('the context bar is one colour by default, what the last prompt added bright', async ($, on) => {
  backend(on, { ...CONTEXT_ONLY, contextStart: 40000 })
  const ui = await mount($, 'vscode')
  const before = await ui.find({ key: 'before' })
  const added = await ui.find({ key: 'fill' })
  expect([before?.props.width, before?.props.backgroundColor]).toEqual(['20%', '#0e70c080'])
  expect([added?.props.width, added?.props.backgroundColor]).toEqual(['22%', '#0e70c0'])
  expect(await ui.find({ key: 'seg-0' })).toBe(undefined)
  // The legend keeps the fixed category colours.
  expect(await backgrounds(ui)).not.toContain('#3794ff')
  await ui.unmount()
})

test('the single-colour context bar turns orange from 80%', async ($, on) => {
  const full = { ...(SEED.context as object), used: 170000, percent: 85 }
  backend(on, { ...CONTEXT_ONLY, context: full, contextStart: 160000 })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ key: 'fill' }))?.props.backgroundColor).toBe('#d97757')
  expect((await ui.find({ key: 'before' }))?.props.backgroundColor).toBe('#d9775780')
  await ui.unmount()
})

test('the terminal context bar dims what came before the last prompt', async ($, on) => {
  backend(on, { ...CONTEXT_ONLY, contextStart: 40000 })
  const ui = await mount($, 'terminal')
  // 20% and 42% of 20 cells: 4 cells before the prompt, 4 added by it.
  const dim = (await ui.findAll({ type: 'Text' })).filter(t => t.props.dimColor && t.text === '████')
  expect(dim.length).toBe(1)
  await ui.unmount()
})

for (const [mode, messages, systemPrompt] of [
  ['category', '#0e70c0', '#d18616'],
  ['dialog', '#3794ff', '#d18616'],
] as const) {
  test(`the ${mode} context bar colours each category`, async ($, on) => {
    backend(on, { ...CONTEXT_ONLY, contextColors: mode })
    const ui = await mount($, 'vscode')
    expect((await ui.find({ key: 'seg-0' }))?.props.backgroundColor).toBe(systemPrompt)
    expect((await ui.find({ key: 'seg-1' }))?.props.backgroundColor).toBe(messages)
    expect(await ui.find({ key: 'fill' })).toBe(undefined)
    await ui.unmount()
  })
}

test('/usage-bars context and fade switch the bars', async ($, on) => {
  const { store } = backend(on, { ...IN_WINDOW, order: ['5h', 'context'], promptStart: { fiveHourResetsAt: FIVE_HOUR_RESET, percent: 30 } })
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''

  expect(await run('context category')).toContain('Context bar: category.')
  expect(savedSetting(store, 'contextColors')).toBe('category')
  expect(await run('context rainbow')).toContain('Writing a layout')

  expect(await run('fade off')).toContain('Fading: off.')
  expect(savedSetting(store, 'fade')).toBe(false)
  await run('context single')
  const ui = await mount($, 'vscode')
  // Neither the 5h bar nor the context bar draws a faint part: each is one bright fill.
  expect((await ui.findAll({ type: 'Box' })).filter(box => box.props.key === 'before' || box.props.key === 'after').length).toBe(0)
  const fills = (await ui.findAll({ type: 'Box' })).filter(box => box.props.key === 'fill').map(box => box.props.width)
  expect(fills).toEqual(['40%', '42%'])
  await ui.unmount()
  expect(await run('fade on')).toContain('Fading: on.')
})

const breakdown = (messages: number) => ({
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 20000, color: 'promptBorder', isDeferred: false, kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: messages, color: 'purple_FOR_SUBAGENTS_ONLY', isDeferred: false, kind: 'used' },
  ],
  totalTokens: 20000 + messages,
  rawMaxTokens: 200000,
  percentage: Math.round(((20000 + messages) / 200000) * 100),
})

const usageWith = (messages: number, promptCache?: { expiresAt: number; ttl: '5m' }) => ({
  value: {
    startedAt: 0,
    context: { window: 200000, breakdown: breakdown(messages) as never },
    rateLimits: [],
    ...(promptCache ? { promptCache: { isWarm: true, ...promptCache } } : {}),
  },
})

test('a typed prompt marks where the context stood, then reads it again with the prompt in it', async ($, on) => {
  const { state } = backend(on, IN_WINDOW)
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('tool.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: [] }))
  on('session.usage', () => usageWith(66000))
  on('clock.after', () => ({ value: undefined }))
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await sleep(50)
  expect(state.get('contextStart')).toBe(84000)
  expect((state.get('context') as { used: number }).used).toBe(86000)
})

test('each request of the main turn reads the context and the cache again; a subagent’s does not', async ($, on) => {
  const { state } = backend(on, SEED)
  on('session.usage', () => usageWith(70000, { expiresAt: 200_000, ttl: '5m' }))
  on('clock.after', () => ({ value: undefined }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  const step = async (agentId?: string) => {
    const stream = $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, ...(agentId ? { agentId } : {}) } as never)
    for await (const _ of stream);
    await sleep(50)
  }

  await step('agent-1')
  expect((state.get('context') as { used: number }).used).toBe(84000)
  expect(state.get('promptCache') ?? null).toBe(null)
  await step()
  expect((state.get('context') as { used: number }).used).toBe(90000)
  expect(state.get('promptCache')).toEqual({ expiresAt: 200_000, ttl: '5m' })
})

test('a compaction refreshes the context and the cache and moves the prompt’s start down to it', async ($, on) => {
  const { state, store } = backend(on, { ...CONTEXT_ONLY, contextStart: 60000, promptCache: { expiresAt: 200_000, ttl: '5m' } })
  const summary = [{ role: 'user', text: 'summary', toolUses: [] }]
  on('session.compact', () => ({ messages: summary as never }))
  on('clock.after', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, breakdown: breakdown(5000) as never }, rateLimits: [] } }))
  on('session.id', () => ({ value: 'session-1' }))
  await $.session.compact({ trigger: 'manual', messages: summary } as never)
  await sleep(50)
  expect((state.get('context') as { used: number }).used).toBe(25000)
  expect(state.get('contextStart')).toBe(25000)
  expect((store.get('promptMarks') as Record<string, { contextStart: number }>)['session-1']?.contextStart).toBe(25000)
  expect(state.get('promptCache')).toBe(null)
})

test('a demo shows sample data no live reading replaces, keeps settings changes unsaved, and ends on request', async ($, on) => {
  const { state, store } = backend(on, SEED)
  store.set('settings', { ...DEFAULT_SETTINGS, order: ['5h', 'caffeine'] })
  store.set('lastReading', SEED.reading)
  on('clock.after', () => ({ value: undefined }))
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  on('session.usage', () => usageWith(0))
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.list', () => ({ value: [] }))
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''

  expect(await run('demo')).toContain('Demos: sample (')
  expect(await run('demo sample')).toContain('Showing the sample demo')
  // cache-caffeine reads `reading` to pause near the limits: a demo's 35% must not reach it.
  expect((state.get('reading') as { limits: { percentUsed: number }[] }).limits[0]?.percentUsed).toBe(40)
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 80, resetsAt: '2030-01-01T00:00:00Z' }],
    changed: ['rateLimits'],
  } as never)
  expect(await run('layout 5h caffeine')).toContain('Demo: sample')
  expect(savedSetting(store, 'order')).toEqual(['5h', 'caffeine'])
  const ui = await mount($, 'vscode')
  for (const text of ['35%', '3h 29m', 'on · poke in 38m · forked 22m ago']) {
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  }
  await ui.unmount()

  expect(await run('demo off')).toContain('Demo off')
  expect(shownSetting(state, 'order')).toEqual(['5h', 'caffeine'])
  // The reading measured during the demo was kept: the live values went on being updated.
  expect((state.get('reading') as { limits: { percentUsed: number }[] }).limits[0]?.percentUsed).toBe(80)
})

const cacheBar = async (ui: Awaited<ReturnType<typeof mount>>) => {
  const fill = await ui.find({ key: 'fill' })
  return [fill?.props.width, fill?.props.backgroundColor]
}

test('the cache bar shows what is left of the cache’s life', async ($, on) => {
  backend(on, { ...SEED, order: ['cache'], promptCache: { expiresAt: 150_000, ttl: '5m' } })
  const ui = await mount($, 'vscode')
  expect(await cacheBar(ui)).toEqual(['50%', '#0e70c0'])
  for (const text of ['Cache', '3m', 'of 5m']) {
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  }
  await ui.unmount()
})

test('the cache bar turns orange when the cache is about to expire', async ($, on) => {
  backend(on, { ...SEED, order: ['cache'], promptCache: { expiresAt: 30_000, ttl: '5m' } })
  const ui = await mount($, 'vscode')
  expect(await cacheBar(ui)).toEqual(['10%', '#d97757'])
  expect((await ui.find({ type: 'Text', text: '30s' }))?.text).toBe('30s')
  await ui.unmount()
})

test("the cache bar counts down to cache-caffeine's fork pokes, which Claude Code's figure misses", async ($, on) => {
  const view = { ...VIEW, status: 'poke', pokeAt: 40 * 60_000, warmUntil: 150_000 }
  backend(on, { ...SEED, order: ['cache'], promptCache: { expiresAt: -1, ttl: '5m' }, view })
  const ui = await mount($, 'vscode')
  expect(await cacheBar(ui)).toEqual(['50%', '#0e70c0'])
  expect((await ui.find({ type: 'Text', text: '3m' }))?.text).toBe('3m')
  await ui.unmount()
})

test('the cache bar keeps Claude Code’s figure when it is the later one, or caffeine is off', async ($, on) => {
  const view = { ...VIEW, status: 'off', warmUntil: 150_000 }
  backend(on, { ...SEED, order: ['cache'], promptCache: { expiresAt: 30_000, ttl: '5m' }, view })
  const ui = await mount($, 'vscode')
  expect(await cacheBar(ui)).toEqual(['10%', '#d97757'])
  await ui.unmount()
})

for (const promptCache of [null, { ttl: '1h' }, { expiresAt: -1, ttl: '1h' }]) {
  test(`the cache bar is empty and reads "cold" for ${JSON.stringify(promptCache)}`, async ($, on) => {
    backend(on, { ...SEED, order: ['cache'], promptCache })
    const ui = await mount($, 'terminal')
    expect((await ui.find({ type: 'Text', text: 'cold' }))?.text).toBe('cold')
    expect((await ui.findAll({ type: 'Text' })).some(t => t.text?.includes('█'))).toBe(false)
    await ui.unmount()
  })
}

// Before anything is cached the filling bar is empty and cold, as the shrinking one is.
for (const [promptCache, expected, text] of [
  [{ expiresAt: 270_000, ttl: '5m' }, ['10%', '#0e70c0'], '5m'],
  [{ expiresAt: 30_000, ttl: '5m' }, ['90%', '#d97757'], '30s'],
  [{ expiresAt: -1, ttl: '5m' }, ['100%', '#d97757'], 'expired'],
  [{ ttl: '5m' }, [undefined, undefined], 'cold'],
  [null, [undefined, undefined], 'cold'],
] as const) {
  test(`with /usage-bars cache fill the cache bar fills to ${expected[0]} and reads "${text}" for ${JSON.stringify(promptCache)}`, async ($, on) => {
    const { store } = backend(on, { ...SEED, order: ['cache'], promptCache })
    expect((await $.command.run({ command: 'usage-bars', args: 'cache fill' } as never)).text).toContain('Cache bar: fill.')
    expect(savedSetting(store, 'cacheMode')).toBe('fill')
    const ui = await mount($, 'vscode')
    expect(await cacheBar(ui)).toEqual([...expected])
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
    await ui.unmount()
  })
}

test('a measured prompt cache is kept for the cache bar', async ($, on) => {
  const { state } = backend(on, { ...SEED, order: ['cache'] })
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  on('clock.after', () => ({ deny: 'no redraws in tests' }))
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [],
    promptCache: { isWarm: true, expiresAt: 3_600_000, ttl: '1h' },
    changed: ['promptCache'],
  } as never)
  expect(state.get('promptCache')).toEqual({ expiresAt: 3_600_000, ttl: '1h' })
})

// Before a graphical surface draws, steps of a terminal cell (25s of a 5m cache), cut at the countdown's next minute and
// at the start of the last minute; then every 5s the countdown shows, the last one at the expiry.
for (const [layout, expiresAt, expected] of [
  [['cache'], 300_000, [25_050]],
  [['cache'], 245_000, [5050]],
  [['cache'], 61_000, [1050]],
  [['cache'], 30_400, [450]],
  [['cache'], 30_000, [5050]],
  [['5h'], 300_000, []],
] as const) {
  test(`a warm cache with ${expiresAt}ms left redraws the panel after ${expected[0] ?? 'never'} with layout ${layout}`, async ($, on) => {
    backend(on, { ...SEED, order: layout })
    const delays: number[] = []
    on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
    on('clock.after', (_, e) => {
      delays.push((e as { ms: number }).ms)
      return { deny: 'recorded only' }
    })
    await $.session.measure({
      context: { window: 200000 },
      rateLimits: [],
      promptCache: { isWarm: true, expiresAt, ttl: '5m' },
      changed: ['promptCache'],
    } as never)
    expect(delays).toEqual([...expected])
  })
}

test('values another session or plugin wrote malformed or out of range do not hide the panel', async ($, on) => {
  const { store } = backend(on, { ...SEED, order: ['5h', 'caffeine'], reading: null, view: { ...VIEW, status: 'warm', until: 1e300 } })
  store.set('lastReading', {
    limits: [null, JSON.parse('{"kind":"__proto__","percentUsed":50}'), { kind: 'five_hour', percentUsed: 'lots' }],
    at: 0,
  })
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('clock.after', () => ({ deny: 'nothing deferred' }))
  await $.turn.start({ text: '', turnId: 't1' } as never)
  const ui = await mount($, 'vscode')
  for (const text of ['Caffeine', 'on · warm', '__proto__', '50%']) {
    expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  }
  await ui.unmount()
})

test('a reading dated past now is neither adopted nor kept in the store', async ($, on) => {
  const { state, store } = backend(on, IN_WINDOW)
  store.set('lastReading', { limits: [{ kind: 'five_hour', percentUsed: 99, resetsAt: FIVE_HOUR_RESET }], at: 3_600_000 })
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: [] }))
  on('clock.after', () => ({ deny: 'nothing deferred' }))
  await $.turn.start({ text: '', turnId: 't1' } as never)
  expect((state.get('reading') as { limits: { percentUsed: number }[] }).limits[0]?.percentUsed).toBe(40)
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 45, resetsAt: FIVE_HOUR_RESET }],
    changed: ['rateLimits'],
  } as never)
  expect((store.get('lastReading') as { at: number }).at).toBe(0)
})

test('a word named like an Object property is an unknown word', async ($, on) => {
  backend(on, SEED)
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''
  expect(await run('fade constructor')).toContain('Writing a layout')
  expect(await run('demo __proto__')).toContain('No demo "__proto__"')
})

test('a turn that changes nothing writes no state', async ($, on) => {
  const { written } = backend(on, { ...SEED, mcp: [] })
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('clock.after', () => ({ value: undefined }))
  await $.turn.start({ text: '', turnId: 't1' } as never)
  await sleep(50)
  expect(written).toEqual([])
})

test('a subagent’s turn starts without waiting on the mod', async ($, on) => {
  backend(on, SEED)
  let toolLists = 0
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('tool.list', () => (toolLists++, { value: [] }))
  on('clock.after', () => ({ value: undefined }))
  await $.turn.start({ text: 'task', turnId: 't1', agentId: 'agent-1' } as never)
  await sleep(50)
  expect(toolLists).toBe(0)
})

test('a layout another session sets that shows the cache starts its redraws', async ($, on) => {
  const { store } = backend(on, { ...SEED, order: ['5h'], mcp: [], promptCache: { expiresAt: 300_000, ttl: '5m' } })
  store.set('settings', { ...DEFAULT_SETTINGS, order: ['cache'] })
  const delays: number[] = []
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('clock.after', (_, e) => {
    const { ms } = e as { ms: number }
    if (ms === 0) return { value: undefined }
    delays.push(ms)
    return { deny: 'recorded only' }
  })
  await $.turn.start({ text: '', turnId: 't1' } as never)
  await sleep(50)
  expect(delays).toEqual([25_050])
})

test('once a graphical surface draws, the cache bar redraws at each 2% of its life', async ($, on) => {
  backend(on, { ...SEED, order: ['cache'], promptCache: { expiresAt: 300_000, ttl: '5m' } })
  const delays: number[] = []
  on('session.measure', (_, e) => ({ changed: (e as { changed: UsageUnit[] }).changed }))
  on('clock.after', (_, e) => (delays.push((e as { ms: number }).ms), { deny: 'recorded only' }))
  const ui = await mount($, 'vscode')
  await ui.unmount()
  delays.length = 0
  await $.session.measure({
    context: { window: 200000 },
    rateLimits: [],
    promptCache: { isWarm: true, expiresAt: 300_000, ttl: '5m' },
    changed: ['promptCache'],
  } as never)
  expect(delays).toEqual([6050])
})

test('without a subscription login polling asks for the credential once per 10 minutes, a refresh at once', async ($, on) => {
  backend(on, { ...SEED, reading: null })
  let asked = 0
  on('session.start', () => ({ cwd: '' }))
  on('command.register', () => ({ value: { command: 'usage-bars' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('tool.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('clock.every', () => ({ deny: 'no repeating timers in tests' }))
  on('clock.after', (_, e) => ((e as { ms: number }).ms === 0 ? { value: undefined } : { deny: 'only the start-up refresh runs' }))
  on('session.authorize', () => (asked++, { value: null }))
  for (const _ of [1, 2]) {
    await $.session.start({ cwd: '' } as never)
    await sleep(50)
  }
  expect(asked).toBe(1)
  expect((await $.command.run({ command: 'usage-bars', args: 'refresh' } as never)).text).toContain('no subscription login')
  expect(asked).toBe(2)
})

test('/usage-bars refresh says so when the response has no figures to save', async ($, on) => {
  backend(on, SEED)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('tool.list', () => ({ value: [] }))
  on('session.authorize', () => ({ value: { handle: 'credential', kind: 'bearer' } }))
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '{}' } }))
  const text = (await $.command.run({ command: 'usage-bars', args: 'refresh' } as never)).text ?? ''
  expect(text).toContain('Usage limits not refreshed (the response had no 5h or weekly figures)')
})

// Overnight, two hours after the last prompt in any session, a 5-minute-old reading is fresh enough; not while
// cache-caffeine is on, which pauses by these figures.
for (const [caffeine, isAsked] of [
  [{ ...VIEW, status: 'off' }, false],
  [{ ...VIEW, status: 'warm' }, true],
] as const) {
  test(`after two idle hours a 5-minute-old reading is ${isAsked ? '' : 'not '}refreshed with cache-caffeine ${caffeine.status}`, async ($, on) => {
    const { store } = backend(on, { ...SEED, reading: { ...(SEED.reading as object), at: -5 * 60_000 }, view: caffeine })
    store.set('lastActiveAt', -3 * 60 * 60_000)
    on('session.surfaces', () => ({ value: ['vscode'] }))
    const fetched = await startSession($, on, { status: 200, body: { five_hour: { utilization: 41, resets_at: FIVE_HOUR_RESET } } })
    expect(fetched.length).toBe(isAsked ? 1 : 0)
  })
}

test('limit bars grey out once their reading is over 5 minutes old', async ($, on) => {
  backend(on, { ...SEED, order: ['week'], reading: { ...(SEED.reading as object), at: -6 * 60_000 } })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ key: 'fill' }))?.props.backgroundColor).toBe('#8b8b8b')
  expect((await ui.find({ type: 'Text', text: '18%' }))?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('a newer reading another session stored replaces this session’s older one', async ($, on) => {
  const { state, store } = backend(on, { ...IN_WINDOW, reading: { ...(IN_WINDOW.reading as object), at: -120_000 } })
  store.set('lastReading', { limits: [{ kind: 'five_hour', percentUsed: 52, resetsAt: FIVE_HOUR_RESET }], at: -60_000 })
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.id', () => ({ value: 'session-1' }))
  on('agent.list', () => ({ value: [] }))
  on('clock.after', () => ({ deny: 'nothing deferred' }))
  await $.turn.start({ text: '', turnId: 't1' } as never)
  const limits = (state.get('reading') as { limits: { kind: string; percentUsed: number }[] }).limits
  expect(limits.map(l => `${l.kind} ${l.percentUsed}`)).toEqual(['five_hour 52', 'seven_day 18'])
})

test('a limit with no section of its own gets a row under the panel', async ($, on) => {
  backend(on, { ...SEED, order: ['5h'], reading: { limits: [{ kind: 'spend_limit', percentUsed: 12 }], at: 0 } })
  const ui = await mount($, 'vscode')
  for (const text of ['Spend', '12%']) expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  await ui.unmount()
})

test('a rate-limited request backs off for 10 minutes', async ($, on) => {
  const { store } = backend(on, { ...SEED, reading: null })
  await startSession($, on, { status: 429 })
  expect(store.get('fetchClaimedUntil')).toBe(600_000)
})

test('another session’s claim keeps this one from asking', async ($, on) => {
  const { store } = backend(on, { ...SEED, reading: null })
  store.set('fetchClaimedUntil', 60_000)
  expect(await startSession($, on, { status: 200 })).toEqual([])
})

test('a saved layout that breaks the span rules draws, and reports, the default', async ($, on) => {
  backend(on, { ...SEED, order: ['5h', 'week', '5h'] })
  const text = (await $.command.run({ command: 'usage-bars', args: 'layout' } as never)).text ?? ''
  expect(text).toContain('Layout: 5h week mcp | context categories categories (default).')
  expect(text).toContain('The saved layout "5h week 5h" breaks the span rules')
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(2)
  await ui.unmount()
})

test('settings an earlier version saved one by one are taken over', async ($, on) => {
  const { state, store } = backend(on, SEED)
  store.set('order', ['cache'])
  store.set('fade', false)
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.id', () => ({ value: 'session-1' }))
  on('tool.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('clock.after', (_, e) => ((e as { ms: number }).ms === 0 ? { value: undefined } : { deny: 'no redraws' }))
  await $.turn.start({ text: '', turnId: 't1' } as never)
  await sleep(50)
  expect([shownSetting(state, 'order'), shownSetting(state, 'fade')]).toEqual([['cache'], false])
  expect(store.get('settings')).toEqual({ ...DEFAULT_SETTINGS, order: ['cache'], fade: false })
})

test('a setting changed here keeps another session’s newer change to another setting', async ($, on) => {
  const { store } = backend(on, { ...SEED, order: ['5h'] })
  store.set('settings', { ...DEFAULT_SETTINGS, order: ['cache'] })
  await $.command.run({ command: 'usage-bars', args: 'theme light' } as never)
  expect(store.get('settings')).toEqual({ ...DEFAULT_SETTINGS, order: ['cache'], theme: 'light' })
})

test('a demo an earlier version left in the session state is no demo', async ($, on) => {
  backend(on, { ...SEED, demo: { name: 'sample', caffeine: {} } })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ type: 'Text', text: 'Context' }))?.text).toBe('Context')
  await ui.unmount()
})

test('a demo’s limit bars never turn grey, however long it has been on', async ($, on) => {
  const week = { kind: 'seven_day', percentUsed: 18, resetsAt: '2030-01-01T00:00:00Z' }
  const data = { reading: { limits: [week], at: -10 * 60_000 }, windowStart: null, promptStart: null, promptEnd: null }
  backend(on, { ...SEED, order: ['week'], demo: { name: 'sample', data: { ...data, context: null, contextStart: null, mcp: [], promptCache: null, caffeine: {} } } })
  const ui = await mount($, 'vscode')
  expect((await ui.find({ key: 'fill' }))?.props.backgroundColor).toBe('#0e70c0')
  await ui.unmount()
})
