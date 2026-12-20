import type { CommandSpec, EngineInterface } from 'claude-code'

import type { OrderToken, Settings } from '../types'
import { DEMOS, demoData } from './demo'
import { DEFAULT_LAYOUT, isOrderToken, layoutOf, layoutProblem, SECTIONS } from './layout'
import { refreshAll } from './refresh'
import { isCacheMode, isContextColors, isTheme, loadSettings, readSettings, saveSettings } from './settings'
import { armCacheRedraw } from './ui/redraw'
import { demoOf, isDemo, setDemo } from './view'

export const COMMAND: CommandSpec = {
  name: 'usage-bars',
  description: 'Show or set the usage-bars layout and look, or refresh what it shows',
  argumentHint:
    '[layout <section>… c <section>… | layout reset | theme dark|light | context single|category|dialog | fade on|off | cache drain|fill | refresh | demo [<name>|off] | help]',
  immediate: true,
}

const HELP = `/usage-bars                     this help (also /usage-bars help)
/usage-bars layout              show the layout and the other settings
/usage-bars layout <words>…     set the layout
/usage-bars layout reset        go back to the default layout
/usage-bars theme dark|light    colours for a dark or light editor theme (default dark)
/usage-bars context single|category|dialog
                                how the context bar is coloured (default single):
                                  single    one colour, as the limit bars
                                  category  a fixed colour per category, messages blue
                                  dialog    by position, as the /context dialog does
/usage-bars fade on|off         draw the fill outside a bar's bright span faint (default on)
/usage-bars cache drain|fill    how the cache bar moves (default drain):
                                  drain     shrinks as the cache ages, "cold" once expired
                                  fill      grows as the cache ages, "expired" once full
/usage-bars refresh             re-read MCP servers, context and usage limits now
/usage-bars demo [<name>|off]   show sample data instead of this session's (list the
                                samples, show one, or go back); settings changed
                                meanwhile aren't saved

Writing a layout
  Each word is one row. "c" (or "|") starts the next column.
  Repeat a section down a column to give it more rows, or on the same row of
  neighbouring columns to make it span them. Only the sections you list are shown.

Sections
  5h           5-hour limit and the time until it resets; only what your last
               prompt used is bright
  week         weekly limit and the time until it resets; what was used before
               the current 5h window is fainter
  fable        Fable limit ("—" until Claude Code reports it)
  cache        the prompt cache's time left, of its 5m or 1h life; empty and
               "cold" before anything is cached
  context      context window, with percent and used/max tokens; in single
               colour only what your last prompt added is bright
  categories   context categories, largest first; more rows show more of them
  mcp          MCP servers: connected, failed, needs sign-in or disconnected
  caffeine     the cache-caffeine plugin: on or off and for how long; on the
               VoronFX fork also the next poke or a pause, and the last poke
               (switch it with /caffeine)
  A limit with no section of its own (a spend limit) gets a row under the panel.

Examples
  layout 5h week mcp c context categories categories      (the default)
    5h      Context
    Week    categories
    MCP     categories

  layout context 5h week c context categories mcp
    Context ──────────────
    5h      categories
    Week    MCP

  layout 5h context categories c week context categories
    5h      Week
    Context ──────────────
    categories ───────────

  layout context categories
    Context
    categories`

const refreshText = (result: Awaited<ReturnType<typeof refreshAll>>) => {
  const usage =
    result === undefined
      ? 'Usage limits: no subscription login to ask with.'
      : result.isSaved
        ? 'Usage limits refreshed.'
        : `Usage limits not refreshed (${
            result.status === 0
              ? 'request failed'
              : result.status >= 200 && result.status < 300
                ? 'the response had no 5h or weekly figures'
                : `HTTP ${result.status}`
          }); showing the last reading.`
  return `MCP servers and context refreshed. ${usage}`
}

