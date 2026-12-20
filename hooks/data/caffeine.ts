import type { EngineInterface } from 'claude-code'

import type { CaffeineStatus } from '../../types'
import { agoText, untilTime } from '../time'

// The cache-caffeine plugin's session state, read to show it; it draws its own switch only in the terminal and the
// desktop app. Not a `dependencies` entry, which would make usage-bars require it, so its contract isn't typed here
// and the shape is checked instead. The VoronFX fork publishes `view`, what it is doing; the original only `brew`,
// written once it's switched, so no value (a new session, or the plugin not installed) reads as off.
// `warmUntil` counts the fork's pokes, which Claude Code's own cache figure does not see; `pokedAt` is its last poke.
export type Caffeine = {
  status: CaffeineStatus
  until: number
  pokeAt: number
  paused: string
  wakeAt: number
  warmUntil: number
  pokedAt: number
  isForked: boolean
}
export const CAFFEINE_OFF: Caffeine = {
  status: 'off',
  until: 0,
  pokeAt: 0,
  paused: '',
  wakeAt: 0,
  warmUntil: 0,
  pokedAt: 0,
  isForked: false,
}
const CAFFEINE_VIEW = { plugin: 'cache-caffeine', key: 'view' }
const CAFFEINE_BREW = { plugin: 'cache-caffeine', key: 'brew' }
const CAFFEINE_STATUSES: CaffeineStatus[] = ['off', 'waiting', 'warm', 'poke', 'paused', 'cold']
// A time another plugin wrote: one a Date can't hold (NaN, 1e300) reads as none, as an absent one does.
const timeOr0 = (value: unknown) => (typeof value === 'number' && Math.abs(value) <= 8.64e15 ? value : 0)

type Loose = Record<string, unknown> | null | undefined
// `shown`: a demo's stand-in for the plugin's view.
export async function readCaffeine($: EngineInterface, shown?: Loose): Promise<Caffeine> {
  const view = shown ?? ((await $.state.get(CAFFEINE_VIEW as never).catch(() => ({}))) as { value?: Loose }).value
  if (view && CAFFEINE_STATUSES.includes(view.status as CaffeineStatus)) {
    return {
      status: view.status as CaffeineStatus,
      until: timeOr0(view.until),
      pokeAt: timeOr0(view.pokeAt),
      paused: typeof view.paused === 'string' ? view.paused : '',
      wakeAt: timeOr0(view.wakeAt),
      warmUntil: timeOr0(view.warmUntil),
      pokedAt: timeOr0(view.pokedAt),
      isForked: view.pokedBy === 'fork',
    }
  }
  const brew = ((await $.state.get(CAFFEINE_BREW as never).catch(() => ({}))) as { value?: Loose }).value
  return brew && typeof brew.isOn === 'boolean'
    ? { ...CAFFEINE_OFF, status: brew.isOn ? 'on' : 'off', until: timeOr0(brew.until) }
    : CAFFEINE_OFF
}

// The row's words: what it's doing, then how long it stays on and a booked wake.
export const caffeineText = (state: Caffeine, now: number) => {
  const inSpan = (at: number) => untilTime(at, now)
  const head: Record<CaffeineStatus, string> = {
    off: 'off',
    on: 'on',
    waiting: 'on · waits for a reply',
    warm: 'on · warm',
    poke: state.pokeAt > now ? `on · poke in ${inSpan(state.pokeAt)}` : 'on · poking',
    paused: `paused · ${state.paused}`,
    cold: 'on · cache cold',
  }
  const left = state.status !== 'off' && state.until > now ? `${inSpan(state.until)} left` : ''
  const wake = state.wakeAt > now ? `wake in ${inSpan(state.wakeAt)}` : ''
  const poked =
    state.status !== 'off' && state.pokedAt && state.pokedAt <= now
      ? `${state.isForked ? 'forked' : 'poked'} ${agoText(now - state.pokedAt)} ago`
      : ''
  return [head[state.status], poked, left, wake].filter(Boolean).join(' · ')
}
