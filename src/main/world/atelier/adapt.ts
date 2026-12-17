import { extensionDigest } from '../../../../dsh/lca-bridge/v2-files.js'
import {
  visualDisclosureSchema, visualWorkflowSchema,
  type VisualDisclosure, type VisualLimitation, type VisualSnapshot, type VisualWorkflow,
} from '../../../shared/visual-scene'
import { illustrationSceneSchema, type IllustrationScene } from '../../../shared/world-illustrations'
import type { Clock } from '../../clock'
import { digest } from '../../life/ledger'
import { coast, shop } from '../../life/story'
import {
  RC1_MAX_CHARACTERS, RC1_SCHEMA, RC1_WORKFLOW,
  visualRc1MappingSchema, rc1TargetSchema,
  type Rc1Character, type Rc1SceneRequest, type Rc1Target, type VisualRc1Mapping,
} from '../../../shared/atelier-rc1'
import { compileScene, isCompiled, type CompiledScene } from './compile'
import { encodeRc1Request, renderBody, VisualFault } from './wire'

type Field = VisualWorkflow['fields'][number]
type Context = Partial<Record<Field, string | number>>
export type VisualPlan = {
  compiled: CompiledScene
  workflowHash: string
  decisionHash: string
} & ({ kind: 'ready'; body: string; intentHash: string; protocol: VisualWorkflow['protocol'] } |
  { kind: 'unsupported'; limitations: readonly VisualLimitation[] })

const wording: Readonly<Record<string, string>> = {
  'between-shelves': '书架间', aisle: '过道里', window: '窗边', 'table-left': '桌子左侧', 'table-right': '桌子右侧', path: '小路上',
}
const poses: Readonly<Record<string, string>> = {
  'reach-for-book': '踮着脚尖够书', 'hold-book': '抱着书', 'turn-around': '转过身来', wait: '驻足等候', walk: '散步',
}
const emotions = { 'unexpected-reunion': '意外重逢时的短暂迟疑', 'at-ease': '放松' }
const aliasKey = (alias: string) => alias.normalize('NFKC').toLowerCase()
const approvedName = (alias: string) => /^[\p{L}][\p{L}\p{M}\p{Nd}·-]{0,31}$/u.test(alias)
const library = 'lca.place.library'

function portrait(scene: VisualSnapshot, profile: VisualWorkflow, access: VisualDisclosure,
  gaps: Set<VisualLimitation>, context: Context) {
  const { observer, figures, emotion, relations } = scene
  if (scene.environment.kind !== 'library' || scene.scene.placeId !== library) gaps.add('place')
  if (scene.framing !== 'eye-level') gaps.add('framing')
  if (!observer) gaps.add('observer')
  if (figures.length !== 1) gaps.add('subjects')
  if (scene.object) gaps.add('object')
  const aliases = new Map(access.actors.map(actor => [actor.actorId, actor]))
  const viewer = observer && aliases.get(observer.actorId)
  if (aliases.size !== access.actors.length || aliases.size !== figures.length + 1 || !viewer || viewer.referenceHash ||
    access.actors.some(row => !approvedName(row.alias))) gaps.add('permission')
  if (new Set(access.actors.map(row => aliasKey(row.alias))).size !== aliases.size) gaps.add('ambiguous')
  for (const figure of figures) {
    const approved = aliases.get(figure.actorId)
    if (!approved) { gaps.add('permission'); continue }
    const matches = profile.references.filter(item => aliasKey(item.alias) === aliasKey(approved.alias))
    const match = matches[0]
    if (matches.length > 1 || profile.references.some(item =>
      (item.referenceHash === approved.referenceHash || item.referenceHash === match?.referenceHash) &&
      (item.actorId !== figure.actorId || item.appearanceHash !== figure.appearanceHash))) gaps.add('ambiguous')
    if (!approved.referenceHash || !match || match.alias !== approved.alias || match.actorId !== figure.actorId ||
      match.appearanceHash !== figure.appearanceHash || match.referenceHash !== approved.referenceHash) gaps.add('reference')
    if (figure.position === 'path' || !(figure.position in wording) || !(figure.action in poses) ||
      figure.action === 'reach-for-book' && figure.position !== 'between-shelves') gaps.add('action')
  }
  if (gaps.size || !viewer) return ''
  const figure = figures[0], subject = aliases.get(figure.actorId)!
  context.place = 'library'
  context.observer = viewer.alias
  context.subject = subject.alias
  const encounter = relations[0]?.encounter ?? null
  if (encounter !== null) context.encounter = encounter
  if (scene.environment.time) context.time = scene.environment.time
  if (emotion) {
    if (emotion.owner !== observer?.actorId || emotion.source === 'unspoken' || !access.allowEmotion) gaps.add('emotion')
    if (emotion.feeling === 'unexpected-reunion' && (encounter === null || encounter < 2)) gaps.add('relationship')
    context.emotion = emotions[emotion.feeling]
  }
  return '以' + viewer.alias + '的视角，看到' + wording[figure.position] + poses[figure.action] + '的' + subject.alias + '。'
}

