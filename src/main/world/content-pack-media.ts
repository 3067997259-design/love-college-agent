import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import {
  CONTENT_PACK_MAX_DIMENSION,
  CONTENT_PACK_MAX_RASTER_BYTES,
  CONTENT_PACK_MAX_VIDEO_BYTES,
  type ContentPackAssetMime,
  type ContentPackRasterMime,
} from '../../shared/content-packs'

export type MediaInspectResult =
  | {
      ok: true
      mime: ContentPackAssetMime
      width: number
      height: number
      hasAudio?: boolean
    }
  | {
      ok: false
      code: 'asset-too-large' | 'asset-dimension-invalid' | 'unsupported-asset-mime'
    }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const PNG_COLOR_CHANNELS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  }
  return value >>> 0
})

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff
  for (const byte of bytes) {
    value = (value >>> 8) ^ crcTable[(value ^ byte) & 255]
  }
  return (value ^ 0xffffffff) >>> 0
}

function inspectPng(bytes: Buffer): MediaInspectResult {
  if (bytes.length > CONTENT_PACK_MAX_RASTER_BYTES) {
    return { ok: false, code: 'asset-too-large' }
  }
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let interlace = 0
  let seenData = false
  let dataEnded = false
  let ended = false
  let paletteSeen = false
  const idatChunks: Buffer[] = []

  while (offset + 12 <= bytes.length && !ended) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + length + 12
    if (length > 0x7fffffff || end > bytes.length) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    const tag = bytes.subarray(offset + 4, offset + 8)
    if ([...tag].some((b) => !((b >= 65 && b <= 90) || (b >= 97 && b <= 122)))) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    const type = tag.toString('ascii')
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    const chunk = bytes.subarray(offset + 8, offset + 8 + length)
    if (offset === 8 && type !== 'IHDR') {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) return { ok: false, code: 'unsupported-asset-mime' }
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      bitDepth = chunk[8]
      colorType = chunk[9]
      const compression = chunk[10]
      const filter = chunk[11]
      interlace = chunk[12]
      const allowedDepths = PNG_COLOR_CHANNELS[colorType]
      if (!allowedDepths || !allowedDepths.includes(bitDepth) || compression !== 0 || filter !== 0 || interlace > 1) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      if (width < 1 || height < 1 || width > CONTENT_PACK_MAX_DIMENSION || height > CONTENT_PACK_MAX_DIMENSION) {
        return { ok: false, code: 'asset-dimension-invalid' }
      }
    } else if (type === 'PLTE') {
      if (seenData || paletteSeen || length === 0 || length % 3 !== 0 || length > 768) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      paletteSeen = true
    } else if (type === 'IDAT') {
      if (dataEnded || (colorType === 3 && !paletteSeen)) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      seenData = true
      idatChunks.push(chunk)
    } else if (type === 'IEND') {
      if (length !== 0 || !seenData || end !== bytes.length) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      ended = true
    } else if (seenData) {
      dataEnded = true
    }
    offset = end
  }

  if (!ended || !seenData || width < 1 || height < 1) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }

  const samplesPerPixel = colorType === 0 || colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 2 ? 3 : 4
  const passes = interlace === 0 ? [[0, 0, 1, 1]] : [
    [0, 0, 8, 8], [0, 4, 8, 8], [4, 0, 8, 4], [0, 2, 4, 4],
    [2, 0, 4, 2], [0, 1, 2, 2], [1, 0, 2, 1],
  ]
  const scanlines = passes.map(([row, col, rowStep, colStep]) => {
    const passWidth = Math.ceil((width - col) / colStep)
    const passHeight = Math.ceil((height - row) / rowStep)
    return { rows: passWidth > 0 ? passHeight : 0, stride: Math.ceil(passWidth * samplesPerPixel * bitDepth / 8) + 1 }
  })
  const expectedBytes = scanlines.reduce((sum, { rows, stride }) => sum + rows * stride, 0)
  const maxRawBytes = Math.min(68 * 1024 * 1024, expectedBytes)
  try {
    const compressed = Buffer.concat(idatChunks)
    const result = inflateSync(compressed, { maxOutputLength: maxRawBytes, info: true }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    if (result.engine.bytesWritten !== compressed.length || result.buffer.length !== expectedBytes) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    let scanline = 0
    for (const { rows, stride } of scanlines) {
      for (let row = 0; row < rows; row++, scanline += stride) {
        if (result.buffer[scanline] > 4) return { ok: false, code: 'unsupported-asset-mime' }
      }
    }
  } catch {
    return { ok: false, code: 'unsupported-asset-mime' }
  }

  return { ok: true, mime: 'image/png', width, height }
}

