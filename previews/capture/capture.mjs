// Takes the README's previews from a real VS Code: starts it with a throwaway profile, opens Claude Code with this
// repo's mod, sets up each shot with /usage-bars commands and screenshots the panel.
//
//   node capture.mjs [--only <file>] [--dump] [--code <Code.exe>] [--out <dir>] [--update]
//   node capture.mjs --install-only [--update]      installs (or updates) Claude Code for the previews and stops
//   --look new|old overrides the look Claude Code declares as its default, to check the other one.
//
// Claude Code gets a config folder of its own with a dummy API key, so nothing signs in and no request is made: the
// bars show /usage-bars demo data. --dump saves the window and the webviews' HTML instead, to see what changed when a
// Claude Code update moves things.
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { DEFAULTS, SHOTS } from './shots.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const { values: options } = parseArgs({
  options: {
    repo: { type: 'string', default: resolve(here, '../..') },
    out: { type: 'string', default: resolve(here, '..') },
    code: { type: 'string' },
    only: { type: 'string' },
    dump: { type: 'boolean', default: false },
    'install-only': { type: 'boolean', default: false },
    update: { type: 'boolean', default: false },
    look: { type: 'string' },
    width: { type: 'string', default: '760' },
    height: { type: 'string', default: '900' },
  },
})

const THEMES = { dark: 'Default Dark Modern', light: 'Default Light Modern' }
const BAND_TITLE = 'From the usage-bars plugin'
const PADDING = 8
const SETTLE_MS = 1200

const findCode = () => {
  const candidates = [
    options.code,
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe'),
  ].filter(Boolean)
  const found = candidates.find(path => existsSync(path))
  if (!found) throw new Error(`VS Code not found; pass --code. Looked at: ${candidates.join(', ')}`)
  return found
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

const waitFor = async (what, probe, timeoutMs = 60_000) => {
  const until = Date.now() + timeoutMs
  for (;;) {
    const value = await probe().catch(() => undefined)
    if (value) return value
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`)
    await sleep(500)
  }
}

const EXTENSIONS = join(homedir(), '.usage-bars-previews', 'extensions')

// Kept between runs: the extension is a large download. --update brings it up to date.
const installClaudeCode = codeExe => {
  mkdirSync(EXTENSIONS, { recursive: true })
  const isInstalled = readdirSync(EXTENSIONS).some(name => name.startsWith('anthropic.claude-code-'))
  if (isInstalled && !options.update) return
  const cli = join(dirname(codeExe), 'bin', 'code.cmd')
  execFileSync(`"${cli}"`, ['--extensions-dir', `"${EXTENSIONS}"`, '--install-extension', 'anthropic.claude-code', '--force'], {
    stdio: 'inherit',
    shell: true,
  })
}

// `--update` can leave the old version's folder beside the new one: the newest by version, not by name (2.1.99 sorts
// after 2.1.100 as text).
const newestClaudeCode = () => {
  const version = name => (name.match(/-(\d+)\.(\d+)\.(\d+)/)?.slice(1) ?? []).map(Number)
  const newer = (a, b) => {
    const [x, y] = [version(a), version(b)]
    const at = x.findIndex((part, i) => part !== y[i])
    return at === -1 ? 0 : x[at] - (y[at] ?? 0)
  }
  return readdirSync(EXTENSIONS)
    .filter(name => name.startsWith('anthropic.claude-code-'))
    .sort(newer)
    .at(-1)
}

// The look the installed extension declares as its default, so the previews switch when it does.
const newLookDefault = () => {
  const manifest = JSON.parse(readFileSync(join(EXTENSIONS, newestClaudeCode(), 'package.json'), 'utf8'))
  const sections = [manifest.contributes?.configuration ?? []].flat()
  return sections.find(section => section.properties?.['claudeCode.newLook'])?.properties['claudeCode.newLook'].default ?? false
}

// The profile is made fresh each run.
const prepareProfile = () => {
  const root = join(tmpdir(), 'usage-bars-previews')
  rmSync(root, { recursive: true, force: true })
  const dirs = {
    data: join(root, 'data'),
    config: join(root, 'claude'),
    workspace: join(root, 'project'),
    extensions: EXTENSIONS,
  }
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })

  mkdirSync(join(dirs.data, 'User'), { recursive: true })
  writeVsSettings(dirs, 'dark')
  writeFileSync(join(dirs.config, 'settings.json'), JSON.stringify({ apiKeyHelper: 'echo sk-ant-previews-only' }, null, 2))
  // VS Code spells the folder with a lowercase drive letter, Node with an uppercase one; trust every spelling.
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
  const lowerDrive = dirs.workspace.replace(/^[A-Z]:/, drive => drive.toLowerCase())
  const spellings = [dirs.workspace, lowerDrive].flatMap(path => [path, path.replaceAll('\\', '/')])
  writeFileSync(
    join(dirs.config, '.claude.json'),
    JSON.stringify(
      { hasCompletedOnboarding: true, projects: Object.fromEntries(spellings.map(path => [path, trusted])) },
      null,
      2,
    ),
  )
  return dirs
}

// VS Code applies a changed settings.json at once, so the theme switches without a restart.
const writeVsSettings = (dirs, theme) =>
  writeFileSync(
    join(dirs.data, 'User', 'settings.json'),
    JSON.stringify(
      {
        'workbench.colorTheme': THEMES[theme],
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'window.restoreWindows': 'none',
        'window.zoomLevel': 0,
        'security.workspace.trust.enabled': false,
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'telemetry.telemetryLevel': 'off',
        'chat.disableAIFeatures': true,
        'claudeCode.disableLoginPrompt': true,
        // Stated: a fresh profile got the new look while the setting's default was still off.
        'claudeCode.newLook': options.look ? options.look === 'new' : newLookDefault(),
        'claudeCode.hideOnboarding': true,
        'claudeCode.environmentVariables': Object.entries(claudeEnv(dirs)).map(([name, value]) => ({ name, value })),
      },
      null,
      2,
    ),
  )

const launch = (codeExe, dirs) =>
  spawn(
    codeExe,
    [
      `--user-data-dir=${dirs.data}`,
      `--extensions-dir=${dirs.extensions}`,
      // Any free port: VS Code names it in its profile, which this run made, so no other app can answer in its place.
      '--remote-debugging-port=0',
      '--force-device-scale-factor=1',
      // A disconnected session's window counts as hidden, which would stop it painting.
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-background-timer-throttling',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--new-window',
      dirs.workspace,
    ],
    // On VS Code too, not only in claudeCode.environmentVariables: the extension reads the folder's trust itself.
    { stdio: 'ignore', detached: false, env: { ...callerEnv(), ...claudeEnv(dirs) } },
  )

const claudeEnv = dirs => ({ CLAUDE_CONFIG_DIR: dirs.config, CLAUDE_CODE_PLUGIN_DIRS: options.repo })

// Run from a Claude session, the environment holds that session's identity and messaging credential, and maybe a real
// API key that would take the dummy one's place: none of it reaches the preview's Claude Code.
const callerEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE)/i.test(name)))

const debuggingPort = dirs =>
  waitFor('the debugging port', async () => {
    const port = readFileSync(join(dirs.data, 'DevToolsActivePort'), 'utf8').split('\n')[0]?.trim()
    return port && (await fetch(`http://127.0.0.1:${port}/json/version`)).ok ? port : undefined
  })

const workbenchPage = browser =>
  waitFor('the VS Code window', async () =>
    browser
      .contexts()
      .flatMap(context => context.pages())
      .find(page => page.url().includes('workbench')),
  )

const runVsCommand = async (page, title) => {
  await page.keyboard.press('Control+Shift+P')
  const input = page.locator('.quick-input-widget input')
  await input.waitFor()
  await input.fill(`>${title}`)
  await sleep(400)
  await page.keyboard.press('Enter')
  await sleep(500)
}

const PROMPT = '[contenteditable]:not([contenteditable="false"]), textarea, [role="textbox"]'
const claudeFrame = page =>
  waitFor('the Claude Code panel', async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('vscode-webview://')) continue
      if ((await frame.locator(PROMPT).count()) > 0) return frame
    }
    return undefined
  }, 120_000)