function stillLife(scene: VisualSnapshot, template: VisualWorkflow['template'], access: VisualDisclosure,
  gaps: Set<VisualLimitation>, context: Context) {
  const { environment, framing, object, figures, emotion } = scene
  if (figures.length) gaps.add('subjects')
  if (scene.scene.observer && scene.scene.observer !== 'taozi') gaps.add('observer')
  if (access.actors.length) gaps.add('permission')
  if (emotion) gaps.add('emotion')
  if (template === 'bookmark-study') {
    if (environment.kind !== 'window-desk' || scene.scene.placeId !== shop) gaps.add('place')
    if (framing !== 'tabletop') gaps.add('framing')
    if (!object) { gaps.add('object'); return '' }
    context.place = 'bookstore'
    if (environment.time) context.time = environment.time
    const side = object.side === 'left' ? '左' : '右'
    const crease = object.corner === 'flat' ? '纸签平整无折痕' : '纸签右下角有一道折痕'
    return '窗边木桌上有一本摊开的书。书的' + side + '侧单独平放一枚浅灰矩形纸签，靠短边有一个圆孔。' +
      crease + '。纸签与书脊平行，留出木面间隙。完整入镜，无人，无字。'
  }
  if (environment.kind !== 'coast' || scene.scene.placeId !== coast) gaps.add('place')
  if (framing !== 'landscape') gaps.add('framing')
  if (object) gaps.add('object')
  context.place = 'coast'
  if (environment.time) context.time = environment.time
  return '海岸，潮水漫过沙滩。画面中没有人物。'
}

/** An explicit match of reviewed capabilities and disclosures is required.
 * This is a projection, not a transport. Missing meaning never becomes a
 * shorter prompt or extra JSON smuggled through a string. */
export function adaptScene(compiled: CompiledScene, workflow: VisualWorkflow, disclosure: VisualDisclosure): VisualPlan {
  if (!isCompiled(compiled)) throw new VisualFault('source')
  const profile = visualWorkflowSchema.safeParse(workflow)
  const consent = visualDisclosureSchema.safeParse(disclosure)
  const workflowHash = extensionDigest(profile.data ?? null)
  const decisionHash = extensionDigest([compiled.sceneHash, workflowHash, consent.data ?? null])
  const base = { compiled, workflowHash, decisionHash }
  const gaps = new Set<VisualLimitation>()
  const blocked = (): VisualPlan => ({ ...base, kind: 'unsupported', limitations: [...gaps] })
  if (!profile.success) gaps.add('capability')
  if (!consent.success) gaps.add('permission')
  if (!profile.success || !consent.success) return blocked()
  const { snapshot } = compiled
  const access = consent.data
  if (snapshot.scene.book !== access.book || compiled.sceneHash !== access.sceneHash || access.workflowHash !== workflowHash) {
    gaps.add('permission')
    return blocked()
  }
  if (snapshot.scene.worldId !== 'local' || snapshot.scene.placeId !== snapshot.scene.packId) gaps.add('place')
  const { template, fields, protocol } = profile.data
  const context: Context = {}
  const request = template === 'library-portrait' ? portrait(snapshot, profile.data, access, gaps, context)
    : stillLife(snapshot, template, access, gaps, context)
  if ((Object.keys(context) as Field[]).some(field => !fields.includes(field))) gaps.add('context')
  if (gaps.size) return blocked()
  try {
    // Retain the original V02 bytes for the existing coast order. The
    // portrait and bookmark templates use the authorized default alias.
    const body = renderBody(template === 'coast-empty' ? { request, workflow: profile.data.workflow, context }
      : { request, context }, protocol)
    return { ...base, kind: 'ready', protocol, body, intentHash: digest(body) }
  } catch {
    gaps.add('protocol')
    return blocked()
  }
}

const coastProfile: VisualWorkflow = { protocol: '2.0.0-local.1', workflow: 'lca-scene',
  template: 'coast-empty', fields: ['place'], references: [] }

/** Upgrade only verified V02 landscape inputs. No inference of people,
 * time of day or props from the current page, a provider or free text. */
