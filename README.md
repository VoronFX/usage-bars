# usage-bars

An unofficial Claude Code mod that shows your plan limits, context window and MCP server status in a compact panel above the prompt, so you don't have to open `/usage` or `/context` to check them.

<p align="center"><img src="previews/default.png" alt="Usage bars above the prompt in the VS Code extension"></p>

## What it shows

The panel is made of sections. You choose which ones appear and where (see [Layout](#layout)).

| Section | What it shows |
|---|---|
| `5h` | Usage of the 5-hour session limit, with the time until it resets. Only what your last prompt in this session used, from its start to its end, is bright. What came before it, and what other sessions used after it ended, is drawn fainter, and so is all of it before your first prompt. |
| `week` | Usage of the weekly limit, with the time until it resets. The part used before the current 5-hour window is drawn fainter, so the brighter tail is what this window added. |
| `fable` | Usage of the Fable limit. Shows `—` until Claude Code reports it. |
| `cache` | How much of the prompt cache's life is left, with the time left and its lifetime (`of 5m` or `of 1h`). The bar shrinks as the cache ages and fills again with each request. It turns Claude orange once a fifth or less is left, and reads `cold` once the cache has expired or before anything is cached. With `/usage-bars cache fill` it runs the other way: it fills as the cache ages and reads `expired` when full, still empty and `cold` before anything is cached. With the VoronFX cache-caffeine on, it also counts that plugin's fork pokes, which read the cache outside the conversation where Claude Code's own figure does not see them. |
| `context` | How full the context window is, with the percentage and `used/max` tokens. By default one color, like the limit bars, with only what your last prompt added bright; see [Context bar colors](#context-bar-colors) for per-category colors. |
| `categories` | The context categories (messages, system tools, memory files, …) with their tokens and share of the window, largest first. |
| `mcp` | Each MCP server, with a green dot when it's connected and a red dot when it isn't: `(failed)` or `(needs sign-in)` when it couldn't connect, `(disconnected)` when it drops. It updates at each prompt and every 15 seconds. |
| `caffeine` | What the [cache-caffeine](https://github.com/lperezmo/cache-caffeine) plugin is doing. With the [VoronFX fork](https://github.com/VoronFX/cache-caffeine) it shows the next poke, how long ago the last one went (`forked 12m ago` for a fork, `poked` for a turn), a pause and the usage line behind it, a cold cache, how long it stays on and a booked wake. Switch it with `/caffeine`: that plugin draws its own row only in the terminal and the desktop app. The original plugin shows only on or off and how long; it reads off until first switched on, or when it isn't installed. |

Limit bars and the single-color context bar turn Claude orange from 80%. Limit bars turn grey, with their figures dimmed, while their reading is over 5 minutes old. Countdowns update every minute. The faint parts can be turned off with `/usage-bars fade off`, which draws each bar's whole fill bright. A spend limit, when your plan has one, gets its own row under the panel.

Late in a 5-hour window: the 5h bar orange, the cache expired, cache-caffeine paused until the window resets.

![Late in the 5-hour window, the cache expired and caffeine paused](previews/demo%20expired.png)

With `/usage-bars fade off`:

![Each bar's whole fill bright with fading off](previews/fade%20off.png)

## Layout

The layout is fully customizable with one command:

```
/usage-bars layout <words>…
```

- Each word is one row. `c` (or `|`) starts the next column.
- Repeat a section down a column to give it more rows, for example `categories categories` shows two lines of categories.
- Repeat a section on the same row of neighbouring columns to make it span them.
- Only the sections you list are shown.

Other commands:

| Command | What it does |
|---|---|
| `/usage-bars layout` | Shows the current layout and the other settings. |
| `/usage-bars layout reset` | Goes back to the default layout. |
| `/usage-bars theme light` | Uses colors made for a light editor theme. `/usage-bars theme dark` switches back (the default). |
| `/usage-bars context single\|category\|dialog` | How the context bar is colored (see [Context bar colors](#context-bar-colors)). |
| `/usage-bars fade on\|off` | Whether bars draw the fill outside their bright span faint (on by default). |
| `/usage-bars cache drain\|fill` | Whether the cache bar shrinks as the cache ages (`drain`, the default) or fills up (`fill`). |
| `/usage-bars refresh` | Re-reads MCP servers, context and usage limits now, without waiting for the next prompt. Servers no longer in the session drop out of the list. |
| `/usage-bars demo [<name>\|off]` | Shows sample data instead of this session's, to try layouts and colors: `sample` (a warm cache) or `expired` (late in the 5-hour window, the cache expired). Settings changed during a demo aren't saved. `/usage-bars demo off` goes back. |
| `/usage-bars` or `/usage-bars help` | Shows the syntax, every section and examples. |

The settings are saved and apply to every open session.

### Context bar colors

| Mode | What the context bar shows |
|---|---|
| `single` (default) | One color, as the limit bars, Claude orange from 80%. Only what your last prompt added is bright; what came before it is faint. After a compaction the bright part counts from the compacted size. |
| `category` | Each category in a fixed color, Messages in VS Code blue. Colors stay put as categories come and go. |
| `dialog` | Each category colored by its position, as the `/context` dialog in VS Code does. |

The `categories` legend uses the fixed category colors in `single` and `category`, and the dialog's in `dialog`.

![The single-color context bar](previews/context%20single.png)

![The context bar in category colors](previews/context%20category.png)

![The context bar in the dialog's colors](previews/context%20dialog.png)

### Cache bar

By default the cache bar drains as the cache ages. `/usage-bars cache fill` makes it fill up instead and read `expired` once full.

![The cache bar draining](previews/cache%20drain.png)

![The cache bar filling](previews/cache%20fill.png)

![The filling cache bar once the cache has expired](previews/cache%20fill%20expired.png)

### Light themes

Mods can't detect whether your editor theme is light or dark, so the bars use VS Code's Dark+ colors until you run `/usage-bars theme light`. That switches the bar track and the context category colors to VS Code's Light+ values. Text and status dots already follow your theme.

```
/usage-bars theme light
```

![The layout at the top with the light theme](previews/default_light.png)

### Examples

**Caffeine and cache.** The layout in the screenshot at the top: cache-caffeine, then the limits on the left, MCP, context and the cache on the right.

```
/usage-bars layout caffeine 5h week c caffeine 5h week c mcp context cache c mcp context cache
```

**Default.** Limits and MCP on the left, context with two lines of categories on the right.

```
/usage-bars layout 5h week mcp c context categories categories
```

![Default layout](previews/5h%20week%20mcp%20c%20context%20categories%20categories.png)

**Context first.** The context bar on its own row across the top.

```
/usage-bars layout context 5h week c context categories mcp
```

![Context bar spanning both columns on top](previews/context%205h%20week%20c%20context%20categories%20mcp.png)

**Context with limits on the left.** Context in the left column, categories and MCP on the right.

```
/usage-bars layout context 5h week c categories categories mcp
```

![Context and limits on the left, categories and MCP on the right](previews/context%205h%20week%20c%20categories%20categories%20mcp.png)

**Limits on top.** Both limits side by side, then the context bar and its categories at full width.

```
/usage-bars layout 5h context categories c week context categories
```

![Limits side by side, context and categories spanning the full width](previews/5h%20context%20categories%20c%20week%20context%20categories.png)

## How it works

- Limits come from the rate-limit data Claude Code already receives with each response.
- A session only sees the readings from its own requests. All open sessions share their latest reading through the plugin store, so an idle window catches up within 15 seconds when another session spends the plan. A limit missing from a reading keeps its last value until it resets, and a limit whose reset time has passed shows 0%.
- When the newest reading is over 2 minutes old (every window idle, or the plan used on claude.ai or another machine), one open session asks the usage endpoint that `/usage` reads, with Claude Code's own login. That's at most one request per 2 minutes across all windows, retried after 30 seconds on failure (a window just opened may not have refreshed its login yet) and after 10 minutes if rate-limited. It's skipped without a subscription login.
- Overnight, once no session has had a prompt for 2 hours, that request is made every 15 minutes instead, unless cache-caffeine is on (it pauses by these figures while you're away) the session is open in Claude's mobile app, or an app reads the panel's data (see [In other apps](#in-other-apps)). The next prompt brings back the 2-minute pace. Mods don't hear typing in VS Code, so until then the bars may be up to 15 minutes old, and grey.
- The cache bar reads the prompt cache's expiry time that Claude Code reports after each request, or the VoronFX cache-caffeine's `warmUntil` where that is later: a fork poke reads the cache, but Claude Code times the cache from its own last request in the conversation. While it's warm and the bar is in the layout, the panel redraws as often as the bar or its countdown visibly changes: at each 2% of the cache's life (one cell in the terminal), at least at each minute the countdown shows, and every 5 seconds in its last minute.
- The context categories are estimated locally from the last response. It doesn't send a token-count request on every turn. They're read again, with the cache's expiry, at each prompt, after each model request of a turn, and after a compaction, `/clear` or rewind, so neither waits for the turn to end. They're also read when an MCP server brings or takes away tools, which is checked every 15 seconds.
- MCP status comes from which servers currently have tools. Servers that failed to connect or wait on sign-in are noted as Claude Code connects them at the session's start, then checked every 15 seconds; a server already failing when the mod was installed or reloaded shows from the next session. Servers turned off or with no tools are hidden.

The panel draws with native boxes in graphical surfaces (VS Code, Desktop) and falls back to block-character bars in the terminal.

### In other apps

An app that shows Claude Code sessions in its own interface, such as a phone remote for VS Code, can draw the panel natively from its data. It renders the area above the prompt (component `AbovePrompt`) with the prop `modData: 1`, the version of the envelope it reads, and the mod answers with a single `Text` that holds JSON instead of boxes:

```json
{ "modData": 1, "plugin": "usage-bars", "version": 2,
  "data": { "layout": [], "sections": [], "limits": [], "context": {}, "cache": {}, "mcp": [], "caffeine": {} } }
```

- `modData` is the version of the envelope. It names no app or mod: each mod answers in its own row of that area, so other mods can answer the same request with their own `plugin` and `data`, and the app reads every `Text` whose JSON has `modData`.
- `version` is the version of the shape of `data`. `UsageBarsModData` in [types/index.d.ts](types/index.d.ts) describes it: your layout, columns and spans included, and the sections it lists, with the figures, countdowns and bright spans the panel draws. `limits` holds every limit known whatever the layout, each naming its section, so an app can show the panel as you set it up or just read the figures.
- An app asking for the data counts as someone watching the panel, so the limits keep their 2-minute refresh overnight.

### For other mods

Other mods can read two of usage-bars' values from Claude Code's session state with `$.state.get`:

- `usage-bars.reading`: the latest 5-hour, weekly and other limit figures, shared by all open sessions and polled while they're idle. cache-caffeine pauses by it.
- `usage-bars.windowStart`: the weekly figure when the current 5-hour window began.

Their types are in `PluginState` in [types/index.d.ts](types/index.d.ts). Read them without a `dependencies` entry, so your mod still loads without usage-bars, and check their shape. They follow these rules:

- Fields are only added. Ignore the ones you don't know.
- A breaking change moves the value to a new key, so a reader that finds nothing falls back as it would without usage-bars.

The other keys are internal and may change in any release.

## Install

Requires a Claude Code build with mod support (VS Code extension 2.1.299+, CLI 2.1.287+). usage-bars is installed from [VoronFX/claude-plugins](https://github.com/VoronFX/claude-plugins), the marketplace that lists all of my plugins.

In a session:

```
/plugin install usage-bars --marketplace VoronFX/claude-plugins
```

Or from a terminal:

```sh
claude plugin marketplace add VoronFX/claude-plugins
claude plugin install usage-bars@voronfx
```

Then run `/reload-plugins` or start a new session.

### Update

```sh
claude plugin marketplace update voronfx
claude plugin update usage-bars@voronfx
```

Auto-update is off by default for third-party marketplaces. To turn it on, go to `/plugin` → Marketplaces.

> Mods run unsandboxed with your user permissions. Read the [hooks](hooks) folder before installing. [register.tsx](hooks/register.tsx) lists every hook the mod adds, and each module it imports handles one part of the panel.

## Development

```
.claude-plugin/plugin.json       plugin manifest
hooks/hooks.json                 registers the mod module
hooks/register.tsx               the mod's entry: which hooks run what
hooks/data/                      what the panel shows: limits, usage polling, prompt marks, context, cache, MCP, caffeine
hooks/ui/                        the panel: rows, palette, redraws, and its data for other apps
hooks/command.ts, settings.ts    /usage-bars and the settings it keeps
hooks/layout.ts                  the layout grid and its span rules
hooks/demo.ts                    sample data for /usage-bars demo
types/index.d.ts                 plugin state and app data types
tests/                           tests per area; helpers.tsx holds the shared fakes
previews/                        screenshots, each named after the command it shows
previews/capture/                takes the screenshots in a real VS Code
```

The engine traces `$` and the plugin's state through the module files and refuses to load other forms. Outside `register.tsx`, a function that takes `$` must be a `function` declaration, not an arrow function. Each atom is declared in the one module that reads and writes it, and other modules call that module's functions.

To try local changes, load the folder directly:

```sh
claude --plugin-dir .
claude plugin validate .
claude plugin test .
```

To have every session load your copy and reload it as you save, VS Code's included, uninstall the plugin and set `CLAUDE_CODE_PLUGIN_DIRS` to the folder in the `env` block of `~/.claude/settings.json`.

### Retaking the previews

[previews/capture/capture.mjs](previews/capture/capture.mjs) starts VS Code with a throwaway profile, opens Claude Code with this folder's mod and a dummy API key (no sign-in, no requests), sets up each shot in [shots.mjs](previews/capture/shots.mjs) with `/usage-bars` commands on demo data and screenshots the panel into `previews/`. It uses the look Claude Code declares as its default (`--look new` or `--look old` to see the other). It needs Node and VS Code:

```sh
cd previews/capture && npm ci && node capture.mjs
```

To keep it off your desktop, [vm.ps1](previews/capture/vm.ps1) runs it on a Hyper-V VM: it restores a checkpoint, unpacks Node and VS Code if the checkpoint lacks them, runs the capture as a scheduled task on the desktop of a signed-in account (a disconnected session works and stays off the VM's screen), copies the images back and turns the VM off. Downloads are checked against their published SHA-256, only the shots are copied back, and a VM that's already on is left alone unless you add `-Force`, since another session may be using it:

```powershell
$cred = Get-Credential   # an account signed in at the checkpoint
.\previews\capture\vm.ps1 -Credential $cred -Checkpoint 'Signed in' -SaveAs 'usage-bars previews'   # first run, saves the installs
.\previews\capture\vm.ps1 -Credential $cred -Checkpoint 'usage-bars previews'                       # later runs
.\previews\capture\vm.ps1 -Credential $cred -Checkpoint 'usage-bars previews' -Only 'cache fill.png'
```

The first interactive `--plugin-dir` session writes type definitions for your Claude Code version into `.claude-plugin/types/` (gitignored). [tsconfig.json](tsconfig.json) extends it, so editor type-checking works after that first run.

## Disclaimer

This plugin, including its code and this README, was generated by Claude (Anthropic's AI assistant). It is provided as is, without warranty of any kind. I take no responsibility for how it behaves or for any consequences of using it. Review the code and use it at your own risk.

This is an unofficial community project. It is not affiliated with or endorsed by Anthropic.

## License

[MIT](LICENSE)
