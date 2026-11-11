import { describe, expect, expectTypeOf, it } from 'vitest'
import type { AppBridge, AppCommand } from '../../src/shared'
import { IPC_CHANNELS } from '../../src/shared'
import {
  EXTENSION_CAPABILITIES, EXTENSION_PORTS, extensionCodeManifestSchema, extensionLeaseSchema,
} from '../../src/shared/extension-contract'
import {
  entryBelongsToPack, EXTENSION_ASSET_MIMES, EXTENSION_GLYPHS, EXTENSION_WORLD_CONTEXT_MOUNTS,
  extensionCommandDeclarationSchema, extensionPackAssetSchema, extensionSessionTopologySchema,
  extensionViewsDeclarationSchema, type ExtensionAssetRead,
} from '../../src/shared/extension-views'
import {
  extensionBookCommandSchema, extensionCommandInvocationSchema, extensionFollowupSchema,
  extensionHostRequestSchema, extensionPortRequestSchema, extensionWorldEventSubmissionSchema,
  extensionWorldKeepsakeOfferSchema, extensionWorldPresenceSchema, type ExtensionBookCommand,
} from '../../src/shared/extension-ports'
import {
  worldAssetsSchema, worldItemRecordSchema, worldPlaceDefinitionSchema,
} from '../../src/shared/world-schema'

const hash = 'b'.repeat(64)
const instance = { pluginId: 'lca.campus.assistant', instanceId: 'inst-1', generation: 2 }
const conversation = { sessionId: 'sess-1', revision: 'rev-1', turnId: 'turn-1' }
const source = { bindingId: 'bind-1', id: 'src-1', version: 1, sha256: hash }

const base10Manifest = {
  lca: 2 as const,
  id: 'lca.campus.assistant',
  version: '1.0.0',
  name: '校园助手',
  uses: ['tools', 'events', 'originals', 'decisions', 'schedules', 'records'] as const,
  hostApi: { major: 1 as const, minimumMinor: 0 as const },
  dsh: { directory: 'adapter', engine: '0.2.2-rc.1' as const, package: 'lca-campus-assistant-adapter' },
  service: { protocol: 'stdio-v1' as const, connectionKey: 'command', permissions: ['read', 'write'] as const, methods: [{ name: 'describe', effect: 'read' as const }] },
  capabilities: {
    required: ['service.describe', 'service.read', 'tools', 'events.publish', 'originals.provide', 'decisions.publish', 'decisions.resolve', 'schedules.publish', 'records.publish'] as const,
    optional: [] as const,
  },
  dependencies: [],
  exclusiveSlots: ['campus.student-hub'],
  configSchema: [{ key: 'command', label: 'Student Hub 命令', type: 'string' as const, required: true, secret: false, maxLength: 512 }],
  dataSchemaVersion: 1,
}

