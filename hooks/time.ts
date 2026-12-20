export const MINUTE_MS = 60_000
// Timers wait this much past the boundary they aim at, so a slightly early firing doesn't land just before it.
export const PAST_BOUNDARY_MS = 50
// How far ahead of now a time another session or plugin wrote may be and still be taken: more comes from a clock that
// ran ahead, or a config copied from another machine.
export const FUTURE_SLACK_MS = 60_000
// In its last minute a countdown steps by LAST_MINUTE_STEP_MS, as its redraws do.
export const LAST_MINUTE_STEP_MS = 5000

export const untilTime = (at: number, now: number) => {
  // Snapped to its minute and the remainder rounded up, so the shown minutes tick over at each wall-clock minute
  // start, when the minute redraw lands, whatever second the time falls on.
  const ms = Math.round(at / 60_000) * 60_000 - now
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'now'
  const minutes = Math.ceil(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

export const untilReset = (resetsAt: string | undefined, now: number) => (resetsAt ? untilTime(Date.parse(resetsAt), now) : '')

export const agoText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export const countdownText = (ms: number) =>
  ms >= MINUTE_MS ? `${Math.ceil(ms / MINUTE_MS)}m` : `${(Math.ceil(ms / LAST_MINUTE_STEP_MS) * LAST_MINUTE_STEP_MS) / 1000}s`
