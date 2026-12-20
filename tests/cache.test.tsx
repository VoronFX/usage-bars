import { expect, test } from 'claude-code/testing'
import type { UsageUnit } from 'claude-code'

import { SEED, DEFAULT_SETTINGS, savedSetting, sleep, backend, mount, VIEW } from './helpers'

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