function parseVp8Dimensions(chunk: Buffer): { width: number; height: number } | null {
  if (chunk.length < 10 || (chunk[0] & 1) !== 0 || chunk[3] !== 0x9d || chunk[4] !== 0x01 || chunk[5] !== 0x2a) {
    return null
  }
  const firstPartitionSize = (chunk[0] | (chunk[1] << 8) | (chunk[2] << 16)) >>> 5
  if (firstPartitionSize === 0 || chunk.length < 10 + firstPartitionSize) return null
  return {
    width: chunk.readUInt16LE(6) & 0x3fff,
    height: chunk.readUInt16LE(8) & 0x3fff,
  }
}

function parseVp8lDimensions(chunk: Buffer): { width: number; height: number } | null {
  if (chunk.length < 6 || chunk[0] !== 0x2f) return null
  const bits = chunk.readUInt32LE(1)
  if ((bits >>> 29) !== 0) return null
  return {
    width: 1 + (bits & 0x3fff),
    height: 1 + ((bits >>> 14) & 0x3fff),
  }
}

const VALID_VP8X_SUBCHUNKS = new Set(['ICCP', 'ALPH', 'VP8 ', 'VP8L', 'EXIF', 'XMP '])

function inspectWebp(bytes: Buffer): MediaInspectResult {
  if (bytes.length > CONTENT_PACK_MAX_RASTER_BYTES) {
    return { ok: false, code: 'asset-too-large' }
  }
  if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    return { ok: false, code: 'unsupported-asset-mime' }
  }
  const declaredRiffSize = bytes.readUInt32LE(4)
  if (declaredRiffSize < 12 || declaredRiffSize + 8 !== bytes.length) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }

  const chunkType = bytes.toString('ascii', 12, 16)
  const chunkSize = bytes.readUInt32LE(16)
  const chunkPadded = chunkSize + (chunkSize & 1)
  const payloadOffset = 20
  if (chunkSize > bytes.length || payloadOffset + chunkPadded > bytes.length) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }
  const chunk = bytes.subarray(payloadOffset, payloadOffset + chunkSize)
  let width: number
  let height: number

  if (chunkType === 'VP8 ' || chunkType === 'VP8L') {
    if (payloadOffset + chunkPadded !== bytes.length) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    const parsed = chunkType === 'VP8 ' ? parseVp8Dimensions(chunk) : parseVp8lDimensions(chunk)
    if (!parsed) return { ok: false, code: 'unsupported-asset-mime' }
    width = parsed.width
    height = parsed.height
  } else if (chunkType === 'VP8X') {
    if (chunkSize !== 10) return { ok: false, code: 'unsupported-asset-mime' }
    const flags = chunk[0]
    if ((flags & 0xc1) !== 0 || (flags & 0x02) !== 0 || chunk[1] !== 0 || chunk[2] !== 0 || chunk[3] !== 0) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
    width = 1 + (chunk[4] | (chunk[5] << 8) | (chunk[6] << 16))
    height = 1 + (chunk[7] | (chunk[8] << 8) | (chunk[9] << 16))
    if (width < 1 || height < 1 || width > CONTENT_PACK_MAX_DIMENSION || height > CONTENT_PACK_MAX_DIMENSION) {
      return { ok: false, code: 'asset-dimension-invalid' }
    }

    let offset = payloadOffset + chunkPadded
    let imageChunks = 0
    while (offset < bytes.length) {
      if (offset + 8 > bytes.length) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      const tag = bytes.subarray(offset, offset + 4)
      if ([...tag].some((b) => b < 0x20 || b > 0x7e)) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      const subType = tag.toString('ascii')
      if (subType === 'ANIM' || subType === 'ANMF' || subType === 'VP8X' || !VALID_VP8X_SUBCHUNKS.has(subType)) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      const subSize = bytes.readUInt32LE(offset + 4)
      const subPadded = subSize + (subSize & 1)
      if (subSize > bytes.length || offset + 8 + subPadded > bytes.length) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      if (subType === 'ALPH' && subSize < 1) {
        return { ok: false, code: 'unsupported-asset-mime' }
      }
      if (subType === 'VP8 ' || subType === 'VP8L') {
        imageChunks++
        if (imageChunks > 1) return { ok: false, code: 'unsupported-asset-mime' }
        const subChunk = bytes.subarray(offset + 8, offset + 8 + subSize)
        const frame = subType === 'VP8 ' ? parseVp8Dimensions(subChunk) : parseVp8lDimensions(subChunk)
        if (!frame) return { ok: false, code: 'unsupported-asset-mime' }
        if (frame.width < 1 || frame.height < 1 || frame.width > CONTENT_PACK_MAX_DIMENSION || frame.height > CONTENT_PACK_MAX_DIMENSION) {
          return { ok: false, code: 'asset-dimension-invalid' }
        }
        if (frame.width !== width || frame.height !== height) {
          return { ok: false, code: 'unsupported-asset-mime' }
        }
      }
      offset += 8 + subPadded
    }
    if (offset !== bytes.length || imageChunks !== 1) {
      return { ok: false, code: 'unsupported-asset-mime' }
    }
  } else {
    return { ok: false, code: 'unsupported-asset-mime' }
  }

  if (width < 1 || height < 1 || width > CONTENT_PACK_MAX_DIMENSION || height > CONTENT_PACK_MAX_DIMENSION) {
    return { ok: false, code: 'asset-dimension-invalid' }
  }
  return { ok: true, mime: 'image/webp', width, height }
}

