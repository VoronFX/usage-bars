import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionRateLimit } from 'claude-code'

import type { Limit, PromptMark, Reading, Section, Span, WindowStart } from '../../types'

// What the limit bars are drawn from: the live values, or a demo's.
type LimitMarks = {
  reading: Reading | null
  windowStart: WindowStart | null
  promptStart: PromptMark | null
  promptEnd: PromptMark | null
}
import { changeWith, whenChanged } from '../change'
import { FUTURE_SLACK_MS, MINUTE_MS } from '../time'

const reading = atom({ plugin: 'usage-bars', key: 'reading' } as const, null)
const windowStart = atom({ plugin: 'usage-bars', key: 'windowStart' } as const, null)

export async function readReading($: EngineInterface) {
  return read($, reading)
}
export async function readWindowStart($: EngineInterface) {
  return read($, windowStart)
}

// The Fable limit is the window the usage dialog labels "Fable limit". Claude Code doesn't always report it to mods,
// so its row is drawn with '—' until a reading has it.
export const FABLE_KIND = 'seven_day_overage_included'
const LABELS: Record<string, string> = { five_hour: '5h', seven_day: 'Week', [FABLE_KIND]: 'Fable', spend_limit: 'Spend' }
export const ORDER = ['five_hour', 'seven_day', FABLE_KIND, 'spend_limit']
// Limits without a section (a gateway's spend limit) are always shown.
const SECTION_OF_KIND: Record<string, Section> = { five_hour: '5h', seven_day: 'week', [FABLE_KIND]: 'fable' }
// Kinds come from readings, the shared store's included: one named like an Object property (`constructor`) is a kind
// like any other.
export const labelOf = (kind: string) => (Object.hasOwn(LABELS, kind) ? (LABELS[kind] ?? kind) : kind)
export const sectionOf = (kind: string) => (Object.hasOwn(SECTION_OF_KIND, kind) ? SECTION_OF_KIND[kind] : undefined)

// The Fable row is drawn before any reading has the Fable window.
export type LimitView = Limit & { isMissing?: true }

export const toLimits = (rateLimits: SessionRateLimit[]): Limit[] =>
  rateLimits
    .map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

const isLimit = (value: unknown): value is Limit => {
  const limit = value as Limit
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof limit.kind === 'string' &&
    Number.isFinite(limit.percentUsed) &&
    (limit.resetsAt === undefined || typeof limit.resetsAt === 'string')
  )
}

// Every session writes to the store and so did every earlier version: limits are checked one by one, and a reading
// dated past now is none, as it would stop every newer reading from replacing it.
const STORE_KEY = 'lastReading'
const readingOf = (value: unknown, now: number): Reading | null => {
  const saved = value as Reading
  if (typeof value !== 'object' || value === null || !Array.isArray(saved.limits) || !Number.isFinite(saved.at)) return null
  if (saved.at > now + FUTURE_SLACK_MS) return null
  return { limits: saved.limits.filter(isLimit), at: saved.at }
}

// A session only measures its own requests, so an idle one keeps showing what it saw last while other sessions
// spend the same plan. Every session saves its readings to the shared store; adopt a newer one from there.
export async function adoptStoredReading($: EngineInterface) {
  const saved = readingOf(await $.store.get(STORE_KEY), await $.clock.now())
  if (!saved) return
  await changeWith(
    await read($, reading),
    current =>
      !current ? saved : current.at >= saved.at ? current : { limits: mergeLimits(current.limits, saved.limits, saved.at), at: saved.at },
    apply => update($, reading, apply),
  )
}

export async function saveReading($: EngineInterface, measured: Reading) {
  const previous = (await read($, reading))?.limits ?? []
  const fresh: Reading = { limits: mergeLimits(previous, measured.limits, measured.at), at: measured.at }
  await update($, reading, () => fresh)
  const saved = readingOf(await $.store.get(STORE_KEY), await $.clock.now())
  if (!saved || saved.at <= fresh.at) await $.store.set(STORE_KEY, fresh)
  await saveWindowStart($, previous, fresh.limits)
}

