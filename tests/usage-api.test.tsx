import { expect, test } from 'claude-code/testing'

import { SEED, sleep, backend, FIVE_HOUR_RESET, WEEK_RESET, startSession, VIEW } from './helpers'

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