function readEbmlId(bytes: Buffer, offset: number): { id: number; next: number } | null {
  if (offset >= bytes.length) return null
  const first = bytes[offset]
  if (first === 0) return null
  let len = 1
  let mask = 0x80
  while (len <= 4 && (first & mask) === 0) {
    len++
    mask >>>= 1
  }
  if (len > 4 || offset + len > bytes.length) return null
  let id = 0
  for (let i = 0; i < len; i++) {
    id = id * 256 + bytes[offset + i]
  }
  return { id, next: offset + len }
}

function readEbmlSize(bytes: Buffer, offset: number): { size: number | null; next: number } | null {
  if (offset >= bytes.length) return null
  const first = bytes[offset]
  if (first === 0) return null
  let len = 1
  let mask = 0x80
  while (len <= 8 && (first & mask) === 0) {
    len++
    mask >>>= 1
  }
  if (len > 8 || offset + len > bytes.length) return null
  let value = BigInt(first & (mask - 1))
  let allOnes = (first & (mask - 1)) === (mask - 1)
  for (let i = 1; i < len; i++) {
    const b = bytes[offset + i]
    if (b !== 0xff) allOnes = false
    value = (value << 8n) | BigInt(b)
  }
  if (allOnes) return { size: null, next: offset + len }
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return { size: Number(value), next: offset + len }
}

function readEbmlElement(bytes: Buffer, offset: number, limit: number): {
  id: number
  payloadStart: number
  payloadEnd: number
} | null {
  if (offset >= limit) return null
  const idInfo = readEbmlId(bytes, offset)
  if (!idInfo) return null
  const sizeInfo = readEbmlSize(bytes, idInfo.next)
  if (!sizeInfo) return null
  const payloadStart = sizeInfo.next
  const payloadEnd = sizeInfo.size === null ? limit : Math.min(limit, payloadStart + sizeInfo.size)
  if (sizeInfo.size !== null && payloadStart + sizeInfo.size > limit) return null
  return { id: idInfo.id, payloadStart, payloadEnd }
}

function readEbmlUint(bytes: Buffer, start: number, end: number): number | null {
  const len = end - start
  if (len < 1 || len > 6) return null
  let value = 0
  for (let i = start; i < end; i++) {
    value = value * 256 + bytes[i]
  }
  return value
}

