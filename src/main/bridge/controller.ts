import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { worldPlaceIdSchema } from '../../shared/world-schema'
import { manualCapabilitiesSchema } from '../config/model-capabilities'
import type { AppCommand, AppEvent, AppSnapshot, CommandAck, DiagnosticsView, PublicErrorCode, RuntimeView, ClockView } from '../../shared'
import { DEFAULT_EXPRESSION, PROTOCOL_VERSION } from '../../shared'
import type { Clock } from '../clock'
import { deriveDaypart, type DaypartSchedule } from '../clock/daypart'
import type { SessionStore } from '../store/session'
import { commandHash } from '../journal/file'
import { planSchema } from '../pomodoro/schema'
import type { PomodoroService } from '../pomodoro/service'
import type { CampusService } from '../campus/service'
import { MAIL_SCENARIO_IDS } from '../../shared'
import { DOCUMENT_SCENARIO_IDS, type FileImportAck } from '../../shared'
import type { DocumentService } from '../documents/service'
import type { MemoryService } from '../memory/service'
import type { RecontinueService } from '../recontinue/service'
import type { ReplyFeedbackService } from '../feedback/service'
import type { McpService } from '../mcp/service'
import type { BackupService } from '../backup/service'
import type { QuillService } from '../gifts/quill'
import type { ModelSettingsService } from '../config/model-settings'
import { memorySettingsCommands, type MemorySettingsService } from '../config/memory-settings'
import type { ExtensionsService } from '../dsh/extensions'
import type { ExtensionPorts } from '../extensions/ports'
import type { ArtifactHub } from '../artifacts/hub'
import type { ArtifactProviderCommand } from '../../shared/artifact-providers'
import type { SkillsService } from '../dsh/skills'
import type { CollaborationPort } from '../dsh/collaboration'
import { agentAddressSchema } from '../dsh/identity'
import type { ProjectsService } from '../dsh/projects'
import type { ContinuousWorkService } from '../work/service'
import type { ContinuousWorkCommand } from '../../shared/continuity'
import { workCommandSchemas } from '../work/commands'
import type { VisualOrders } from '../world/atelier/orders'
import type { Visual04aService } from '../developer/visual-04a-service'
import type { IllustrationAlbum } from '../world/illustrations'
import type { WorldScenesService } from '../world/scenes'
import type { ContentPacksService } from '../world/content-packs'
import type { ContentPackCommand, ContentPackErrorCode } from '../../shared/content-packs'
import type { ExtensionError } from '../../shared/extension-contract'
import type { CompanionWindows, WindowSurface } from '../windows/companion'
import { aboutUserInput, applyProfile, characterNameInput, initialOnboarding, onboardingView, userNameInput } from '../onboarding/schema'
import { giftSpecSchema } from '../gifts/schema'
import type { GiftService } from '../gifts/service'
import type { LegacyFlowRecords } from '../legacy-flow/records'
import type { AttentionService } from '../attention/service'
import type { VoiceService } from '../voice/service'
import type { LifeService } from '../life/service'
import type { SleepService } from '../life/sleep'
import type { LifeWorkService } from '../life/work/service'
import type { WorldReadingService } from '../world/reading'
import type { DiaryService } from '../diary/service'
import type { NotificationsService } from '../notifications/service'
import { notificationRuleInput } from '../notifications/schema'
import type { CharacterService } from '../characters/service'
import type { HistoryPhotos } from '../history/photos'
import type { HistoryRecall } from '../history/recall'
import { recallAnchorSchema } from '../history/schema'
import type { OpticalMemoryService } from '../optical/service'
import { opticalTier } from '../optical/schema'
import { minecraftScopeSchema, type MinecraftService } from '../minecraft/service'
import type { MinecraftChat } from '../minecraft/chat'
import type { ResourceBudget } from '../resources/service'
import type { QuestionService } from '../questions/service'
import { answerInput, answersInput } from '../questions/schema'
import { writerAddressSchema } from '../../shared/book-writer'
import { createBookWriter } from './book-writer'
import type { AuthorityLab } from '../developer/authority-lab'
import { scheduleConflict } from '../world/schedule-truth'
import { v12CommandSchemas } from './v12-commands'

