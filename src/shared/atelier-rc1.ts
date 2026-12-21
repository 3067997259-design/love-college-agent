import { z } from 'zod'
import { extensionHashSchema as hash } from './extension-contract'

/**
 * Ported from codex/world-visual-04a@602ece4 and aligned with d:\LCA-Atelier
 * scene-v1.schema.json / scene_contract.py (M3.0-rc1, atelier.render/1, lca.scene/1).
 */
export const RC1_EDITION = 'M3.0-rc1' as const
export const RC1_PROTOCOL = 'atelier.render/1' as const
export const RC1_WORKFLOW = 'lca-scene' as const
export const RC1_SCHEMA = 'lca.scene/1' as const
export const SNAPSHOT_V2_SCHEMA = 'visual-snapshot/2' as const

export const RC1_MAX_BODY_BYTES = 512 * 1024
export const RC1_MAX_REQUEST_CHARS = 8192
export const RC1_MAX_REQUEST_BYTES = 32 * 1024
export const RC1_MAX_REQUEST_LINES = 128
export const RC1_MAX_CHARACTERS = 8
export const RC1_MAX_RESPONSE_BYTES = 256 * 1024
export const RC1_MAX_PNG_BYTES = 16 * 1024 * 1024
export const RC1_MAX_PNG_SIDE = 3200
export const RC1_MAX_INT32 = 2_147_483_647

export const RC1_RESERVED_KEYS = new Set([
  'constructor', 'prototype', '__proto__', 'toString', 'valueOf', 'hasOwnProperty',
  'then', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
])

function hasUnsafeText(value: string, allowLf: boolean): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f) {
      if (!(allowLf && code === 0x0a)) return true
    } else if ((code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
      return true
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i++
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const codePointLength = (value: string) => [...value].length
const safeSingleLine = (maxChars: number) => z.string()
  .refine(s => s.trim().length > 0 && codePointLength(s) <= maxChars && !hasUnsafeText(s, false))

export const rc1IdSchema = z.string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/)
  .refine(v => !RC1_RESERVED_KEYS.has(v))

export const rc1ActorIdSchema = z.union([
  z.literal('taozi'),
  z.string().regex(/^person:[0-9a-f]{64}$/),
  rc1IdSchema,
])

export const rc1KeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,96}$/)
export const rc1WorkspaceIdSchema = z.string().regex(/^[0-9a-f]{32}$/)
export const rc1RunIdSchema = z.string().regex(/^[0-9a-f]{32}$/)
export const rc1ReleaseSchema = z.string().regex(/^V[1-9][0-9]{0,9}$/)
export const rc1Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)
export const rc1ModeSchema = z.enum(['local', 'external'])

export const rc1TargetSchema = z.strictObject({
  workspace_id: rc1WorkspaceIdSchema,
  release: rc1ReleaseSchema,
  epoch: z.number().int().min(1).max(RC1_MAX_INT32),
  mode: rc1ModeSchema,
})
export type Rc1Target = z.infer<typeof rc1TargetSchema>

export const rc1CapabilitiesSchema = z.object({
  protocol: z.literal(RC1_PROTOCOL),
  workflow: z.literal(RC1_WORKFLOW),
  schemas: z.array(z.string()),
  target: rc1TargetSchema,
})
export type Rc1Capabilities = z.infer<typeof rc1CapabilitiesSchema>

export const rc1SceneObjectSchema = z.strictObject({
  world_id: rc1IdSchema,
  branch_id: rc1IdSchema,
  event_id: rc1IdSchema,
  id: rc1IdSchema,
  revision: z.number().int().min(1).max(RC1_MAX_INT32),
  place: rc1IdSchema.optional(),
  time: safeSingleLine(64).optional(),
  encounter: z.number().int().min(1).max(9999).optional(),
})
export type Rc1SceneObject = z.infer<typeof rc1SceneObjectSchema>

export const rc1CameraSchema = z.discriminatedUnion('perspective', [
  z.strictObject({ perspective: z.literal('first_person'), observer: rc1IdSchema }),
  z.strictObject({ perspective: z.literal('third_person') }),
])
export type Rc1Camera = z.infer<typeof rc1CameraSchema>

export const rc1CharacterSchema = z.strictObject({
  id: rc1IdSchema,
  visible: z.boolean(),
  action: safeSingleLine(240).optional(),
  outfit: rc1IdSchema.optional(),
})
export type Rc1Character = z.infer<typeof rc1CharacterSchema>

const utf8ByteLength = (value: string) => new TextEncoder().encode(value).length

export const rc1RequestTextSchema = z.string().refine(s =>
  s.trim().length > 0
  && codePointLength(s) <= RC1_MAX_REQUEST_CHARS
  && utf8ByteLength(s) <= RC1_MAX_REQUEST_BYTES
  && s.split('\n').length <= RC1_MAX_REQUEST_LINES
  && !hasUnsafeText(s, true),
)

