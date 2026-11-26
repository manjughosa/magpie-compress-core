// Standard JS only: no Node APIs, network, timers, workers, WASM or dependencies.
// Synchronous 1-bit grayscale PNG; fixed-Huffman DEFLATE keeps the shared moejs runner synchronous.
import { ASCII_PIXELS } from "./omniglyph-font.js"

const LENGTH_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258]
const LENGTH_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0]
const DISTANCE_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577]
const DISTANCE_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13]
const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let value = i
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  CRC_TABLE[i] = value >>> 0
}
function bigEndian(value) { return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255] }
function chunk(type, data) {
  const payload = [...type].map(character => character.charCodeAt(0)).concat(Array.from(data))
  let crc = 0xffffffff
  for (const value of payload) crc = CRC_TABLE[(crc ^ value) & 255] ^ (crc >>> 8)
  return [...bigEndian(data.length), ...payload, ...bigEndian((crc ^ 0xffffffff) >>> 0)]
}
function reverse(value, width) {
  let result = 0
  for (let i = 0; i < width; i++) { result = (result << 1) | (value & 1); value >>>= 1 }
  return result
}
function deflate(raw) {
  const out = [0x78, 0x01]
  let accumulator = 0, pending = 0
  const write = (value, width) => {
    accumulator |= value << pending
    pending += width
    while (pending >= 8) { out.push(accumulator & 255); accumulator >>>= 8; pending -= 8 }
  }
  const symbol = value => {
    if (value <= 143) write(reverse(0x30 + value, 8), 8)
    else if (value <= 255) write(reverse(0x190 + value - 144, 9), 9)
    else if (value <= 279) write(reverse(value - 256, 7), 7)
    else write(reverse(0xc0 + value - 280, 8), 8)
  }
  write(3, 3) // One final fixed-Huffman block, RFC 1951.
  const heads = new Int32Array(65536).fill(-1)
  const previous = new Int32Array(raw.length).fill(-1)
  const hash = i => ((raw[i] * 251 + raw[i + 1]) * 251 + raw[i + 2]) & 65535
  const insert = i => {
    if (i + 2 >= raw.length) return
    const key = hash(i)
    previous[i] = heads[key]
    heads[key] = i
  }
  for (let i = 0; i < raw.length;) {
    let length = 0, distance = 0
    if (i + 2 < raw.length) {
      let match = heads[hash(i)], attempts = 0
      const cap = Math.min(258, raw.length - i)
      while (match >= 0 && i - match <= 32768 && attempts++ < 16) {
        let size = 0
        while (size < cap && raw[match + size] === raw[i + size]) size++
        if (size >= 3 && size > length) { length = size; distance = i - match }
        if (length === cap) break
        match = previous[match]
      }
    }
    if (length < 3) { symbol(raw[i]); insert(i++); continue }
    let code = LENGTH_BASE.length - 1
    while (LENGTH_BASE[code] > length) code--
    symbol(257 + code)
    write(length - LENGTH_BASE[code], LENGTH_EXTRA[code])
    let distCode = DISTANCE_BASE.length - 1
    while (DISTANCE_BASE[distCode] > distance) distCode--
    write(reverse(distCode, 5), 5)
    write(distance - DISTANCE_BASE[distCode], DISTANCE_EXTRA[distCode])
    const end = i + length
    while (i < end) insert(i++)
  }
  symbol(256)
  if (pending) out.push(accumulator & 255)
  let a = 1, b = 0
  for (const value of raw) { a = (a + value) % 65521; b = (b + a) % 65521 }
  return Uint8Array.from(out.concat(bigEndian(((b << 16) | a) >>> 0)))
}
export function base64(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  let text = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0)
    text += alphabet[(n >>> 18) & 63] + alphabet[(n >>> 12) & 63]
      + (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : "=")
      + (i + 2 < bytes.length ? alphabet[n & 63] : "=")
  }
  return text
}
export function renderAscii(text, dpi = 150) {
  if (typeof text !== "string" || !text.length || text.length > 28080 || /[^\x20-\x7e\t\n]/.test(text)) return null
  const scale = dpi >= 225 ? 2 : 1
  const columns = Math.floor(312 / scale), maxRows = Math.floor(90 / scale)
  const lines = [""]
  for (const character of text) {
    if (character === "\n") { lines.push(""); if (lines.length > maxRows) return null; continue }
    const next = character === "\t" ? " ".repeat(4 - lines[lines.length - 1].length % 4) : character
    for (const value of next) {
      if (lines[lines.length - 1].length === columns) lines.push("")
      if (lines.length > maxRows) return null
      lines[lines.length - 1] += value
    }
  }
  const width = Math.max(1, ...lines.map(line => line.length)) * 5 * scale + 8
  const height = lines.length * 8 * scale + 8
  const stride = Math.ceil(width / 8)
  const raw = new Uint8Array((stride + 1) * height).fill(255)
  for (let y = 0; y < height; y++) raw[y * (stride + 1)] = 0
  for (let row = 0; row < lines.length; row++) for (let col = 0; col < lines[row].length; col++) {
    const glyphOffset = (lines[row].charCodeAt(col) - 32) * 40
    for (let y = 0; y < 8; y++) for (let x = 0; x < 5; x++) {
      const bit = glyphOffset + y * 5 + x
      if (!(ASCII_PIXELS[bit >>> 3] & (1 << (7 - (bit & 7))))) continue
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
        const px = 4 + (col * 5 + x) * scale + sx, py = 4 + (row * 8 + y) * scale + sy
        raw[py * (stride + 1) + 1 + (px >>> 3)] &= ~(1 << (7 - (px & 7)))
      }
    }
  }
  const ihdr = [...bigEndian(width), ...bigEndian(height), 1, 0, 0, 0, 0]
  const ppm = Math.round(dpi / 0.0254)
  const png = Uint8Array.from([137,80,78,71,13,10,26,10]
    .concat(chunk("IHDR", ihdr), chunk("pHYs", [...bigEndian(ppm), ...bigEndian(ppm), 1]), chunk("IDAT", deflate(raw)), chunk("IEND", [])))
  return { png, width, height }
}
