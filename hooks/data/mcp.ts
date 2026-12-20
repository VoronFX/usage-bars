import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { McpProblem, McpServer } from '../../types'
import { changeWith } from '../change'

const mcp = atom({ plugin: 'usage-bars', key: 'mcp' } as const, [])
const mcpListed = atom({ plugin: 'usage-bars', key: 'mcpListed' } as const, [])

export async function readMcp($: EngineInterface) {
  return read($, mcp)
}

// Not real servers worth watching: the editor bridge and tools registered by mods.
const MCP_HIDDEN = new Set(['claude-vscode', 'plugin-authoring'])

// `mcp__<server>__<tool>` -> server; a plugin's server `plugin_<plugin>_<name>` shows as `<name>`.
const serverOf = (tool: string) => {
  const rest = tool.slice('mcp__'.length)
  const end = rest.lastIndexOf('__')
  return end > 0 ? rest.slice(0, end) : rest
}
export const displayName = (server: string) => server.match(/^plugin_[^_]+_(.+)$/)?.[1] ?? server

// /mcp names a server `claude.ai Gmail` or `plugin:context7:context7`; its tools spell it `claude_ai_Gmail`,
// `plugin_context7_context7`.
const toolSpelling = (server: string) => server.replace(/[^A-Za-z0-9_-]/g, '_')
const isMcpProblem = (reason: string): reason is McpProblem => reason === 'failed' || reason === 'auth'

// A mod can't list the session's servers, so the `mcp.connect` hook notes each one the engine joins, and
// `$.mcp.connect` reports how a noted one stands without dialing it again. Only servers without tools are asked: the
// rest are connected. Asking may wait on a server still dialing, so it runs off the turn hooks, one at a time: a call
// made while one runs gets that one's answer.
let probing: Promise<Map<string, McpProblem>> | undefined
function probeMcp($: EngineInterface, connected: ReadonlyMap<string, number>) {
  probing ??= (async () => {
    const problems = new Map<string, McpProblem>()
    const unanswered = ((await read($, mcpListed)) ?? []).filter(server => {
      const name = toolSpelling(server)
      return !connected.has(name) && !MCP_HIDDEN.has(name)
    })
    await Promise.all(
      unanswered.map(async server => {
        const result = await $.mcp.connect(server).catch(() => null)
        if (result && !result.isConnected && isMcpProblem(result.reason)) problems.set(toolSpelling(server), result.reason)
      }),
    )
    return problems
  })().finally(() => {
    probing = undefined
  })
  return probing
}

// Notes a server the engine joined, or tried to, so that `probeMcp` can ask after it. A server a hook beneath held
// back isn't noted, so asking after it never brings it in.
export async function noteMcpServer($: EngineInterface, server: string, answer: { isConnected: boolean; reason?: string } | undefined) {
  if (!answer || !(answer.isConnected || (answer.reason !== undefined && isMcpProblem(answer.reason)))) return
  await update($, mcpListed, listed => (listed?.includes(server) ? listed : [...(listed ?? []), server])).catch(() => undefined)
}

const isSameServer = (a: McpServer, b: McpServer | undefined) =>
  a.name === b?.name && a.isConnected === b.isConnected && a.tools === b.tools && a.problem === b.problem

// A server with tools is connected; one seen earlier in the session that lost them is down; one that failed to join
// shows once `probe` asks after it, and keeps its problem until asked again. `reset` forgets servers seen earlier, so
// one removed from the session drops out instead of reading "disconnected". Resolves whether the list changed.
export async function refreshMcp($: EngineInterface, { reset = false, probe = false } = {}) {
  const counts = new Map<string, number>()
  for (const tool of await $.tool.list()) {
    if (!tool.mcp) continue
    const server = serverOf(tool.name)
    if (!MCP_HIDDEN.has(server)) counts.set(server, (counts.get(server) ?? 0) + 1)
  }
  const problems = probe ? await probeMcp($, counts) : undefined
  return changeWith(
    await read($, mcp),
    previous => {
      const problemOf = (name: string) => (problems ? problems.get(name) : previous.find(s => s.name === name)?.problem)
      const seen = new Set([...(reset ? [] : previous.map(s => s.name)), ...counts.keys(), ...(problems?.keys() ?? [])])
      const next: McpServer[] = [...seen]
        .map(name => {
          const problem = counts.has(name) ? undefined : problemOf(name)
          return { name, tools: counts.get(name) ?? 0, isConnected: counts.has(name), ...(problem ? { problem } : {}) }
        })
        .sort((a, b) => displayName(a.name).localeCompare(displayName(b.name)))
      const isSame = next.length === previous.length && next.every((s, i) => isSameServer(s, previous[i]))
      return isSame ? previous : next
    },
    apply => update($, mcp, apply),
  )
}

const MCP_PROBLEM_TEXT: Record<McpProblem, string> = { failed: 'failed', auth: 'needs sign-in' }
export const serverText = (server: McpServer) =>
  server.isConnected
    ? displayName(server.name)
    : `${displayName(server.name)} (${server.problem ? MCP_PROBLEM_TEXT[server.problem] : 'disconnected'})`
