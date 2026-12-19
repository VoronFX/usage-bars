// The README's previews: each is a demo shown with these settings, saved under `file` in previews/. Settings a shot
// leaves out take DEFAULTS. `theme` sets both the editor's theme and /usage-bars theme; `width` is the window's.
const MAIN = 'caffeine 5h week c caffeine 5h week c mcp context cache c mcp context cache'
// Wide enough for the caffeine row's whole text in half the panel.
const WIDE = 1000
const COLOURS = 'context categories categories'

export const DEFAULTS = { demo: 'sample', theme: 'dark', context: 'single', fade: 'on', cache: 'drain' }

export const SHOTS = [
  { file: 'default.png', layout: MAIN, width: WIDE, withPrompt: true },
  { file: 'demo expired.png', layout: MAIN, width: WIDE, demo: 'expired' },
  { file: 'fade off.png', layout: MAIN, width: WIDE, fade: 'off' },
  { file: '5h week mcp c context categories categories.png', layout: 'reset' },
  { file: 'context 5h week c context categories mcp.png', layout: 'context 5h week c context categories mcp' },
  { file: 'context 5h week c categories categories mcp.png', layout: 'context 5h week c categories categories mcp' },
  { file: '5h context categories c week context categories.png', layout: '5h context categories c week context categories' },
  { file: 'context single.png', layout: COLOURS, context: 'single' },
  { file: 'context category.png', layout: COLOURS, context: 'category' },
  { file: 'context dialog.png', layout: COLOURS, context: 'dialog' },
  { file: 'cache drain.png', layout: 'cache', cache: 'drain' },
  { file: 'cache fill.png', layout: 'cache', cache: 'fill' },
  { file: 'cache fill expired.png', layout: 'cache', cache: 'fill', demo: 'expired' },
  { file: 'default_light.png', layout: MAIN, width: WIDE, theme: 'light', withPrompt: true },
]
