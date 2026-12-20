import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CacheMode, ContextColors, Settings, Theme } from '../types'
import { isOrderToken } from './layout'
import { changeWith } from './change'
import { isDemo } from './view'

const DEFAULT_SETTINGS: Settings = { order: [], theme: 'dark', contextColors: 'single', fade: true, cacheMode: 'drain' }
const settings = atom({ plugin: 'usage-bars', key: 'settings' } as const, DEFAULT_SETTINGS)

// The settings live in the shared store so they survive restarts and reach every open session within SYNC_MS.
const SETTINGS_KEY = 'settings'
const THEMES: Theme[] = ['dark', 'light']
const CONTEXT_COLORS: ContextColors[] = ['single', 'category', 'dialog']
const CACHE_MODES: CacheMode[] = ['drain', 'fill']
export const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme)
export const isContextColors = (value: unknown): value is ContextColors => CONTEXT_COLORS.includes(value as ContextColors)
export const isCacheMode = (value: unknown): value is CacheMode => CACHE_MODES.includes(value as CacheMode)
const sameList = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((s, i) => s === b[i])

// A value from the store or from an older version, each setting checked and an unknown one read as its default.
const toSettings = (value: unknown): Settings => {
  const saved = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof Settings, unknown>>
  return {
    order: Array.isArray(saved.order) ? saved.order.filter(isOrderToken) : DEFAULT_SETTINGS.order,
    theme: isTheme(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme,
    contextColors: isContextColors(saved.contextColors) ? saved.contextColors : DEFAULT_SETTINGS.contextColors,
    fade: typeof saved.fade === 'boolean' ? saved.fade : DEFAULT_SETTINGS.fade,
    cacheMode: isCacheMode(saved.cacheMode) ? saved.cacheMode : DEFAULT_SETTINGS.cacheMode,
  }
}
const sameSettings = (a: Settings, b: Settings) =>
  sameList(a.order, b.order) &&
  a.theme === b.theme &&
  a.contextColors === b.contextColors &&
  a.fade === b.fade &&
  a.cacheMode === b.cacheMode
export async function readSettings($: EngineInterface) {
  return toSettings(await read($, settings))
}

// What a command changes is written onto the settings in the store, not onto this session's copy, which may be up to
// SYNC_MS older: another session's newer change to another setting stands. A demo is for trying things out: settings
// changed during it apply until it ends, and the store's don't replace them.
export async function saveSettings($: EngineInterface, change: Partial<Settings>) {
  const isTrial = await isDemo($)
  const base = isTrial ? await readSettings($) : toSettings((await $.store.get(SETTINGS_KEY)) ?? (await readSettings($)))
  const next = { ...base, ...change }
  if (!isTrial) await $.store.set(SETTINGS_KEY, next)
  await changeWith(
    await read($, settings),
    current => (sameSettings(toSettings(current), next) ? current : next),
    apply => update($, settings, apply),
  )
  return next
}

// Versions before 0.20 kept each setting under a key of its own; their values are taken over once. Resolves whether
// the layout changed.
export async function loadSettings($: EngineInterface) {
  if (await isDemo($)) return false
  let saved = await $.store.get(SETTINGS_KEY)
  if (saved === undefined) {
    const keys = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]
    saved = Object.fromEntries(await Promise.all(keys.map(async key => [key, await $.store.get(key)])))
    await $.store.set(SETTINGS_KEY, toSettings(saved))
  }
  const next = toSettings(saved)
  const before = await readSettings($)
  if (sameSettings(before, next)) return false
  await update($, settings, () => next)
  return !sameList(before.order, next.order)
}
