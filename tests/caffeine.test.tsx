import { expect, test } from 'claude-code/testing'

import { SEED, backend, mount, VIEW } from './helpers'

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
