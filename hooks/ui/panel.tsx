import type { EngineInterface, RenderChildren, RenderElement, RenderInput } from 'claude-code'

import type { Section } from '../../types'
import { withCaffeine } from '../data/cache'
import { CAFFEINE_OFF, readCaffeine } from '../data/caffeine'
import { contextPromptSpan } from '../data/context'
import type { LimitView } from '../data/limits'
import { FABLE_KIND, isShownStale, labelOf, limitsNow, sectionOf } from '../data/limits'
import { noteAppWatching } from '../data/usage-api'
import type { LayoutNode } from '../layout'
import { layoutOf, range, SECTIONS, splitGrid, toGrid } from '../layout'
import { readSettings } from '../settings'
import { readView } from '../view'
import { isDataRequest, modData } from './mod-data'
import { PALETTES } from './palette'
import { rearmCacheRedrawIfMoved } from './redraw'
import { labelCells } from './cells'
import { ROW_HEIGHT, rowsFor } from './rows'

// Space between grid columns, in cells.
const COLUMN_GAP = 1

// What each section draws, given its column's label width and the rows its cell spans; a section with nothing to
// show (no context yet, no MCP servers) has none and its cells stay empty.
type Block = { label: string; draw: (labelCells: number, rows: number) => RenderChildren }

