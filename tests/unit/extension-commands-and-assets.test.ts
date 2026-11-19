import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createManualClock } from '../../src/main/clock'
import { extensionActivationOrder, inspectExtensionPackage } from '../../src/main/dsh/extension-package'
import { validateExtensionRasterAsset } from '../../src/main/extensions/assets'
import { createExtensionPorts, type ExtensionCallContext, type ExtensionPorts } from '../../src/main/extensions/ports'
import { itemReference } from '../../src/main/life/reference'
import { createWorldRegistry } from '../../src/main/world/registry'
import { souvenirName, souvenirPlaceLabel, souvenirSketch } from '../../src/renderer/src/book/life/world'
import { extensionCodeManifestSchema, type ExtensionLease } from '../../src/shared/extension-contract'
import { extensionHostRequestSchema, type ExtensionHostReply, type ExtensionHostRequest } from '../../src/shared/extension-ports'
import type { WorldItemRecord } from '../../src/shared'

const cleanups: (() => void)[] = []
const running: ExtensionPorts[] = []
afterEach(() => {
  for (const ports of running.splice(0)) ports.close()
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

const drain = async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function makePng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, index) => {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
    return value >>> 0
  })
  const crc32 = (bytes: Uint8Array) => {
    let value = 0xffffffff
    for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255]
    return (value ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const tag = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
    return Buffer.concat([len, tag, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4), 0)
  const idat = deflateSync(raw)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeWebpVp8l(width: number, height: number): Buffer {
  const payload = Buffer.alloc(6)
  payload[0] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  payload.writeUInt32LE(bits >>> 0, 1)
  payload[5] = 0
  const chunkHeader = Buffer.alloc(8)
  chunkHeader.write('VP8L', 0, 'ascii')
  chunkHeader.writeUInt32LE(payload.length, 4)
  const riffBody = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunkHeader, payload])
  const riffHeader = Buffer.alloc(8)
  riffHeader.write('RIFF', 0, 'ascii')
  riffHeader.writeUInt32LE(riffBody.length, 4)
  return Buffer.concat([riffHeader, riffBody])
}

function createCommandFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lca-ext-cmd-assets-'))
  cleanups.push(() => {
    if (!resolve(root).startsWith(join(resolve(tmpdir()), 'lca-ext-cmd-assets-'))) throw new Error('UNSAFE')
    rmSync(root, { recursive: true, force: true })
  })
  const pkgRoot = join(root, 'pkg')
  mkdirSync(join(pkgRoot, 'assets'), { recursive: true })
  const pngBytes = makePng(16, 16)
  const pngSha = sha256(pngBytes)
  writeFileSync(join(pkgRoot, 'assets', 'badge.png'), pngBytes)

  const manifest = extensionCodeManifestSchema.parse({
    lca: 2,
    id: 'acme.campus',
    version: '1.1.0',
    name: '学业助手测试包',
    uses: ['commands', 'schedules', 'records'],
    hostApi: { major: 1, minimumMinor: 1 },
    dsh: { package: '@acme/campus', directory: 'adapter', engine: '0.2.2-rc.1' },
    capabilities: { required: ['commands.handle', 'schedules.publish', 'records.publish'], optional: [] },
    configSchema: [],
    dependencies: [],
    exclusiveSlots: [],
    dataSchemaVersion: 1,
    assets: [{ id: 'acme.campus.asset.badge', file: 'assets/badge.png', mime: 'image/png', sha256: pngSha, width: 16, height: 16 }],
    commands: [
      { id: 'acme.campus.refresh', label: '刷新概览', effect: 'read', argsSchema: [{ key: 'limit', label: '条数', type: 'integer', required: false, min: 1, max: 50 }] },
      { id: 'acme.campus.export', label: '导出 ICS', effect: 'write-confirm', confirmPrompt: '确认生成并发布最新的课表与截止日历？' },
    ],
    views: {
      sheets: [{
        id: 'acme.campus.sheet.main',
        tabLabel: '学业',
        title: '近期课表、待确认事项与记录',
        glyph: 'book',
        sections: [
          { kind: 'toolbar', showHealth: true, commandIds: ['acme.campus.refresh', 'acme.campus.export'] },
          { kind: 'schedules', states: ['proposed', 'confirmed'], emptyText: '暂无安排' },
          { kind: 'records', layout: 'cards', emptyText: '暂无记录' },
        ],
      }],
    },
  })

  const clock = createManualClock(10_000)
  const scope = { owner: { userId: 'u', characterId: 'c', profileId: 'p', dataRootId: 'root' }, projectId: null, worldId: null }
  let live = true
  const conversation = { sessionId: 'session', revision: 'initial', turnId: 'idle' }
  const bindingId = 'binding-1'
  const lease: ExtensionLease = {
    id: 'lease-1',
    bindingId,
    instance: { pluginId: manifest.id, instanceId: 'inst-1', generation: 1 },
    scope,
    phase: 'active',
    capabilities: ['commands.handle', 'schedules.publish', 'records.publish'],
    authorities: [],
    issuedAtMs: 0,
    expiresAtMs: 600_000,
  }
  const auth: ExtensionCallContext = { lease, current: () => live }

  const request = vi.fn<(input: ExtensionHostRequest) => Promise<ExtensionHostReply>>(async (raw) => {
    const input = extensionHostRequestSchema.parse(raw)
    const operationId = input.method === 'operations.reconcile' ? input.payload.operationId : input.operationId
    const requestHash = input.method === 'operations.reconcile' ? input.payload.requestHash : input.requestHash
    return {
      kind: 'operation',
      operation: {
        operationId,
        requestHash,
        bindingId,
        outcome: 'committed',
        effect: 'confirmed',
        error: null,
        atMs: clock.nowMs(),
        externalReceiptId: 'ext-ok',
        versions: [],
      },
    }
  })

  const pkg = { bindingId, instance: lease.instance, manifest, root: pkgRoot, enabledIntent: true }
  const ports = createExtensionPorts({
    dataDir: root,
    clock,
    scope: () => scope,
    conversation: () => conversation,
    packages: () => [pkg],
    quiet: () => false,
    blocked: () => false,
    deliveryBusy: () => false,
    changed: () => {},
    safeText: x => x,
    retireSources: () => {},
    request,
    deliver: async () => false,
    cancelDelivery: () => {},
    privacy: () => ({ route: 'isolated', model: null }),
  })
  running.push(ports)
  ports.activate(auth, pkg)

  return { auth, pkg, root, pkgRoot, pngBytes, pngSha, manifest, clock, ports, request, setLive: (next: boolean) => { live = next } }
}

