import { expect, test } from 'claude-code/testing'

import { SEED, sleep, backend, mount, FIVE_HOUR_RESET, IN_WINDOW, startSession } from './helpers'

// State as an atom reads it: a key never written is null.
const atomValue = (state: Map<string, unknown>, key: string) => state.get(key) ?? null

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