describe('modloader 1.1 manifest compatibility and namespace boundaries', () => {
  it('preserves hostApi 1.0 manifests and gates 1.1 modloader features on minimumMinor: 1', () => {
    expect(extensionCodeManifestSchema.safeParse(base10Manifest).success).toBe(true)
    expect(EXTENSION_PORTS).toContain('commands')
    expect(EXTENSION_CAPABILITIES).toContain('commands.handle')
    expect(entryBelongsToPack('lca.campus.assistant.hub', 'lca.campus.assistant')).toBe(true)
    expect(entryBelongsToPack('lca.campus.assistant', 'lca.campus.assistant')).toBe(false)
    expect(entryBelongsToPack('other.pack.hub', 'lca.campus.assistant')).toBe(false)

    // Declaring 1.1 fields under minimumMinor: 0 must be rejected so older hosts never silently drop isolation/views.
    expect(extensionCodeManifestSchema.safeParse({
      ...base10Manifest,
      session: { mode: 'attached-main' },
    }).success).toBe(false)

    const campus11 = {
      ...base10Manifest,
      uses: [...base10Manifest.uses, 'commands', 'artifacts'],
      hostApi: { major: 1 as const, minimumMinor: 1 as const },
      session: { mode: 'attached-main' as const },
      assets: [{
        id: 'lca.campus.assistant.badge',
        file: 'assets/badge.png',
        mime: 'image/png' as const,
        sha256: hash,
        width: 64,
        height: 64,
      }],
      commands: [
        { id: 'lca.campus.assistant.scan', label: '扫描新邮件', effect: 'proposal' as const },
        { id: 'lca.campus.assistant.export-ics', label: '导出日历文件', effect: 'artifact-export' as const },
      ],
      views: {
        sheets: [{
          id: 'lca.campus.assistant.sheet',
          tabLabel: '学业',
          title: '学业与课程安排',
          glyph: 'bookmark' as const,
          sections: [
            { kind: 'toolbar' as const, showHealth: true, commandIds: ['lca.campus.assistant.scan', 'lca.campus.assistant.export-ics'] },
            { kind: 'decisions' as const, heading: '待你拍板', emptyText: '没有待决定的学业变更' },
            { kind: 'records' as const, heading: '课程与资料', layout: 'compact-rows' as const, emptyText: '暂无课程记录' },
          ],
        }],
      },
      capabilities: {
        required: [...base10Manifest.capabilities.required, 'commands.handle'],
        optional: ['artifacts.publish'],
      },
    }
    expect(extensionCodeManifestSchema.parse(campus11)).toEqual(campus11)
  })

  it('validates isolated-world manifests (e.g. Bloom / 花语乡) and forbids private context mounts', () => {
    expect(EXTENSION_WORLD_CONTEXT_MOUNTS).toEqual(['character-core', 'world-facts-own'])
    for (const forbidden of ['about-user', 'memory', 'diary', 'campus', 'files']) {
      expect(extensionSessionTopologySchema.safeParse({
        mode: 'isolated-world',
        worldId: 'bloom.town',
        contextMount: ['character-core', forbidden],
        wakePolicy: 'rhythm-gated',
        suggestedDailyUnits: 50_000,
      }).success).toBe(false)
    }

    const bloomManifest = {
      lca: 2 as const,
      id: 'bloom.town',
      version: '0.3.2',
      name: '花语乡',
      uses: ['tools', 'events', 'world', 'commands', 'records'] as const,
      hostApi: { major: 1 as const, minimumMinor: 1 as const },
      dsh: { directory: 'adapter', engine: '0.2.2-rc.1' as const, package: '@bloom/lca-adapter' },
      session: {
        mode: 'isolated-world' as const,
        worldId: 'bloom.town',
        contextMount: ['character-core', 'world-facts-own'] as const,
        wakePolicy: 'rhythm-gated' as const,
        suggestedDailyUnits: 60_000,
      },
      commands: [
        { id: 'bloom.town.visit-check', label: '看看镇上近况', effect: 'read' as const },
        { id: 'bloom.town.recall-home', label: '唤她回房休息', effect: 'write-confirm' as const, confirmPrompt: '要让她结束这次花语乡做客回房吗？' },
      ],
      views: {
        deskPostmarkWorldId: 'bloom.town',
        sheets: [{
          id: 'bloom.town.postbox',
          tabLabel: '花语乡',
          title: '花语乡见闻与来信',
          glyph: 'letter' as const,
          sections: [
            { kind: 'world-presence' as const, worldId: 'bloom.town', commandIds: ['bloom.town.visit-check', 'bloom.town.recall-home'] },
            { kind: 'records' as const, collectionId: 'bloom.letters', layout: 'cards' as const, emptyText: '信箱里还没有新来信' },
          ],
        }],
      },
      capabilities: {
        required: ['tools', 'events.publish', 'world.read', 'world.publish', 'commands.handle', 'records.publish'] as const,
        optional: [] as const,
      },
      dependencies: [],
      exclusiveSlots: ['world.bloom'],
      configSchema: [],
      dataSchemaVersion: 1,
    }
    expect(extensionCodeManifestSchema.parse(bloomManifest)).toEqual(bloomManifest)

    // Mismatched worldId or undeclared port/command references in views must reject.
    expect(extensionCodeManifestSchema.safeParse({
      ...bloomManifest,
      views: { ...bloomManifest.views, deskPostmarkWorldId: 'other.world' },
    }).success).toBe(false)
    expect(extensionCodeManifestSchema.safeParse({
      ...bloomManifest,
      session: { mode: 'none' },
    }).success).toBe(false)
    expect(extensionCodeManifestSchema.safeParse({
      ...bloomManifest,
      views: {
        sheets: [{
          ...bloomManifest.views.sheets[0],
          sections: [{ kind: 'toolbar', showHealth: false, commandIds: ['bloom.town.nonexistent'] }],
        }],
      },
    }).success).toBe(false)
  })
})

