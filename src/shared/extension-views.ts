import { z } from 'zod'
import { LEGACY_WORLD_IDS } from './world'
import { worldIdSchema, worldPackIdSchema, worldRelativeFileSchema, worldSouvenirIdSchema } from './world-schema'
import type { ExtensionError, ExtensionOperationReceipt } from './extension-contract'

const distinct = <T>(values: T[]) => new Set(values).size === values.length
const singleLine = (value: string) => [...value].every((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
const labelSchema = z.string().min(1).max(160).refine(singleLine)
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/)
const opaqueIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,199}$/)
const canonicalEntryIdSchema = worldSouvenirIdSchema.refine((id) => !Object.hasOwn(LEGACY_WORLD_IDS.souvenirs, id))

const commandArgFieldSchema = z.discriminatedUnion('type', [
  z.strictObject({ key: worldPackIdSchema, label: labelSchema, type: z.literal('string'), required: z.boolean(), secret: z.boolean(), maxLength: z.number().int().min(1).max(4096) }),
  z.strictObject({ key: worldPackIdSchema, label: labelSchema, type: z.literal('boolean'), required: z.boolean() }),
  z.strictObject({ key: worldPackIdSchema, label: labelSchema, type: z.literal('integer'), required: z.boolean(), min: z.number().int().safe(), max: z.number().int().safe() }).refine((field) => field.min <= field.max),
  z.strictObject({ key: worldPackIdSchema, label: labelSchema, type: z.literal('choice'), required: z.boolean(), options: z.array(labelSchema).min(1).max(16).refine(distinct) }),
])

/** Format-only namespace ownership check: <packId>.<entry> with non-empty suffix. */
export function entryBelongsToPack(entryId: string, packId: string): boolean {
  return entryId.startsWith(packId + '.') && entryId.length > packId.length + 1
}

/** Raster-only static pack assets; arbitrary SVG/HTML is forbidden to prevent embedded scripts or external fetches. */
export const EXTENSION_ASSET_MIMES = ['image/png', 'image/webp'] as const
export type ExtensionAssetMime = typeof EXTENSION_ASSET_MIMES[number]
export const EXTENSION_ASSET_MAX_BYTES = 2 * 1024 * 1024

export const extensionPackAssetSchema = z.strictObject({
  id: canonicalEntryIdSchema,
  file: worldRelativeFileSchema,
  mime: z.enum(EXTENSION_ASSET_MIMES),
  sha256: hashSchema,
  width: z.number().int().min(1).max(2048),
  height: z.number().int().min(1).max(2048),
}).refine((asset) => (asset.mime === 'image/png' && asset.file.endsWith('.png'))
  || (asset.mime === 'image/webp' && asset.file.endsWith('.webp')), 'asset-mime-extension-mismatch')
export type ExtensionPackAsset = z.infer<typeof extensionPackAssetSchema>

/**
 * Runtime session topology declared by a code package.
 * `isolated-world` structurally forbids mounting aboutUser, private memories, diary, files, or other extension data.
 */
export const EXTENSION_WORLD_CONTEXT_MOUNTS = ['character-core', 'world-facts-own'] as const
export type ExtensionWorldContextMount = typeof EXTENSION_WORLD_CONTEXT_MOUNTS[number]

export const extensionSessionTopologySchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('none') }),
  z.strictObject({ mode: z.literal('attached-main') }),
  z.strictObject({
    mode: z.literal('isolated-world'),
    worldId: worldIdSchema,
    contextMount: z.array(z.enum(EXTENSION_WORLD_CONTEXT_MOUNTS)).min(1).max(EXTENSION_WORLD_CONTEXT_MOUNTS.length).refine(distinct),
    wakePolicy: z.enum(['rhythm-gated', 'manual-only']),
    suggestedDailyUnits: z.number().int().min(0).max(500_000),
  }),
])
export type ExtensionSessionTopology = z.infer<typeof extensionSessionTopologySchema>

export const EXTENSION_COMMAND_EFFECTS = ['read', 'proposal', 'artifact-export', 'write-confirm'] as const
export type ExtensionCommandEffect = typeof EXTENSION_COMMAND_EFFECTS[number]