const describeSettings = (current: Settings, demoName?: string) => {
  const effective = layoutOf(current.order)
  const isSetAside = current.order.length > 0 && effective === DEFAULT_LAYOUT
  const notInLayout = SECTIONS.filter(s => !effective.includes(s))
  return [
    `Layout: ${effective.join(' ')}${current.order.length > 0 && !isSetAside ? '' : ' (default)'}.`,
    ...(isSetAside ? [`The saved layout "${current.order.join(' ')}" breaks the span rules, so the default is drawn.`] : []),
    ...(notInLayout.length > 0 ? [`Not shown: ${notInLayout.join(', ')}.`] : []),
    `Theme: ${current.theme}.`,
    `Context bar: ${current.contextColors}.`,
    `Fading: ${current.fade ? 'on' : 'off'}.`,
    `Cache bar: ${current.cacheMode}.`,
    ...(demoName ? [`Demo: ${demoName} (settings aren't saved until "/usage-bars demo off").`] : []),
    'Run "/usage-bars help" for how to change it.',
  ].join(' ')
}

// `/usage-bars <verb> <word>` for the settings that take one word.
const choiceOf = (verb: string | undefined, word: string): Partial<Settings> | undefined => {
  if (verb === 'theme' && isTheme(word)) return { theme: word }
  if (verb === 'context' && isContextColors(word)) return { contextColors: word }
  if (verb === 'fade' && (word === 'on' || word === 'off')) return { fade: word === 'on' }
  if (verb === 'cache' && isCacheMode(word)) return { cacheMode: word }
  return undefined
}

export async function runCommand($: EngineInterface, args: string) {
  const [verb, ...rest] = args.replace(/\|/g, ' | ').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const current = await readSettings($)
  const demoName = (await demoOf($))?.name
  const apply = async (change: Partial<Settings>) => {
    const next = await saveSettings($, change)
    await armCacheRedraw($)
    return describeSettings(next, demoName)
  }
  const [word] = rest

  if (verb === undefined) return HELP
  if (verb === 'demo' && rest.length <= 1) return runDemo($, word)
  if (verb === 'refresh' && rest.length === 0) return refreshText(await refreshAll($))
  const choice = rest.length === 1 && word !== undefined ? choiceOf(verb, word) : undefined
  if (choice) return apply(choice)
  if (verb !== 'layout') return HELP
  if (rest.length === 0) return describeSettings(current, demoName)

  let next: OrderToken[]
  if (rest.length === 1 && rest[0] === 'reset') {
    next = []
  } else {
    // "c" is a column break too: quicker to type than "|".
    const words = rest.map(word => (word === 'c' ? '|' : word))
    const unknown = words.filter(word => !isOrderToken(word))
    if (unknown.length > 0) return `Unknown section: ${unknown.join(', ')}. Sections: ${SECTIONS.join(', ')}.`
    next = words.filter(isOrderToken)
    const problem = layoutProblem(next)
    if (problem) return `Layout not changed: ${problem}`
  }

  return apply({ order: next })
}

const DEMO_NAMES = Object.keys(DEMOS)
async function runDemo($: EngineInterface, name: string | undefined) {
  if (name === 'off') {
    if (!(await isDemo($))) return 'No demo is on.'
    await setDemo($, null)
    await loadSettings($)
    await armCacheRedraw($)
    return "Demo off: back to this session's data and your saved settings."
  }
  const chosen = name !== undefined && Object.hasOwn(DEMOS, name) ? DEMOS[name] : undefined
  if (!name || !chosen) {
    const list = DEMO_NAMES.map(demoName => `${demoName} (${DEMOS[demoName]?.description})`).join('; ')
    return `${name ? `No demo "${name}". ` : ''}Demos: ${list}. Run "/usage-bars demo <name>" to show one and "/usage-bars demo off" to go back.`
  }
  const data = demoData(chosen, await $.clock.now())
  await setDemo($, { name, data })
  await armCacheRedraw($)
  return `Showing the ${name} demo: ${chosen.description}. Settings changed now aren't saved; "/usage-bars demo off" goes back.`
}
