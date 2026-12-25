import { z } from 'zod'
import { agentTargetSchema } from '../dsh/identity'
import { artifactProviderCommandSchema } from '../../shared/artifact-providers'
import { extensionCommandArgsSchema } from '../../shared/extension-views'
import { worldReadingCommandSchema } from '../../shared/world-reading'
import { contentPackCommandSchema } from '../../shared/content-packs'
import { worldSceneImageTargetSchema, worldSceneLimitSchema } from '../../shared/world-scenes'

/** Closed vocabulary even before consumers are installed. Native preparation issues opaque ids;
 * no extension RPC, filesystem path, tool result or child transcript is accepted here. */
export function v12CommandSchemas(envelope: { protocolVersion: z.ZodLiteral<1>; requestId: z.ZodString; epoch: z.ZodString }) {
  const id = z.string().min(1).max(160)
  const revision = z.number().int().nonnegative()
  return [
    ...artifactProviderCommandSchema.options.map(schema => schema.extend(envelope)),
    ...worldReadingCommandSchema.options.map(schema => schema.extend(envelope)),
    ...contentPackCommandSchema.options.map(schema => schema.extend(envelope)),
    z.strictObject({
      ...envelope,
      type: z.literal('world.scenes.configure'),
      expectedRevision: revision,
      enabled: z.boolean(),
      target: worldSceneImageTargetSchema.nullable(),
      limit: worldSceneLimitSchema.nullable(),
    }).refine(value => !value.enabled || (value.target !== null && value.limit !== null), 'scene-settings-incomplete'),
    z.strictObject({ ...envelope, type: z.literal('world.scenes.regenerate'), visitId: id }),
    z.strictObject({ ...envelope, type: z.literal('agent.refresh'), workId: z.string().uuid().nullable().optional() }),
    z.strictObject({ ...envelope, type: z.literal('skills.refresh') }),
    z.strictObject({ ...envelope, type: z.literal('skills.import'), scope: z.enum(['profile', 'project']) }),
    z.strictObject({ ...envelope, type: z.literal('skills.remove'), skillId: id, fingerprint: id, projectKey: id }),
    z.strictObject({ ...envelope, type: z.literal('skills.cancel'), operationId: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.pick') }),
    z.strictObject({ ...envelope, type: z.literal('extension.refresh') }),
    z.strictObject({ ...envelope, type: z.literal('extension.restart') }),
    z.strictObject({ ...envelope, type: z.literal('extension.binding.configure'), instanceId: id, expectedRevision: revision }),
    z.strictObject({ ...envelope, type: z.literal('extension.event.presented'), viewToken: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.decision.presented'), viewToken: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.decision.choose'), viewToken: id, optionKey: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.decision.reconcile'), operationId: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.command.invoke'), viewToken: id, args: extensionCommandArgsSchema.optional() }),
    z.strictObject({ ...envelope, type: z.literal('extension.command.confirm'), confirmToken: id, approve: z.boolean() }),
    z.strictObject({ ...envelope, type: z.literal('extension.command.reconcile'), operationId: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.schedule.focus'), viewToken: id }),
    z.strictObject({ ...envelope, type: z.literal('extension.install'), proposalId: id, fingerprint: id }),
    ...(['extension.enable', 'extension.disable', 'extension.remove'] as const).map((type) => z.strictObject({ ...envelope, type: z.literal(type), extensionId: id, expectedRevision: revision, fingerprint: id })),
    ...(['extension.cancel', 'extension.reconcile'] as const).map((type) => z.strictObject({ ...envelope, type: z.literal(type), operationId: id, expectedRevision: revision })),
    z.strictObject({ ...envelope, type: z.literal('agent.message'), target: agentTargetSchema, text: z.string().trim().min(1).max(8000) }),
    ...(['agent.interrupt', 'agent.stop-family'] as const).map((type) => z.strictObject({ ...envelope, type: z.literal(type), target: agentTargetSchema })),
    z.strictObject({ ...envelope, type: z.literal('team.task.update'), target: agentTargetSchema, taskId: id, expectedTaskRevision: revision, action: z.enum(['claim', 'release', 'complete', 'reopen']) }),
    z.strictObject({ ...envelope, type: z.literal('world.draft.sketch'), placeId: id, label: z.string().trim().min(1).max(80), note: z.string().max(400).optional() }),
    z.strictObject({ ...envelope, type: z.literal('world.draft.erase'), draftId: id }),
    z.strictObject({ ...envelope, type: z.literal('world.draft.commit'), draftId: id }),
    z.strictObject({ ...envelope, type: z.literal('world.seat.select'), seatActorId: id, channelId: id.optional() }),
    z.strictObject({ ...envelope, type: z.literal('world.seat.return_host') }),
    z.strictObject({ ...envelope, type: z.literal('world.channel.select'), channelId: id }),
    z.strictObject({ ...envelope, type: z.literal('world.break_slip.dismiss'), slipId: id }),
    z.strictObject({ ...envelope, type: z.literal('world.attendance.invite'), placeId: id }),
    z.strictObject({ ...envelope, type: z.literal('world.attendance.leave') }),
    z.strictObject({ ...envelope, type: z.literal('world.builtin_seeds.set'), enabled: z.boolean() }),
    z.strictObject({
      ...envelope,
      type: z.literal('message.send.scoped'),
      text: z.string().trim().min(1).max(20_000),
      draftKey: z.string().min(5).max(320),
      expectedAddressVersion: z.number().int().positive(),
      quotes: z.array(z.strictObject({
        refId: id,
        entityId: id,
        atTick: z.number().int().nonnegative(),
        stateRevision: z.number().int().positive(),
        pageDay: z.number().int().positive(),
        artifactVariant: z.string().min(1).max(80),
        labelAtCitation: z.string().min(1).max(120),
        placeLabel: z.string().max(80).optional(),
      })).max(8).optional(),
      seatActorId: id.optional(),
      channelId: id.optional(),
    }),
    z.strictObject({ ...envelope, type: z.literal('atelier.workspace.pick') }),
    z.strictObject({ ...envelope, type: z.literal('atelier.workspace.use_builtin') }),
    z.strictObject({ ...envelope, type: z.literal('atelier.workspace.disconnect') }),
    z.strictObject({ ...envelope, type: z.literal('atelier.studio.open') }),
    z.strictObject({ ...envelope, type: z.literal('atelier.mode.set'), mode: z.enum(['off', 'manual_stamp', 'daily_budget_auto']), dailyCap: z.number().int().min(1).max(100).optional() }),
    z.strictObject({ ...envelope, type: z.literal('atelier.external.confirm'), confirm: z.boolean() }),
    z.strictObject({
      ...envelope,
      type: z.literal('atelier.slot.render'),
      slotId: id,
      branchId: id.optional(),
      dayOfBook: z.number().int().positive().optional(),
      atTick: z.number().int().nonnegative().optional(),
      eventId: id.optional(),
      observerId: id.optional(),
    }),
    z.strictObject({
      ...envelope,
      type: z.literal('atelier.candidate.decide'),
      slotId: id,
      candidateId: id,
      decision: z.enum(['adopt', 'stash', 'reject']),
      solidifyDebut: z.boolean().optional(),
    }),
  ]
}
