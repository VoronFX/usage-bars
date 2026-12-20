import { expect, test } from 'claude-code/testing'
import type { UsageUnit } from 'claude-code'

import { SEED, backend, mount, FIVE_HOUR_RESET, WEEK_RESET, IN_WINDOW, VIEW } from './helpers'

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
