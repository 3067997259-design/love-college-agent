/**
 * 假快照：按体验设计 §3 的状态表，每种状态一份完整的 AppSnapshot。
 * 只在没有 preload（纯浏览器预览）时使用，内容取自 docs/demo-emails.md。
 * 这些数据是演示数据，capabilities 一律标 source: 'fake'，不代表任何真实调用通过。
 */
import type {
  ActivityView, AgentView, AppSnapshot, CandidateView, CapabilityView, DeliveryView, EvidenceView, MessageView, PomodoroPlanView,
} from '../../../shared'
import { canonicalPlaceId, type WorldProvenance } from '../../../shared/world'
import { withDemoWorld } from './world-projection'

// Synthetic fixtures carry the same metadata as main's life projection.
const demoPlace = (place: string): WorldProvenance & { place: string } => ({
  place: canonicalPlaceId(place), worldId: 'local', authority: 'local-rule',
  source: { kind: 'pack', packId: canonicalPlaceId(place), packVersion: '1.0.0' },
})

// 2026-10-17（周六）各时刻，UTC+8
const T = {
  fri2105: 1792155900000,
  sat0810: 1792195800000,
  sat1420: 1792218000000,
  sat1445: 1792219500000,
  sat1910: 1792235400000,
  sat2240: 1792248000000,
  sun0430: 1792269000000,
} as const
const MIN = 60_000

const capabilities = (overrides: Partial<Record<CapabilityView['id'], Partial<CapabilityView>>> = {}): CapabilityView[] =>
  (['chat', 'pomodoro', 'mail', 'privacy', 'memory', 'backup', 'mcp', 'rodin'] as const).map((id) => ({
    id, status: 'ready', source: 'fake', ...overrides[id],
  }))

const act = (id: string, templateId: string, status: ActivityView['status'], fields: ActivityView['fields'] = {}, extra: Partial<ActivityView> = {}): ActivityView =>
  ({ id, taskId: 'task-mail', toolCallId: `tc-${id}`, templateId, status, fields, ...extra })

/** 协作成员：只有预览用的假身份，不对应任何真实 DSH 会话 */
const agent = (sessionId: string, name: string, patch: Partial<AgentView> = {}): AgentView => ({
  address: { runtimeId: 'fake', projectId: 'fake', rootSessionId: 'root', sessionId, parentSessionId: sessionId === 'root' ? null : 'root' },
  revision: 1, mode: 'teammate', name, taskLabel: null, activity: 'inactive', outcome: 'none', waitingFor: null,
  controls: { message: true, interrupt: true }, usage: { admittedUnits: 1200, inputTokens: null, outputTokens: null },
  sources: { status: 'clean', kinds: [] }, error: null, ...patch,
})
const agentWork = (templateId: string | null, focus: 'files' | 'research' | 'team', phase: 'tool' | 'thinking' | 'note' = 'tool', long = false) =>
  ({ templateId, focus, phase, long, sinceMs: T.sat1420 + 12 * MIN - (long ? 24_000 : 8_000) })
/** On-demand fake details live outside the fake snapshot, just like production. */
export const fakeMemberSteps = (member: AgentView) => ({
  withheld: member.sources.status !== 'clean',
  steps: [
    { templateId: 'dsh.read', status: 'completed' as const, durationMs: 1200, ...(member.sources.status === 'clean' ? { target: 'src/pages/index.html' } : {}) },
    { templateId: 'dsh.search', status: 'completed' as const, durationMs: 1800, ...(member.sources.status === 'clean' ? { target: 'navigation' } : {}) },
    { templateId: member.work?.templateId ?? 'dsh.edit', status: member.activity === 'running' && member.work?.phase === 'tool' ? 'running' as const : member.outcome === 'failed' ? 'failed' as const : 'completed' as const,
      durationMs: member.activity === 'running' && member.work?.phase === 'tool' ? null : 3200, ...(member.sources.status === 'clean' ? { target: 'src/pages/index.html' } : {}) },
  ],
})

const msg = (id: string, role: MessageView['role'], text: string, createdAtMs: number, extra: Partial<MessageView> = {}): MessageView =>
  ({ id, role, text, createdAtMs, status: 'complete', ...extra })

/** 下午的计划：路演用演示节奏（专注 1 分钟、休息 20 秒），界面上写明“演示节奏” */
const afternoonPlan = (status: PomodoroPlanView['status']): PomodoroPlanView => ({
  id: 'plan-sat-pm', createdAtMs: T.sat1420 - 3 * MIN, status, source: 'assistant',
  label: '下午：作业和邮件', plannedCount: 4, timing: 'demo',
  items: [{ text: '数据结构第三次作业', count: 3, assist: false }, { text: '一起过一遍新邮件', count: 1, assist: true }],
  focusDurationMs: 60_000, shortBreakDurationMs: 20_000, longBreakDurationMs: 20_000, longBreakEvery: 4,
})

/* —— 休息段她带来的东西：三封邮件 → 两张候选卡、一张已确认，加两份交付 —— */
const candidates: CandidateView[] = [
  {
    id: 'cand-hw3', createdAtMs: T.sat1445 - 40_000, kind: 'deadline',
    title: '数据结构与算法基础 · 第三次作业',
    deadlineIso: '2026-10-26T23:59:00+08:00', plannedCompletionIso: '2026-10-24T21:00:00+08:00',
    status: 'changed', sourceLabel: '课程助教 · 截止时间更正', evidenceRef: 'ev-hw3-change',
    change: { previousDeadlineIso: '2026-10-24T23:59:00+08:00', previousEvidenceRef: 'ev-hw3' },
  },
  {
    id: 'cand-talk', createdAtMs: T.sat1445 - 30_000, kind: 'event',
    title: '流萤学社经验分享会（需报名）',
    deadlineIso: '2026-10-21T12:00:00+08:00', plannedCompletionIso: '2026-10-19T20:00:00+08:00',
    eventStartIso: '2026-10-22T19:00:00+08:00', locationText: '东区第二教学楼 316',
    status: 'candidate', sourceLabel: '流萤学社 · 活动报名', evidenceRef: 'ev-talk',
  },
]
const deliveries: DeliveryView[] = [
  {
    id: 'dlv-ics', createdAtMs: T.sat1445 - 20_000, artifactId: 'art-ics',
    displayName: '本周日程.ics', kind: 'calendar', status: 'ready', sourceRefs: ['cand-hw3', 'cand-talk'],
  },
  {
    id: 'dlv-notes', createdAtMs: T.sat1445 - 10_000, artifactId: 'art-notes',
    displayName: '第三次作业要求 · 整理.md', kind: 'markdown', status: 'ready', sourceRefs: ['ev-hw3'],
  },
]

