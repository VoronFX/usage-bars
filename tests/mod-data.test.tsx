import { expect, test } from 'claude-code/testing'

import { SEED, backend, ABOVE_PROMPT } from './helpers'

test('a render asking for modData answers with the panel state as JSON', async ($, on) => {
  const spend = { kind: 'spend_limit', percentUsed: 7 }
  const reading = { ...(SEED.reading as { limits: unknown[] }), limits: [...(SEED.reading as { limits: unknown[] }).limits, spend] }
  backend(on, { ...SEED, reading, order: ['5h', 'fable', '|', 'context', 'categories', 'categories', 'mcp'] })
  const ui = await $.ui.mount({ ...ABOVE_PROMPT, props: { hasSurvey: false, modData: 1 }, surface: 'vscode' } as never)
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts.length).toBe(1)
  const answer = JSON.parse(texts[0]?.text ?? '')
  expect([answer.modData, answer.plugin, answer.version]).toEqual([1, 'usage-bars', 2])
  const view = answer.data
  expect(view.layout).toEqual(['5h', 'fable', '|', 'context', 'categories', 'categories', 'mcp'])
  expect(view.sections).toEqual(['5h', 'fable', 'context', 'categories', 'mcp'])
  // Every limit read, the week too though the layout leaves it out, and Fable, which it places, without a reading; a
  // spend limit has no section. Before the session's first prompt nothing is bright.
  const kinds = ['five_hour', 'seven_day', 'seven_day_overage_included', 'spend_limit']
  expect(view.limits.map((l: { kind: string }) => l.kind)).toEqual(kinds)
  expect(view.limits[0]).toMatchObject({ label: '5h', section: '5h', percentUsed: 40, resetsAt: '2030-01-01T00:00:00Z', span: { from: 0, to: 0 } })
  expect(view.limits[1]).toMatchObject({ label: 'Week', section: 'week', percentUsed: 18 })
  expect(view.limits[2]).toEqual({ kind: 'seven_day_overage_included', label: 'Fable', section: 'fable', isMissing: true })
  expect(view.limits[3]).toEqual({ kind: 'spend_limit', label: 'Spend', percentUsed: 7 })
  expect(view.context).toMatchObject({ percent: 42, used: 84000, max: 200000 })
  expect(view.context.segments[1]).toEqual({ id: 'messages', name: 'Messages', tokens: 64000, kind: 'used' })
  // Single colour by default; before the session's first prompt none of the context is bright.
  expect([view.contextColors, view.context.span]).toEqual(['single', { from: 0, to: 0 }])
  expect(view.mcp).toEqual([{ name: 'cw', isConnected: true, text: 'cw' }])
  expect(view.caffeine).toEqual({ status: 'off', text: 'off' })
  expect(view.cache).toBe(null)
  await ui.unmount()
})
