import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

export function artifactFixturePng() {
  const crc = bytes => { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? crc >>> 1 ^ 0xedb88320 : crc >>> 1 } return (crc ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]) }
  const width = 96, height = 64, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6
  const pixels = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const start = y * (width * 4 + 1) + x * 4 + 1; pixels.set([80 + x, 100 + y, 160, 255], start) }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}
export function artifactProviderPackage(root, name, kind, now, repo, importImage = false) {
  const directory = join(root, name), adapter = join(directory, 'adapter'); mkdirSync(adapter, { recursive: true })
  const capabilities = ['artifacts.publish', 'providers.register']
  writeFileSync(join(directory, 'lca.json'), JSON.stringify({ lca: 2, id: name, name, version: '1.0.0', uses: ['artifacts', 'providers'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', package: name, engine: '0.2.2-rc.1' }, capabilities: { required: capabilities, optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [], dataSchemaVersion: 1 }))
  writeFileSync(join(adapter, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: './index.js', engines: { dsh: '0.2.2-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(adapter, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: name + ':lca', name }] }]))
  writeFileSync(join(adapter, 'fixture.json'), JSON.stringify({ name, kind, now, importImage, mime: kind === 'image' ? 'image/png' : 'text/markdown' }))
  writeFileSync(join(adapter, 'output.bin'), kind === 'image' ? artifactFixturePng() : Buffer.from('# 合成本地文件\n\n这是验证制品通道的本地 Markdown，没有调用外部服务。\n'))
  copyFileSync(join(repo, 'scripts/fixtures/artifact-provider-adapter.mjs'), join(adapter, 'index.js'))
  return directory
}
