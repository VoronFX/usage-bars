import { expect, test } from 'claude-code/testing'
import type { UsageUnit } from 'claude-code'

import { SEED, DEFAULT_SETTINGS, savedSetting, shownSetting, backend, mount, usageWith } from './helpers'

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