type Field = EvidenceView['highlights'][number]['field']
/** 高亮按原文里的子串算 UTF-16 偏移，找不到就直接报错，免得假数据悄悄错位 */
const ev = (subject: string, senderName: string, receivedAtMs: number, excerpt: string, marks: [string, Field][]): EvidenceView => ({
  subject, senderName, receivedAtMs, excerpt,
  highlights: marks.map(([text, field]) => {
    const start = excerpt.indexOf(text)
    if (start < 0) throw new Error(`evidence highlight not found: ${text}`)
    return { start, end: start + text.length, field }
  }),
})

export const evidence: Record<string, EvidenceView> = {
  'ev-hw3': ev(
    '【作业通知】《数据结构与算法基础》第三次作业（10 月 24 日 23:59 截止）', '宋亦舟（课程助教）', T.fri2105 - 26 * 60 * MIN,
    '提交截止时间：2026 年 10 月 24 日（周六）23:59，以课程平台服务器时间为准。逾期提交按课程规定不计分。',
    [['2026 年 10 月 24 日（周六）23:59', 'deadlineIso']],
  ),
  'ev-hw3-change': ev(
    '【更正】《数据结构与算法基础》第三次作业截止时间延至 10 月 26 日 23:59', '宋亦舟（课程助教）', T.fri2105 + 12 * MIN,
    '因课程平台将于 10 月 24 日至 25 日进行例行维护，现将截止时间调整为 2026 年 10 月 26 日（周一）23:59。',
    [['2026 年 10 月 26 日（周一）23:59', 'deadlineIso']],
  ),
  'ev-talk': ev(
    '【活动报名】流萤学社经验分享会（10 月 22 日 19:00，需报名）', '流萤学社', T.fri2105 + 6 * MIN,
    '时间：2026 年 10 月 22 日（周四）19:00–20:30\n地点：东区第二教学楼 316 教室\n报名截止：下周三中午前；座位有限，先报先得。',
    [['2026 年 10 月 22 日（周四）19:00–20:30', 'eventStartIso'], ['东区第二教学楼 316 教室', 'locationText'], ['下周三中午前', 'deadlineIso']],
  ),
}

const base: AppSnapshot = {
  protocolVersion: 1,
  epoch: 'fake-epoch',
  revision: 1,
  scope: { userId: 'demo-user', characterId: 'taozi', sessionId: 'fake-session' },
  clock: { nowMs: T.sat1420, timeZone: 'Asia/Shanghai', rate: 1, frozen: false },
  companion: {
    mode: 'rest', lightsOut: false, locationId: 'room', pose: 'facing-user', expression: 'calm',
    daypart: 'day', mailboxUnseen: 0,
  },
  pomodoro: { phase: 'idle', status: 'idle', remainingMs: 0, endsAtMs: null, focusIndex: 0, phaseDurationMs: 0, plannedCount: 0 },
  task: null,
  messages: [],
  activities: [],
  candidates: [],
  deliveries: [],
  capabilities: capabilities(),
  privacy: { mode: 'isolated', fileFilteringEnabled: true },
}

const scenario = (patch: (s: AppSnapshot) => Partial<AppSnapshot>): AppSnapshot => withDemoWorld({ ...base, ...patch(base) })
const teamPreview = (members: AgentView[]) => scenario((s) => ({
  clock: { ...s.clock, nowMs: T.sat1420 + 12 * MIN },
  companion: { ...s.companion, mode: 'work', pose: 'desk-computer', expression: 'think' },
  collaboration: { status: 'ready', runtimeId: 'fake', projectId: 'fake', tasks: [], members: [agent('root', '桃子', { mode: 'root', activity: 'running' }), ...members] },
}))

