import type { ElementTable, RenderChildren } from 'claude-code'

import type { CacheMode, CacheReading, CaffeineStatus, ContextColors, ContextReading, ContextSegment, McpServer, Span } from '../../types'
import { cacheView } from '../data/cache'
import type { Caffeine } from '../data/caffeine'
import { caffeineText } from '../data/caffeine'
import { compactTokens } from '../data/context'
import type { LimitView } from '../data/limits'
import { labelOf } from '../data/limits'
import { serverText } from '../data/mcp'
import { untilReset } from '../time'
import { CELLS, CONTEXT_CELLS, DETAIL_CELLS, PERCENT_CELLS } from './cells'
import type { Palette } from './palette'
import { categoryFill, dialogFill } from './palette'

const CELL_CHAR: Record<ContextSegment['kind'], string> = { used: '█', buffer: '▒', free: '░' }

// Graphical surfaces (VS Code, desktop, mobile) draw the bar from Boxes, styled like the extension's own
// "Account & usage" dialog: a thin track in the input-border color, a progress-bar fill, Claude orange from 80%.
// Not an Svg: the VS Code webview rasterizes an Svg in a shared queue, shows its alt text when that runs past a
// second, and bans that exact source for 5 minutes when it runs past two (a busy or backgrounded window does it).
// The bar then sat as text until the percentage moved. Boxes are plain DOM and always draw.
// Bars stretch to fill the row; this is the floor a narrow panel squeezes them to.
const MIN_BAR_WIDTH = 6
// Box heights are in line heights on these surfaces: about 6px against an 18px line.
const BAR_HEIGHT = 0.34
// A segment's height, a line, centred on the track and cut to it: the extension's new look rounds every Box with a
// background by 4px, which made each segment a pill. Taller than the track by more than that at either edge, the
// rounded corners fall outside what the track shows.
const SEGMENT_HEIGHT = 1
// Text's visual center sits below its line box's center. The row centers each item's margin box, so a top margin
// moves the bar down by half of it: about 1px.
const BAR_NUDGE = 0.11
// Height of every graphical row but the last, in line heights: 0.88 of the 18px line is about 16px (0.75 was too tight).
export const ROW_HEIGHT = 0.88
const CLEAR = '#00000000'
const HIGH_AT = 80
// Alpha appended to the fill outside a bar's bright span (see limitRow): darker on a dark theme, paler on a light one,
// and still the fill's hue, unlike the grey track.
const FAINT_ALPHA = '80'

const terminalBar = (percent: number, span: Span | undefined, width: number) => {
  const barCells = (p: number) => Math.max(0, Math.min(width, Math.round((p / 100) * width)))
  const filled = barCells(percent)
  const from = span ? Math.min(filled, barCells(span.from)) : 0
  const to = span ? Math.min(filled, Math.max(from, barCells(span.to))) : filled
  return {
    before: '█'.repeat(from),
    span: '█'.repeat(to - from),
    after: '█'.repeat(filled - to),
    empty: '░'.repeat(width - filled),
  }
}

// Cumulative rounding so the cells always add up to CONTEXT_CELLS and a small row is never rounded away twice.
const contextCells = (ctx: ContextReading, colorOf: (segment: ContextSegment, index: number) => string) => {
  const cells: { color: string; kind: ContextSegment['kind'] }[] = []
  let tokensSoFar = 0
  for (const [index, segment] of ctx.segments.entries()) {
    tokensSoFar += segment.tokens
    const end = Math.min(CONTEXT_CELLS, Math.round((tokensSoFar / ctx.max) * CONTEXT_CELLS))
    while (cells.length < end) cells.push({ color: colorOf(segment, index), kind: segment.kind })
  }
  while (cells.length < CONTEXT_CELLS) cells.push({ color: 'inactive', kind: 'free' })
  return cells
}

const colorFor = (percent: number) => (percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'success')

const caffeineColor = (status: CaffeineStatus) =>
  status === 'off' ? undefined : status === 'paused' || status === 'cold' ? 'warning' : 'success'

// What every row of one drawing shares: the surface's elements and how the panel is set to look.
export type Drawing = {
  Box: ElementTable['Box']
  Text: ElementTable['Text']
  isTerminal: boolean
  palette: Palette
  colorMode: ContextColors
  now: number
  // The limits' reading is stale: their bars and figures are grey.
  isStale: boolean
}

