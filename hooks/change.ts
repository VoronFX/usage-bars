// Writes only when the value would change: every write redraws the atom's readers, the panel among them. The state
// library wants each atom named where it's read and updated, so callers pass the value read and the update; `next`
// goes to update itself, which applies it again to a value another write changed meanwhile. Resolves whether it wrote.
export const changeWith = async <T,>(
  current: T,
  next: (current: T) => T,
  apply: (next: (current: T) => T) => Promise<unknown>,
) => {
  if (next(current) === current) return false
  await apply(next)
  return true
}
export const whenChanged = <T,>(
  current: T,
  value: T,
  apply: (next: (current: T) => T) => Promise<unknown>,
  isSame: (a: T, b: T) => boolean = Object.is,
) => changeWith(current, c => (isSame(c, value) ? c : value), apply)
export const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
