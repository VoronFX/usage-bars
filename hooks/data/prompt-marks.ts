import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PromptMark } from '../../types'
import { sameJson, whenChanged } from '../change'
import { FUTURE_SLACK_MS, MINUTE_MS } from '../time'
import { fiveHourMark } from './limits'

const promptStart = atom({ plugin: 'usage-bars', key: 'promptStart' } as const, null)
const promptEnd = atom({ plugin: 'usage-bars', key: 'promptEnd' } as const, null)
const promptEndPending = atom({ plugin: 'usage-bars', key: 'promptEndPending' } as const, false)
const notificationTurn = atom({ plugin: 'usage-bars', key: 'notificationTurn' } as const, false)
const contextStart = atom({ plugin: 'usage-bars', key: 'contextStart' } as const, null)

export async function readPromptMarks($: EngineInterface) {
  const [start, end, context] = await Promise.all([read($, promptStart), read($, promptEnd), read($, contextStart)])
  return { start, end, contextStart: context }
}

// The marks are kept in the store too, under the session's id: $.state came back empty after /reload-plugins, and a
// resumed session runs in a new process. A mark older than a 5h window sits at 0 on any current bar, so it's dropped.
const PROMPT_MARKS_KEY = 'promptMarks'
const MARKS_KEPT_MS = 6 * 60 * MINUTE_MS
type SavedMarks = { start: PromptMark | null; end: PromptMark | null; contextStart?: number | null; at: number }

const isMarkOrNull = (value: unknown): value is PromptMark | null =>
  value === null || (typeof value === 'object' && typeof (value as PromptMark).percent === 'number')
const isSavedMarks = (value: unknown): value is SavedMarks =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SavedMarks).at === 'number' &&
  isMarkOrNull((value as SavedMarks).start) &&
  isMarkOrNull((value as SavedMarks).end)
const savedMarksOf = (stored: unknown): [string, SavedMarks][] =>
  typeof stored === 'object' && stored !== null
    ? Object.entries(stored).filter((entry): entry is [string, SavedMarks] => isSavedMarks(entry[1]))
    : []

async function savePromptMarks($: EngineInterface) {
  const now = await $.clock.now()
  const marks: SavedMarks = {
    start: await read($, promptStart),
    end: await read($, promptEnd),
    contextStart: await read($, contextStart),
    at: now,
  }
  const kept = savedMarksOf(await $.store.get(PROMPT_MARKS_KEY)).filter(
    ([, saved]) => now - saved.at < MARKS_KEPT_MS && saved.at <= now + FUTURE_SLACK_MS,
  )
  await $.store.set(PROMPT_MARKS_KEY, { ...Object.fromEntries(kept), [await $.session.id()]: marks })
}

async function setPromptMarks($: EngineInterface, start: PromptMark | null, end: PromptMark | null) {
  await whenChanged(await read($, promptStart), start, apply => update($, promptStart, apply), sameJson)
  await whenChanged(await read($, promptEnd), end, apply => update($, promptEnd, apply), sameJson)
  await savePromptMarks($)
}

// Whether any of the session's agents is still at work, leaving out the one whose turn just ended. An idle teammate
// waits for a message and isn't.
async function isAgentWorking($: EngineInterface, except?: string) {
  return (await $.agent.list().catch(() => [])).some(
    agent => agent.id !== except && (agent.status === 'pending' || agent.status === 'running' || agent.status === 'waiting'),
  )
}

// A flag never written, or kept by an older version, can read as null: it stands for false.
async function setPromptEndPending($: EngineInterface, value: boolean) {
  if (((await read($, promptEndPending)) === true) !== value) await update($, promptEndPending, () => value)
}
async function setNotificationTurn($: EngineInterface, value: boolean) {
  if (((await read($, notificationTurn)) === true) !== value) await update($, notificationTurn, () => value)
}

export async function restorePromptMarks($: EngineInterface) {
  if (await read($, promptStart)) return
  const id = await $.session.id()
  const saved = savedMarksOf(await $.store.get(PROMPT_MARKS_KEY)).find(([sessionId]) => sessionId === id)?.[1]
  if (!saved) return
  await update($, promptStart, () => saved.start)
  await update($, promptEnd, () => saved.end)
  await update($, contextStart, () => (typeof saved.contextStart === 'number' ? saved.contextStart : null))
}

// A swapped-in conversation (/resume, /clear, /rewind, /branch) has marks of its own, or none yet.
export async function swapPromptMarks($: EngineInterface) {
  await whenChanged(await read($, promptStart), null, apply => update($, promptStart, apply))
  await whenChanged(await read($, promptEnd), null, apply => update($, promptEnd, apply))
  await whenChanged(await read($, contextStart), null, apply => update($, contextStart, apply))
  await setPromptEndPending($, false)
  await setNotificationTurn($, false)
  await restorePromptMarks($)
}

// When background subagents finish after the main turn, their notification starts a main turn of its own. It has
// text, as a typed prompt does, so only its origin tells it apart.
export async function markNotificationTurn($: EngineInterface, value: boolean) {
  await update($, notificationTurn, () => value)
}

// Within a prompt the context only grows; it shrinks when compacted (or cleared, or rewound), and what the prompt adds
// from then on is counted from there.
export async function lowerContextStart($: EngineInterface, used: number) {
  const start = await read($, contextStart)
  if (start !== null && used < start) {
    await update($, contextStart, () => used)
    await savePromptMarks($)
  }
}

// Typed prompts only move the start: a continuation is part of the prompt that started it, and runs again. So are a
// background task's notification, and a prompt sent while the last one's subagents still work: the span goes on from
// where that one began. `contextUsed`: the context's size now, where a new prompt starts adding. Resolves whether a new
// prompt started.
export async function markMainTurnStart($: EngineInterface, text: string, contextUsed: number | null) {
  const current = await read($, promptStart)
  const isNotification = (await read($, notificationTurn)) === true
  const isLastStillWorking = current !== null && ((await read($, promptEndPending)) === true || (await isAgentWorking($)))
  const isNewPrompt = text !== '' && !isNotification && !isLastStillWorking
  const start = isNewPrompt ? await fiveHourMark($) : current
  if (isNewPrompt) await whenChanged(await read($, contextStart), contextUsed, apply => update($, contextStart, apply))
  await setNotificationTurn($, false)
  await setPromptEndPending($, false)
  await setPromptMarks($, start, null)
  return isNewPrompt
}

// A subagent still at work when the main turn ends (a background one, or one sent to the background) is part of the
// prompt, so the end waits for the last of them.
export async function markTurnComplete($: EngineInterface, agentId: string | undefined) {
  const endPrompt = async () => {
    await setPromptEndPending($, false)
    await setPromptMarks($, await read($, promptStart), await fiveHourMark($))
  }
  if (agentId === undefined) {
    if (await isAgentWorking($)) await setPromptEndPending($, true)
    else await endPrompt()
  } else if ((await read($, promptEndPending)) === true && !(await isAgentWorking($, agentId))) {
    await endPrompt()
  }
}
