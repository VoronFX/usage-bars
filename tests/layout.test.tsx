import { expect, test } from 'claude-code/testing'

import { SEED, backend, mount } from './helpers'

// The grid's root is keyed with its column count.
const columnCount = async (ui: Awaited<ReturnType<typeof mount>>) => {
  for (let count = 1; count <= 6; count++) {
    if (await ui.find({ key: `grid-${count}-columns` })) return count
  }
  return 0
}

for (const surface of ['vscode', 'terminal'] as const) {
  test(`the default layout draws in two columns on ${surface}`, async ($, on) => {
    backend(on, SEED)
    const ui = await mount($, surface)
    for (const expected of ['Context', '42%', '84k/200k', '5h', 'Week', 'Messages', '64k', 'MCP']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    // Fable isn't in the default layout; the categories leave out Free space, as the /context dialog does.
    for (const absent of ['Fable', 'Free space']) {
      expect((await ui.find({ type: 'Text', text: absent }))?.text).toBe(undefined)
    }
    expect(await columnCount(ui)).toBe(2)
    await ui.unmount()
  })

  test(`a Fable row without data reads "—" on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['fable'] })
    const ui = await mount($, surface)
    for (const expected of ['Fable', '—']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    await ui.unmount()
  })

  test(`a layout with "|" and two-line categories draws as written on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['week', '5h', '|', 'context', 'categories', 'categories', '|', 'mcp'] })
    const ui = await mount($, surface)
    for (const expected of ['Week', '5h', 'Context', 'Messages', 'System prompt', 'MCP']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    // Fable isn't in the layout, so it isn't drawn.
    expect((await ui.find({ type: 'Text', text: 'Fable' }))?.text).toBe(undefined)
    expect(await columnCount(ui)).toBe(3)
    await ui.unmount()
  })
}

test('a layout without "|" is one column', async ($, on) => {
  backend(on, { ...SEED, order: ['context', 'categories'] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(1)
  await ui.unmount()
})

test('one section per column puts everything on one row', async ($, on) => {
  backend(on, { ...SEED, order: ['context', '|', '5h', '|', 'week', '|', 'mcp'] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(4)
  await ui.unmount()
})

for (const surface of ['vscode', 'terminal'] as const) {
  test(`a section repeated across a row spans the columns on ${surface}`, async ($, on) => {
    backend(on, { ...SEED, order: ['5h', 'categories', '|', 'week', 'categories'] })
    const ui = await mount($, surface)
    for (const expected of ['5h', 'Week', 'Messages']) {
      expect((await ui.find({ type: 'Text', text: expected }))?.text).toBe(expected)
    }
    expect(await columnCount(ui)).toBe(2)
    await ui.unmount()
  })
}

// The extension freezes the area's height while Claude works, so a row appearing mid-turn would push the frame's
// bottom edge out of view: an empty section keeps its place.
test('a section with nothing to show yet keeps its rows and columns', async ($, on) => {
  backend(on, { ...SEED, order: ['context', '|', 'mcp', 'mcp'], mcp: [] })
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(2)
  expect((await ui.find({ type: 'Text', text: 'MCP' }))?.text).toBe(undefined)
  await ui.unmount()
})

test('column boxes carry no padding, so rows with different splits line up', async ($, on) => {
  backend(on, { ...SEED, order: ['5h', 'week', '|', '5h', 'week', '|', 'context', 'mcp', '|', 'context', 'categories'] })
  const ui = await mount($, 'vscode')
  const boxes = await ui.findAll({ type: 'Box' })
  const columns = boxes.filter(box => String(box.props.key ?? '').startsWith('column-'))
  expect(columns.length > 0).toBe(true)
  expect(columns.filter(box => box.props.paddingRight).length).toBe(0)
  await ui.unmount()
})

test('a limit with no section of its own gets a row under the panel', async ($, on) => {
  backend(on, { ...SEED, order: ['5h'], reading: { limits: [{ kind: 'spend_limit', percentUsed: 12 }], at: 0 } })
  const ui = await mount($, 'vscode')
  for (const text of ['Spend', '12%']) expect((await ui.find({ type: 'Text', text }))?.text).toBe(text)
  await ui.unmount()
})

test('a saved layout that breaks the span rules draws, and reports, the default', async ($, on) => {
  backend(on, { ...SEED, order: ['5h', 'week', '5h'] })
  const text = (await $.command.run({ command: 'usage-bars', args: 'layout' } as never)).text ?? ''
  expect(text).toContain('Layout: 5h week mcp | context categories categories (default).')
  expect(text).toContain('The saved layout "5h week 5h" breaks the span rules')
  const ui = await mount($, 'vscode')
  expect(await columnCount(ui)).toBe(2)
  await ui.unmount()
})