export const extensionCommandArgsSchema = z.record(
  worldPackIdSchema,
  z.union([z.string().max(4096), z.boolean(), z.number().int().safe()]),
).refine((value) => Object.keys(value).length <= 8, 'too-many-command-args')
export type ExtensionCommandArgs = z.infer<typeof extensionCommandArgsSchema>

export const extensionCommandDeclarationSchema = z.strictObject({
  id: canonicalEntryIdSchema,
  label: labelSchema,
  effect: z.enum(EXTENSION_COMMAND_EFFECTS),
  confirmPrompt: labelSchema.optional(),
  argsSchema: z.array(commandArgFieldSchema).max(8).refine((fields) => distinct(fields.map((field) => field.key)), 'duplicate-command-arg').optional(),
}).refine((command) => (command.effect === 'write-confirm') === Boolean(command.confirmPrompt), 'write-confirm-requires-prompt')
export type ExtensionCommandDeclaration = z.infer<typeof extensionCommandDeclarationSchema>

export const EXTENSION_GLYPHS = ['bookmark', 'compass', 'seal', 'letter', 'leaf', 'star', 'bell', 'book'] as const
export type ExtensionGlyph = typeof EXTENSION_GLYPHS[number]

export const extensionSheetSectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('toolbar'),
    showHealth: z.boolean(),
    commandIds: z.array(canonicalEntryIdSchema).max(4).refine(distinct),
  }),
  z.strictObject({
    kind: z.literal('records'),
    heading: labelSchema.optional(),
    collectionId: opaqueIdSchema.optional(),
    layout: z.enum(['cards', 'compact-rows']),
    emptyText: labelSchema,
  }),
  z.strictObject({
    kind: z.literal('schedules'),
    heading: labelSchema.optional(),
    states: z.array(z.enum(['proposed', 'confirmed', 'completed'])).min(1).max(3).refine(distinct),
    emptyText: labelSchema,
  }),
  z.strictObject({
    kind: z.literal('decisions'),
    heading: labelSchema.optional(),
    emptyText: labelSchema,
  }),
  z.strictObject({
    kind: z.literal('world-presence'),
    worldId: worldIdSchema,
    commandIds: z.array(canonicalEntryIdSchema).max(4).refine(distinct),
  }),
])
export type ExtensionSheetSection = z.infer<typeof extensionSheetSectionSchema>

export const extensionSheetDeclarationSchema = z.strictObject({
  id: canonicalEntryIdSchema,
  tabLabel: z.string().min(1).max(6).refine(singleLine),
  title: labelSchema,
  glyph: z.enum(EXTENSION_GLYPHS),
  sections: z.array(extensionSheetSectionSchema).min(1).max(6),
})
export type ExtensionSheetDeclaration = z.infer<typeof extensionSheetDeclarationSchema>

export const extensionViewsDeclarationSchema = z.strictObject({
  sheets: z.array(extensionSheetDeclarationSchema).max(2).refine((items) => distinct(items.map((sheet) => sheet.id))),
  deskPostmarkWorldId: worldIdSchema.nullable().optional(),
})
export type ExtensionViewsDeclaration = z.infer<typeof extensionViewsDeclarationSchema>

/** Safe book projections: tokens are host-minted per book client and never carry leases or paths. */
export interface ExtensionCommandView {
  bindingId: string
  pluginId: string
  command: ExtensionCommandDeclaration
  available: boolean
  viewToken: string | null
  confirmToken: string | null
  lastOperation: ExtensionOperationReceipt | null
}

export interface ExtensionSheetView {
  bindingId: string
  pluginId: string
  pluginName: string
  declaration: ExtensionSheetDeclaration
  available: boolean
}

export interface ExtensionDeskPostmarkView {
  bindingId: string
  pluginId: string
  worldId: string
  worldLabel: string
  state: 'idle' | 'active' | 'visiting' | 'resting'
  placeLabel: string | null
  summary: string | null
  sheetId: string | null
}

export type ExtensionAssetRead =
  | { ok: true; mime: ExtensionAssetMime; width: number; height: number; base64: string }
  | { ok: false; error: ExtensionError }