const envelope = { protocolVersion: z.literal(PROTOCOL_VERSION), requestId: z.string().min(1).max(128), epoch: z.string().min(1).max(128) }
const schema = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('recontinue.preview'), sessionId: z.string().min(1).max(128), messageId: z.string().min(1).max(128), revision: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('recontinue.commit'), previewId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('recontinue.undo'), operationId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('recontinue.cancel') }),
  // An approval's choice (`answer`) or her questions' answers (`answers`), never both; questions/service.ts checks them against the question.
  z.strictObject({ ...envelope, type: z.literal('question.answer'), questionId: z.string().uuid(), answer: answerInput.optional(), answers: answersInput.optional() })
    .refine((command) => (command.answer === undefined) !== (command.answers === undefined)),
  ...v12CommandSchemas(envelope),
  z.strictObject({ ...envelope, type: z.literal('writer.detach'), address: writerAddressSchema }),
  ...workCommandSchemas(envelope),
  z.strictObject({ ...envelope, type: z.literal('question.dismiss'), questionId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('project.pick') }),
  z.strictObject({ ...envelope, type: z.literal('project.select'), path: z.string().min(1).max(1024) }),
  z.strictObject({ ...envelope, type: z.literal('project.forget'), path: z.string().min(1).max(1024) }),
  z.strictObject({ ...envelope, type: z.literal('project.untrust'), path: z.string().min(1).max(1024) }),
  z.strictObject({ ...envelope, type: z.literal('companion.sleep'), sleeping: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('voice.set'), enabled: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('resources.configure'), dailyTotalUnits: z.number().int().min(10000).max(5_000_000), dailyAutonomousUnits: z.number().int().nonnegative().max(5_000_000) }).refine((value) => value.dailyAutonomousUnits <= value.dailyTotalUnits),
  z.strictObject({ ...envelope, type: z.literal('voice.stop'), utteranceId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('voice.playback'), utteranceId: z.string().uuid(), status: z.enum(['playing', 'ended', 'failed']) }),
  z.strictObject({ ...envelope, type: z.literal('minecraft.check'), serverId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('minecraft.start'), serverId: z.string().min(1).max(128), expectedPlayerUuid: z.string().uuid(), scope: minecraftScopeSchema }),
  z.strictObject({ ...envelope, type: z.literal('minecraft.stop') }),
  z.strictObject({ ...envelope, type: z.literal('developer.minecraft'), scenario: z.enum(['ready', 'chat', 'world-change', 'unsafe', 'unreachable']) }),
  z.strictObject({ ...envelope, type: z.literal('optical.configure') }),
  z.strictObject({ ...envelope, type: z.literal('optical.enable'), enabled: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('optical.encode'), sessionId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('optical.decode'), frameId: z.string().regex(/^[a-f0-9]{64}$/), tier: opticalTier }),
  z.strictObject({ ...envelope, type: z.literal('developer.life.seed') }),
  z.strictObject({ ...envelope, type: z.literal('life.work.start'), kind: z.enum(['read', 'write']) }),
  z.strictObject({ ...envelope, type: z.literal('life.work.pause'), workId: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...envelope, type: z.literal('life.work.resume'), workId: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...envelope, type: z.literal('life.work.open'), workId: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...envelope, type: z.literal('history.photo.capture') }),
  z.strictObject({ ...envelope, type: z.literal('history.recall'), address: writerAddressSchema.optional(), anchor: recallAnchorSchema, question: z.string().trim().min(1).max(4000) }),
  z.strictObject({ ...envelope, type: z.literal('character.import') }),
  z.strictObject({ ...envelope, type: z.literal('character.export') }),
  z.strictObject({ ...envelope, type: z.literal('character.select'), characterId: z.string().regex(/^(?:default-character|character:[a-f0-9]{64})$/) }),
  z.strictObject({ ...envelope, type: z.literal('notification.rule.add'), ...notificationRuleInput.shape }),
  z.strictObject({ ...envelope, type: z.literal('notification.rule.remove'), ruleId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('notification.rule.confirm'), ruleId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('notification.rule.discard'), ruleId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('diary.write') }),
  z.strictObject({ ...envelope, type: z.literal('room.open') }),
  z.strictObject({ ...envelope, type: z.literal('room.rebuild') }),
  z.strictObject({ ...envelope, type: z.literal('life.schedule'), schedule: z.enum(['auto', 'work', 'rest']) }),
  z.strictObject({ ...envelope, type: z.literal('life.propose'), place: worldPlaceIdSchema.optional() }),
  z.strictObject({ ...envelope, type: z.literal('life.depart'), outingId: z.string().max(100) }),
  z.strictObject({ ...envelope, type: z.literal('life.return') }),
  z.strictObject({ ...envelope, type: z.literal('context.reveal'), source: z.literal('mail'), ref: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('message.send'), address: writerAddressSchema.optional(), text: z.string().trim().min(1).max(20_000) }),
  z.strictObject({ ...envelope, type: z.literal('message.retry'), messageId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('reply.feedback'), messageId: z.string().min(1).max(128), verdict: z.enum(['good', 'bad']) }),
  z.strictObject({ ...envelope, type: z.literal('turn.stop'), taskId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('mode.set'), mode: z.enum(['work', 'quiet', 'rest']) }),
  z.strictObject({ ...envelope, type: z.literal('lights.set'), lightsOut: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('onboarding.profile'), userName: userNameInput.optional(), characterName: characterNameInput.optional(), aboutUser: aboutUserInput.optional() })
    .refine((value) => value.userName !== undefined || value.characterName !== undefined || value.aboutUser !== undefined),
  z.strictObject({ ...envelope, type: z.literal('onboarding.complete') }),
  z.strictObject({ ...envelope, type: z.literal('onboarding.reset') }),
  z.strictObject({ ...envelope, type: z.literal('gift.propose'), ...giftSpecSchema.shape }),
  z.strictObject({ ...envelope, type: z.literal('gift.accept'), giftId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('gift.start'), giftId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('gift.cancel'), giftId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('gift.open'), giftId: z.string().uuid() }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.start'), planId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.plan'), plan: planSchema }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.confirm'), planId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.discard'), planId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.resume') }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.pause') }),
  z.strictObject({ ...envelope, type: z.literal('pomodoro.stop') }),
  z.strictObject({ ...envelope, type: z.literal('mail.scan') }),
  z.strictObject({ ...envelope, type: z.literal('candidate.confirm'), candidateId: z.string().min(1).max(128), expectedRevision: z.number().int().positive().optional(), plannedCompletionIso: z.iso.datetime({ offset: true }).nullable().optional() }),
  z.strictObject({ ...envelope, type: z.literal('candidate.ignore'), candidateId: z.string().min(1).max(128), expectedRevision: z.number().int().positive().optional() }),
  z.strictObject({ ...envelope, type: z.literal('campus.export') }),
  z.strictObject({ ...envelope, type: z.literal('artifact.open'), artifactId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('backup.export') }),
  z.strictObject({ ...envelope, type: z.literal('backup.inspect') }),
  z.strictObject({ ...envelope, type: z.literal('backup.import') }),
  z.strictObject({ ...envelope, type: z.literal('backup.restore'), restoreId: z.string().min(1).max(128) }),
  z.strictObject({ ...envelope, type: z.literal('backup.cancel') }),
  z.strictObject({ ...envelope, type: z.literal('mcp.configure') }),
  z.strictObject({ ...envelope, type: z.literal('mcp.configure.path'), path: z.string().min(1).max(4096) }),
  z.strictObject({ ...envelope, type: z.literal('mcp.connect'), serverId: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...envelope, type: z.literal('mcp.disconnect'), serverId: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/) }),
  z.strictObject({ ...envelope, type: z.literal('models.configure') }),
  z.strictObject({ ...envelope, type: z.literal('models.provider.save'), slot: z.enum(['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy']), baseUrl: z.string().max(4096).default(''), model: z.string().max(256).default(''), apiKey: z.string().max(8192).optional() }),
  z.strictObject({ ...envelope, type: z.literal('models.provider.remove'), slot: z.enum(['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy']) }),
  z.strictObject({ ...envelope, type: z.literal('models.capabilities.save'), slot: z.enum(['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy']), modelRef: z.string().regex(/^[a-f0-9]{64}$/), capabilities: manualCapabilitiesSchema.nullable() }),
  z.strictObject({ ...envelope, type: z.literal('models.routing.set'), slot: z.enum(['background', 'privacy', 'work']), mode: z.enum(['follow-main', 'independent']) }),
  z.strictObject({ ...envelope, type: z.literal('models.effort.set'), role: z.enum(['chat', 'work']), effort: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).nullable() }),
  z.strictObject({ ...envelope, type: z.literal('models.probe'), slot: z.enum(['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy']) }),
  z.strictObject({ ...envelope, type: z.literal('models.service.save'), service: z.enum(['tts', 'rodin', 'image']), baseUrl: z.string().max(4096).default(''), model: z.string().max(256).default(''), apiKey: z.string().max(8192).optional(), voice: z.string().max(256).optional() }),
  z.strictObject({ ...envelope, type: z.literal('mail.configure'), host: z.string().max(256).default(''), port: z.number().int().min(1).max(65535).optional(), user: z.string().max(320).default(''), authCode: z.string().max(8192).optional() }),
  z.strictObject({ ...envelope, type: z.literal('window.mini') }),
  z.strictObject({ ...envelope, type: z.literal('window.expand') }),
  z.strictObject({ ...envelope, type: z.literal('window.book') }),
  z.strictObject({ ...envelope, type: z.literal('window.mini.hover'), over: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('window.mini.move'), dx: z.number().int().min(-10000).max(10000), dy: z.number().int().min(-10000).max(10000) }),
  z.strictObject({ ...envelope, type: z.literal('window.mini.moveBy'), dx: z.number().int().min(-10000).max(10000), dy: z.number().int().min(-10000).max(10000) }),
  z.strictObject({ ...envelope, type: z.literal('window.diagnostics.open') }),
  z.strictObject({ ...envelope, type: z.literal('privacy.set'), enabled: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('document.attachment'), attachmentId: z.string().max(128) }),
  z.strictObject({ ...envelope, type: z.literal('document.retry'), documentId: z.string().max(128) }),
  z.strictObject({ ...envelope, type: z.literal('document.cancel'), documentId: z.string().max(128) }),
  z.strictObject({ ...envelope, type: z.literal('developer.documents'), scenarioId: z.enum(DOCUMENT_SCENARIO_IDS) }),
  z.strictObject({ ...envelope, type: z.literal('developer.document.import'), fixtureId: z.enum(['assignment-pdf', 'notes-text', 'malformed-pdf', 'scanned-pdf']) }),
  z.strictObject({ ...envelope, type: z.literal('memory.extract') }),
  ...memorySettingsCommands.map(schema => schema.extend(envelope)),
  z.strictObject({ ...envelope, type: z.literal('memory.propose'), kind: z.enum(['remember', 'correct', 'forget']), targetId: z.string().min(1).max(128).optional(), expectedRevision: z.number().int().positive().optional(), content: z.string().min(1).max(2000).optional(), title: z.string().max(64).optional(), summary: z.string().max(150).optional() }),
  z.strictObject({ ...envelope, type: z.literal('memory.review'), operationId: z.string().min(1).max(128), approve: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('memory.fact.review'), id: z.string().min(1).max(128), expectedRevision: z.number().int().positive(), approve: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('memory.presentation'), id: z.string().min(1).max(128), expectedRevision: z.number().int().positive(), title: z.string().max(64), summary: z.string().max(150), pinned: z.boolean(), pinOrder: z.number().int().min(0).max(10000) }),
  z.strictObject({ ...envelope, type: z.literal('memory.consolidate') }),
  z.strictObject({ ...envelope, type: z.literal('context.compact') }),
  z.strictObject({ ...envelope, type: z.literal('session.rollover') }),
  z.strictObject({ ...envelope, type: z.literal('developer.memory'), scenarioId: z.enum(['ready', 'failure', 'invalid']) }),
  z.strictObject({ ...envelope, type: z.literal('plugin.install'), path: z.string().min(1).max(4096) }),
  z.strictObject({ ...envelope, type: z.literal('plugin.enable'), pluginId: z.string().min(1).max(64), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...envelope, type: z.literal('plugin.disable'), pluginId: z.string().min(1).max(64) }),
  z.strictObject({ ...envelope, type: z.literal('plugin.privacy.set'), pluginId: z.string().min(1).max(64), privacy: z.enum(['none', 'optional', 'always']) }),
  z.strictObject({ ...envelope, type: z.literal('developer.set'), enabled: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal('developer.book.mention') }),
  z.strictObject({ ...envelope, type: z.literal('developer.clock'), nowMs: z.number().int().min(0).max(8_640_000_000_000_000).optional(), rate: z.number().min(0.01).max(3600).optional(), frozen: z.boolean().optional() }),
  z.strictObject({ ...envelope, type: z.literal('developer.scenario'), scenarioId: z.enum(['empty', 'clock-tool', 'pomodoro-demo']) }),
  z.strictObject({ ...envelope, type: z.literal('developer.mailbox'), scenarioId: z.enum(MAIL_SCENARIO_IDS) }),
  z.strictObject({ ...envelope, type: z.literal('app.restart') }),
])

