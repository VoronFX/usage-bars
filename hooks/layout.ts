import type { OrderToken, Section } from '../types'

export const SECTIONS: Section[] = ['5h', 'week', 'fable', 'cache', 'context', 'categories', 'mcp', 'caffeine']
// What an empty `order` draws.
export const DEFAULT_LAYOUT: OrderToken[] = ['5h', 'week', 'mcp', '|', 'context', 'categories', 'categories']
// A layout saved before spans existed may break their rules (a section written twice apart); it draws the default.
export const layoutOf = (saved: readonly OrderToken[]) => (saved.length > 0 && !layoutProblem(saved) ? saved : DEFAULT_LAYOUT)
export const isSection = (value: unknown): value is Section => SECTIONS.includes(value as Section)
export const isOrderToken = (value: unknown): value is OrderToken => value === '|' || isSection(value)

// The layout is a grid: each "|" starts a column, each word is one row of it. A section written in consecutive rows
// of a column, or on the same row of neighbouring columns, spans those cells.
export type Cell = Section | null
export type Grid = Cell[][] // [row][column]
type Rect = { r0: number; r1: number; c0: number; c1: number } // half-open
export type LayoutNode =
  | { kind: 'leaf'; section: Cell; rect: Rect }
  | { kind: 'bands'; children: LayoutNode[] }
  | { kind: 'stripes'; children: { node: LayoutNode; c0: number; c1: number }[] }

export const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)

export const toGrid = (tokens: readonly OrderToken[]): Grid => {
  const columns: Section[][] = [[]]
  for (const token of tokens) {
    if (token === '|') columns.push([])
    else columns[columns.length - 1]?.push(token)
  }
  const used = columns.filter(column => column.length > 0)
  const rows = Math.max(0, ...used.map(column => column.length))
  return range(0, rows).map(r => used.map(column => column[r] ?? null))
}

const spanProblem = (grid: Grid): string | undefined => {
  const boxes = new Map<Section, Rect & { count: number }>()
  grid.forEach((row, r) =>
    row.forEach((section, c) => {
      if (!section) return
      const box = boxes.get(section)
      boxes.set(
        section,
        box
          ? {
              r0: Math.min(box.r0, r),
              r1: Math.max(box.r1, r + 1),
              c0: Math.min(box.c0, c),
              c1: Math.max(box.c1, c + 1),
              count: box.count + 1,
            }
          : { r0: r, r1: r + 1, c0: c, c1: c + 1, count: 1 },
      )
    }),
  )
  for (const [section, box] of boxes) {
    if ((box.r1 - box.r0) * (box.c1 - box.c0) !== box.count) {
      return `"${section}" doesn't form a rectangle. A section spans by being repeated in consecutive rows of one column, or on the same row of neighbouring columns.`
    }
  }
  return undefined
}

// Splits the grid into bands (rows) wherever no span crosses between them, else into stripes (columns), and recurses,
// so rows stay level across columns. Null when spans interlock and no straight cut exists (a pinwheel).
const splitRect = (grid: Grid, rect: Rect): LayoutNode | null => {
  const id = (r: number, c: number) => grid[r]?.[c] ?? `empty ${r} ${c}`
  const { r0, r1, c0, c1 } = rect
  const first = id(r0, c0)
  if (range(r0, r1).every(r => range(c0, c1).every(c => id(r, c) === first))) {
    return { kind: 'leaf', section: grid[r0]?.[c0] ?? null, rect }
  }
  const rowCuts = range(r0 + 1, r1).filter(k => range(c0, c1).every(c => id(k - 1, c) !== id(k, c)))
  if (rowCuts.length > 0) {
    const edges = [r0, ...rowCuts, r1]
    const children = range(0, edges.length - 1).map(i => splitRect(grid, { r0: edges[i] ?? r0, r1: edges[i + 1] ?? r1, c0, c1 }))
    return children.every(child => child !== null) ? { kind: 'bands', children: children as LayoutNode[] } : null
  }
  const columnCuts = range(c0 + 1, c1).filter(k => range(r0, r1).every(r => id(r, k - 1) !== id(r, k)))
  if (columnCuts.length > 0) {
    const edges = [c0, ...columnCuts, c1]
    const children = range(0, edges.length - 1).map(i => {
      const from = edges[i] ?? c0
      const to = edges[i + 1] ?? c1
      const node = splitRect(grid, { r0, r1, c0: from, c1: to })
      return node ? { node, c0: from, c1: to } : null
    })
    return children.every(child => child !== null)
      ? { kind: 'stripes', children: children as { node: LayoutNode; c0: number; c1: number }[] }
      : null
  }
  return null
}

export const splitGrid = (grid: Grid) =>
  grid.length > 0 ? splitRect(grid, { r0: 0, r1: grid.length, c0: 0, c1: grid[0]?.length ?? 0 }) : null

export const layoutProblem = (tokens: readonly OrderToken[]): string | undefined => {
  const grid = toGrid(tokens)
  const problem = spanProblem(grid)
  if (problem) return problem
  if (grid.length > 0 && !splitGrid(grid)) {
    return 'These spans interlock, so the layout has no straight row or column to split along. Make one span shorter.'
  }
  return undefined
}