export const SCENARIOS = {
  'team-workstations': teamPreview([
    ...Array.from({ length: 4 }, (_, i) => agent(`file-${i}`, `茶桌${i + 1}`, { activity: 'running', work: agentWork('dsh.edit', 'files') })),
    ...Array.from({ length: 2 }, (_, i) => agent(`research-${i}`, `书架${i + 1}`, { activity: 'running', work: agentWork('dsh.search', 'research') })),
    ...Array.from({ length: 2 }, (_, i) => agent(`team-${i}`, `书桌${i + 1}`, { activity: 'running', work: agentWork('dsh.agent', 'team') })),
    agent('entering', '刚加入', { activity: 'starting' }),
  ]),
  'team-statuses': teamPreview([
    agent('thinking', '长思考', { activity: 'running', work: agentWork(null, 'files', 'thinking', true) }),
    agent('waiting', '等待批准', { activity: 'waiting', waitingFor: 'approval' }),
    agent('failed', '失败', { outcome: 'failed' }),
    agent('completed', '完成', { outcome: 'completed' }),
    agent('resting', '空闲'),
    agent('stopping', '停止中', { activity: 'stopping', work: agentWork('dsh.plan', 'team') }),
  ]),
  'team-blocked': teamPreview([
    agent('budget', '额度', { activity: 'waiting', waitingFor: 'budget', work: agentWork('dsh.read', 'files') }),
    agent('recovery', '恢复', { activity: 'waiting', waitingFor: 'recovery', work: agentWork('dsh.read', 'files') }),
    agent('peer', '同伴', { activity: 'waiting', waitingFor: 'member', work: agentWork('dsh.agent', 'team') }),
    agent('unknown', '结果未知', { outcome: 'unknown' }),
    agent('refused', '未获批准', { outcome: 'refused' }),
    agent('aborted', '已停止', { outcome: 'aborted' }),
  ]),
  /** 早晨，她在房间里，面向你；有一封新邮件，信箱口露出一封信 */
  'morning-idle': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat0810 },
    companion: { ...s.companion, daypart: 'morning', mailboxUnseen: 1 },
    messages: [msg('m1', 'assistant', '早。昨晚的三封邮件我还没拆，等你开始专注再看。', T.sat0810 - 2 * MIN, { emotion: 'calm' })],
  })),

  /** 排计划：你说了下午要做的事，她排成四个番茄，等你确认才生效（技术方案 §3.5） */
  'plan-proposed': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 - 2 * MIN },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'smile', mailboxUnseen: 3 },
    pomodoro: { ...s.pomodoro, proposal: afternoonPlan('proposed') },
    messages: [
      msg('m1', 'user', '下午要写数据结构第三次作业，那几封邮件也还没看。', T.sat1420 - 5 * MIN),
      msg('m2', 'assistant', '排了四个：前三个你写作业，最后一个我们一起过邮件。你写的时候，邮件我先读着。', T.sat1420 - 3 * MIN - 20_000, { emotion: 'smile' }),
    ],
  })),

  /** 专注段：她坐在电脑前干活，不开口；右页只有手写体的活动小字和任务卡 */
  'focus-working': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 + 35_000 },
    companion: { ...s.companion, mode: 'quiet', pose: 'desk-computer', expression: 'think', mailboxUnseen: 3 },
    pomodoro: {
      phase: 'focus', status: 'running', remainingMs: 25_000, endsAtMs: T.sat1420 + 60_000,
      focusIndex: 1, phaseDurationMs: 60_000, plannedCount: 4, plan: afternoonPlan('confirmed'),
    },
    task: {
      id: 'task-mail', status: 'running', steps: [
        { id: 's1', text: '读“桃子”文件夹里的三封新邮件', status: 'done' },
        { id: 's2', text: '把作业要求 PDF 交给学校的模型整理', status: 'active' },
        { id: 's3', text: '把截止时间排进日程文件', status: 'pending' },
      ],
    },
    messages: [
      msg('m1', 'user', '开始专注吧，邮件交给你。', T.sat1420 - 30_000),
      msg('m2', 'assistant', '好。铃响之前我不说话。', T.sat1420 - 20_000, { emotion: 'calm' }),
    ],
    activities: [
      act('a1', 'mail.check', 'completed', { newCount: 3 }),
      act('a2', 'privacy.extract', 'running', { fileName: 'CS2041-第三次作业要求.pdf' }),
    ],
  })),

  /** 休息段：铃响，她转过来，交付卡和候选卡越过中缝来到右页 */
  'break-delivery': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'smile' },
    pomodoro: {
      phase: 'short-break', status: 'running', remainingMs: 14_000, endsAtMs: T.sat1445 + 14_000,
      focusIndex: 1, phaseDurationMs: 20_000, plannedCount: 4, plan: afternoonPlan('confirmed'),
    },
    task: {
      id: 'task-mail', status: 'completed', steps: [
        { id: 's1', text: '读“桃子”文件夹里的三封新邮件', status: 'done' },
        { id: 's2', text: '把作业要求 PDF 交给学校的模型整理', status: 'done' },
        { id: 's3', text: '把截止时间排进日程文件', status: 'done' },
      ],
    },
    messages: [
      msg('m1', 'user', '开始专注吧，邮件交给你。', T.sat1420 - 30_000),
      msg('m2', 'assistant', '好。铃响之前我不说话。', T.sat1420 - 20_000, { emotion: 'calm' }),
      msg('m3', 'assistant', '三封都看完了。作业的截止时间改过一次，现在是 26 号；我按你周五晚上的空档排在了 24 号。分享会要报名，截止是周三中午。', T.sat1445 - 50_000, { emotion: 'smile' }),
    ],
    activities: [
      act('a1', 'mail.check', 'completed', { newCount: 3 }),
      act('a2', 'privacy.extract', 'completed', { fileName: 'CS2041-第三次作业要求.pdf' }),
      act('a3', 'calendar.write', 'completed', { count: 2 }),
    ],
    candidates,
    deliveries,
    quill: { id: 'quill:fake', kind: 'quill', state: 'given', createdAtMs: T.sat1445 - 8_000, givenAtMs: T.sat1445 - 5_000, sourceMemoryId: 'mem:fake-first-work', sourceEventId: 'first-work:fake' },
  })),

  /** 她说到一半：流式输出 */
  'streaming': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1910 },
    companion: { ...s.companion, daypart: 'evening', expression: 'calm' },
    messages: [
      msg('m1', 'user', '今天过得怎么样？', T.sat1910 - 40_000),
      msg('m2', 'assistant', '下午把你的作业要求读了两遍。有一处评分要点写得', T.sat1910 - 5_000, { status: 'streaming', emotion: 'think' }),
    ],
  })),

  /** 夜里：台灯亮着，她低头写自己的东西（安静陪伴） */
  'night-lamp': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat2240 },
    companion: { ...s.companion, mode: 'quiet', daypart: 'night', pose: 'desk-writing', expression: 'calm' },
    messages: [msg('m1', 'assistant', '你先忙。我在写今天的事。', T.sat2240 - 15 * MIN, { emotion: 'calm' })],
  })),

  /** 熄灯：暂停所有后台活动和计时 */
  'lights-out': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat2240 + 20 * MIN },
    companion: { ...s.companion, mode: 'quiet', daypart: 'night', lightsOut: true, pose: 'desk-writing' },
  })),

  /** 外出：左页是她在外面（外景复用视频冻结包，2026-10-17 晚接入）；去向和回来的时间仍写在页角纸条上（地点、时间都由主进程给） */
  'out-shore': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1910 - 2 * 60 * MIN },
    companion: { ...s.companion, locationId: 'lca.place.coast', pose: 'facing-user', expression: 'smile' },
    life: {
      dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'lca.place.coast', settledUntilMs: T.sat1910 - 2 * 60 * MIN, agenda: [],
      outings: [{ id: 'out-coast', ...demoPlace('coast'), startsAtMs: T.sat1445 + 15 * MIN, returnsAtMs: T.sat1910 - 45 * MIN, acquiredAtMs: T.sat1910 - 90 * MIN, item: 'lca.place.coast.shell', status: 'away', settledAtMs: null, offline: false }],
      items: [{ id: 'item-leaf', outingId: 'out-swing', dayKey: '2026-10-16', ...demoPlace('swing'), kind: 'lca.place.swing.leaf', acquiredAtMs: T.fri2105 - 4 * 60 * MIN, display: 'desk' }],
    },
  })),

  /** 外出：傍晚去秋千那儿（左页复用视频冻结包里的外景，2026-10-17 晚接入） */
  'out-swing': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1910 - 40 * MIN },
    companion: { ...s.companion, locationId: 'lca.place.swing', pose: 'facing-user', expression: 'smile', daypart: 'evening' },
    life: {
      dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'lca.place.swing', settledUntilMs: T.sat1910 - 40 * MIN, agenda: [],
      outings: [{ id: 'out-swing', ...demoPlace('swing'), startsAtMs: T.sat1910 - 100 * MIN, returnsAtMs: T.sat1910 - 10 * MIN, acquiredAtMs: T.sat1910 - 70 * MIN, item: 'lca.place.swing.leaf', status: 'away', settledAtMs: null, offline: false }],
      items: [{ id: 'item-shell', outingId: 'out-coast', dayKey: '2026-10-16', ...demoPlace('coast'), kind: 'lca.place.coast.shell', acquiredAtMs: T.fri2105 - 4 * 60 * MIN, display: 'desk' }],
    },
  })),

  /** 外出：夜里还在海边（海岸没有专门的夜景重光图，复用白天画面加时段调色，不误报为物理重光） */
  'out-coast-night': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat2240 },
    companion: { ...s.companion, locationId: 'lca.place.coast', pose: 'facing-user', expression: 'calm', daypart: 'night' },
    life: {
      dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'lca.place.coast', settledUntilMs: T.sat2240, agenda: [],
      outings: [{ id: 'out-coast-night', ...demoPlace('coast'), startsAtMs: T.sat2240 - 90 * MIN, returnsAtMs: T.sat2240 + 30 * MIN, acquiredAtMs: T.sat2240 - 60 * MIN, item: 'lca.place.coast.shell', status: 'away', settledAtMs: null, offline: false }],
      items: [],
    },
  })),

  /** 未安装地点与未知物品的合成兼容夹具，不增加正式地点。 */
  'out-missing-place': scenario((s) => ({
    companion: { ...s.companion, locationId: 'acme.place.pier' },
    life: { dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'acme.place.pier', settledUntilMs: T.sat1420, agenda: [], items: [],
      outings: [{ ...demoPlace('acme.place.pier'), id: 'out-missing', startsAtMs: T.sat1420, returnsAtMs: T.sat1445, acquiredAtMs: T.sat1445, item: null, status: 'away', settledAtMs: null, offline: false }] },
  })),
  'home-missing-souvenir': scenario((s) => ({
    companion: { ...s.companion, locationId: 'room' },
    life: { dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'room', settledUntilMs: T.sat1420, agenda: [], outings: [],
      items: [
        { ...demoPlace('acme.place.pier'), id: 'missing-stone', outingId: 'old-pier', dayKey: '2026-10-16', kind: 'acme.place.pier.stone', acquiredAtMs: T.fri2105, display: 'desk' },
        { ...demoPlace('coast'), id: 'known-shell', outingId: 'old-coast', dayKey: '2026-10-16', kind: 'lca.place.coast.shell', acquiredAtMs: T.fri2105, display: 'desk' },
      ] },
  })),

  /** 夜里坐过来交流：差分批次补的整帧重光（P2） */
  'night-face': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat2240 },
    companion: { ...s.companion, mode: 'rest', daypart: 'night', pose: 'facing-user', expression: 'calm' },
  })),

  /** 白天安静写字（写字姿势；抬头差分与眨眼预览用） */
  'writing-day': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 },
    companion: { ...s.companion, mode: 'quiet', daypart: 'day', pose: 'desk-writing', expression: 'calm' },
  })),

  /** 思考表情（第 4 种表情，差分批次 P3） */
  'think-face': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'think' },
  })),

  /** 夜里用电脑（工作姿势整帧重光） */
  'night-computer': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat2240 },
    companion: { ...s.companion, mode: 'work', daypart: 'night', pose: 'desk-computer', expression: 'think' },
  })),

  /** 凌晨四点以后，她睡着了，房间暗下来 */
  'asleep': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sun0430 },
    companion: { ...s.companion, mode: 'quiet', daypart: 'night', pose: 'sleeping', expression: 'calm' },
  })),

  /** 邮箱登录失效 ≠ 没有新邮件（体验设计 §9）：她如实说，消息后带“！” */
  'mail-failed': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 },
    companion: { ...s.companion, expression: 'worried' },
    capabilities: capabilities({ mail: { status: 'failed', error: { code: 'connection-failed', retryable: true, detailsId: 'diag-17' } } }),
    activities: [
      act('a1', 'mail.check', 'failed', {}, { error: { code: 'connection-failed', retryable: true, detailsId: 'diag-17' } }),
    ],
    messages: [msg('m1', 'assistant', '邮箱登不上了，所以我不知道有没有新邮件。不是没有，是我看不到。', T.sat1445 - MIN, { emotion: 'worried' })],
  })),

  /** 有新邮件：桌上一个信封，左页页角别一张她抬头注意到信的快照（数量来自快照；生活瞬间接入 2026-10-17 晚） */
  'mail-new': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 },
    companion: { ...s.companion, mailboxUnseen: 3 },
    capabilities: capabilities({ mail: { status: 'ready' } }),
  })),

  /** 她需要你补充一点信息：问题和几个选项，回答只补充信息，不等于授权运行或确认 */
  'ask-question': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 + 2 * MIN },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'think' },
    question: { id: 'q-1', taskId: 'task-q', createdAtMs: T.sat1445 + MIN, status: 'waiting', choices: [],
      question: '分享会的报名截止是周三中午，还是周三晚上？两封邮件写得不一样。', expiresAtMs: T.sat1445 + 11 * MIN,
      items: [{ id: 'deadline', question: '分享会的报名截止是周三中午，还是周三晚上？两封邮件写得不一样。', options: [{ label: '周三 12:00' }, { label: '周三 20:00' }, { label: '我也不确定' }], multiSelect: false }] },
    messages: [
      msg('m1', 'user', '帮我把流萤学社的分享会排进日程。', T.sat1445),
      msg('m2', 'assistant', '有一处我拿不准，问你一下。', T.sat1445 + MIN, { emotion: 'think' }),
    ],
  })),

  /** 她一次问了几件事：选项带一句说明，有一件可以多选；一件一件点完再一起回答 */
  'ask-questions': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 + 2 * MIN },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'think' },
    question: { id: 'q-2', taskId: 'task-q', createdAtMs: T.sat1445 + MIN, status: 'waiting', choices: [],
      question: '复习计划按哪种节奏排？', expiresAtMs: T.sat1445 + 11 * MIN,
      items: [
        { id: 'pace', header: '节奏', question: '复习计划按哪种节奏排？', multiSelect: false, options: [
          { label: '每天一小时（推荐）', description: '跟番茄钟走，两个专注就够，周末不排' },
          { label: '周末集中', description: '平时不动，周六周日各三小时' },
          { label: '考前突击', description: '只排最后一周，每天四小时' }] },
        { id: 'subjects', header: '科目', question: '先排哪几门？', multiSelect: true, options: [{ label: '线性代数' }, { label: '概率论' }, { label: '数据结构' }, { label: '英语' }] },
        { id: 'note', header: '其他', question: '还有什么要我避开的时间吗？', multiSelect: false, options: [] },
      ] },
    messages: [
      msg('m1', 'user', '帮我排一下期末复习。', T.sat1445),
      msg('m2', 'assistant', '排之前想先问你三件事。', T.sat1445 + MIN, { emotion: 'think' }),
    ],
  })),

  /** 模型失败：技术旁白（不是她说的话）＋可展开的闭集原因；调用过工具要先核对结果，原请求带回输入框再手动发送 */
  'model-failure': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 + 5 * MIN },
    companion: { ...s.companion, mode: 'rest', pose: 'facing-user', expression: 'worried' },
    messages: [
      msg('m1', 'user', '把那三封邮件里的截止时间整理一下。', T.sat1445 + 2 * MIN),
      msg('m2', 'assistant', '我先去邮箱里看看', T.sat1445 + 3 * MIN, { status: 'interrupted', emotion: 'think' }),
      msg('n1', 'narrator', '连接未能完成，这次回复停下了。', T.sat1445 + 4 * MIN, {
        failure: { turnId: 'turn-7', code: 'connection-failed', category: 'network', attemptCount: 3, toolsExecuted: true, sourceMessageId: 'm1' } }),
    ],
  })),

  /** 压力场景：超长网址、路径、计划名、标题和文件名，检查哪里会撑破版面（体验验收用） */
  'long-content': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1445 + 8 * MIN },
    companion: { ...s.companion, mode: 'work', pose: 'desk-computer', expression: 'think', mailboxUnseen: 2 },
    pomodoro: { ...s.pomodoro, phase: 'idle', status: 'idle', focusIndex: 1, plannedCount: 12,
      plan: { ...afternoonPlan('confirmed'), label: '这是一个非常非常长的计划名字，用来检查顶栏会不会被撑开或者盖住番茄格', plannedCount: 12,
        items: [{ text: '数据结构第三次作业', count: 11, assist: false }, { text: '一起过一遍新邮件', count: 1, assist: true }] } },
    candidates: [{ ...candidates[1], id: 'cand-long', title: '流萤学社 × 东区图书馆联合举办的第十七届“夜读与远行”主题经验分享会暨新学期社团招新说明会（需提前在线报名并填写问卷）', locationText: '东区第二教学楼 316 室（若人数超过一百二十人则改到西区报告厅，届时以群公告为准）' }],
    deliveries: [{ ...deliveries[1], id: 'dlv-long', displayName: '第三次作业要求与评分细则·整理版（含助教十月二十四日更正与附录B的全部示例代码说明）.md' }],
    messages: [
      msg('m1', 'user', '这个链接帮我看看：https://elearning.example.edu.cn/webapps/blackboard/content/listContent.jsp?course_id=_123456_1&content_id=_7890123_1&mode=reset', T.sat1445 + 2 * MIN),
      msg('m2', 'assistant', '这个页面要登录才能看，我这里打不开。文件我放在 书桌/整理/2026秋季学期/数据结构与算法基础/第三次作业/助教更正版评分细则与示例代码说明.md 了，你先看这一份。', T.sat1445 + 3 * MIN, { emotion: 'think' }),
      msg('m3', 'assistant', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', T.sat1445 + 4 * MIN),
    ],
  })),

  /**
   * 傍晚，她从海边回来：窗台上两件带回来的东西，休息时送了你一只杯子，纸桥还在做；
   * 前天的日记解锁了，钥匙夹在丝带上（书签页：?scenario=evening-home&tab=gifts）
   */
  'evening-home': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1910 },
    companion: { ...s.companion, mode: 'rest', daypart: 'evening', pose: 'facing-user', expression: 'smile' },
    pomodoro: { ...s.pomodoro, focusIndex: 4, plannedCount: 4, completedCount: 4, plan: afternoonPlan('finished') },
    candidates: candidates.map((c) => ({ ...c, status: 'confirmed' as const })),
    messages: [
      msg('m1', 'assistant', '回来了。海边风很大，捡了一个贝壳，放在窗台上了。', T.sat1910 - 40 * MIN, { emotion: 'smile' }),
      msg('m2', 'user', '杯子很好看。', T.sat1910 - 6 * MIN),
      msg('m3', 'assistant', '嗯。你说过想喝点热的。', T.sat1910 - 5 * MIN, { emotion: 'calm' }),
    ],
    quill: { id: 'quill:fake', kind: 'quill', state: 'given', createdAtMs: T.fri2105 - 8_000, givenAtMs: T.fri2105, sourceMemoryId: 'mem:fake-first-work', sourceEventId: 'first-work:fake' },
    memory: {
      status: 'idle', source: 'fake', shortTermCount: 2, longTermCount: 0, contextChars: 0, lastExtractedAtMs: null, lastCompactedAtMs: null,
      items: [
        { id: 'mem-tea', text: '周五晚上写完作业，你说想喝一杯热的。', kind: 'experience', tier: 'short_term', reviewStatus: 'unreviewed', createdAtMs: T.fri2105, accessCount: 1, sourceSessionCount: 1 },
        { id: 'mem-bridge', text: '你把纸桥放在书桌上，给它取名叫周五桥。', kind: 'experience', tier: 'short_term', reviewStatus: 'unreviewed', createdAtMs: T.sat1445, accessCount: 0, sourceSessionCount: 1 },
      ],
    },
    gifts: {
      configured: true, dailyLimit: 1,
      items: [
        { id: 'gift-cup', sourceMemoryId: 'mem-tea', objectId: 'cup', motif: 'sakura', status: 'given', source: 'fake', createdAtMs: T.sat1420, readyAtMs: T.sat1445, givenAtMs: T.sat1910 - 8 * MIN },
        { id: 'gift-bridge', sourceMemoryId: 'mem-bridge', objectId: 'paper-bridge', motif: 'plain', status: 'proposed', source: 'fake', createdAtMs: T.sat1910 - 2 * MIN, readyAtMs: null, givenAtMs: null },
      ],
    },
    life: {
      dayKey: '2026-10-17', userSchedule: 'rest', locationId: 'room', settledUntilMs: T.sat1910,
      agenda: [
        { kind: 'read', atMs: T.sat0810 + 60 * MIN, state: 'settled' },
        { kind: 'walk', atMs: T.sat1420 + 30 * MIN, state: 'settled' },
        { kind: 'write', atMs: T.sat2240, state: 'planned' },
      ],
      outings: [
        { id: 'out-coast', ...demoPlace('coast'), startsAtMs: T.sat1445 + 15 * MIN, returnsAtMs: T.sat1910 - 45 * MIN, acquiredAtMs: T.sat1910 - 90 * MIN, item: 'lca.place.coast.shell', status: 'returned', settledAtMs: T.sat1910 - 45 * MIN, offline: false },
      ],
      items: [
        { id: 'item-leaf', outingId: 'out-swing', dayKey: '2026-10-16', ...demoPlace('swing'), kind: 'lca.place.swing.leaf', acquiredAtMs: T.fri2105 - 4 * 60 * MIN, display: 'desk' },
        { id: 'item-shell', outingId: 'out-coast', dayKey: '2026-10-17', ...demoPlace('coast'), kind: 'lca.place.coast.shell', acquiredAtMs: T.sat1910 - 90 * MIN, display: 'desk' },
      ],
      // 书桌作品：读完一份、写了一步被你叫停（只有元数据；正文在她的书桌里，预览里看不了）
      work: {
        enabled: true, source: 'fake', runningId: null, attemptsToday: 2, dailyAttemptLimit: 4,
        materials: [
          { id: 'mat-town', path: '书桌/材料/海边的小镇.md', sha256: 'f'.repeat(64), source: 'fake' },
          { id: 'mat-autumn', path: '书桌/材料/十月的风.md', sha256: 'e'.repeat(64), source: 'fake' },
        ],
        jobs: [
          { id: 'work-read', dayKey: '2026-10-17', kind: 'read', source: 'fake', materialId: 'mat-town', status: 'completed', completedSteps: 3, totalSteps: 3, createdAtMs: T.sat0810, updatedAtMs: T.sat0810 + 40 * MIN, completedAtMs: T.sat0810 + 40 * MIN, output: { path: '书桌/读书笔记/海边的小镇.md', sha256: 'a'.repeat(64), byteLength: 1820 } },
          { id: 'work-write', dayKey: '2026-10-17', kind: 'write', source: 'fake', materialId: 'mat-autumn', status: 'paused', completedSteps: 1, totalSteps: 3, createdAtMs: T.sat1420, updatedAtMs: T.sat1445, completedAtMs: null, reason: 'user', output: { path: '书桌/草稿/十月的风-1.md', sha256: 'b'.repeat(64), byteLength: 640 } },
        ],
      },
    },
    diary: {
      status: 'idle', source: 'fake',
      entries: [
        { id: 'diary-1015', dayKey: '2026-10-15', createdAtMs: T.fri2105 - 12 * 60 * MIN, unlocked: true, clue: 'next-bookmark', source: 'fake' },
        { id: 'diary-1016', dayKey: '2026-10-16', createdAtMs: T.sat0810, unlocked: false, clue: 'next-bookmark', source: 'fake' },
      ],
    },
    // 往回翻：前两天各一页（内容在 fakePages，经假桥的 readSession 读）
    session: {
      dayKey: '2026-10-17', rolloverPending: false,
      pages: [
        { sessionId: 's-1015', dayKey: '2026-10-15', messageCount: 4, summarized: true },
        { sessionId: 's-1016', dayKey: '2026-10-16', messageCount: 4, summarized: true },
        { sessionId: 'fake-session', dayKey: '2026-10-17', messageCount: 3, summarized: false },
      ],
    },
    history: { photos: [], captureStatus: 'idle', recall: { status: 'idle' } },
    // 可选光学记忆：10-16 那页封成一张，四档读回来（印象内容在 fakeImpressions，经假桥 readOpticalMemory 读）
    opticalMemory: {
      enabled: true, source: 'fake', status: 'idle',
      frames: [{ id: 'frame-1016', sessionId: 's-1016', createdAtMs: T.sat0810, sourceCount: 4, pageIndex: 0, pageCount: 1 }],
      impressions: (['large', 'base', 'small', 'tiny'] as const).map((tier, index) => ({
        frameId: 'frame-1016', tier, createdAtMs: T.sat0810, status: index < 2 ? 'guarded' as const : 'rejected' as const, verifiedLineCount: Math.max(0, 3 - index), rejectedLineCount: index,
      })),
    },
  })),

  /** DSH 写代码：上一轮的活动收成一行留在原位，她的回复带列表和代码；这一轮只露出最近几步，审批卡点一下就定 */
  'dsh-work': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 + 6 * MIN },
    companion: { ...s.companion, mode: 'work', pose: 'desk-computer', expression: 'think' },
    task: { id: 'turn-2', status: 'waiting-user', steps: [] },
    messages: [
      msg('d1', 'user', '帮我写个小脚本，数一下 1 到 5000 里有多少个回文数，存成文件再运行一下给我看结果', T.sat1420 - 4 * MIN),
      msg('d2', 'assistant', '我先写个脚本。', T.sat1420 - 4 * MIN + 6_000),
      msg('d3', 'assistant', '写好了，存在 `count_palindromes.js` 里，跑出来一共 **148** 个：\n\n- 一位数 9 个\n- 两位数 9 个\n- 三位数 90 个\n- 四位数里 1000 到 4999 有 40 个\n\n核心就一行：\n\n```js\nconst isPal = (n) => String(n) === [...String(n)].reverse().join(\'\')\n```', T.sat1420 - 3 * MIN),
      msg('d4', 'user', '再加个测试，跑一下', T.sat1420 + 4 * MIN),
      msg('d5', 'assistant', '好，我写个 test.js 对一下。', T.sat1420 + 4 * MIN + 5_000),
      msg('q1', 'assistant', '她想在「palindromes」里运行命令：node test.js，可这台电脑的系统沙箱在这个文件夹里用不了。要信任这个项目，让她像你一样在里面读写、运行命令吗？危险操作还是会先问你，LCA 的私有数据她不碰。', T.sat1420 + 5 * MIN),
    ],
    activities: [
      act('p1', 'dsh.write', 'completed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 - 4 * MIN + 8_000 }),
      act('p2', 'dsh.shell', 'failed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 - 4 * MIN + 12_000 }),
      act('p3', 'dsh.shell', 'completed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 - 4 * MIN + 30_000 }),
      act('c1', 'dsh.read', 'completed', {}, { taskId: 'turn-2', startedAtMs: T.sat1420 + 4 * MIN + 8_000 }),
      act('c2', 'dsh.search', 'completed', {}, { taskId: 'turn-2', startedAtMs: T.sat1420 + 4 * MIN + 10_000 }),
      act('c3', 'dsh.write', 'completed', {}, { taskId: 'turn-2', startedAtMs: T.sat1420 + 4 * MIN + 14_000 }),
      act('c4', 'dsh.edit', 'completed', {}, { taskId: 'turn-2', startedAtMs: T.sat1420 + 4 * MIN + 20_000 }),
      act('c5', 'dsh.shell', 'running', {}, { taskId: 'turn-2', startedAtMs: T.sat1420 + 4 * MIN + 30_000 }),
    ],
    question: { id: 'q1', taskId: 'turn-2', createdAtMs: T.sat1420 + 5 * MIN, status: 'waiting', kind: 'approval',
      question: '她想在「palindromes」里运行命令：node test.js，可这台电脑的系统沙箱在这个文件夹里用不了。要信任这个项目，让她像你一样在里面读写、运行命令吗？危险操作还是会先问你，LCA 的私有数据她不碰。',
      choices: ['信任这个项目', '先不要'], expiresAtMs: T.sat1420 + 15 * MIN },
    work: {
      current: { path: String.raw`D:\code\palindromes`, name: 'palindromes', desk: false, trusted: false },
      desk: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: false },
      recent: [{ path: String.raw`D:\code\course-site`, name: 'course-site', desk: false, trusted: true }],
      status: 'idle',
    },
  })),
  /** 答完的信任卡：审批是 LCA 替她问的，和她说的话、你说的话分开排；长句的你的消息 */
  'dsh-approved': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 + 9 * MIN },
    companion: { ...s.companion, mode: 'work', pose: 'desk-computer', expression: 'smile' },
    task: null,
    messages: [
      msg('a1', 'user', '帮我写个 PowerShell 脚本，数一下 1 到 1000 之间有多少个质数，存成文件以后在书桌上跑一遍，把结果告诉我，顺便说说你是怎么判断质数的', T.sat1420),
      msg('a2', 'assistant', '好，我先写个脚本。', T.sat1420 + 6_000),
      msg('q1', 'assistant', '她想在「书桌」里运行命令：pwsh -File .\\count_primes.ps1，可这台电脑的系统沙箱在这个文件夹里用不了。要信任这个项目，让她像你一样在里面读写、运行命令吗？危险操作还是会先问你，LCA 的私有数据她不碰。', T.sat1420 + MIN, { kind: 'approval' }),
      msg('q1a', 'user', '信任这个项目', T.sat1420 + MIN + 20_000, { kind: 'approval-answer' }),
      msg('a3', 'assistant', '在书桌里写了个脚本 `count_primes.ps1` 跑了一遍。\n\n1 到 1000 之间的质数一共是 **168** 个。\n\n判断的办法是试除到平方根：只要没有哪个数能整除它，它就是质数。', T.sat1420 + 2 * MIN),
      msg('a4', 'user', '好', T.sat1420 + 3 * MIN),
    ],
    activities: [
      act('p1', 'dsh.write', 'completed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 + 8_000 }),
      act('p2', 'dsh.shell', 'failed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 + 12_000 }),
      act('p3', 'dsh.shell', 'completed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 + MIN + 30_000 }),
      act('p4', 'dsh.shell', 'completed', {}, { taskId: 'turn-1', startedAtMs: T.sat1420 + MIN + 40_000 }),
    ],
    work: {
      current: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: true },
      desk: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: true },
      recent: [],
      status: 'idle',
    },
  })),
  /** 团队远景：她把作业拆给几位帮手，房间里每位帮手按她的实际状态摆姿势（打字/等批准/交回结果/出错） */
  'team-working': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 + 12 * MIN },
    companion: { ...s.companion, mode: 'work', pose: 'desk-computer', expression: 'think' },
    task: { id: 'turn-3', status: 'running', steps: [] },
    messages: [msg('t1', 'user', '把课程网站的三个页面分给帮手一起改，改完汇总给我', T.sat1420 + 10 * MIN), msg('t2', 'assistant', '好，我叫几位帮手一起来。', T.sat1420 + 10 * MIN + 5_000)],
    collaboration: {
      status: 'ready', runtimeId: 'fake', projectId: 'fake', tasks: [],
      capacity: { teamUsed: 6, teamLimit: 8, resident: 6, activeLimit: 8 },
      members: [
        agent('root', '桃子', { mode: 'root', activity: 'running' }),
        agent('m1', '首页', { taskLabel: '改首页的导航和配色', activity: 'running', work: agentWork('dsh.edit', 'files') }),
        agent('m2', '课表页', { taskLabel: '课表页加上周次切换', activity: 'waiting', waitingFor: 'approval' }),
        agent('m3', '作业页', { taskLabel: '作业页列出截止时间', outcome: 'completed', resultText: '作业页已列出 6 项截止时间，按日期排好；没有改动其他页面。' }),
        agent('m4', '检查', { mode: 'subagent', taskLabel: '检查三个页面的链接', activity: 'running', work: agentWork('dsh.search', 'research'), sources: { status: 'restricted', kinds: ['web'] } }),
        agent('m5', '图片', { mode: 'subagent', taskLabel: '压缩首页图片', outcome: 'failed', error: { code: 'internal', retryable: true } }),
        agent('m6', '协调', { taskLabel: '和同伴核对任务', activity: 'running', work: agentWork(null, 'team', 'note') }),
        agent('m7', '布局', { taskLabel: '整理页面布局', activity: 'running', work: agentWork(null, 'files', 'thinking', true) }),
        agent('m8', '样式', { taskLabel: '修改公共样式', activity: 'running', work: agentWork('dsh.write', 'files') }),
        agent('m9', '校验', { mode: 'subagent', taskLabel: '运行页面检查', activity: 'running', work: agentWork('dsh.shell', 'files') }),
      ],
    },
  })),
  /** 第一次用：还没说过话，输入框上方是几个可以直接点的开头 */
  'dsh-first': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 },
    task: null, messages: [], activities: [], candidates: [], deliveries: [],
    work: {
      current: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: false },
      desk: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: false },
      recent: [], status: 'idle',
    },
  })),
  /** 刚换到自己的项目：先让她只读地熟悉一遍 */
  'dsh-first-project': scenario((s) => ({
    clock: { ...s.clock, nowMs: T.sat1420 },
    task: null, messages: [], activities: [], candidates: [], deliveries: [],
    work: {
      current: { path: String.raw`D:\code\course-site`, name: 'course-site', desk: false, trusted: false },
      desk: { path: String.raw`C:\Users\demo\Documents\桃子的房间\demo\书桌`, name: '书桌', desk: true, trusted: false },
      recent: [], status: 'idle',
    },
  })),
  /** 模型设置：聊天模型和工作模型分开配，各自的思考强度；记忆与日记跟随聊天模型 */
  'settings-models': scenario(() => ({
    runtime: { plugins: [], developer: { mode: 'normal', requestedEnabled: false, restartRequired: false } },
    modelSettings: {
      status: 'idle', configuredSlots: ['chat', 'work', 'background'], restartRequired: false,
      routing: { background: 'follow-main', privacy: 'follow-main', work: 'independent' },
      details: { chat: { vendor: 'Google', host: 'gen•••.com', model: 'gemini-3.8-flash' }, work: { vendor: 'DeepSeek', host: 'api•••.com', model: 'deepseek-v4-pro' } },
      efforts: { chat: 'low', work: 'max' },
      levels: { chat: ['low', 'medium', 'high'], work: ['off', 'high', 'max'] },
      services: { tts: false, rodin: false, mail: false },
    },
  })),
} satisfies Record<string, AppSnapshot>

