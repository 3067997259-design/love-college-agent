import { extensionDigest } from '../../../../dsh/lca-bridge/v2-files.js'
import {
  visualDisclosureSchema, visualWorkflowSchema,
  type VisualDisclosure, type VisualLimitation, type VisualSnapshot, type VisualWorkflow,
} from '../../../shared/visual-scene'
import { illustrationSceneSchema, type IllustrationScene } from '../../../shared/world-illustrations'
import type { Clock } from '../../clock'
import { digest } from '../../life/ledger'
import { coast, shop } from '../../life/story'
import { compileScene, isCompiled, type CompiledScene } from './compile'
import { renderBody, VisualFault } from './wire'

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