export interface RuntimePort {
  view(): RuntimeView
  clockView?(): Pick<ClockView, 'rate' | 'frozen'>
  dispatch(command: AppCommand): PublicErrorCode | undefined
  stateChanged?(command: AppCommand): void
}

export function createAppController(clock: Clock, daypartSchedule?: DaypartSchedule, store?: SessionStore, options: { booth?: boolean } = {}) {
  const listeners = new Set<(event: AppEvent) => void>()
  let documents: DocumentService | undefined
  let memory: MemoryService | undefined
  let recontinue: RecontinueService | undefined
  let replyFeedback: ReplyFeedbackService | undefined
  let mcp: McpService | undefined
  let backup: BackupService | undefined
  let quill: QuillService | undefined
  let diagnostics: (() => DiagnosticsView) | undefined
  let modelSettings: ModelSettingsService | undefined
  let memorySettings: MemorySettingsService | undefined
  let extensions: ExtensionsService | undefined
  let extensionPorts: ExtensionPorts | undefined
  let artifactHub: ArtifactHub | undefined
  let visualOrders: VisualOrders | undefined
  let visualAtelier: Visual04aService | undefined
  let album: IllustrationAlbum | undefined
  let worldScenes: WorldScenesService | undefined
  let contentPacks: ContentPacksService | undefined
  let skills: SkillsService | undefined
  let collaboration: CollaborationPort | undefined
  let projects: ProjectsService | undefined
  let continuousWork: ContinuousWorkService | undefined
  let windows: CompanionWindows | undefined
  let gifts: GiftService | undefined
  let legacyFlows: LegacyFlowRecords | undefined
  let attention: AttentionService | undefined
  let revealContext: ((command: Extract<AppCommand, { type: 'context.reveal' }>, signature: string) => PublicErrorCode | undefined) | undefined
  let voice: VoiceService | undefined
  let resources: ResourceBudget | undefined
  let questions: QuestionService | undefined
  let life: LifeService | undefined
  let sleep: SleepService | undefined
  let lifeWork: LifeWorkService | undefined
  let worldReading: WorldReadingService | undefined
  let diary: DiaryService | undefined
  let notifications: NotificationsService | undefined
  let character: CharacterService | undefined
  let photos: HistoryPhotos | undefined
  let recall: HistoryRecall | undefined
  let optical: OpticalMemoryService | undefined
  let minecraft: MinecraftService | undefined
  let minecraftChat: MinecraftChat | undefined
  let gameScenario: ((scenario: Extract<AppCommand, { type: 'developer.minecraft' }>['scenario']) => void) | undefined
  let room: { open(): void; rebuild(): void } | undefined
  const requests = new Map<string, { signature: string; ack: CommandAck; client?: string }>()
  const snapshot: AppSnapshot = {
    protocolVersion: PROTOCOL_VERSION, epoch: randomUUID(), revision: 0, onboarding: onboardingView(store?.projection().onboarding ?? initialOnboarding(), !!options.booth),
    scope: { userId: 'local-user', characterId: 'default-character', sessionId: randomUUID() },
    clock: { nowMs: clock.nowMs(), timeZone: 'Asia/Shanghai', rate: 1, frozen: false },
    companion: { mode: 'rest', lightsOut: false, locationId: 'room', pose: 'facing-user', expression: DEFAULT_EXPRESSION,
      daypart: deriveDaypart(clock.nowMs(), daypartSchedule), mailboxUnseen: 0 },
    pomodoro: { phase: 'idle', status: 'idle', remainingMs: 0, endsAtMs: null, focusIndex: 0, phaseDurationMs: 0, plannedCount: 0 },
    task: null, messages: [], activities: [], candidates: [], deliveries: [],
    capabilities: (['chat', 'pomodoro', 'mail', 'privacy', 'memory', 'backup', 'mcp', 'rodin'] as const).map((id) => ({
      id, status: 'unavailable' as const, source: 'none' as const,
    })),
    privacy: { mode: 'follow-main', fileFilteringEnabled: false },
  }
  if (store) {
    const saved = store.projection()
    snapshot.scope = saved.scope
    snapshot.companion.mode = saved.mode
    snapshot.companion.lightsOut = saved.lightsOut
    snapshot.companion.sleeping = saved.sleeping
    snapshot.messages = saved.messages
    snapshot.activities = saved.activities
    snapshot.task = saved.task
    if (saved.degraded) snapshot.degraded = saved.degraded
    snapshot.pomodoro = saved.pomodoro
    for (const request of saved.requests.slice(-1000)) requests.set(request.requestId, { signature: request.commandHash,
      ack: { protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, epoch: snapshot.epoch, status: 'accepted' } })
  }
  const updatePose = () => { snapshot.companion.pose = attention?.view().pose ?? (snapshot.companion.sleeping ? 'sleeping' : { work: 'desk-computer', quiet: 'desk-writing', rest: 'facing-user' }[snapshot.companion.mode]) }
  updatePose()
  let execution: { source: 'real' | 'fake'; send(text: string, requestId: string, hash: string, extra?: Record<string, unknown> | null): void; turnBusy?(): boolean; stop(id: string): boolean; stateChanged(): void } | undefined
  let executionReady = false
  let runtime: RuntimePort | undefined
  let pomodoro: PomodoroService | undefined
  let timerReady: (() => boolean) | undefined
  let campus: CampusService | undefined
  let authority: AuthorityLab | undefined
  const writer = createBookWriter(() => ({
    scope: store?.scope ?? snapshot.scope,
    epoch: snapshot.epoch,
    branch: JSON.stringify([snapshot.recontinue?.versions.map(row => [row.operationId, row.undone]) ?? [], authority?.device()]),
    project: projects?.current() ?? '',
    game: minecraft?.active(),
    readable: id => documents?.canReadSource(id) ?? false,
  }))
  const readProjection = () => {
    if (!store) return
    const view = store.projection()
    if (snapshot.scope.sessionId !== view.scope.sessionId) { snapshot.epoch = randomUUID(); snapshot.revision = 0; requests.clear(); snapshot.scope = view.scope }
    snapshot.companion.mode = view.mode; snapshot.companion.lightsOut = view.lightsOut; snapshot.companion.sleeping = view.sleeping
    snapshot.onboarding = onboardingView(view.onboarding, !!options.booth)
    snapshot.messages = view.messages; snapshot.activities = view.activities; snapshot.task = view.task
    if (view.degraded) snapshot.degraded = view.degraded; else delete snapshot.degraded
    snapshot.pomodoro = pomodoro?.read() ?? view.pomodoro
    updatePose()
  }
  const notify = (reason: AppEvent['reason'], requestId?: string, occurredAtMs = snapshot.clock.nowMs) => {
    const event: AppEvent = { protocolVersion: PROTOCOL_VERSION, epoch: snapshot.epoch, revision: snapshot.revision,
      occurredAtMs, type: 'state.snapshot', reason, snapshot: structuredClone(snapshot), ...(requestId ? { requestId } : {}) }
    for (const listener of listeners) listener(event)
  }
  const publish = (reason: AppEvent['reason'], requestId?: string) => {
    snapshot.revision++
    snapshot.clock.nowMs = clock.nowMs()
    if (attention) { snapshot.attention = attention.view(); updatePose() }
    if (runtime) { snapshot.runtime = runtime.view(); Object.assign(snapshot.clock, runtime.clockView?.()) }
    if (campus) {
      snapshot.mailbox = campus.view(); snapshot.candidates = campus.candidates(); snapshot.deliveries = campus.deliveries()
      const status = snapshot.mailbox.status
      snapshot.companion.mailboxUnseen = snapshot.mailbox.pendingReviewCount
      snapshot.privacy.mode = campus.privacyMode()
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'mail' ? { id: 'mail', source: snapshot.mailbox!.source,
        status: status === 'blocked' || status === 'failed' ? 'failed' : status === 'disabled' ? 'unavailable' : 'ready', ...(snapshot.mailbox!.error ? { error: snapshot.mailbox!.error } : {}) }
        : item.id === 'privacy' ? { id: 'privacy', source: campus!.privacyStatus() === 'unconfigured' ? 'none' : snapshot.mailbox!.source, status: campus!.privacyStatus() } : item)
    }
    if (documents) {
      snapshot.documents = documents.view()
      snapshot.privacy.fileFilteringEnabled = documents.filteringEnabled()
      snapshot.deliveries = [...(campus?.deliveries() ?? []), ...documents.deliveries()]
    }
    if (memory) {
      snapshot.memory = memory.view(); snapshot.session = memory.sessionView()
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'memory' ? { id: 'memory', source: snapshot.memory!.source,
        status: snapshot.memory!.status === 'unconfigured' ? 'unconfigured' : snapshot.memory!.status === 'failed' ? 'failed' : 'ready', ...(snapshot.memory!.error ? { error: snapshot.memory!.error } : {}) } : item)
    }
    if (recontinue) snapshot.recontinue = recontinue.view()
    if (pomodoro) {
      snapshot.pomodoro = pomodoro.read()
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'pomodoro' ? { ...item, status: timerReady?.() ? 'ready' : 'unavailable' } : item)
    }
    if (mcp) {
      snapshot.mcp = mcp.view()
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'mcp' ? { id: 'mcp', status: snapshot.mcp!.servers.some((server) => server.status === 'ready') ? 'ready' : snapshot.mcp!.servers.some((server) => server.status === 'connecting') ? 'connecting' : snapshot.mcp!.error || snapshot.mcp!.servers.some((server) => server.status === 'failed') ? 'failed' : 'unconfigured', source: snapshot.mcp!.servers.some((server) => server.source === 'fake') ? 'fake' : snapshot.mcp!.servers.length ? 'real' : 'none' } : item)
    }
    if (backup) {
      snapshot.backup = backup.view()
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'backup' ? { id: 'backup', status: snapshot.backup!.status === 'failed' ? 'failed' : 'ready', source: 'real' } : item)
    }
    if (quill) snapshot.quill = quill.read()
    if (gifts) { snapshot.gifts = gifts.view(); snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'rodin' ? { ...item, status: snapshot.gifts!.configured ? 'ready' : 'unconfigured', source: snapshot.gifts!.items.at(-1)?.source ?? 'none' } : item) }
    if (legacyFlows) { const sessions = legacyFlows.sessions(); if (sessions.length) snapshot.legacyFlows = sessions }
    if (life) { snapshot.life = { ...life.view(), story: life.story?.(), ...(worldReading ? { readings: worldReading.view() } : {}) }; snapshot.world = life.world.view(); snapshot.companion.locationId = snapshot.life.locationId }
    if (contentPacks) snapshot.contentPacks = contentPacks.view(snapshot.life)
    if (diary) snapshot.diary = diary.view()
    if (notifications) snapshot.notifications = notifications.view()
    if (character) snapshot.characterPack = character.view()
    if (photos) snapshot.history = { ...photos.view(), recall: recall?.view() ?? { status: 'idle' } }
    if (optical) snapshot.opticalMemory = optical.view()
    if (voice) snapshot.voice = voice.view()
    if (resources) snapshot.resources = resources.view()
    const question = questions?.view(); if (question) snapshot.question = question; else delete snapshot.question
    if (minecraft) {
      snapshot.minecraft = minecraft.view()
      if (minecraft.active() && minecraftChat) { const game = minecraftChat.view(); snapshot.messages = [...game.messages]; snapshot.activities = [...game.activities]; snapshot.task = game.task }
    }
    if (modelSettings) snapshot.modelSettings = modelSettings.view()
    if (memorySettings) snapshot.memorySettings = memorySettings.view()
    if (extensions) snapshot.extensions = extensions.view()
    if (extensionPorts) snapshot.extensionPorts = extensionPorts.view()
    if (artifactHub) snapshot.artifactProviders = artifactHub.view()
    if (worldScenes) snapshot.worldScenes = worldScenes.view()
    if (skills) snapshot.skills = skills.view()
    if (collaboration) snapshot.collaboration = collaboration.view(); else delete snapshot.collaboration
    if (projects) snapshot.work = projects.view(); else delete snapshot.work
    if (continuousWork) snapshot.continuousWorks = continuousWork.view(); else delete snapshot.continuousWorks
    if (windows) snapshot.windows = windows.view()
    snapshot.companion.daypart = deriveDaypart(snapshot.clock.nowMs, daypartSchedule)
    const activeOuting = snapshot.life?.outings.findLast(outing => outing.status === 'away' && outing.place === snapshot.companion.locationId)
    const observedDetailIds = activeOuting?.visit?.details
      .filter(detail => detail.atMs <= snapshot.clock.nowMs)
      .map(detail => detail.templateId)
    snapshot.companion.awayArt = life?.world.artForPlace(snapshot.companion.locationId, snapshot.companion.daypart, activeOuting?.worldId, observedDetailIds) ?? null
    snapshot.companion.awayAnimation = life?.world.animationForPlace(
      snapshot.companion.locationId,
      snapshot.companion.daypart,
      activeOuting?.worldId,
      snapshot.companion.awayArt?.key ?? null,
    ) ?? null
    notify(reason, requestId)
  }
  const reject = (requestId: string, code: PublicErrorCode): CommandAck => ({
    protocolVersion: PROTOCOL_VERSION, requestId, epoch: snapshot.epoch, status: 'rejected', error: { code, retryable: false },
  })
  const dispatch = (input: unknown, surface: WindowSurface = 'book', client?: string): CommandAck => {
    const parsed = schema.safeParse(input)
    if (!parsed.success) return reject('invalid', 'invalid-command')
    // The schema checks each command's shape; an answer's two forms are told apart by the field it has.
    const command = parsed.data as AppCommand
    if (command.epoch !== snapshot.epoch) return reject(command.requestId, 'stale-epoch')
    if (command.type.startsWith('recontinue.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (recontinue?.busy()) return reject(command.requestId, 'unavailable')
    if (/^(extension\.|skills\.|agent\.|team\.)/.test(command.type) && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if ((command.type.startsWith('provider.') || command.type === 'artifact.hide' || command.type === 'artifact.show') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (surface === 'diagnostics' || (command.type === 'window.mini.hover' || command.type === 'window.mini.move' || command.type === 'window.mini.moveBy') && surface !== 'mini') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('onboarding.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type === 'context.reveal' && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('voice.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('resources.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('question.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('project.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('work.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type === 'companion.sleep' && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if ((command.type.startsWith('room.') || command.type === 'diary.write') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('notification.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if ((command.type.startsWith('candidate.') || command.type === 'campus.export' || command.type.startsWith('mail.')) && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('character.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('history.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (['memory.propose', 'memory.review', 'memory.fact.review', 'memory.presentation'].includes(command.type) && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('memory.settings.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('optical.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if ((command.type.startsWith('minecraft.') || command.type === 'developer.minecraft') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if ((command.type.startsWith('life.work.') || command.type === 'developer.life.seed') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('world.reading.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('world.scenes.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type.startsWith('content.pack.') && surface !== 'book') return reject(command.requestId, 'permission-denied')
    if (command.type === 'onboarding.reset' && options.booth) return reject(command.requestId, 'permission-denied')
    const privateWindow = command.type.startsWith('developer.authority.') ||
      command.type === 'writer.detach' || command.type === 'illustration.page' || command.type === 'illustration.decide' ||
      command.type === 'developer.visual.order' || command.type === 'developer.visual.disable' ||
      command.type.startsWith('developer.visual04a.') ||
      (command.type === 'message.send' || command.type === 'history.recall') && !!command.address
    if (privateWindow && (surface !== 'book' || !client)) return reject(command.requestId, 'permission-denied')
    // The borrower has no application bridge. Also stop queued writer sends
    // and approvals from the previous seat, including legacy sends without an address.
    if (authority && !authority.available() &&
      ((command.type === 'message.send' || command.type === 'history.recall') && !command.address ||
        command.type === 'question.answer' && questions?.view()?.id !== command.questionId)) return reject(command.requestId, 'stale-candidate')
    const signature = commandHash(command)
    const prior = requests.get(command.requestId)
    if (prior && privateWindow && prior.client !== client) return reject(command.requestId, 'stale-candidate')
    if (prior) return prior.signature === signature ? structuredClone(prior.ack) : reject(command.requestId, 'invalid-command')
    if (backup?.isBusy() || (modelSettings?.isBusy() || memorySettings?.isBusy()) && !command.type.startsWith('window.') && !['turn.stop', 'lights.set'].includes(command.type)) return reject(command.requestId, 'unavailable')
    if (minecraft?.active() && !['message.send', 'writer.detach', 'turn.stop', 'lights.set', 'mode.set', 'mcp.disconnect', 'developer.minecraft'].includes(command.type)
      && !command.type.startsWith('minecraft.') && !command.type.startsWith('window.') && !command.type.startsWith('pomodoro.')) return reject(command.requestId, 'unavailable')
    // Reading or filing a plate only changes the per-window projection.
    // Do not tick other services or rebuild every panel of a long book.
    const albumOnly = command.type === 'illustration.page' || command.type === 'illustration.decide'
    let attached: readonly string[] = []
    if (command.type === 'message.send' || command.type === 'history.recall') {
      const addressed = command.address
      if (addressed && (!client || surface !== 'book' || !writer.matches(client, addressed))) return reject(command.requestId, 'stale-candidate')
      const current = client && surface === 'book' ? writer.view(client) : undefined
      if (current?.documentIds.length) {
        if (!addressed || !current.available || command.type === 'history.recall' || minecraft?.active()) return reject(command.requestId, 'source-blocked')
        if (execution?.turnBusy?.()) return reject(command.requestId, 'unavailable')
        attached = current.documentIds
      }
    }
    let ack: CommandAck
    // A deliberate conversation/work request is user presence. Window telemetry and
    // background ticks do not wake her; lights remain an independent pause switch.
    if (!snapshot.companion.lightsOut && (['message.send', 'history.recall', 'pomodoro.start', 'pomodoro.resume', 'life.work.start', 'life.work.resume', 'world.reading.bind', 'world.reading.read', 'minecraft.start', 'life.depart'].includes(command.type)
      || command.type === 'mode.set' && command.mode !== 'rest' || command.type === 'life.schedule' && command.schedule === 'work')) sleep?.wake()
    if (command.type === 'companion.sleep' && sleep) {
      const error = sleep.set(command.sleeping, 'user', { requestId: command.requestId, commandHash: signature }); readProjection()
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('mode', command.requestId); execution?.stateChanged()
    } else if (command.type.startsWith('question.') && questions) {
      const error = questions.dispatch(command, signature); readProjection()
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (command.type === 'resources.configure' && resources) {
      const error = resources.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (command.type.startsWith('voice.') && voice) {
      const error = voice.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (command.type.startsWith('minecraft.') && minecraft) {
      const error = command.type === 'minecraft.start' && !minecraftChat?.ready() ? 'not-configured' : minecraft.dispatch(command)
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (command.type === 'developer.authority.seat' || command.type === 'developer.authority.say' || command.type === 'developer.authority.stop') {
      try {
        ack = client && authority?.command(command, client)
          ? { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
          : reject(command.requestId, authority ? 'stale-candidate' : 'permission-denied')
      } catch { ack = reject(command.requestId, 'unavailable') }
      publish('mode', command.requestId)
    } else if (command.type === 'writer.detach') {
      ack = surface === 'book' && client && writer.detach(client, command.address)
        ? { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        : reject(command.requestId, 'stale-candidate')
      publish('task', command.requestId)
    } else if (command.type === 'developer.visual.order' || command.type === 'developer.visual.disable') {
      ack = surface === 'book' && client && visualOrders?.command(command)
        ? { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        : reject(command.requestId, 'permission-denied')
      publish('mode', command.requestId)
    } else if (command.type.startsWith('developer.visual04a.')) {
      ack = surface === 'book' && client && visualAtelier?.command(command as Extract<AppCommand, { type: `developer.visual04a.${string}` }>, client)
        ? { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        : reject(command.requestId, 'permission-denied')
      publish('mode', command.requestId)
    } else if (command.type === 'developer.book.mention') {
      if (surface !== 'book' || runtime?.view().developer.mode !== 'developer' || !life?.mentionBook) return reject(command.requestId, 'permission-denied')
      if (!life.mentionBook()) return reject(command.requestId, 'unavailable')
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('mode', command.requestId)
    } else if (command.type === 'developer.minecraft') {
      if (!gameScenario) return reject(command.requestId, 'permission-denied'); gameScenario(command.scenario); minecraft?.stateChanged()
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (minecraft?.active() && command.type === 'message.send') {
      if (!minecraftChat || minecraft.view().status !== 'playing' || surface !== 'book') return reject(command.requestId, 'unavailable')
      try { minecraftChat.send(command.text, command.requestId, signature) } catch { return reject(command.requestId, 'unavailable') }
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (minecraft?.active() && command.type === 'turn.stop') {
      if (!minecraftChat?.stop(command.taskId)) return reject(command.requestId, 'invalid-command'); void minecraft.stop()
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (command.type === 'onboarding.profile' || command.type === 'onboarding.complete' || command.type === 'onboarding.reset') {
      const current = snapshot.onboarding ?? initialOnboarding()
      const view = command.type === 'onboarding.profile' ? applyProfile(current, command)
        : command.type === 'onboarding.complete' ? { ...current, status: 'completed' as const, completedAtMs: current.status === 'completed' ? current.completedAtMs : clock.nowMs() }
          : { ...current, status: 'needed' as const, completedAtMs: null }
      try { store?.append({ type: 'onboarding/state', view, cause: command.type === 'onboarding.profile' ? 'profile' : command.type === 'onboarding.complete' ? 'completed' : 'reset', requestId: command.requestId, commandHash: signature }) }
      catch { return reject(command.requestId, 'internal') }
      snapshot.onboarding = onboardingView(view, !!options.booth)
      publish('connection', command.requestId)
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (command.type === 'mode.set') {
      try { store?.append({ type: 'companion/mode', mode: command.mode, requestId: command.requestId, commandHash: signature }) }
      catch { return reject(command.requestId, 'internal') }
      snapshot.companion.mode = command.mode
      lifeWork?.foreground()
      worldReading?.foreground()
      life?.reconcile()
      pomodoro?.stateChanged(command)
      campus?.stateChanged()
      documents?.stateChanged()
      memory?.stateChanged()
      runtime?.stateChanged?.(command)
      readProjection()
      updatePose()
      publish('mode', command.requestId)
      execution?.stateChanged()
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (command.type === 'lights.set') {
      try { store?.append({ type: 'companion/lights', lightsOut: command.lightsOut, requestId: command.requestId, commandHash: signature }) }
      catch { return reject(command.requestId, 'internal') }
      snapshot.companion.lightsOut = command.lightsOut
      optical?.foreground()
      lifeWork?.foreground()
      if (command.lightsOut) { worldReading?.retireConversation(); visualAtelier?.pauseForBackup() }
      else { worldReading?.foreground(); visualAtelier?.resumeAfterBackup() }
      life?.reconcile()
      gifts?.stateChanged()
      diary?.foreground()
      pomodoro?.stateChanged(command)
      campus?.stateChanged()
      documents?.stateChanged()
      memory?.stateChanged()
      runtime?.stateChanged?.(command)
      readProjection()
      updatePose()
      publish('mode', command.requestId)
      execution?.stateChanged()
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (memorySettings && command.type.startsWith('memory.settings.')) {
      try { const error = memorySettings.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (replyFeedback && command.type === 'reply.feedback') {
      const error = replyFeedback.dispatch(command)
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('message', command.requestId)
    } else if (recontinue && command.type === 'message.retry') {
      const error = recontinue.retry(command.messageId)
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('task', command.requestId)
    } else if (recontinue && command.type.startsWith('recontinue.')) {
      const error = recontinue.dispatch(command)
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('task', command.requestId)
    } else if (memory && (command.type.startsWith('memory.') || command.type === 'context.compact' || command.type === 'session.rollover' || command.type === 'developer.memory' || command.type === 'message.send' && command.text === '/compact')) {
      try { const error = memory.dispatch(command.type === 'message.send' ? { ...command, type: 'context.compact' } : command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (documents && command.type === 'message.send' && /^\/privacy(?:\s+(?:on|off))?$/i.test(command.text)) {
      const value = command.text.trim().split(/\s+/)[1]?.toLowerCase()
      try { const error = documents.dispatch({ ...command, type: 'privacy.set', enabled: value ? value === 'on' : !documents.filteringEnabled() }); if (!error) worldReading?.retireConversation(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (documents && (command.type === 'privacy.set' || command.type.startsWith('document.') || command.type === 'developer.documents' || command.type === 'developer.document.import' || (command.type === 'artifact.open' && documents.ownsArtifact(command.artifactId)))) {
      try { const error = command.type === 'artifact.open' ? documents.openArtifact(command.artifactId) : documents.dispatch(command); if (!error && command.type === 'privacy.set') worldReading?.retireConversation(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (optical && command.type.startsWith('optical.')) {
      try { const error = optical.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (revealContext && command.type === 'context.reveal') {
      const error = revealContext(command, signature)
      ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('task', command.requestId)
    } else if (recall && command.type === 'history.recall') {
      const error = recall.request(command.anchor, command.question, command.requestId, signature); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (photos && command.type === 'history.photo.capture') {
      const error = photos.capture(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (character && command.type.startsWith('character.')) {
      const error = character.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (notifications && command.type.startsWith('notification.')) {
      const error = notifications.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (diary && command.type === 'diary.write') {
      const error = diary.canWrite(true); if (!error) void diary.write(true); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (room && (command.type === 'room.open' || command.type === 'room.rebuild')) {
      try { if (command.type === 'room.open') room.open(); else room.rebuild(); ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' } } catch { ack = reject(command.requestId, 'internal') }
    } else if (lifeWork && (command.type.startsWith('life.work.') || command.type === 'developer.life.seed')) {
      try { const error = lifeWork.dispatch(command); life?.reconcile(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (worldReading && command.type.startsWith('world.reading.')) {
      try { const error = worldReading.dispatch(command); life?.reconcile(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('mode', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (albumOnly) {
      ack = surface === 'book' && client && album?.command(command, client)
        ? { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        : reject(command.requestId, 'permission-denied')
      snapshot.revision++
      notify('mode', command.requestId, clock.nowMs())
    } else if (command.type.startsWith('world.scenes.')) {
      const mapSceneError = (code: ExtensionError): PublicErrorCode => code === 'stale-version' ? 'stale-epoch'
        : code === 'invalid' ? 'invalid-command'
          : code === 'quota-exhausted' ? 'quota-exhausted'
            : code === 'inactive' || code === 'unavailable' || code === 'busy' || code === 'timeout' || code === 'rhythm-deferred' ? 'unavailable'
              : 'permission-denied'
      const input = Object.fromEntries(Object.entries(command).filter(([key]) => !['protocolVersion', 'requestId', 'epoch'].includes(key)))
      const error = !worldScenes || !client ? 'permission-denied' : worldScenes.command(input, client)
      ack = error ? reject(command.requestId, mapSceneError(error)) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
      publish('mode', command.requestId)
    } else if (contentPacks && command.type.startsWith('content.pack.')) {
      const mapPackError = (code: ContentPackErrorCode): PublicErrorCode => code === 'permission-denied' ? 'permission-denied'
        : code === 'pack-not-found' ? 'invalid-command'
          : 'unavailable'
      try {
        const input = Object.fromEntries(
          Object.entries(command).filter(([key]) => !['protocolVersion', 'requestId', 'epoch'].includes(key)),
        ) as ContentPackCommand
        const error = contentPacks.dispatch(input)
        if (!error) { life?.reconcile(); worldScenes?.reconcile() }
        ack = error ? reject(command.requestId, mapPackError(error)) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        publish('mode', command.requestId)
      } catch {
        ack = reject(command.requestId, 'internal')
      }
    } else if (life && command.type.startsWith('life.')) {
      lifeWork?.foreground(); worldReading?.foreground()
      const error = life.dispatch(command); if (!error) worldScenes?.reconcile(); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('mode', command.requestId)
    } else if (gifts && command.type.startsWith('gift.')) {
      try { const error = gifts.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (windows && command.type.startsWith('window.')) {
      try { const error = windows.dispatch(command, surface); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('mode', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (command.type.startsWith('provider.') || command.type === 'artifact.hide' || command.type === 'artifact.show') {
      const input = Object.fromEntries(Object.entries(command).filter(([key]) => !['protocolVersion', 'requestId', 'epoch'].includes(key))) as ArtifactProviderCommand
      const error = !artifactHub || !client ? 'permission-denied' : artifactHub.command(input, client)
      ack = error ? reject(command.requestId, 'permission-denied') : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (command.type === 'extension.event.presented' || command.type === 'extension.decision.presented' || command.type === 'extension.decision.choose' || command.type === 'extension.decision.reconcile' || command.type === 'extension.schedule.focus' || command.type === 'extension.command.invoke' || command.type === 'extension.command.confirm' || command.type === 'extension.command.reconcile') {
      const error = !extensionPorts || !client ? 'permission-denied' : command.type === 'extension.event.presented' ? extensionPorts.presented(command.viewToken, client)
        : command.type === 'extension.decision.presented' ? extensionPorts.decisionPresented(command.viewToken, client)
        : command.type === 'extension.decision.choose' ? extensionPorts.decisionChoose(command.viewToken, client, command.optionKey)
        : command.type === 'extension.decision.reconcile' ? extensionPorts.decisionReconcile(command.operationId)
        : command.type === 'extension.command.invoke' ? extensionPorts.commandInvoke(command.viewToken, command.args, client)
        : command.type === 'extension.command.confirm' ? extensionPorts.commandConfirm(command.confirmToken, command.approve, client)
        : command.type === 'extension.command.reconcile' ? extensionPorts.commandReconcile(command.operationId)
        : extensionPorts.focus(command.viewToken, client)
      ack = error ? reject(command.requestId, 'permission-denied') : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId)
    } else if (extensions && command.type.startsWith('extension.')) {
      try { const error = extensions.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (skills && command.type.startsWith('skills.')) {
      try { const error = skills.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (collaboration && /^(agent\.|team\.)/.test(command.type)) {
      try { const error = collaboration.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (continuousWork && command.type.startsWith('work.')) {
      const input = Object.fromEntries(Object.entries(command).filter(([key]) => !['protocolVersion', 'requestId', 'epoch'].includes(key)))
      const result = continuousWork.dispatch(input as ContinuousWorkCommand, `command:${command.requestId}`)
      ack = result.error ? reject(command.requestId, result.error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId)
    } else if (projects && command.type.startsWith('project.')) {
      try { const error = projects.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (modelSettings && (command.type.startsWith('models.') || command.type === 'mail.configure')) {
      try { const error = modelSettings.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (backup && command.type.startsWith('backup.')) {
      try { const error = backup.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('task', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (mcp && command.type.startsWith('mcp.')) {
      try { const error = mcp.dispatch(command); ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }; publish('connection', command.requestId) }
      catch { ack = reject(command.requestId, 'internal') }
    } else if (command.type === 'message.send' && execution && executionReady && !snapshot.companion.lightsOut) {
      try {
        voice?.interrupt()
        if (attached.length && client && command.address) {
          execution.send(command.text, command.requestId, signature, { attachedDocumentIds: attached })
          writer.detach(client, command.address)
          publish('task', command.requestId)
        } else execution.send(command.text, command.requestId, signature)
      }
      catch { return reject(command.requestId, 'internal') }
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (command.type === 'turn.stop' && execution) {
      if (!execution.stop(command.taskId)) return reject(command.requestId, 'invalid-command')
      ack = { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
    } else if (campus && (command.type.startsWith('candidate.') || command.type === 'mail.scan' || command.type === 'campus.export' || command.type === 'artifact.open' || command.type === 'developer.mailbox')) {
      try {
        const error = campus.dispatch(command)
        ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        publish('task', command.requestId)
      } catch { ack = reject(command.requestId, 'internal') }
    } else if (pomodoro && command.type.startsWith('pomodoro.')) {
      try {
        const error = timerReady?.() ? pomodoro.dispatch(command) : 'unavailable'
        ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        readProjection(); publish('timer', command.requestId)
      } catch { ack = reject(command.requestId, 'internal') }
    } else if (runtime && (command.type.startsWith('plugin.') || command.type.startsWith('developer.') || command.type === 'app.restart')) {
      try {
        const error = runtime.dispatch(command)
        ack = error ? reject(command.requestId, error) : { protocolVersion: PROTOCOL_VERSION, requestId: command.requestId, epoch: snapshot.epoch, status: 'accepted' }
        publish('connection', command.requestId)
      } catch { ack = reject(command.requestId, 'internal') }
    } else {
      ack = reject(command.requestId, command.type === 'privacy.set' ? 'privacy-unavailable' : command.type === 'message.send' && execution && !snapshot.companion.lightsOut ? 'not-configured' : 'unavailable')
    }
    if (!albumOnly) {
      minecraft?.stateChanged()
      voice?.stateChanged()
      questions?.stateChanged()
      continuousWork?.stateChanged()
      artifactHub?.stateChanged()
    }
    requests.set(command.requestId, { signature, ack, ...(privateWindow ? { client } : {}) })
    if (requests.size > 1000) requests.delete(requests.keys().next().value!)
    return structuredClone(ack)
  }
  let stopTimer: (() => void) | undefined
  let ticking = false
  const tick = () => { if (!ticking) return; publish('timer'); stopTimer = clock.after(1000, tick) }
  const clientSnapshot = (value: AppSnapshot, client?: string): AppSnapshot => ({
    ...value,
    ...(life && extensionPorts && client ? { world: life.world.view((packId, assetId) => extensionPorts!.assetToken(client, packId, assetId)) } : {}),
    ...(extensionPorts ? { extensionPorts: extensionPorts.view(client) } : {}),
    ...(artifactHub ? { artifactProviders: artifactHub.view(client) } : {}),
    ...(worldScenes ? { worldScenes: worldScenes.view(client) } : {}),
    ...(client ? { writer: writer.view(client) } : {}),
    ...(client && album ? { illustrations: album.view(client) } : {}),
    ...(client && visualOrders ? { visualLab: visualOrders.view() } : {}),
    ...(client && visualAtelier ? { visualAtelier: visualAtelier.view(client) } : {}),
    ...(client && authority ? { authorityLab: authority.view(client) } : {}),
    ...(client && value.candidates.length ? { scheduleConflict: scheduleConflict(value.messages, value.candidates, clock) } : {}),
  })
  return {
    getSnapshot: (client?: string) => clientSnapshot(structuredClone(snapshot), client),
    clientSnapshot, dispatch,
    readExtensionOriginal: (token: unknown, client: string) => extensionPorts?.readUser(token, client) ?? Promise.resolve({ ok: false as const, error: 'unavailable' as const }),
    readExtensionAsset: (token: unknown, client: string) => extensionPorts?.readAsset(token, client) ?? { ok: false as const, error: 'unavailable' as const },
    readArtifact: (input: unknown, client: string) => (input && typeof input === 'object' && 'viewToken' in input &&
      typeof input.viewToken === 'string' && input.viewToken.startsWith('illustration:')
      ? album?.readUser(input, client) : artifactHub?.readUser(input, client)) ?? { ok: false as const, error: 'unavailable' as const },
    releaseClient: (client: string) => { authority?.release(client); writer.release(client); extensionPorts?.releaseClient(client); artifactHub?.releaseClient(client); album?.releaseClient(client); visualAtelier?.releaseClient(client) },
    attachRuntime: (port: RuntimePort) => { runtime = port; publish('connection') },
    attachResources: (port: ResourceBudget) => { resources = port; publish('connection') },
    attachQuestions: (port: QuestionService) => { questions = port; publish('task') },
    attachCampus: (port: CampusService) => { campus = port; publish('connection') },
    attachDocuments: (port: DocumentService) => { documents = port; publish('connection') },
    attachMemory: (port: MemoryService) => { memory = port; publish('connection') },
    attachRecontinue: (port: RecontinueService) => { recontinue = port; publish('connection') },
    attachReplyFeedback: (port: ReplyFeedbackService) => { replyFeedback = port; publish('connection') },
    attachMcp: (port: McpService) => { mcp = port; publish('connection') },
    attachMinecraft: (port: MinecraftService, chat: MinecraftChat, scenario?: typeof gameScenario) => { minecraft = port; minecraftChat = chat; gameScenario = scenario; publish('connection') },
    attachBackup: (port: BackupService) => { backup = port; publish('connection') },
    attachQuill: (port: QuillService) => { quill = port; publish('connection') },
    attachGifts: (port: GiftService) => { gifts = port; publish('connection') },
    attachLegacyFlows: (port: LegacyFlowRecords) => { legacyFlows = port; publish('connection') },
    attachAttention: (port: AttentionService) => { attention = port; snapshot.attention = attention.view(); updatePose(); publish('mode') },
    attachContextReveal: (port: NonNullable<typeof revealContext>) => { revealContext = port },
    attachVoice: (port: VoiceService) => { voice = port; publish('connection') },
    readVoice: (input: unknown) => { if (!voice || backup?.isBusy()) throw new Error('VOICE_UNAVAILABLE'); return voice.read(input) },
    readMemberSteps: (input: unknown) => {
      const parsed = agentAddressSchema.safeParse(input)
      if (!parsed.success || !collaboration?.readMemberSteps || backup?.isBusy()) throw new Error('LCA_MEMBER_STEPS_UNAVAILABLE')
      return collaboration.readMemberSteps(parsed.data)
    },
    readConnectionTest: (slot: unknown) => {
      const parsed = z.enum(['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy']).safeParse(slot)
      if (!parsed.success || !modelSettings) throw new Error('CONNECTION_TEST_UNAVAILABLE')
      return modelSettings.readProbe(parsed.data)
    },
    attachLife: (port: LifeService) => { life = port; publish('mode') },
    attachSleep: (port: SleepService) => { sleep = port },
    attachLifeWork: (port: LifeWorkService) => { lifeWork = port },
    attachWorldReading: (port: WorldReadingService) => { worldReading = port; publish('mode') },
    attachDiary: (port: DiaryService, roomPort: NonNullable<typeof room>) => { diary = port; room = roomPort; publish('connection') },
    attachNotifications: (port: NotificationsService) => { notifications = port; publish('connection') },
    attachCharacter: (port: CharacterService) => { character = port; publish('connection') },
    attachPhotos: (port: HistoryPhotos) => { photos = port; publish('connection') },
    attachRecall: (port: HistoryRecall) => { recall = port; publish('connection') },
    attachOptical: (port: OpticalMemoryService) => { optical = port; publish('connection') },
    readOpticalMemory: (id: unknown) => { if (!optical || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || backup?.isBusy()) throw new Error('OPTICAL_UNAVAILABLE'); return optical.read(id) },
    readDiary: (id: unknown) => { if (!diary || typeof id !== 'string' || !/^diary:[a-f0-9]{64}$/.test(id)) throw new Error('DIARY_UNAVAILABLE'); return diary.read(id) },
    readHeartFlow: (input: unknown) => { const parsed = z.strictObject({ section: z.enum(['status', 'permissions', 'diff']), flowId: z.string().min(1).max(128) }).parse(input); if (!legacyFlows) throw new Error('FLOW_UNAVAILABLE'); return legacyFlows.inspect(parsed) },
    attachModelSettings: (port: ModelSettingsService) => { modelSettings = port; publish('connection') },
    attachMemorySettings: (port: MemorySettingsService) => { memorySettings = port; publish('connection') },
    attachExtensions: (port: ExtensionsService) => { extensions = port; publish('connection') },
    attachExtensionPorts: (port: ExtensionPorts) => { extensionPorts = port; publish('connection') },
    attachArtifactHub: (port: ArtifactHub) => { artifactHub = port; publish('connection') },
    attachVisualOrders: (port: VisualOrders) => { visualOrders = port; publish('mode') },
    attachVisualAtelier: (port: Visual04aService) => { visualAtelier = port; publish('mode') },
    attachAuthority: (port: AuthorityLab) => { authority = port; publish('mode') },
    attachIllustrationAlbum: (port: IllustrationAlbum) => { album = port; publish('mode') },
    attachWorldScenes: (port?: WorldScenesService) => { worldScenes = port; publish('connection') },
    attachContentPacks: (port?: ContentPacksService) => { contentPacks = port; publish('connection') },
    attachSkills: (port: SkillsService) => { skills = port; publish('connection') },
    attachCollaboration: (port?: CollaborationPort) => { collaboration = port; publish('task') },
    attachProjects: (port: ProjectsService) => { projects = port; publish('task') },
    attachContinuousWork: (port: ContinuousWorkService) => { continuousWork = port; publish('task') },
    attachWindows: (port: CompanionWindows) => { windows = port; publish('mode') },
    attachDiagnostics: (read: () => DiagnosticsView) => { diagnostics = read },
    readDiagnostics: () => { if (runtime?.view().developer.mode !== 'developer' || !diagnostics) throw new Error('DIAGNOSTICS_UNAVAILABLE'); return diagnostics() },
    readSession: (id: unknown) => {
      if (!memory || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('SESSION_UNAVAILABLE')
      try { return { ...memory.readSession(id), recallableMessageIds: recall?.recallable(id) ?? [], ...(photos?.photo(id) ? { photo: photos.photo(id) } : {}) } } catch { throw new Error('SESSION_UNAVAILABLE') }
    },
    importUserFiles: (input: unknown, client?: string): FileImportAck => {
      if (backup?.isBusy() || modelSettings?.isBusy()) return { acceptedIds: [], rejectedCount: 1, error: { code: 'unavailable', retryable: true } }
      const parsed = z.strictObject({ epoch: z.string().max(128), address: writerAddressSchema.optional(), paths: z.array(z.string().min(1).max(4096)).min(1).max(5) }).safeParse(input)
      if (!parsed.success) return { acceptedIds: [], rejectedCount: 1, error: { code: 'invalid-command', retryable: false } }
      if (parsed.data.epoch !== snapshot.epoch) return { acceptedIds: [], rejectedCount: parsed.data.paths.length, error: { code: 'stale-epoch', retryable: false } }
      if (!documents) return { acceptedIds: [], rejectedCount: parsed.data.paths.length, error: { code: 'unavailable', retryable: false } }
      const { address, paths } = parsed.data
      if (!address && authority && !authority.available()) return { acceptedIds: [], rejectedCount: paths.length, error: { code: 'stale-candidate', retryable: false } }
      if (address && (!client || !writer.matches(client, address) || !writer.view(client).available || recontinue?.busy() || minecraft?.active())) {
        return { acceptedIds: [], rejectedCount: paths.length, error: { code: 'stale-candidate', retryable: false } }
      }
      const result = documents.importPaths(paths)
      if (address && client && result.acceptedIds.length) {
        if (!writer.stage(client, address, result.acceptedIds)) return { ...result, error: { code: 'source-blocked', retryable: false } }
        publish('task')
      }
      return result
    },
    attachPomodoro: (port: PomodoroService, ready: () => boolean) => {
      pomodoro = port; timerReady = ready
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'pomodoro' ? { id: 'pomodoro', status: 'ready', source: 'real' } : item)
      readProjection(); publish('connection')
    },
    refresh: (reason: AppEvent['reason']) => { readProjection(); publish(reason) },
    attachExecution: (port: NonNullable<typeof execution>, ready: boolean) => {
      execution = port; executionReady = ready
      snapshot.capabilities = snapshot.capabilities.map((item) => item.id === 'chat' ? { id: 'chat', status: ready ? 'ready' : 'unconfigured', source: ready ? port.source : 'none' } : item)
      publish('connection')
    },
    subscribe: (listener: (event: AppEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    start: () => { if (!ticking) { ticking = true; stopTimer = clock.after(1000, tick) } },
    dispose: () => { ticking = false; stopTimer?.(); listeners.clear(); requests.clear() },
  }
}