export type ScenarioId = keyof typeof SCENARIOS
export const DEFAULT_SCENARIO: ScenarioId = 'break-delivery'

/**
 * 预览用的旧页（fake-bridge.readSession）：recallable 模拟主进程核对过“她当时看见”的句子，
 * 每页最后一句回复没有被再次看见，所以不能引用；photoPose 是借来当照片的整景图，10-15 那页故意没有照片。
 */
export const fakePages: Record<string, { dayKey: string; messages: MessageView[]; recallable: string[]; photoPose: string | null }> = {
  's-1015': {
    dayKey: '2026-10-15', photoPose: null, recallable: ['h1', 'h2', 'h3'],
    messages: [
      msg('h1', 'user', '你好。', T.fri2105 - 2 * 24 * 60 * MIN),
      msg('h2', 'assistant', '你好。我住在这本书里。', T.fri2105 - 2 * 24 * 60 * MIN + MIN),
      msg('h3', 'user', '这个房间是我画的？', T.fri2105 - 2 * 24 * 60 * MIN + 2 * MIN),
      msg('h4', 'assistant', '嗯。线条是你的，颜色是我上的。', T.fri2105 - 2 * 24 * 60 * MIN + 3 * MIN),
    ],
  },
  's-1016': {
    dayKey: '2026-10-16', photoPose: 'desk-computer_calm', recallable: ['k1', 'k2', 'k3'],
    messages: [
      msg('k1', 'user', '明天要写数据结构的作业。', T.fri2105 - 30 * MIN),
      msg('k2', 'assistant', '好。邮件我先读着，你写的时候我不说话。', T.fri2105 - 29 * MIN),
      msg('k3', 'user', '写完了想喝点热的。', T.fri2105 - 5 * MIN),
      msg('k4', 'assistant', '记下了。', T.fri2105 - 4 * MIN),
    ],
  },
}

