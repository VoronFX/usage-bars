import type { ContextSegment, Theme } from '../../types'

// The VS Code /context dialog ignores the categories' theme keys and colours each non-empty, non-deferred row by its
// position among them with the webview's chart palette (--app-chart-1..8), Free space's slot included though it
// isn't drawn. A mod's Box can't use CSS variables (they drew transparent), and the mod API doesn't say whether the
// editor theme is light or dark, so each palette holds Dark+'s or Light+'s values and /usage-bars theme picks one.
// `categories` is the category colour mode's: the same chart colours, fixed to the engine's category ids, with
// messages, the largest category in a long conversation, in the limit bars' blue; `other` is for a buffer or a
// category this table doesn't know.
export type Palette = {
  chart: string[]
  categories: Record<string, string>
  other: string
  track: string
  fill: string
  fillHigh: string
  stale: string
}
export const PALETTES: Record<Theme, Palette> = {
  dark: {
    chart: ['#d18616', '#3794ff', '#89d185', '#cca700', '#b180d7', '#f14c4c', '#11a8cd', '#cccccc'],
    categories: {
      system_prompt: '#d18616',
      system_tools: '#89d185',
      mcp_tools: '#11a8cd',
      mcp_instructions: '#11a8cd',
      custom_agents: '#f14c4c',
      memory_files: '#cca700',
      skills: '#b180d7',
      messages: '#0e70c0',
    },
    other: '#cccccc',
    track: '#7f7f7f66', // --vscode-widget-border fallback
    fill: '#0e70c0', // --vscode-progressBar-background
    fillHigh: '#d97757', // --app-claude-orange
    stale: '#8b8b8b',
  },
  light: {
    chart: ['#d18616', '#1a85ff', '#388a34', '#bf8803', '#652d90', '#e51400', '#0598bc', '#616161'],
    categories: {
      system_prompt: '#d18616',
      system_tools: '#388a34',
      mcp_tools: '#0598bc',
      mcp_instructions: '#0598bc',
      custom_agents: '#e51400',
      memory_files: '#bf8803',
      skills: '#652d90',
      messages: '#0e70c0',
    },
    other: '#616161',
    track: '#cecece', // Light+ --vscode-input-border
    fill: '#0e70c0',
    fillHigh: '#d97757',
    stale: '#a6a6a6',
  },
}
export const dialogFill = (palette: Palette, segment: ContextSegment, index: number) =>
  segment.kind === 'free' ? palette.track : (palette.chart[index % palette.chart.length] ?? palette.track)
export const categoryFill = (palette: Palette, segment: ContextSegment) =>
  segment.kind === 'free' ? palette.track : ((segment.id && palette.categories[segment.id]) ?? palette.other)