export function landscapePlan(input: IllustrationScene, clock: Pick<Clock, 'nowMs'>, allows: (scene: IllustrationScene) => boolean) {
  const parsed = illustrationSceneSchema.safeParse(input)
  if (!parsed.success) return null
  const { observer, subjects, ...origin } = parsed.data
  if (subjects.length || observer && observer !== 'taozi' || origin.occurrence !== 'detail') return null
  const compiled = compileScene({ origin, revision: 1, observer }, {
    book: origin.book, clock, allows,
    read: () => ({ contacts: [], source: { origin, revision: 1, sequence: 1, cast: [],
      environment: { kind: origin.placeId === coast ? 'coast' : origin.placeId === shop ? 'bookstore' : 'other', time: null },
      views: [{ observer, visible: [], framing: 'landscape', object: null, emotion: null }] } }),
  })
  return compiled && adaptScene(compiled, coastProfile, { sceneHash: compiled.sceneHash, workflowHash: extensionDigest(coastProfile),
    book: origin.book, allowEmotion: false, actors: [] })
}

export function coastBody(scene: IllustrationScene): string {
  const plan = landscapePlan(scene, { nowMs: () => scene.atMs }, () => true)
  if (plan?.kind !== 'ready') throw new VisualFault('unsupported')
  return plan.body
}

export type VisualRc1Plan = {
  compiled: CompiledScene
  decisionHash: string
} & (
  | { kind: 'ready'; payload: Rc1SceneRequest; body: string; bodySha256: string; target: Rc1Target }
  | { kind: 'unsupported'; limitations: readonly VisualLimitation[] }
)

const rc1TimeWord: Record<NonNullable<VisualSnapshot['environment']['time']>, string> = {
  morning: '清晨', afternoon: '午后', evening: '傍晚', night: '夜里',
}
const rc1PlaceWord: Record<VisualSnapshot['environment']['kind'], string> = {
  coast: '海岸', library: '图书馆', bookstore: '旧书店', 'window-desk': '窗边书桌', other: '房间',
}
const rc1SideWord: Readonly<Record<string, string>> = {
  left: '左边', right: '右边', 'between-shelves': '书架间', aisle: '过道里',
  window: '窗边', 'table-left': '桌子左侧', 'table-right': '桌子右侧', path: '小路上',
}
function rc1ActionText(fig: VisualSnapshot['figures'][number]): string {
  if (fig.action === 'reach-for-book') return '踮脚伸手够书'
  if (fig.action === 'receive-book') return fig.position === 'right' ? '在右侧接书' : '在左侧接书'
  if (fig.action === 'hand-book') return fig.position === 'left' ? '从左侧递书' : '从右侧递书'
  if (fig.action === 'hold-book') return '抱着书'
  if (fig.action === 'turn-around') return '转身看过来'
  if (fig.action === 'wait') return '驻足等候'
  return '慢慢走过'
}

function composeRc1RequestText(
  snapshot: VisualSnapshot,
  names: ReadonlyMap<string, string>,
): string {
  const { observer, figures, environment } = snapshot
  if (figures.length === 0) {
    const timePrefix = environment.time ? rc1TimeWord[environment.time] : ''
    return `${timePrefix}空无一人的${rc1PlaceWord[environment.kind]}。`
  }
  if (observer) {
    const obsName = names.get(observer.actorId)!
    if (figures.length === 1 && figures[0].position === 'between-shelves' && figures[0].action === 'reach-for-book') {
      return `从${obsName}的视角看向两排书架之间，${names.get(figures[0].actorId)!}正踮起脚去够高处的一本书。`
    }
    const parts = figures.map(fig => `${names.get(fig.actorId)!}在${rc1SideWord[fig.position] ?? '画面里'}${rc1ActionText(fig)}`)
    return `从${obsName}的视角看过去，${parts.join('，')}。`
  }
  if (figures.length === 2) {
    const receiver = figures.find(f => f.action === 'receive-book')
    const giver = figures.find(f => f.action === 'hand-book')
    if (receiver && giver && receiver.actorId !== giver.actorId) {
      const rName = names.get(receiver.actorId)!
      const gName = names.get(giver.actorId)!
      const rSide = rc1SideWord[receiver.position] ?? '一边'
      const gSide = rc1SideWord[giver.position] ?? '另一边'
      return `${rName}站在${rSide}，${gName}从${gSide}把一本书递给她。`
    }
  }
  const desc = figures.map(fig => `${names.get(fig.actorId)!}${rc1ActionText(fig)}`)
  return `${desc.join('，')}。`
}

/**
 * Projects a verified local `lca.visual-scene/1` snapshot into a closed RC1
 * `lca.scene/1` payload. Private feelings, internal IDs, file paths and
 * unmapped characters never leave this boundary; overflow stops instead of truncating.
 */