export const rowsFor = ({ Box, Text, isTerminal, palette, colorMode, now, isStale }: Drawing) => {
  // Cells line labels, bars and figures up down each column. A minimum, not a fixed width: the panel's proportional
  // font makes text like "2h 13m" wider than its character count, and a fixed width wrapped it onto a second line.
  const cell = (minWidth: number, text: string, dim = false, key?: string) => (
    <Box key={key} minWidth={minWidth} flexShrink={0}>
      <Text dimColor={dim} wrap="truncate-end">{text}</Text>
    </Box>
  )

  // `borderStyle="round"` is the only way to round a Box's corners on graphical surfaces. The border is transparent
  // and the outer Box only clips: the webview sizes Boxes content-box, so a visible border would add 2px outside
  // BAR_HEIGHT. Segments sit side by side inside it, none drawn over another, on one line so that they centre on it.
  const track = (children: RenderChildren) => (
    <Box
      width={0}
      flexGrow={1}
      flexShrink={1}
      minWidth={MIN_BAR_WIDTH}
      height={BAR_HEIGHT}
      marginTop={BAR_NUDGE}
      flexWrap="nowrap"
      alignItems="center"
      borderStyle="round"
      borderColor={CLEAR}
      overflow="hidden"
    >
      {children}
    </Box>
  )

  // `span`: the stretch drawn bright (the current 5h window for the week, the last prompt for the 5h window and the
  // context); the fill before and after it is drawn faint. Without one the whole fill is bright.
  // `urgency` decides the colour, Claude orange from HIGH_AT: how much is used, or for the cache how much of its life
  // is gone. `isGrey`: the figure is stale.
  const spanBar = (percentUsed: number, span: Span | undefined, terminalCells: number, urgency = percentUsed, isGrey = false) => {
    if (isTerminal) {
      const color = isGrey ? 'inactive' : colorFor(urgency)
      const cells = terminalBar(percentUsed, span, terminalCells)
      return (
        <Text color={color}>
          <Text color={color} dimColor>{cells.before}</Text>
          {cells.span}
          <Text color={color} dimColor>{cells.after}</Text>
          {cells.empty}
        </Text>
      )
    }
    const filled = Math.max(0, Math.min(100, Math.round(percentUsed)))
    const from = span ? Math.max(0, Math.min(filled, Math.round(span.from))) : 0
    const to = span ? Math.max(from, Math.min(filled, Math.round(span.to))) : filled
    const fill = isGrey ? palette.stale : Math.round(urgency) >= HIGH_AT ? palette.fillHigh : palette.fill
    const faint = `${fill}${FAINT_ALPHA}`
    return track([
      from > 0 ? <Box key="before" width={`${from}%`} height={SEGMENT_HEIGHT} backgroundColor={faint} /> : null,
      to > from ? <Box key="fill" width={`${to - from}%`} height={SEGMENT_HEIGHT} backgroundColor={fill} /> : null,
      filled > to ? <Box key="after" width={`${filled - to}%`} height={SEGMENT_HEIGHT} backgroundColor={faint} /> : null,
      <Box key="rest" flexGrow={1} height={SEGMENT_HEIGHT} backgroundColor={palette.track} />,
    ])
  }

  const limitRow = (limit: LimitView, labelCells: number, span?: Span) => {
    const label = cell(labelCells, labelOf(limit.kind), true)
    if (limit.isMissing) {
      return (
        <Box key={limit.kind} flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
          {label}
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text dimColor>—</Text>
          </Box>
        </Box>
      )
    }
    // The dialog floors the percentage; match it so both show the same number.
    const percent = `${Math.floor(limit.percentUsed)}%`
    return (
      <Box key={limit.kind} flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
        {label}
        {spanBar(limit.percentUsed, span, CELLS, limit.percentUsed, isStale)}
        {cell(PERCENT_CELLS, percent, isStale)}
        {cell(DETAIL_CELLS, untilReset(limit.resetsAt, now), true)}
      </Box>
    )
  }

  // A category's colour in the bar and the legend. In single-colour mode the legend takes the category colours, which
  // stay put, unlike the dialog's, which move as categories come and go. The terminal's dialog colours are the
  // categories' theme keys, as its /context draws them.
  const categoryColor = (segment: ContextSegment, index: number) =>
    colorMode === 'dialog'
      ? isTerminal
        ? segment.color
        : dialogFill(palette, segment, index)
      : isTerminal && segment.kind === 'free'
        ? segment.color
        : categoryFill(palette, segment)

  const categoryBar = (ctx: ContextReading) =>
    isTerminal ? (
      <Text>
        {contextCells(ctx, categoryColor).map(c => (
          <Text color={c.color} dimColor={c.kind === 'free'}>{CELL_CHAR[c.kind]}</Text>
        ))}
      </Text>
    ) : (
      // Sized by flexGrow in thousandths of the window: the webview refuses a fractional percentage width and a
      // flexGrow over 10000, and whole percentages would round small rows away.
      track(
        ctx.segments.map((segment, i) => (
          <Box
            key={`seg-${i}`}
            width={0}
            flexGrow={Math.min(10000, Math.round((segment.tokens / ctx.max) * 1000))}
            height={SEGMENT_HEIGHT}
            backgroundColor={categoryColor(segment, i)}
          />
        )),
      )
    )

  const contextRow = (ctx: ContextReading, span: Span | undefined, labelCells: number) => (
    <Box key="context" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
      {cell(labelCells, 'Context', true)}
      {colorMode === 'single' ? spanBar(ctx.percent, span, CONTEXT_CELLS) : categoryBar(ctx)}
      {cell(PERCENT_CELLS, `${ctx.percent}%`)}
      {cell(DETAIL_CELLS, `${compactTokens(ctx.used)}/${compactTokens(ctx.max)}`, true)}
    </Box>
  )

  // The bar turns Claude orange once HIGH_AT percent of the cache's life is gone.
  const cacheRow = (cache: CacheReading | null, mode: CacheMode, labelCells: number) => {
    const { percentLeft, percentFilled, text } = cacheView(cache, mode, now)
    return (
      <Box key="cache" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
        {cell(labelCells, 'Cache', true)}
        {spanBar(percentFilled, undefined, CELLS, 100 - percentLeft)}
        {cell(PERCENT_CELLS, text, text === 'cold')}
        {cell(DETAIL_CELLS, cache ? `of ${cache.ttl}` : '', true)}
      </Box>
    )
  }

  const caffeineRow = (state: Caffeine, labelCells: number) => {
    const isOff = state.status === 'off'
    return (
      <Box key="caffeine" flexDirection="row" flexWrap="nowrap" gap={1} alignItems="center">
        {cell(labelCells, 'Caffeine', true)}
        <Text color={caffeineColor(state.status)} dimColor={isOff}>●</Text>
        <Box flexShrink={1} minWidth={0}>
          <Text dimColor={isOff} wrap="truncate-end">{caffeineText(state, now)}</Text>
        </Box>
      </Box>
    )
  }

  const mcpRow = (servers: readonly McpServer[], labelCells: number) => (
    <Box key="mcp" flexDirection="row" flexWrap="nowrap" gap={1}>
      {cell(labelCells, 'MCP', true)}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={1}>
        {servers.map(server => (
          <Box key={`mcp-${server.name}`} flexDirection="row" gap={1} flexShrink={0}>
            <Text color={server.isConnected ? 'success' : 'error'}>●</Text>
            <Text dimColor={server.isConnected}>{serverText(server)}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  )

  // The /context dialog's legend, largest category first, in exactly `lines` lines: what doesn't fit is cut off, so
  // the smallest go first. Free space is left out as the dialog leaves it out; each swatch is its category's colour
  // (categoryColor). It starts at the column's left edge, not under the bar, to fit more categories per line.
  // Its lines are packed as tightly as the other rows (ROW_HEIGHT each, the last a full line so its text isn't
  // clipped), so it stays level with the column beside it.
  const categoriesRow = (ctx: ContextReading, lines: number) => {
    const entries = ctx.segments
      .map((segment, index) => ({ segment, index }))
      .filter(({ segment }) => segment.kind !== 'free')
      .sort((a, b) => b.segment.tokens - a.segment.tokens)
    return (
      <Box key="categories" flexDirection="row" flexWrap="nowrap">
        <Box
          flexDirection="row"
          flexWrap="wrap"
          columnGap={2}
          flexGrow={1}
          flexShrink={1}
          minWidth={0}
          height={isTerminal ? lines : (lines - 1) * ROW_HEIGHT + 1}
          overflow="hidden"
        >
          {entries.map(({ segment, index }) => (
            <Box
              key={`category-${index}`}
              flexDirection="row"
              gap={1}
              flexShrink={0}
              alignItems="flex-start"
              height={isTerminal ? undefined : ROW_HEIGHT}
            >
              {/* A glyph, not a Box: it sits on the text line by itself, where a Box sized in line heights stretched
                  and sat off the text's centre. */}
              <Text color={categoryColor(segment, index)}>●</Text>
              <Text dimColor>{segment.name}</Text>
              <Text>{compactTokens(segment.tokens)}</Text>
              <Text dimColor>{`${((segment.tokens / ctx.max) * 100).toFixed(1)}%`}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    )
  }

  return { limitRow, contextRow, cacheRow, caffeineRow, mcpRow, categoriesRow }
}
