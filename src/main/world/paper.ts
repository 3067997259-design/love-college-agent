import { crc32, deflateSync } from 'node:zlib'
import type { BookmarkPaper } from '../../shared/world-scenes'
import { ArtifactFailure, validatePng } from '../artifacts/managed-store'

const W = 400, H = 232
const chunk = (type: string, data: Buffer) => {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4, 'ascii')
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), 8 + data.length)
  return bytes
}
function encode(pixels: Buffer) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(W); header.writeUInt32BE(H, 4)
  header[8] = 8; header[9] = 6
  const scan = Buffer.alloc((W * 4 + 1) * H)
  for (let y = 0; y < H; y++) pixels.copy(scan, 1 + y * (W * 4 + 1), y * W * 4, (y + 1) * W * 4)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))])
}

// Use the store's bounded decoder and reverse PNG row filters before sampling.
// Alpha is composited on white. A transparent colour key is not a texture.
function texture(png: Buffer) {
  if (png.readUInt32BE(16) * png.readUInt32BE(20) > 2048 * 2048) throw new ArtifactFailure('invalid')
  const { decoded, stride, width, height, channels, transparency } = validatePng(png)
  if (transparency) throw new ArtifactFailure('unsupported-capability')
  for (let row = 0; row < height; row++) {
    const start = row * stride, filter = decoded[start]
    if (!filter) continue
    for (let i = start + 1; i < start + stride; i++) {
      const a = i > start + channels ? decoded[i - channels] : 0
      const b = row ? decoded[i - stride] : 0
      const c = row && i > start + channels ? decoded[i - stride - channels] : 0
      const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c)
      decoded[i] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >>> 1
        : da <= db && da <= dc ? a : db <= dc ? b : c
    }
  }
  return (x: number, y: number) => {
    const i = Math.floor(y * height / H) * stride + 1 + Math.floor(x * width / W) * channels
    const value = channels < 3 ? decoded[i] : (decoded[i] * 3 + decoded[i + 1] * 6 + decoded[i + 2]) / 10
    const alpha = channels === 2 || channels === 4 ? decoded[i + channels - 1] / 255 : 1
    return (value * alpha + 255 * (1 - alpha) - 128) / 5
  }
}

/** A separate close-up, never an edit to the adopted place board. The only
 * writable pixels are the recessed desk texture. The frame, shadow, paper
 * edge, punched hole and markings are always reconstructed locally. */