// A reading older than this greys the limit bars, so a stale figure isn't taken for a fresh one. A demo's never does.
const SHOWN_STALE_MS = 5 * MINUTE_MS
export const isShownStale = (shown: Reading | null, isSample: boolean, now: number) =>
  !isSample && shown !== null && now - shown.at > SHOWN_STALE_MS

// Claude Code doesn't report every window in every reading (a reading with only `seven_day` hid the 5h bar), so a
// window missing from the fresh one keeps its last value; once its reset has passed it reads 0% until reported again.
const expire = (limit: Limit, at: number): Limit =>
  limit.resetsAt !== undefined && Date.parse(limit.resetsAt) <= at ? { kind: limit.kind, percentUsed: 0 } : limit

// Use within a window only grows, but the response headers and the usage endpoint round it differently, and another
// session's reading may be older in substance than its timestamp: a fresh figure a little lower for the same reset
// would move the bar back. The higher one stands until the window resets. A limit reset by hand keeps its reset time
// and drops far below what any rounding or lag explains, so a drop past HOLD_SLACK is taken as it reads.
const HOLD_SLACK = 5
const wasResetByHand = (before: Limit, after: Limit) =>
  sameReset(before.resetsAt, after.resetsAt) && before.percentUsed - after.percentUsed > HOLD_SLACK

const holdHighest = (limit: Limit, previous: readonly Limit[]): Limit => {
  const before = previous.find(l => l.kind === limit.kind)
  return before && before.percentUsed > limit.percentUsed && sameReset(before.resetsAt, limit.resetsAt) && !wasResetByHand(before, limit)
    ? { ...limit, percentUsed: before.percentUsed }
    : limit
}

const mergeLimits = (previous: readonly Limit[], fresh: readonly Limit[], at: number): Limit[] => {
  const reported = new Set(fresh.map(l => l.kind))
  const carried = previous.filter(l => !reported.has(l.kind)).map(l => expire(l, at))
  return [...fresh.map(l => holdHighest(l, previous)), ...carried].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
}

const WINDOW_START_KEY = 'windowStart'
// One window's reset time can differ by seconds between readings; two 5h windows' resets are at least 5h apart.
const SAME_RESET_MS = 30 * 60_000
const sameReset = (a: string | undefined, b: string | undefined) =>
  a !== undefined && b !== undefined && Math.abs(Date.parse(a) - Date.parse(b)) < SAME_RESET_MS

const isWindowStart = (value: unknown): value is WindowStart =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as WindowStart).fiveHourResetsAt === 'string' &&
  typeof (value as WindowStart).weekResetsAt === 'string' &&
  typeof (value as WindowStart).weekPercent === 'number'

const isSameStart = (a: WindowStart | null, b: WindowStart | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.fiveHourResetsAt === b.fiveHourResetsAt &&
    a.weekResetsAt === b.weekResetsAt &&
    a.weekPercent === b.weekPercent)

async function adoptWindowStart($: EngineInterface, start: WindowStart | null) {
  await whenChanged(await read($, windowStart), start, apply => update($, windowStart, apply), isSameStart)
}

export async function adoptStoredWindowStart($: EngineInterface) {
  const saved = await $.store.get(WINDOW_START_KEY)
  if (isWindowStart(saved)) await adoptWindowStart($, saved)
}

// A 5h window opens with the first request after the previous one closed, so the last weekly figure read before a new
// window shows up is the week as it stood when that window began. Without one from the same week (first run, or the
// week reset since) the first figure inside the window stands in, which can only understate what the window added.
const nextWindowStart = (saved: WindowStart | null, previous: readonly Limit[], fresh: readonly Limit[]): WindowStart | null => {
  const fiveHour = fresh.find(l => l.kind === 'five_hour')
  const week = fresh.find(l => l.kind === 'seven_day')
  if (!fiveHour?.resetsAt || !week?.resetsAt) return saved
  if (saved && sameReset(saved.fiveHourResetsAt, fiveHour.resetsAt)) {
    const savedWeek = { kind: 'seven_day', percentUsed: saved.weekPercent, resetsAt: saved.weekResetsAt }
    const isSameWeek = sameReset(saved.weekResetsAt, week.resetsAt) && !wasResetByHand(savedWeek, week)
    // A week that reset inside this window was all used inside it.
    return isSameWeek ? saved : { ...saved, weekResetsAt: week.resetsAt, weekPercent: 0 }
  }
  const before = previous.find(l => l.kind === 'seven_day')
  const weekPercent =
    before && sameReset(before.resetsAt, week.resetsAt) && !wasResetByHand(before, week) ? before.percentUsed : week.percentUsed
  return { fiveHourResetsAt: fiveHour.resetsAt, weekResetsAt: week.resetsAt, weekPercent }
}