function inspectWebm(bytes: Buffer): MediaInspectResult {
  if (bytes.length > CONTENT_PACK_MAX_VIDEO_BYTES) {
    return { ok: false, code: 'asset-too-large' }
  }
  const header = readEbmlElement(bytes, 0, bytes.length)
  if (!header || header.id !== 0x1a45dfa3) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }
  let docType = ''
  for (let pos = header.payloadStart; pos < header.payloadEnd;) {
    const child = readEbmlElement(bytes, pos, header.payloadEnd)
    if (!child) return { ok: false, code: 'unsupported-asset-mime' }
    if (child.id === 0x4282) {
      docType = bytes.subarray(child.payloadStart, child.payloadEnd).toString('ascii').replace(/\0+$/, '')
    }
    pos = child.payloadEnd
  }
  if (docType !== 'webm') {
    return { ok: false, code: 'unsupported-asset-mime' }
  }

  let videoTrackCount = 0
  let hasAudio = false
  let width = 0
  let height = 0

  for (let topPos = header.payloadEnd; topPos < bytes.length;) {
    const top = readEbmlElement(bytes, topPos, bytes.length)
    if (!top) return { ok: false, code: 'unsupported-asset-mime' }
    if (top.id === 0x18538067) {
      for (let segPos = top.payloadStart; segPos < top.payloadEnd;) {
        const segChild = readEbmlElement(bytes, segPos, top.payloadEnd)
        if (!segChild) return { ok: false, code: 'unsupported-asset-mime' }
        if (segChild.id === 0x1654ae6b) {
          for (let trackPos = segChild.payloadStart; trackPos < segChild.payloadEnd;) {
            const track = readEbmlElement(bytes, trackPos, segChild.payloadEnd)
            if (!track) return { ok: false, code: 'unsupported-asset-mime' }
            if (track.id === 0xae) {
              let trackType = 0
              let trackW = 0
              let trackH = 0
              for (let propPos = track.payloadStart; propPos < track.payloadEnd;) {
                const prop = readEbmlElement(bytes, propPos, track.payloadEnd)
                if (!prop) return { ok: false, code: 'unsupported-asset-mime' }
                if (prop.id === 0x83) {
                  trackType = readEbmlUint(bytes, prop.payloadStart, prop.payloadEnd) ?? 0
                } else if (prop.id === 0xe0) {
                  for (let vidPos = prop.payloadStart; vidPos < prop.payloadEnd;) {
                    const vid = readEbmlElement(bytes, vidPos, prop.payloadEnd)
                    if (!vid) return { ok: false, code: 'unsupported-asset-mime' }
                    if (vid.id === 0xb0) trackW = readEbmlUint(bytes, vid.payloadStart, vid.payloadEnd) ?? 0
                    if (vid.id === 0xba) trackH = readEbmlUint(bytes, vid.payloadStart, vid.payloadEnd) ?? 0
                    vidPos = vid.payloadEnd
                  }
                }
                propPos = prop.payloadEnd
              }
              if (trackType === 2) hasAudio = true
              if (trackType === 1) {
                if (trackW < 1 || trackH < 1 || trackW > CONTENT_PACK_MAX_DIMENSION || trackH > CONTENT_PACK_MAX_DIMENSION) {
                  return { ok: false, code: 'asset-dimension-invalid' }
                }
                if (++videoTrackCount > 1) return { ok: false, code: 'unsupported-asset-mime' }
                width = trackW
                height = trackH
              }
            }
            trackPos = track.payloadEnd
          }
        }
        segPos = segChild.payloadEnd
      }
    }
    topPos = top.payloadEnd
  }

  if (videoTrackCount === 0) {
    return { ok: false, code: 'unsupported-asset-mime' }
  }
  return { ok: true, mime: 'video/webm', width, height, hasAudio }
}

/** Decode and verify header, structural integrity, and pixel bounds for PNG/WebP/WebM pack assets. */
export function inspectPackMediaBytes(bytes: Buffer, expectedMime: ContentPackAssetMime): MediaInspectResult {
  if (expectedMime === 'image/png') return inspectPng(bytes)
  if (expectedMime === 'image/webp') return inspectWebp(bytes)
  return inspectWebm(bytes)
}

/** Verify retained PNG/WebP souvenir bytes against expected sha256, byte count, and structural bounds. */
export function validateRetainedRasterBytes(
  bytes: Buffer,
  expectedSha256: string,
  expectedMime: ContentPackRasterMime,
  expectedBytes?: number,
): void {
  if (expectedBytes !== undefined && bytes.length !== expectedBytes) {
    throw new Error('CONTENT_PACK_HISTORY_BYTES')
  }
  if (bytes.length === 0 || bytes.length > CONTENT_PACK_MAX_RASTER_BYTES) {
    throw new Error('CONTENT_PACK_HISTORY_LIMIT')
  }
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
    throw new Error('CONTENT_PACK_HISTORY_HASH')
  }
  const inspected = inspectPackMediaBytes(bytes, expectedMime)
  if (!inspected.ok || inspected.mime !== expectedMime) {
    throw new Error('CONTENT_PACK_HISTORY_MEDIA')
  }
}