export const rc1SceneRequestSchema = z.strictObject({
  schema: z.literal(RC1_SCHEMA),
  workflow: z.literal(RC1_WORKFLOW),
  target: rc1TargetSchema,
  request: rc1RequestTextSchema,
  scene: rc1SceneObjectSchema,
  camera: rc1CameraSchema,
  characters: z.array(rc1CharacterSchema).max(RC1_MAX_CHARACTERS),
}).superRefine((value, ctx) => {
  const seen = new Map<string, Rc1Character>()
  for (let i = 0; i < value.characters.length; i++) {
    const ch = value.characters[i]
    if (seen.has(ch.id)) {
      ctx.addIssue({ code: 'custom', path: ['characters', i, 'id'], message: 'duplicate_character_id' })
    }
    seen.set(ch.id, ch)
  }
  if (value.camera.perspective === 'first_person') {
    const obs = seen.get(value.camera.observer)
    if (!obs || obs.visible !== false) {
      ctx.addIssue({ code: 'custom', path: ['camera', 'observer'], message: 'observer_must_be_invisible_character' })
    }
  }
})
export type Rc1SceneRequest = z.infer<typeof rc1SceneRequestSchema>

export const rc1JobStateSchema = z.enum(['queued', 'running', 'delivered', 'failed', 'rejected', 'unknown'])
export type Rc1JobState = z.infer<typeof rc1JobStateSchema>

export const rc1JobSchema = z.object({
  schema: z.enum([RC1_SCHEMA, SNAPSHOT_V2_SCHEMA]),
  target: rc1TargetSchema,
  id: rc1RunIdSchema,
  release: rc1ReleaseSchema,
  state: rc1JobStateSchema,
  status_url: z.string(),
  image_url: z.string(),
  pending: z.boolean(),
  ready: z.boolean(),
  can_retry: z.literal(false),
  created: z.string().min(1),
  updated: z.string().min(1),
  width: z.number().int().min(1).max(RC1_MAX_PNG_SIDE).optional(),
  height: z.number().int().min(1).max(RC1_MAX_PNG_SIDE).optional(),
  bytes: z.number().int().min(1).max(RC1_MAX_PNG_BYTES).optional(),
  sha256: rc1Sha256Schema.optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  recordedState: z.literal('delivered').optional(),
}).passthrough().superRefine((job, ctx) => {
  if (job.release !== job.target.release) {
    ctx.addIssue({ code: 'custom', path: ['release'], message: 'release_target_mismatch' })
  }
  if (job.status_url !== `/v1/renders/${job.id}`) {
    ctx.addIssue({ code: 'custom', path: ['status_url'], message: 'url_id_mismatch' })
  }
  if (job.image_url !== `/v1/renders/${job.id}/image`) {
    ctx.addIssue({ code: 'custom', path: ['image_url'], message: 'url_id_mismatch' })
  }
  const shouldBePending = job.state === 'queued' || job.state === 'running'
  if (job.pending !== shouldBePending) {
    ctx.addIssue({ code: 'custom', path: ['pending'], message: 'pending_state_mismatch' })
  }
  const shouldBeReady = job.state === 'delivered'
  if (job.ready !== shouldBeReady) {
    ctx.addIssue({ code: 'custom', path: ['ready'], message: 'ready_state_mismatch' })
  }
  if (job.recordedState !== undefined && job.state !== 'failed') {
    ctx.addIssue({ code: 'custom', path: ['recordedState'], message: 'recorded_state_requires_failed' })
  }
  if (job.state === 'delivered') {
    if (job.width === undefined || job.height === undefined || job.bytes === undefined || job.sha256 === undefined) {
      ctx.addIssue({ code: 'custom', path: ['bytes'], message: 'delivered_missing_image_fields' })
    }
  }
})
export type Rc1Job = z.infer<typeof rc1JobSchema>

export const visualLateReasonSchema = z.enum(['event-advanced', 'revision-superseded', 'intent-replaced'])
export type VisualLateReason = z.infer<typeof visualLateReasonSchema>

export const visualSlotIdentitySchema = z.strictObject({
  book: hash,
  worldId: rc1IdSchema,
  branchId: rc1IdSchema,
  slotId: rc1IdSchema,
  eventId: rc1IdSchema,
  sceneId: rc1IdSchema,
  revision: z.number().int().min(1).max(RC1_MAX_INT32),
  intentGen: z.number().int().min(1).max(RC1_MAX_INT32),
})
export type VisualSlotIdentity = z.infer<typeof visualSlotIdentitySchema>

export const visualRc1MappingSchema = z.strictObject({
  book: hash,
  worldId: rc1IdSchema,
  branchId: rc1IdSchema,
  eventId: rc1IdSchema,
  sceneId: rc1IdSchema,
  slotId: rc1IdSchema,
  placeId: rc1IdSchema.optional(),
  omitPlace: z.boolean().optional(),
  omitTime: z.boolean().optional(),
  omitEncounter: z.boolean().optional(),
  actors: z.array(z.strictObject({
    actorId: rc1ActorIdSchema,
    publicId: rc1IdSchema,
    displayName: z.string().min(1).max(32),
    outfitId: rc1IdSchema.optional(),
  })).max(33),
})
export type VisualRc1Mapping = z.infer<typeof visualRc1MappingSchema>
