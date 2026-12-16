import { crc32, deflateSync } from 'node:zlib'

// Registration marks for offline layout and transport tests. No image inputs or adopted assets.
function chunk(name: string, content: Buffer) {
  const bytes = Buffer.alloc(content.length + 12)
  bytes.writeUInt32BE(content.length)
  bytes.write(name, 4, 'ascii')
  content.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), content.length + 8)
  return bytes
}

export function markedPng(width: number, height: number, variant = 0, metadata = false, grain = false) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width, height) < 16 ||
    Math.max(width, height) > 4096) throw new Error('BAD_TEST_SIZE')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4)
  header[8] = 8; header[9] = 2
  const data = Buffer.alloc((width * 3 + 1) * height)
  let seed = 1729 + variant
  const r = Math.min(width, height) * 0.15
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = x - width / 2, dy = y - height / 2
    const ridge = Math.sin(x * 5 / width + variant) * height * .1
    let color = y >= height * .78 - ridge ? 0x386876 : y >= height * .64 + ridge ? 0x81aca5 : 0xf6e7ca
    if (grain) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
      color ^= seed & 0x1f1f1f
    }
    if (dx * dx + dy * dy < r * r) color = 0xd87354
    if (x < r && y < r) color = 0xc55746
    if (width - x <= r && y < r) color = 0x387674
    if (x < r && height - y <= r) color = 0xe5b150
    if (width - x <= r && height - y <= r) color = 0x543e67
    data.writeUIntBE(color, (width * 3 + 1) * y + 1 + x * 3, 3)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    ...(metadata ? [chunk('tEXt', Buffer.from('Comment\0fixture-metadata'))] : []),
    chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))])
}
