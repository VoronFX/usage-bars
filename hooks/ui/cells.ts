// A terminal limit bar's cells.
export const CELLS = 12
export const CONTEXT_CELLS = 20
// The cells every bar row shares, so bars in one column start and end at the same place. Cells count monospace
// characters, exact in the terminal. The panel's proportional font draws a label at its own width: W and M wider
// than a cell ("Week" overflowed 4 cells), f, i, l, t and r about half of one ("Caffeine" in 8 cells, the widest
// label in its column, pushed every bar in it right). So a label is counted by an estimate per letter, rounded up.
// Digits are narrower than a cell, so the figures fit their character counts: "100%", and "6d 23h" or "153k/1M".
const letterCells = (letter: string) =>
  /[WMmw]/.test(letter) ? 1.5 : /[fijlrtI1 ]/.test(letter) ? 0.5 : /[A-Z]/.test(letter) ? 1.1 : 1
export const labelCells = (label: string, isTerminal: boolean) =>
  isTerminal ? label.length : Math.ceil([...label].reduce((cells, letter) => cells + letterCells(letter), 0))
export const PERCENT_CELLS = 4
export const DETAIL_CELLS = 7