describe('pack raster assets, souvenir custom art and missing-mod tombstones', () => {
  it('allows only PNG/WebP raster assets and rejects SVG/HTML or path mismatches', () => {
    expect(EXTENSION_ASSET_MIMES).toEqual(['image/png', 'image/webp'])
    const png = { id: 'lca.place.bookstore.bookmark-art', file: 'art/bookmark.png', mime: 'image/png' as const, sha256: hash, width: 256, height: 256 }
    expect(extensionPackAssetSchema.parse(png)).toEqual(png)
    for (const invalid of [
      { ...png, file: 'art/bookmark.svg' },
      { ...png, mime: 'image/svg+xml' },
      { ...png, file: 'art/bookmark.webp' },
      { ...png, file: '../bookmark.png' },
      { ...png, width: 4096 },
      { ...png, id: 'shell' },
    ]) expect(extensionPackAssetSchema.safeParse(invalid).success).toBe(false)

    const place = {
      id: 'lca.place.bookstore',
      name: { zh: '旧书店' },
      note: { zh: '街角安静的书店' },
      walk: true,
      souvenirs: [{ id: 'lca.place.bookstore.bookmark', name: { zh: '银杏书签' }, art: 'lca.place.bookstore.bookmark-art', sketch: 'leaf' as const }],
    }
    expect(worldPlaceDefinitionSchema.parse(place)).toEqual(place)
    expect(worldPlaceDefinitionSchema.safeParse({
      ...place,
      souvenirs: [{ ...place.souvenirs[0], art: 'other.place.art' }],
    }).success).toBe(false)
    expect(worldAssetsSchema.safeParse({ assets: [], souvenirs: [png] }).success).toBe(true)

    const itemWithTombstone = {
      id: 'item:1',
      outingId: 'outing:1',
      dayKey: '2026-11-11',
      place: 'bloom.town.square',
      kind: 'bloom.town.square.pressed-flower',
      worldId: 'bloom.town',
      authority: 'external-observation' as const,
      source: { kind: 'pack' as const, packId: 'bloom.town', packVersion: '0.3.2' },
      acquiredAtMs: 1_000,
      display: 'desk' as const,
      externalItemId: 'bloom-item-99',
      tombstone: { name: '干花标本', placeLabel: '花语广场', worldLabel: '花语乡', sketchFallback: 'leaf' as const },
    }
    expect(worldItemRecordSchema.parse(itemWithTombstone)).toEqual(itemWithTombstone)
    expect(IPC_CHANNELS.extensionAsset).toBe('lca:extension-asset')
    expectTypeOf<NonNullable<AppBridge['readExtensionAsset']>>().toEqualTypeOf<(assetToken: string) => Promise<ExtensionAssetRead>>()
  })
})