// The panel above the prompt, or its data for an app that asked for it. Undefined when there's nothing to draw.
export async function drawPanel($: EngineInterface, e: RenderInput<'AbovePrompt'>): Promise<RenderElement | undefined> {
  const isData = isDataRequest(e.props)
  const [shown, current, now] = await Promise.all([readView($), readSettings($), $.clock.now()])
  const { mcp: servers, context: ctx } = shown
  if (!isData && (e.props.hasSurvey || (!shown.reading && servers.length === 0 && !ctx))) return undefined
  if (isData) noteAppWatching($, now)
  const tokens = layoutOf(current.order)
  const isTerminal = e.surface === 'terminal'
  // Read only when shown or asked for as data: reading it makes its changes redraw the panel.
  const isCaffeineShown = isData || tokens.includes('cache') || tokens.includes('caffeine')
  const caffeine = isCaffeineShown ? await readCaffeine($, shown.caffeine) : CAFFEINE_OFF
  const { fade: isFading, contextColors: colorMode, cacheMode } = current
  const cache = withCaffeine(shown.promptCache, caffeine)
  rearmCacheRedrawIfMoved($, cache, tokens.includes('cache'), isTerminal)
  const { limits, spanOf } = limitsNow(shown, now, isFading)
  const isStale = isShownStale(shown.reading, shown.isSample === true, now)
  const contextSpan = ctx && isFading && colorMode === 'single' ? contextPromptSpan(ctx, shown.contextStart) : undefined
  const { Box, Text } = $.ui.resolve(e)
  if (isData) {
    const data = modData({
      tokens,
      limits,
      spanOf,
      ctx,
      contextColors: colorMode,
      contextSpan,
      cache,
      cacheMode,
      servers,
      caffeine,
      isStale,
      now,
    })
    return <Text>{JSON.stringify(data)}</Text>
  }

  const rows = rowsFor({ Box, Text, isTerminal, palette: PALETTES[current.theme], colorMode, now, isStale })
  const limitBlock = (kind: string): Block => {
    const limit: LimitView = limits.find(l => l.kind === kind) ?? { kind, percentUsed: 0, isMissing: true }
    return { label: labelOf(kind), draw: labelCells => rows.limitRow(limit, labelCells, spanOf(kind)) }
  }
  const blockOf = (section: Section): Block | null => {
    switch (section) {
      case '5h':
        return limitBlock('five_hour')
      case 'week':
        return limitBlock('seven_day')
      case 'fable':
        return limitBlock(FABLE_KIND)
      case 'cache':
        return { label: 'Cache', draw: cells => rows.cacheRow(cache, cacheMode, cells) }
      case 'context':
        return ctx ? { label: 'Context', draw: cells => rows.contextRow(ctx, contextSpan, cells) } : null
      case 'categories':
        return ctx ? { label: '', draw: (_, lines) => rows.categoriesRow(ctx, lines) } : null
      case 'mcp':
        return servers.length > 0 ? { label: 'MCP', draw: cells => rows.mcpRow(servers, cells) } : null
      case 'caffeine':
        return { label: 'Caffeine', draw: cells => rows.caffeineRow(caffeine, cells) }
    }
  }
  const blocks = new Map<Section, Block>()
  for (const section of SECTIONS) {
    const block = blockOf(section)
    if (block) blocks.set(section, block)
  }

  // A section with nothing to show yet (MCP before its servers connect, context before the first response) keeps its
  // cells, empty: the panel's height depends on the layout alone. While Claude works the extension freezes the
  // height of the area above the prompt, so a row appearing mid-turn pushed the frame's bottom edge out of view.
  const grid = toGrid(tokens).map(row => row.map(cell => (cell && blocks.has(cell) ? cell : null)))
  // Windows with no section of their own (a gateway's spend limit) get full-width rows under the grid.
  const extraLimits = limits.filter(l => sectionOf(l.kind) === undefined)
  const width = grid[0]?.length ?? 0
  const hasContent = grid.some(row => row.some(cell => cell !== null)) || extraLimits.length > 0
  if (!hasContent) return undefined
  const root = splitGrid(grid)

  // Labels line up down each grid column, spanning sections included, so every bar starting in a column starts at
  // the same x: the column's label cell fits the longest label of the sections that start in it.
  const firstColumn = new Map<Section, number>()
  grid.forEach(row => row.forEach((cell, c) => cell && !firstColumn.has(cell) && firstColumn.set(cell, c)))
  const labelCellsAt = range(0, Math.max(width, 1)).map(c =>
    Math.max(
      0,
      ...[...firstColumn].filter(([, at]) => at === c).map(([section]) => labelCells(blocks.get(section)?.label ?? '', isTerminal)),
    ),
  )

  // Graphical rows are a full text line tall but each cell gets ROW_HEIGHT per row, so the next starts sooner, the
  // text overflowing downward into the gap (a negative margin was ignored there). Inside, the content box is as tall
  // as its text and clips what doesn't fit: the categories or MCP list past its rows, a bar squeezed past its width.
  // Column boxes share the width by span alone, and the space between columns is padding on each cell that doesn't
  // end at the right edge. Padding on the column boxes was taken out before the width was shared, so a row split in
  // three put its boundaries a gap's share off from a row split in two. The terminal only has whole rows.
  const rowsHeight = (count: number) => (isTerminal ? count : count * ROW_HEIGHT)
  const contentHeight = (count: number) => (isTerminal ? count : (count - 1) * ROW_HEIGHT + 1)
  const drawNode = (node: LayoutNode, key: string): RenderChildren => {
    if (node.kind === 'leaf') {
      const count = node.rect.r1 - node.rect.r0
      const block = node.section ? blocks.get(node.section) : undefined
      return (
        <Box key={key} flexDirection="column" height={rowsHeight(count)} paddingRight={node.rect.c1 < width ? COLUMN_GAP : 0}>
          {block ? (
            <Box flexDirection="column" height={contentHeight(count)} overflow="hidden">
              {block.draw(labelCellsAt[node.rect.c0] ?? 0, count)}
            </Box>
          ) : null}
        </Box>
      )
    }
    if (node.kind === 'bands') {
      return (
        <Box key={key} flexDirection="column">
          {node.children.map((child, i) => drawNode(child, `${key}.${i}`))}
        </Box>
      )
    }
    return (
      <Box key={key} flexDirection="row" flexWrap="nowrap">
        {node.children.map(({ node: child, c0, c1 }) => (
          <Box key={`column-${c0}`} flexDirection="column" width={0} flexGrow={c1 - c0} flexShrink={1} minWidth={0}>
            {drawNode(child, `${key}.${c0}`)}
          </Box>
        ))}
      </Box>
    )
  }

  // The panel is a whole number of lines tall. Packed rows make its natural height fractional (3 rows: 2.76 lines),
  // and where that fraction lands decides whether the frame's inside, rounded to a pixel, paints over the frame's
  // bottom border line: it did for some layouts and not others. Rounding up to a whole line keeps the edge in every
  // layout, at the cost of up to a line's fraction of blank space under the last row. The root clips: the last
  // row's text runs past its packed box into that space, and nothing may run past the root.
  const lines = grid.length + extraLimits.length
  const panelHeight = isTerminal ? undefined : Math.ceil(lines > 0 ? (lines - 1) * ROW_HEIGHT + 1 : 0)
  return (
    <Box key={`grid-${width}-columns`} width="100%" height={panelHeight} flexDirection="column" overflow="hidden">
      {root ? drawNode(root, 'cell') : null}
      {extraLimits.map(limit => (
        <Box key={`extra-${limit.kind}`} height={rowsHeight(1)}>
          {rows.limitRow(limit, labelCellsAt[0] ?? 0)}
        </Box>
      ))}
    </Box>
  )
}