export function adaptSceneRc1(
  compiled: CompiledScene,
  rawMapping: VisualRc1Mapping,
  rawTarget: Rc1Target,
  options?: { allowExternal?: boolean },
): VisualRc1Plan {
  if (!isCompiled(compiled)) throw new VisualFault('source')
  const parsedMap = visualRc1MappingSchema.safeParse(rawMapping)
  const parsedTarget = rc1TargetSchema.safeParse(rawTarget)
  const decisionHash = extensionDigest([compiled.sceneHash, parsedMap.data ?? null, parsedTarget.data ?? null])
  const gaps = new Set<VisualLimitation>()
  const blocked = (): VisualRc1Plan => ({ compiled, decisionHash, kind: 'unsupported', limitations: [...gaps] })

  if (!parsedMap.success) gaps.add('reference')
  if (!parsedTarget.success) gaps.add('capability')
  if (!parsedMap.success || !parsedTarget.success) return blocked()

  const mapping = parsedMap.data
  const target = parsedTarget.data
  if (target.mode !== 'local' && !options?.allowExternal) {
    gaps.add('permission')
    return blocked()
  }

  const { snapshot } = compiled
  if (snapshot.scene.book !== mapping.book) {
    gaps.add('permission')
    return blocked()
  }
  if (snapshot.environment.kind === 'bookstore' && mapping.placeId === 'library') {
    gaps.add('place')
    return blocked()
  }

  const totalCharacters = (snapshot.observer ? 1 : 0) + snapshot.figures.length
  if (totalCharacters > RC1_MAX_CHARACTERS) {
    gaps.add('subjects')
    return blocked()
  }

  const byActor = new Map<string, VisualRc1Mapping['actors'][number]>()
  const byPublicId = new Map<string, string>()
  for (const row of mapping.actors) {
    if (byActor.has(row.actorId)) { gaps.add('ambiguous'); continue }
    const existingActor = byPublicId.get(row.publicId)
    if (existingActor && existingActor !== row.actorId) { gaps.add('ambiguous'); continue }
    byActor.set(row.actorId, row)
    byPublicId.set(row.publicId, row.actorId)
  }
  if (gaps.size > 0) return blocked()

  const names = new Map<string, string>()
  const characters: Rc1Character[] = []
  let camera: Rc1SceneRequest['camera']

  if (snapshot.observer) {
    const obsMap = byActor.get(snapshot.observer.actorId)
    if (!obsMap) {
      gaps.add('reference')
      return blocked()
    }
    names.set(snapshot.observer.actorId, obsMap.displayName)
    camera = { perspective: 'first_person', observer: obsMap.publicId }
    characters.push({ id: obsMap.publicId, visible: false })
  } else {
    if (snapshot.figures.length > 0 && snapshot.framing !== 'third-person') {
      gaps.add('framing')
    }
    camera = { perspective: 'third_person' }
  }

  for (const fig of snapshot.figures) {
    const mapped = byActor.get(fig.actorId)
    if (!mapped) {
      gaps.add('reference')
      continue
    }
    if (fig.outfit && mapped.outfitId && fig.outfit !== mapped.outfitId) {
      gaps.add('reference')
      continue
    }
    names.set(fig.actorId, mapped.displayName)
    const outfit = fig.outfit ?? mapped.outfitId
    characters.push({
      id: mapped.publicId,
      visible: true,
      action: rc1ActionText(fig),
      ...(outfit ? { outfit } : {}),
    })
  }

  if (gaps.size > 0) return blocked()

  const uniqueEncounter = !mapping.omitEncounter
    && snapshot.relations.length === 1
    && snapshot.relations[0].encounter !== null
    && snapshot.relations[0].encounter >= 1
    && snapshot.relations[0].encounter <= 9999
    ? snapshot.relations[0].encounter
    : undefined

  const scene: Rc1SceneRequest['scene'] = {
    world_id: mapping.worldId,
    branch_id: mapping.branchId,
    event_id: mapping.eventId,
    id: mapping.sceneId,
    revision: snapshot.revision,
    ...(!mapping.omitPlace && mapping.placeId ? { place: mapping.placeId } : {}),
    ...(!mapping.omitTime && snapshot.environment.time ? { time: rc1TimeWord[snapshot.environment.time] } : {}),
    ...(uniqueEncounter !== undefined ? { encounter: uniqueEncounter } : {}),
  }

  const payload: Rc1SceneRequest = {
    schema: RC1_SCHEMA,
    workflow: RC1_WORKFLOW,
    target,
    request: composeRc1RequestText(snapshot, names),
    scene,
    camera,
    characters,
  }

  const encoded = encodeRc1Request(payload, target)
  if (!encoded.ok) {
    gaps.add('protocol')
    return blocked()
  }
  return {
    compiled,
    decisionHash,
    kind: 'ready',
    payload: encoded.value,
    body: encoded.canonicalBody,
    bodySha256: encoded.sha256,
    target,
  }
}