// Kept in the shared store like the readings, so every session splits the week bar at the same place.
async function saveWindowStart($: EngineInterface, previous: readonly Limit[], fresh: readonly Limit[]) {
  const stored = await $.store.get(WINDOW_START_KEY)
  const saved = isWindowStart(stored) ? stored : null
  const next = nextWindowStart(saved, previous, fresh)
  if (!isSameStart(saved, next)) await $.store.set(WINDOW_START_KEY, next)
  await adoptWindowStart($, next)
}

// The share of the week used before the current 5h window; undefined when unknown, and the bar is one colour.
const weekBeforeWindow = (limits: readonly Limit[], start: WindowStart | null, now: number): number | undefined => {
  const week = limits.find(l => l.kind === 'seven_day')
  const fiveHour = limits.find(l => l.kind === 'five_hour')
  if (!week || !fiveHour || !start || !sameReset(start.weekResetsAt, week.resetsAt)) return undefined
  // No 5h window is open, so nothing in the week belongs to one.
  if (!fiveHour.resetsAt || Date.parse(fiveHour.resetsAt) <= now) return week.percentUsed
  if (!sameReset(start.fiveHourResetsAt, fiveHour.resetsAt)) return undefined
  return Math.min(start.weekPercent, week.percentUsed)
}

// The latest 5h figure: at a prompt's start, the last reading before its first request, which holds everything used
// before it; at its end, the reading of its last response. Per session, as prompts are.
export async function fiveHourMark($: EngineInterface): Promise<PromptMark | null> {
  const fiveHour = (await read($, reading))?.limits.find(l => l.kind === 'five_hour')
  return fiveHour
    ? { ...(fiveHour.resetsAt ? { fiveHourResetsAt: fiveHour.resetsAt } : {}), percent: fiveHour.percentUsed }
    : null
}

// What the limit bars show: a window whose reset has passed since the reading is empty now, whatever it last read;
// the week bar is bright from the current 5h window's start, the 5h bar over this session's last prompt.
export const limitsNow = (shown: LimitMarks, now: number, isFading: boolean) => {
  const limits: Limit[] = (shown.reading?.limits ?? []).map(l => expire(l, now))
  if (!isFading) return { limits, spanOf: (_kind: string): Span | undefined => undefined }
  const weekBefore = weekBeforeWindow(limits, shown.windowStart, now)
  const week = limits.find(l => l.kind === 'seven_day')
  const weekSpan = weekBefore !== undefined && week ? { from: weekBefore, to: week.percentUsed } : undefined
  const fiveHourSpan = fiveHourPromptSpan(limits, shown.promptStart, shown.promptEnd)
  const spanOf = (kind: string) => (kind === 'seven_day' ? weekSpan : kind === 'five_hour' ? fiveHourSpan : undefined)
  return { limits, spanOf }
}

// Where a mark sits on the current 5h bar. One from an earlier window sits at the start: all of this one came after.
const markPosition = (mark: PromptMark, fiveHour: Limit) =>
  sameReset(mark.fiveHourResetsAt, fiveHour.resetsAt) ? Math.min(mark.percent, fiveHour.percentUsed) : 0

// What this session's last prompt used of the 5h window: from its start to its end, or to now while it runs. What
// other sessions use after it ends falls past `to`. Before the first prompt none of the fill is this session's.
const fiveHourPromptSpan = (limits: readonly Limit[], start: PromptMark | null, end: PromptMark | null): Span | undefined => {
  const fiveHour = limits.find(l => l.kind === 'five_hour')
  if (!fiveHour) return undefined
  if (!start) return { from: 0, to: 0 }
  const from = markPosition(start, fiveHour)
  return { from, to: end ? Math.max(from, markPosition(end, fiveHour)) : fiveHour.percentUsed }
}