describe('modloader v2 commands, pack assets, and keepsake tombstones', () => {
  it('projects declarative sheets and commands immediately upon activation and dispatches read commands with validated args', async () => {
    const f = createCommandFixture()
    const view = f.ports.view('book:1')
    expect(view.sheets).toHaveLength(1)
    expect(view.sheets?.[0]).toMatchObject({ pluginId: 'acme.campus', available: true, declaration: { tabLabel: '学业', glyph: 'book' } })
    expect(view.commands).toHaveLength(2)

    const refresh = view.commands!.find(item => item.command.id === 'acme.campus.refresh')!
    expect(refresh.available).toBe(true)
    expect(refresh.viewToken).toEqual(expect.any(String))

    // Cross-client or invalid args are rejected before reaching the adapter.
    expect(f.ports.commandInvoke(refresh.viewToken, {}, 'book:2')).toBe('not-presented')
    expect(f.ports.commandInvoke(refresh.viewToken, { limit: 999 }, 'book:1')).toBe('invalid')
    expect(f.ports.commandInvoke(refresh.viewToken, { undeclared: 'x' }, 'book:1')).toBe('invalid')
    expect(f.request).not.toHaveBeenCalled()

    expect(f.ports.commandInvoke(refresh.viewToken, { limit: 20 }, 'book:1')).toBeUndefined()
    f.ports.activate({ ...f.auth, lease: structuredClone(f.auth.lease) }, f.pkg)
    await drain()
    expect(f.request).toHaveBeenCalledTimes(1)
    expect(f.request.mock.calls[0][0]).toMatchObject({
      method: 'commands.invoke',
      payload: { commandId: 'acme.campus.refresh', effect: 'read', args: { limit: 20 }, proof: null },
    })
    expect(f.ports.view('book:1').commands?.find(item => item.command.id === 'acme.campus.refresh')?.lastOperation?.outcome).toBe('committed')
  })

  it('requires two-step confirmation for write-confirm commands and reconciles uncertain outcomes without blind retry', async () => {
    const f = createCommandFixture()
    const exportCmd = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!
    expect(f.ports.commandInvoke(exportCmd.viewToken, {}, 'book:1')).toBeUndefined()
    expect(f.request).not.toHaveBeenCalled()

    const withConfirm = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!
    expect(withConfirm.confirmToken).toEqual(expect.any(String))
    expect(f.ports.view('book:2').commands?.find(item => item.command.id === 'acme.campus.export')?.confirmToken).toBeNull()

    // Dismissing confirmation leaves adapter untouched.
    expect(f.ports.commandConfirm(withConfirm.confirmToken, false, 'book:1')).toBeUndefined()
    expect(f.ports.view('book:1').commands?.find(item => item.command.id === 'acme.campus.export')?.confirmToken).toBeNull()
    expect(f.request).not.toHaveBeenCalled()

    // Simulate a dropped reply on approved write-confirm: stays outcome_unknown and blocks duplicate writes until reconciled.
    f.request.mockRejectedValueOnce(new Error('transport dropped'))
    const retryView = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!
    expect(f.ports.commandInvoke(retryView.viewToken, {}, 'book:1')).toBeUndefined()
    const confirmToken = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!.confirmToken!
    expect(f.ports.commandConfirm(confirmToken, true, 'book:1')).toBeUndefined()
    await drain()

    expect(f.request).toHaveBeenCalledTimes(1)
    expect(f.request.mock.calls[0][0]).toMatchObject({
      method: 'commands.invoke',
      payload: { commandId: 'acme.campus.export', effect: 'write-confirm', proof: { optionKey: 'approve' } },
    })

    const uncertain = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!
    expect(uncertain.lastOperation?.outcome).toBe('outcome_unknown')
    expect(uncertain.available).toBe(false)
    expect(uncertain.viewToken).toBeNull()

    expect(f.ports.commandReconcile(uncertain.lastOperation!.operationId)).toBeUndefined()
    await drain()
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(f.request.mock.calls[1][0]).toMatchObject({ method: 'operations.reconcile' })

    const settled = f.ports.view('book:1').commands!.find(item => item.command.id === 'acme.campus.export')!
    expect(settled.lastOperation?.outcome).toBe('committed')
    expect(settled.available).toBe(true)
  })

  it('validates PNG/WebP binary headers, dimensions, and SHA-256 on client-scoped static pack assets', () => {
    const f = createCommandFixture()
    const webp = makeWebpVp8l(24, 12)
    expect(() => validateExtensionRasterAsset({
      id: 'acme.campus.asset.webp',
      file: 'assets/card.webp',
      mime: 'image/webp',
      sha256: sha256(webp),
      width: 24,
      height: 12,
    }, webp)).not.toThrow()

    expect(() => validateExtensionRasterAsset({
      id: 'acme.campus.asset.webp',
      file: 'assets/card.webp',
      mime: 'image/webp',
      sha256: sha256(webp),
      width: 25,
      height: 12,
    }, webp)).toThrow('integrity-mismatch')

    const token = f.ports.assetToken('book:1', 'acme.campus', 'acme.campus.asset.badge')
    expect(token).toEqual(expect.any(String))
    expect(f.ports.readAsset(token, 'book:2')).toEqual({ ok: false, error: 'permission-denied' })

    const okRead = f.ports.readAsset(token, 'book:1')
    expect(okRead).toEqual({
      ok: true,
      mime: 'image/png',
      width: 16,
      height: 16,
      base64: f.pngBytes.toString('base64'),
    })

    // Tampering with the file on disk after install fails closed with integrity-mismatch.
    writeFileSync(join(f.pkgRoot, 'assets', 'badge.png'), makePng(8, 8))
    expect(f.ports.readAsset(token, 'book:1')).toEqual({ ok: false, error: 'integrity-mismatch' })
  })

  it('preserves keepsake name, place label, and fallback sketch via tombstone when a world pack is uninstalled', () => {
    const emptyWorld = createWorldRegistry([])
    const itemWithTombstone: WorldItemRecord = {
      id: 'item:outing-bloom-1',
      outingId: 'outing-bloom-1',
      dayKey: '2026-11-11',
      place: 'afterrain.bloom.place.greenhouse',
      kind: 'afterrain.bloom.place.greenhouse.pressed-petal',
      worldId: 'afterrain.bloom',
      authority: 'local-rule',
      source: { kind: 'pack', packId: 'afterrain.bloom', packVersion: '0.1.0' },
      acquiredAtMs: 1_700_000_000_000,
      display: 'desk',
      tombstone: {
        name: '夹在书页里的风信子干花',
        placeLabel: '玻璃花房',
        worldLabel: '花语乡',
        sketchFallback: 'leaf',
      },
    }

    const ref = itemReference(itemWithTombstone, emptyWorld)
    expect(ref.name).toBe('夹在书页里的风信子干花')
    expect(souvenirName(emptyWorld.view(), itemWithTombstone)).toBe('夹在书页里的风信子干花')
    expect(souvenirSketch(emptyWorld.view(), itemWithTombstone)).toBe('leaf')
    expect(souvenirPlaceLabel(emptyWorld.view(), itemWithTombstone)).toBe('玻璃花房')
  })

  it('validates campus-assistant as a hostApi 1.1 package declaring its own 学业 bookmark sheet and commands', async () => {
    const campusRoot = resolve(import.meta.dirname, '../../plugin-packages/campus-assistant')
    const inspected = inspectExtensionPackage(campusRoot, {})
    expect(inspected.manifest.hostApi).toEqual({ major: 1, minimumMinor: 1 })
    expect(extensionActivationOrder([inspected.manifest])).toEqual(['campus-assistant'])
    expect(inspected.manifest.views?.sheets).toHaveLength(1)
    expect(inspected.manifest.views?.sheets[0]).toMatchObject({
      id: 'campus-assistant.sheet.main',
      tabLabel: '学业',
      glyph: 'book',
    })
    expect(inspected.manifest.commands?.map(cmd => cmd.id)).toEqual([
      'campus-assistant.refresh',
      'campus-assistant.scan.prepare',
    ])

    const adapterModule = await import(
      pathToFileURL(resolve(campusRoot, 'adapter/index.mjs')).href
    ) as { apply: (host: unknown) => void }
    let registered: {
      prepare(): { supportedCapabilities: string[] }
      activate(api: unknown): void
      request(input: unknown, signal?: AbortSignal): Promise<{ kind: string; operation?: { outcome: string } }>
    } | null = null
    adapterModule.apply({
      lca: { register: (entry: typeof registered) => { registered = entry } },
      tools: { register: () => ({ dispose: () => {} }) },
    })
    expect(registered!.prepare().supportedCapabilities).toContain('commands.handle')

    const serviceCalls: unknown[] = []
    const published: unknown[] = []
    const abort = new AbortController()
    registered!.activate({
      bindingId: 'campus-binding',
      config: { 'source-ids': '["allowed-source"]' },
      signal: abort.signal,
      stage: () => {},
      services: {
        call: async (req: { payload: { name: string } }) => {
          serviceCalls.push(req)
          return {
            kind: 'result',
            value: {
              publications: [{ method: 'records.publish', payload: { id: 'campus.items' } }],
            },
          }
        },
      },
      artifacts: { call: async () => ({ ok: true }) },
      call: async (sub: unknown) => { published.push(sub); return { ok: true } },
    })

    const refreshReply = await registered!.request({
      bindingId: 'campus-binding',
      method: 'commands.invoke',
      operationId: 'op-refresh-1',
      requestHash: 'a'.repeat(64),
      payload: { commandId: 'campus-assistant.refresh', effect: 'read', args: {}, proof: null },
    })
    expect(refreshReply).toMatchObject({ kind: 'operation', operation: { outcome: 'committed' } })
    expect(serviceCalls).toHaveLength(2)
    expect(published).toHaveLength(2)

    const reconciled = await registered!.request({
      bindingId: 'campus-binding',
      method: 'operations.reconcile',
      operationId: 'op-reconcile-1',
      requestHash: 'b'.repeat(64),
      payload: { operationId: 'op-refresh-1', requestHash: 'a'.repeat(64) },
    })
    expect(reconciled).toEqual(refreshReply)
  })
})
