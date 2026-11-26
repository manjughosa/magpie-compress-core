// Spleen 5x8, printable ASCII U+0020..U+007E; row-major, MSB-first, 40 bits/glyph.
// Extracted from OmniGlyph src/core/atlas.ts @ 6229a226d53e814c72dc0cd50f1cb5edd0a77174.
// Copyright (c) 2018-2026 Frederic Cambus; BSD-2-Clause, see LICENSES/Spleen-BSD-2-Clause.txt.
// ASCII subset SHA-256: 0b876fd628d1a511cb59c89f5749247904386bccea656dff3987fbb763090edd.
const DATA = "AAAAAAAhCEIAgFKUAAAAAr6lfUAjqMMbhBSoRCpQIpTKyaAhCAAAABEQhCCCQQQhCIgAJM8yQAAIT5CAAAAAEIgAAA8AAAAAAACAEIhEIhADJW1JgAEYQhHAAyQmQ8ADJEFJgAQpTxCAB6HBC4ADIclJgAekIiEAAyTJSYADJScJgAAAQACAAABAEIgAiIQQQAAB4HgAAgghEQBkhEQBAAMla0HAAyUvSkAHJclLgAOhCEHAByUpS4ADochBwAOhDkIAA6FpScAEpelKQAOIQhHAA4hCEwAEqYxSQAQhCEHABL3pSkAEtataQAMlKUmAByUuQgADJSlJhgclLkpAA6DBC4AHyEIQgASlKUnABKUpMYAEpS96QASkxkpABKUnC4AHhERDwHIQhCEOhBCCEEJwhCEITgEVEAAAAAAAAB5BAAAAAAAYJ0nAhDkpS4AAHQhBwBCdKUnAAB0vQcAyEcQhAAAdKTBchDkpSkABAMIQwAEAQhCYhCVMUkBCEIQgwAAl70pAADkpSkAAGSlJgAA5KXIQAB0pOEIAHShCAAAdBguAQjiEIMAAJSlJwAAlKTGAACUvekAAJMZKQAAlKThcADwiI8AyEYwhBiEIQhCEwQhjEJgAAJsAAA=="
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
export const ASCII_PIXELS = new Uint8Array(475)
let bits = 0, count = 0, offset = 0
for (const character of DATA) {
  const value = ALPHABET.indexOf(character)
  if (value < 0) break
  bits = (bits << 6) | value
  count += 6
  if (count >= 8) { count -= 8; ASCII_PIXELS[offset++] = (bits >>> count) & 255 }
}
