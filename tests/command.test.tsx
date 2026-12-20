import { expect, test } from 'claude-code/testing'

import { SEED, DEFAULT_SETTINGS, savedSetting, shownSetting, sleep, backend, mount, FIVE_HOUR_RESET, IN_WINDOW } from './helpers'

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

test('a word named like an Object property is an unknown word', async ($, on) => {
  backend(on, SEED)
  const run = async (args: string) => (await $.command.run({ command: 'usage-bars', args } as never)).text ?? ''
  expect(await run('fade constructor')).toContain('Writing a layout')
  expect(await run('demo __proto__')).toContain('No demo "__proto__"')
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