// Sends a /usage-bars command and waits for its reply, which contains `reply`. The first one also waits for Claude
// Code to start.
const send = async (page, frame, text, reply) => {
  const replies = frame.getByText(reply)
  const before = await replies.count()
  const input = frame.locator(PROMPT).first()
  await input.click()
  await page.keyboard.type(text)
  await sleep(300)
  // A slash command's suggestion list would take the Enter.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  await waitFor(`the reply to ${text}`, async () => (await replies.count()) > before, 180_000)
  await sleep(SETTLE_MS)
}
const DEMO_REPLY = 'Showing the'

// A demo, its reply and the screenshot take a few seconds.
const awayFromMinuteEnd = async () => {
  const seconds = new Date().getSeconds()
  if (seconds >= 55) await sleep((61 - seconds) * 1000)
}
const SETTINGS_REPLY = 'for how to change it'

// The box a selector's element sits in: its nearest ancestor drawn with a border, marked so a locator finds it.
const markBox = async (frame, locator, mark) => {
  const handle = await locator.elementHandle()
  await frame.evaluate(
    ([element, name]) => {
      for (const marked of document.querySelectorAll(`[data-previews="${name}"]`)) marked.removeAttribute('data-previews')
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none') {
          node.setAttribute('data-previews', name)
          return
        }
      }
      element.setAttribute('data-previews', name)
    },
    [handle, mark],
  )
  return frame.locator(`[data-previews="${mark}"]`).boundingBox()
}

