import { expect, test } from 'claude-code/testing'

import { SEED, backend, ABOVE_PROMPT } from './helpers'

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