describe('declarative commands, views and runtime world wire contracts', () => {
  it('enforces confirmation prompts and host choice proofs on write-confirm commands', () => {
    expect(extensionCommandDeclarationSchema.safeParse({
      id: 'acme.mod.delete',
      label: '清理远端草稿',
      effect: 'write-confirm',
    }).success).toBe(false)
    expect(extensionCommandDeclarationSchema.safeParse({
      id: 'acme.mod.refresh',
      label: '刷新',
      effect: 'read',
      confirmPrompt: '多余的确认文案',
    }).success).toBe(false)

    const readInvoke = {
      protocolVersion: 1 as const,
      instance,
      bindingId: 'bind-1',
      capabilityLease: 'lease-1',
      operationId: 'op-cmd-1',
      requestHash: hash,
      conversation: null,
      method: 'commands.invoke' as const,
      payload: { commandId: 'lca.campus.assistant.scan', effect: 'proposal' as const, args: { limit: 20 }, proof: null },
    }
    expect(extensionHostRequestSchema.parse(readInvoke)).toEqual(readInvoke)
    expect(extensionCommandInvocationSchema.safeParse({
      commandId: 'lca.campus.assistant.write',
      effect: 'write-confirm',
      args: {},
      proof: null,
    }).success).toBe(false)

    const presentation = {
      id: 'pres-cmd-1',
      bindingId: 'bind-1',
      decisionId: 'lca.campus.assistant.write',
      version: 1,
      optionsHash: hash,
      clientId: 'book:1',
      viewToken: 'vt-1',
      conversation,
      presentedAtMs: 100,
    }
    const proof = { id: 'proof-1', presentation, optionKey: 'confirm', operationId: 'op-cmd-2', requestHash: hash, chosenAtMs: 110, expiresAtMs: 160 }
    const writeInvoke = {
      ...readInvoke,
      operationId: 'op-cmd-2',
      conversation,
      payload: { commandId: 'lca.campus.assistant.write', effect: 'write-confirm' as const, args: {}, proof },
    }
    expect(extensionHostRequestSchema.safeParse(writeInvoke).success).toBe(true)
    expect(extensionHostRequestSchema.safeParse({ ...writeInvoke, bindingId: 'forged-binding' }).success).toBe(false)
    expect(extensionHostRequestSchema.safeParse({ ...writeInvoke, conversation: null }).success).toBe(false)

    expectTypeOf<ExtensionBookCommand>().toExtend<Omit<AppCommand, 'protocolVersion' | 'requestId' | 'epoch'>>()
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.command.invoke', viewToken: 'vt-cmd', args: { force: false } }).success).toBe(true)
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.command.invoke', viewToken: 'vt-cmd', capabilityLease: 'forged' }).success).toBe(false)
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.command.confirm', confirmToken: 'ct-1', approve: true }).success).toBe(true)
    expect(extensionBookCommandSchema.safeParse({ type: 'extension.command.reconcile', operationId: 'op-cmd-2' }).success).toBe(true)
  })

  it('validates world.* port submissions without allowing self-certified authority or room overwrites', () => {
    const presence = { worldId: 'bloom.town', worldLabel: '花语乡', state: 'visiting' as const, placeLabel: '钟楼花圃', summary: '在看新开的绣球花', updatedAtMs: 100, expiresAtMs: 500 }
    expect(extensionWorldPresenceSchema.parse(presence)).toEqual(presence)
    expect(extensionFollowupSchema.safeParse({ method: 'world.presence.publish', payload: presence }).success).toBe(true)

    const worldEvent = {
      id: 'wev-1',
      dedupeKey: 'bloom:ev:1',
      worldId: 'bloom.town',
      placeId: 'bloom.town.garden',
      kind: 'observation' as const,
      summary: '镇上邻居打了个招呼',
      sources: [source],
      occurredAtMs: 200,
      expiresAtMs: 600,
    }
    expect(extensionWorldEventSubmissionSchema.parse(worldEvent)).toEqual(worldEvent)
    // Plugins cannot self-certify authority on world.event.publish; main stamps it from the lease.
    expect(extensionWorldEventSubmissionSchema.safeParse({ ...worldEvent, authority: 'local-rule' }).success).toBe(false)
    expect(extensionWorldEventSubmissionSchema.safeParse({ ...worldEvent, placeId: 'room' }).success).toBe(false)

    const keepsake = {
      id: 'wks-1',
      worldId: 'bloom.town',
      externalItemId: 'remote-flower-7',
      placeId: 'bloom.town.garden',
      placeLabel: '钟楼花圃',
      name: '压花书签',
      appearance: '夹着一瓣浅蓝绣球花',
      origin: '在钟楼花圃散步时收下的纪念',
      assetId: 'bloom.town.flower-card',
      sketchFallback: 'leaf' as const,
      sources: [source],
      acquiredAtMs: 250,
    }
    expect(extensionWorldKeepsakeOfferSchema.parse(keepsake)).toEqual(keepsake)

    for (const [method, payload] of [
      ['world.presence.publish', presence],
      ['world.event.publish', worldEvent],
      ['world.keepsake.offer', keepsake],
    ] as const) {
      expect(extensionPortRequestSchema.safeParse({
        protocolVersion: 1,
        instance: { pluginId: 'bloom.town', instanceId: 'inst-b', generation: 1 },
        bindingId: 'bind-1',
        capabilityLease: 'lease-1',
        operationId: 'op-w-1',
        requestHash: hash,
        conversation: null,
        method,
        payload,
      }).success).toBe(true)
    }

    // Prepare/reconcile leases still forbid commands.handle and world.publish.
    const scope = { owner: { userId: 'u', characterId: 'taozi', profileId: 'p', dataRootId: 'd' }, projectId: null, worldId: 'bloom.town' }
    expect(extensionLeaseSchema.safeParse({
      id: 'l-1', bindingId: 'b-1', instance, scope, phase: 'prepare', capabilities: ['commands.handle'], authorities: [], issuedAtMs: 1, expiresAtMs: 2,
    }).success).toBe(false)

    // Sheet tabLabel length and glyph enum bounds
    expect(EXTENSION_GLYPHS.length).toBeGreaterThanOrEqual(8)
    expect(extensionViewsDeclarationSchema.safeParse({
      sheets: [{
        id: 'bloom.town.too-long-tab',
        tabLabel: '超过六个字的书签名',
        title: '标题',
        glyph: 'letter',
        sections: [{ kind: 'decisions', emptyText: '空' }],
      }],
    }).success).toBe(false)
  })
})