const union = boxes => {
  const left = Math.min(...boxes.map(b => b.x))
  const top = Math.min(...boxes.map(b => b.y))
  const right = Math.max(...boxes.map(b => b.x + b.width))
  const bottom = Math.max(...boxes.map(b => b.y + b.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// The plugin's command replies in the transcript carry the same heading as the panel; the panel is the lowest one.
const lowest = async locator => {
  let best
  let bestY = -Infinity
  for (const candidate of await locator.all()) {
    const y = (await candidate.boundingBox())?.y ?? -Infinity
    if (y > bestY) [best, bestY] = [candidate, y]
  }
  return best
}

const shoot = async (page, frame, shot) => {
  const title = await lowest(frame.getByText(BAND_TITLE, { exact: true }))
  const band = title && (await markBox(frame, title, 'band'))
  const prompt = await markBox(frame, frame.locator(PROMPT).first(), 'prompt')
  if (!band || !prompt) throw new Error(`No ${band ? 'prompt box' : `"${BAND_TITLE}" panel`} to take ${shot.file} from`)
  const area = union(shot.withPrompt ? [band, prompt] : [band])
  const top = area.y - PADDING
  // In the old look the prompt box sits right under the panel: a shot of the panel alone stops short of its border.
  const bottom = shot.withPrompt ? area.y + area.height + PADDING : Math.min(area.y + area.height + PADDING, prompt.y - 1)
  const path = join(options.out, shot.file)
  await page.screenshot({ path, clip: { x: area.x - PADDING, y: top, width: area.width + 2 * PADDING, height: bottom - top } })
  console.log(`saved ${path}`)
}

const dump = async (page, frame) => {
  const dir = join(options.out, 'dump')
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, 'window.png') })
  writeFileSync(join(dir, 'frames.txt'), page.frames().map(f => f.url()).join('\n'))
  writeFileSync(join(dir, 'claude.html'), await frame.content())
  // The extension's own CSS decides much of how a mod's boxes look; its stylesheets are linked, not in the HTML.
  const rules = await frame.evaluate(() =>
    [...document.styleSheets].flatMap(sheet => {
      try {
        return [...sheet.cssRules].map(rule => rule.cssText).filter(text => /radius/.test(text))
      } catch {
        return []
      }
    }),
  )
  writeFileSync(join(dir, 'radius-rules.css'), rules.join('\n\n'))
  console.log(`dumped to ${dir}`)
}

// What the window showed when a step failed, to see why.
const saveFailure = async page => {
  const dir = join(options.out, 'dump')
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, 'failure.png') })
  writeFileSync(join(dir, 'frames.txt'), page.frames().map(f => f.url()).join('\n'))
  console.error(`saved the window to ${dir}`)
}

const main = async () => {
  const shots = SHOTS.filter(s => !options.only || s.file === options.only)
  if (shots.length === 0) throw new Error(`No shot named "${options.only}" in shots.mjs`)
  const codeExe = findCode()
  installClaudeCode(codeExe)
  if (options['install-only']) return
  const dirs = prepareProfile()
  const code = launch(codeExe, dirs)
  let page
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(dirs)}`)
    page = await workbenchPage(browser)
    // Emulated, so the layout doesn't depend on the window or the screen it's on.
    await page.setViewportSize({ width: Number(options.width), height: Number(options.height) })
    await page.locator('.monaco-workbench').waitFor({ timeout: 60_000 })
    await sleep(3000)
    await runVsCommand(page, 'View: Close Primary Side Bar')
    await runVsCommand(page, 'Claude Code: Open in New Tab')
    const frame = await claudeFrame(page)
    await sleep(3000)

    if (options.dump) {
      await send(page, frame, '/usage-bars demo sample', DEMO_REPLY)
      await dump(page, frame)
      return
    }

    const applied = {}
    let editorTheme = 'dark'
    for (const shot of shots) {
      const wanted = { ...DEFAULTS, ...shot }
      if (wanted.theme !== editorTheme) {
        writeVsSettings(dirs, wanted.theme)
        editorTheme = wanted.theme
        await sleep(2000)
      }
      for (const setting of ['layout', 'theme', 'context', 'fade', 'cache']) {
        if (applied[setting] === wanted[setting]) continue
        await send(page, frame, `/usage-bars ${setting} ${wanted[setting]}`, SETTINGS_REPLY)
        applied[setting] = wanted[setting]
      }
      await page.setViewportSize({ width: wanted.width ?? Number(options.width), height: Number(options.height) })
      // Last, so the countdowns read the demo's own figures; they hold them until the next minute starts, so a shot
      // that took past it is taken again.
      for (let attempt = 0; attempt < 2; attempt++) {
        await awayFromMinuteEnd()
        const minute = Math.floor(Date.now() / 60_000)
        await send(page, frame, `/usage-bars demo ${wanted.demo}`, DEMO_REPLY)
        await shoot(page, frame, shot)
        if (Math.floor(Date.now() / 60_000) === minute) break
      }
    }
  } catch (error) {
    if (page) await saveFailure(page).catch(() => undefined)
    throw error
  } finally {
    // Code.exe starts a tree of helpers; killing the first leaves them running. It may have exited already.
    try {
      execFileSync('taskkill', ['/pid', String(code.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {}
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
