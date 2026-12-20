import type { Register } from 'claude-code'

import { COMMAND, runCommand } from './command'
import { readContext, refreshContext } from './data/context'
import { adoptStoredReading, readReading, saveReading, toLimits } from './data/limits'
import { noteMcpServer, refreshMcp } from './data/mcp'
import { markMainTurnStart, markNotificationTurn, markTurnComplete, restorePromptMarks, swapPromptMarks } from './data/prompt-marks'
import { noteActivity, refreshIfStale } from './data/usage-api'
import { adoptPromptCache, refreshLive, SYNC_MS, syncFromStore } from './refresh'
import { drawPanel } from './ui/panel'
import { redrawEachMinute } from './ui/redraw'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)

    await $.command.register(COMMAND)

    await syncFromStore($)
    await restorePromptMarks($)
    // Before this session's first response the engine's figures may be old, so they stand in only when nothing else
    // is known, dated 0 so that the refresh replaces them.
    const { rateLimits, promptCache } = await $.session.usage()
    if (rateLimits.length > 0 && !(await readReading($))) {
      await saveReading($, { limits: toLimits(rateLimits), at: 0 })
    }
    await adoptPromptCache($, promptCache)
    $.clock.every(SYNC_MS, async () => {
      await syncFromStore($)
      await refreshIfStale($)
      // The context changes with no response to measure on a compaction, /clear or rewind, which have hooks of their
      // own, and when a server brings or takes away tools.
      if (await refreshMcp($, { probe: true })) await refreshContext($)
    })
    // Not awaited here: the request would hold up the session's start, and so would listing the tools and asking after
    // a server still dialing.
    $.clock.after(0, () => refreshIfStale($))
    $.clock.after(0, async () => {
      await refreshMcp($, { probe: true })
      await refreshContext($)
    })
    redrawEachMinute($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      await saveReading($, { limits: toLimits(e.rateLimits), at: await $.clock.now() })
    }
    if (e.changed.includes('promptCache')) await adoptPromptCache($, e.promptCache)

    const result = await next(e)
    if (e.changed.includes('context')) await refreshContext($)
    return result
  })

  // A compaction, /clear or rewind raises no `session.measure` until the next response. The conversation is swapped
  // once the hooks return, so the refresh waits for that.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.trigger !== 'precompute' && e.agentId === undefined && !result.skip) {
      $.clock.after(0, () => refreshLive($))
    }
    return result
  })

  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (!result.skip) {
      await swapPromptMarks($)
      $.clock.after(0, () => refreshLive($))
    }
    return result
  })

  // Off the step, so the next request doesn't wait on the reading.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined) $.clock.after(0, () => refreshLive($))
    return result
  })

  // The engine raises this for each server it joins by itself, at the session's start and on /mcp; `next` answers
  // before the dial, so this only notes the name.
  on('mcp.connect', async ($, e, next) => {
    const result = await next(e)
    await noteMcpServer($, e.server, result.value)
    return result
  })

  // Only a notification that starts a turn (submitted while the session is idle, no `turnId`) is marked; one delivered
  // into a running turn starts none.
  on('prompt.submit', async ($, e, next) => {
    const startsNotificationTurn = e.origin.kind === 'task-notification' && e.turnId === undefined
    if (startsNotificationTurn) await markNotificationTurn($, true)
    const result = await next(e)
    if (startsNotificationTurn && result.drop !== undefined) await markNotificationTurn($, false)
    return result
  })

  // A subagent's first request waits on this hook, and nothing here concerns a subagent. On the main loop only what the
  // prompt's start mark needs runs ahead of the request: the newest reading, other sessions' included.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    await adoptStoredReading($)
    const isNewPrompt = await markMainTurnStart($, e.text, (await readContext($))?.used ?? null)
    // After `contextStart` is taken, so the prompt's own text counts as what it added. Servers also connect and drop
    // between turns (/mcp, /reload-plugins).
    $.clock.after(0, async () => {
      if (isNewPrompt) await noteActivity($)
      await syncFromStore($)
      await refreshMcp($)
      await refreshLive($)
    })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await markTurnComplete($, e.agentId)
    return result
  })

  on('command.run', { command: 'usage-bars' }, async ($, e) => ({ text: await runCommand($, e.args) }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => (await drawPanel($, e)) ?? next(e))
}
