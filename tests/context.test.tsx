import { expect, test } from 'claude-code/testing'

import { SEED, sleep, backend, mount, IN_WINDOW, breakdown, usageWith } from './helpers'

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