export function paperCloseup(paper: BookmarkPaper, daypart: 'day' | 'evening' | 'night', png?: Buffer, repair = false) {
  const sample = png && texture(png)
  const base = Buffer.alloc(W * H * 4), pixels = Buffer.alloc(base.length)
  const mask = Buffer.alloc(W * H)
  const half = paper === 'brown-pressed' ? 22 : 32
  const tint = daypart === 'night' ? [0.77, 0.69, 0.65] : daypart === 'evening' ? [1, 0.91, 0.8] : [1, 1, 1]
  // Only a horizontal luminance profile survives. Reconstruct a fresh
  // grain locally; no source glyph, silhouette or embedded pixel is copied.
  const profile = new Int8Array(H)
  if (sample) for (let y = 0; y < H; y++) {
    let sum = 0
    for (let x = 0; x < W; x += 4) sum += sample(x, y)
    profile[y] = Math.round(sum * 4 / W)
  }
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, p = i * 4
    const u = (x - 200) * 0.96 - (y - 116) * 0.28
    const v = (x - 200) * 0.28 + (y - 116) * 0.96
    const corner = paper === 'ivory-rounded' && u < -134 && Math.abs(v) > half - 10
    const edge = corner ? 10 - Math.hypot(u + 134, Math.abs(v) - half + 10) : Math.min(144 - Math.abs(u), half - Math.abs(v))
    const hole = Math.hypot(u + 119, v)
    const frame = x < 10 || x >= W - 10 || y < 10 || y >= H - 10
    const fiber = ((x * 137 ^ y * 547 ^ (x * y)) % 11) - 5
    const grain = Math.sin(y * 0.76 + Math.sin(x * 0.025)) * 2 + Math.cos(y * 0.17) * 4 +
      Math.sin(0.008 * x + 2.3 * y + 2 * Math.sin(y * 0.09)) * 2 + fiber * 0.58
    const light = 15 * Math.cos(x / 170 + y / 230) + 8 * Math.sin((x + y * 0.48) * 0.035)
    const shadow = clamp((149 - Math.abs(u - 1)) / 8) * clamp((half + 5 - Math.abs(v - 4)) / 8)
    const desk = grain + light - 47 * shadow
    const surface = frame ? [247, 239, 220] : [187 + desk, 143 + desk, 104 + desk]
    const tone = fiber * 0.55 + light * 0.42 + 2 * Math.cos(u / 40)
    const card = paper === 'grey-punched' ? [219, 219, 215] : paper === 'brown-pressed' ? [211, 170, 122] : [241, 236, 216]
    const boundary = paper === 'grey-punched' ? Math.min(edge, hole - 6.5) : edge
    const opacity = clamp(boundary + 0.5)
    const emboss = paper === 'brown-pressed' ? Math.max(0, 1 - Math.abs(edge - 4)) * 31 : 0
    const highlight = 8 * clamp(2.3 - boundary) - 62 * clamp(1.2 - boundary)
    mask[i] = frame ? 0 : Math.round(255 * clamp((-edge - (repair ? 20 : 10)) / 16))
    const delta = Math.round(profile[y] * mask[i] / 255)
    for (let c = 0; c < 3; c++) {
      const value = surface[c] * (1 - opacity) + (card[c] + tone + highlight - emboss) * opacity
      base[p + c] = Math.min(255, Math.round(value * tint[c]))
      pixels[p + c] = Math.min(255, Math.max(0, base[p + c] + delta))
    }
    base[p + 3] = pixels[p + 3] = 255
  }
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] && base.readUInt32BE(i * 4) !== pixels.readUInt32BE(i * 4)) throw new ArtifactFailure('integrity-mismatch')
  }
  return { bytes: encode(pixels), pixels, mask }
}

// Inspect the actual final PNG, without a brief or the generator's response.
// A closed set of local templates permits exact identification. Every desk
// scanline can shift only by a single bounded neutral tone. No free-form
// image (even with a matching digest supplied by a provider) qualifies.
const references = new Map<string, Pick<ReturnType<typeof paperCloseup>, 'pixels' | 'mask'>>()
export function readPaperCloseup(bytes: Buffer) {
  const { decoded, width, height, channels, stride } = validatePng(bytes)
  if (width !== W || height !== H || channels !== 4) return
  for (let y = 0; y < H; y++) if (decoded[y * stride] !== 0) return
  const matches = (pixels: Buffer, mask: Buffer) => {
    for (let y = 0; y < H; y++) {
      // The wider seal ends at |u| = 180. At least one desk edge lies beyond it.
      const probe = mask[y * W + 10] === 255 ? 10 : W - 11
      const shift = decoded[y * stride + 1 + 4 * probe] - pixels[4 * (y * W + probe)]
      if (Math.abs(shift) > 26) return false
      for (let x = 0; x < W; x++) {
        const i = y * W + x, src = y * stride + x * 4 + 1
        if (decoded[src + 3] !== 255) return false
        for (let c = 0; c < 3; c++) {
          const delta = decoded[src + c] - pixels[i * 4 + c]
          if (delta !== Math.round(shift * mask[i] / 255)) return false
        }
      }
    }
    return true
  }
  for (const daypart of ['day', 'evening', 'night'] as const) {
    // The first pixel lies in the sealed matte, with a unique tint per time.
    if (decoded[2] !== ({ day: 239, evening: 217, night: 165 })[daypart]) continue
    for (const paper of ['ivory-rounded', 'brown-pressed', 'grey-punched'] as const) {
      for (const repair of [false, true]) {
        const key = daypart + paper + repair
        if (!references.has(key)) {
          const { pixels, mask } = paperCloseup(paper, daypart, undefined, repair)
          references.set(key, { pixels, mask })
        }
        const ref = references.get(key)!
        if (matches(ref.pixels, ref.mask)) return { paper, daypart }
      }
    }
  }
}