/** 预览用的光学印象：每档还能对上原话的整行残片（假数据；真实的由主进程的守卫回查当时可见的来源） */
export const fakeImpressions: Record<string, { tier: 'large' | 'base' | 'small' | 'tiny'; status: 'guarded' | 'rejected'; fragments: string[]; rejectedLineCount: number }[]> = {
  'frame-1016': [
    { tier: 'large', status: 'guarded', fragments: ['明天要写数据结构的作业。', '写完了想喝点热的。', '记下了。'], rejectedLineCount: 0 },
    { tier: 'base', status: 'guarded', fragments: ['写完了想喝点热的。'], rejectedLineCount: 1 },
    { tier: 'small', status: 'rejected', fragments: [], rejectedLineCount: 2 },
    { tier: 'tiny', status: 'rejected', fragments: [], rejectedLineCount: 3 },
  ],
}

/** 预览用的日记正文：假数据，不是她最终的声音；只有解锁的才读得到（fake-bridge.readDiary） */
export const fakeDiary: Record<string, string> = {
  'diary-1015': '主观日记（预览用的假数据）\n今天书里来了一个人。名字写得很用力，铅笔差点把纸划破。\n房间是那个人画的，颜色是我涂的。窗台上还空着。\n明天想去海边看看。不知道会不会有人问我去了哪里。',
}
