import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppCommand, AppSnapshot } from '../../../shared'
import type { WorldSceneLimitConfig, WorldSceneSettingsView } from '../../../shared/world-scenes'
import book from '../voice/book.zh.json'
import { dayKeyLabel } from '../book/life/text'
import { SettingsIssue } from './SettingsIssue'
import { locationLabel } from '../book/labels'
import { currentAway, souvenirName } from '../book/life/world'
/**
 * 她的生活与书桌。日常只需要两件事：她醒着还是睡着、今天的作息怎么算。
 * 她带回来的东西、合成阅读材料、三步作品的控制都是明细和调试用的，收在下面一个折叠里，
 * 默认收起，视觉上明显淡一档；自动化脚本打开设置时会把它展开。
 */
export function LifeControls({ bridge, snapshot }: { bridge: AppBridge; snapshot: AppSnapshot }) {
  const [error, setError] = useState(''); const life = snapshot.life; if (!life) return null
  const send = async (body: Record<string, unknown>): Promise<boolean> => {
    try {
      const result = await bridge.dispatch({ ...body, protocolVersion: 1, epoch: snapshot.epoch, requestId: crypto.randomUUID() } as AppCommand)
      const ok = result.status === 'accepted'
      setError(ok ? '' : result.error.code)
      return ok
    } catch {
      setError('connection-failed')
      return false
    }
  }
  const placeOf = (id: string, worldId?: string) => locationLabel(id, snapshot.world, worldId)
  const work = life.work
  const sleeping = snapshot.companion.sleeping
  return <section aria-label="她的生活"><h3>她的生活</h3>
    <p>她现在在{placeOf(life.locationId, currentAway(life.outings, life.locationId)?.worldId)}{sleeping ? '，睡着了' : ''}</p>
    <div className="settings-actions"><button onClick={() => void send({ type: 'companion.sleep', sleeping: !sleeping })}>{sleeping ? '唤醒她' : '让她睡会儿'}</button></div>
    <label>今天的作息<select value={life.userSchedule} onChange={(event) => void send({ type: 'life.schedule', schedule: event.target.value })}><option value="auto">跟着门牌和番茄钟</option><option value="work">今天工作</option><option value="rest">今天休息</option></select></label>

    <details className="settings-advanced">
      <summary>带回来的东西和书桌作品</summary>
      <p className="settings-advanced-note">她带回来的每件东西，和书桌作品每一步的进度。平时不用管。</p>
      {life.items.length > 0 && <ul>{life.items.map((item) => <li key={item.id}>{souvenirName(snapshot.world, item)} · {dayKeyLabel(item.dayKey)}从{placeOf(item.place, item.worldId)}带回 · 放在{item.display === 'desk' ? '书桌上' : '抽屉里'}{item.instance && <small> · {item.instance.appearance} {item.instance.origin}</small>}</li>)}</ul>}
      {life.readings && life.readings.length > 0 && <section aria-label="书本阅读绑定"><h3>书本阅读绑定</h3>
        <ul>{life.readings.map((reading) => <li key={reading.itemId} data-reading-item={reading.itemId}>
          {reading.title} · {book.shelf.reading.state[reading.state]}
          <small> · {reading.progress.completedChars}/{reading.progress.permittedChars} 字{reading.progress.state === 'permitted-range-complete' ? (reading.progress.completeWorkCoverage ? '（整本读完）' : '（节选读完）') : ''}</small>
          {reading.state === 'ready' && reading.progress.state !== 'permitted-range-complete' && <button disabled={snapshot.companion.lightsOut} onClick={() => void send({ type: 'world.reading.read', bindingId: reading.bindingId })}>读一段</button>}
          {reading.progress.completedChars > 0 && <button onClick={() => void send({ type: 'world.reading.open', bindingId: reading.bindingId })}>看随笔</button>}
          {reading.state !== 'revoked' && reading.state !== 'needs-material' && <button onClick={() => void send({ type: 'world.reading.revoke', bindingId: reading.bindingId })}>撤回</button>}
        </li>)}</ul>
      </section>}
      {work && <section aria-label="书桌作品"><h3>书桌作品</h3>
        <p>{work.source === 'fake' ? '合成材料和假模型' : work.source === 'none' ? '书桌作品的模型还没接上' : '用后台模型'} · {work.enabled ? '开着' : '停着'} · 今天用了 {work.attemptsToday}/{work.dailyAttemptLimit} 次</p>
        <p className="settings-note">你在工作、又没交给她别的事时，她才做书桌作品。你休息、熄灯或者交代了事，她就先停下。重启后从做完的那一步接着来。</p>
        <div className="settings-actions">
          {snapshot.runtime?.developer.mode === 'developer' && <button onClick={() => void send({ type: 'developer.life.seed' })}>放入合成阅读材料</button>}
          <button disabled={!work.enabled || !work.materials.length || work.source === 'none'} onClick={() => void send({ type: 'life.work.start', kind: 'read' })}>开始今日阅读</button>
          <button disabled={!work.enabled || !work.materials.length || work.source === 'none'} onClick={() => void send({ type: 'life.work.start', kind: 'write' })}>开始今日写作</button>
        </div>
        {work.jobs.length > 0 && <ul>{work.jobs.map((job) => <li key={job.id} data-work-id={job.id}>{dayKeyLabel(job.dayKey)} · {job.kind === 'read' ? '阅读笔记' : '写作'} · {book.schedule.works.status[job.status]} · {job.completedSteps}/{job.totalSteps} 步{job.reason ? ' · ' + book.schedule.works.reason[job.reason] : ''}
          {job.output && <><small> · 书桌/{job.output.path}</small><button onClick={() => void send({ type: 'life.work.open', workId: job.id })}>查阅作品</button></>}
          {job.status !== 'completed' && <><button disabled={job.status === 'paused' && job.reason === 'user'} onClick={() => void send({ type: 'life.work.pause', workId: job.id })}>暂停作品</button><button disabled={!work.enabled || job.status === 'running'} onClick={() => void send({ type: 'life.work.resume', workId: job.id })}>续做作品</button></>}
        </li>)}</ul>}
      </section>}
      {snapshot.worldScenes && (
        <SceneVignetteControls settings={snapshot.worldScenes.settings} send={send} />
      )}
    </details>
    <SettingsIssue code={error} />
  </section>
}

function targetKeyOf(target: WorldSceneSettingsView['target'], options: WorldSceneSettingsView['availableTargets']): string {
  if (!target) return options.find(opt => opt.available)?.key ?? options[0]?.key ?? ''
  if (target.kind === 'service') return options.find(opt => opt.target.kind === 'service')?.key ?? 'service'
  const match = options.find(opt =>
    opt.target.kind === 'provider'
    && opt.target.provider.id === target.provider.id
    && opt.target.provider.bindingId === target.provider.bindingId
    && opt.target.provider.version === target.provider.version,
  )
  return match?.key ?? ''
}

function SceneVignetteControls({ settings, send }: {
  settings: WorldSceneSettingsView
  send: (body: Record<string, unknown>) => Promise<boolean>
}) {
  const [enabled, setEnabled] = useState(settings.enabled)
  const [targetKey, setTargetKey] = useState(() => targetKeyOf(settings.target, settings.availableTargets))
  const [mode, setMode] = useState<WorldSceneLimitConfig['mode']>(() => settings.limit?.mode ?? 'count')
  const [dailyCalls, setDailyCalls] = useState(() => settings.limit?.mode === 'count' ? settings.limit.dailyCalls : 3)
  const [dailyMaximumMicros, setDailyMaximumMicros] = useState(() => settings.limit?.mode === 'cost' ? settings.limit.dailyMaximum.micros : 500_000)
  const [costPerImageMicros, setCostPerImageMicros] = useState(() => settings.limit?.mode === 'cost' ? settings.limit.costPerImageMicros : 40_000)
  const [savedNotice, setSavedNotice] = useState(false)
  const lastRevision = useRef(settings.revision)

  useEffect(() => {
    if (lastRevision.current === settings.revision) return
    lastRevision.current = settings.revision
    setEnabled(settings.enabled)
    setTargetKey(targetKeyOf(settings.target, settings.availableTargets))
    if (settings.limit) {
      setMode(settings.limit.mode)
      if (settings.limit.mode === 'count') setDailyCalls(settings.limit.dailyCalls)
      if (settings.limit.mode === 'cost') {
        setDailyMaximumMicros(settings.limit.dailyMaximum.micros)
        setCostPerImageMicros(settings.limit.costPerImageMicros)
      }
    }
  }, [settings.revision, settings.enabled, settings.target, settings.limit, settings.availableTargets])

  const selectedOption = (targetKey ? settings.availableTargets.find(opt => opt.key === targetKey && opt.available) : undefined)
    ?? settings.availableTargets.find(opt => opt.available)
    ?? settings.availableTargets.find(opt => opt.key === targetKey)
    ?? null
  const effectiveTargetKey = selectedOption?.key ?? targetKey

  const save = async () => {
    setSavedNotice(false)
    const limit: WorldSceneLimitConfig | null = !enabled
      ? null
      : mode === 'count'
        ? { mode: 'count', dailyCalls: Math.max(1, Math.min(10000, Math.round(dailyCalls) || 1)) }
        : mode === 'cost'
          ? {
              mode: 'cost',
              dailyMaximum: { currency: 'USD', micros: Math.max(1, Math.round(dailyMaximumMicros) || 1) },
              costPerImageMicros: Math.max(1, Math.round(costPerImageMicros) || 1),
            }
          : { mode: 'unlimited' }
    if (await send({
      type: 'world.scenes.configure',
      expectedRevision: settings.revision,
      enabled,
      target: enabled ? (selectedOption?.target ?? null) : null,
      limit,
    })) {
      setSavedNotice(true)
    }
  }

  return <section aria-label={book.scenes.controlsTitle} data-scene-controls>
    <h3>{book.scenes.controlsTitle}</h3>
    <p className="settings-note">{book.scenes.controlsNote}</p>
    <label>
      <input
        type="checkbox"
        data-scene-enabled
        checked={enabled}
        onChange={(event) => {
          setEnabled(event.target.checked)
          if (event.target.checked && !targetKey) {
            const first = settings.availableTargets.find(opt => opt.available) ?? settings.availableTargets[0]
            if (first) setTargetKey(first.key)
          }
        }}
      />
      {book.scenes.enable}
    </label>
    <label>
      {book.scenes.target}
      <select data-scene-target value={effectiveTargetKey} onChange={(event) => setTargetKey(event.target.value)}>
        {settings.availableTargets.length === 0 && <option value="">{book.scenes.noTarget}</option>}
        {settings.availableTargets.map(option => (
          <option key={option.key} value={option.key} disabled={!option.available}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
    <label>
      {book.scenes.limitMode}
      <select data-scene-limit-mode value={mode} onChange={(event) => setMode(event.target.value as WorldSceneLimitConfig['mode'])}>
        <option value="count">{book.scenes.modeCount}</option>
        <option value="cost">{book.scenes.modeCost}</option>
        <option value="unlimited">{book.scenes.modeUnlimited}</option>
      </select>
    </label>
    {mode === 'count' && (
      <label>
        {book.scenes.dailyCalls}
        <input
          type="number"
          min={1}
          max={10000}
          data-scene-daily-calls
          value={dailyCalls}
          onChange={(event) => setDailyCalls(Number(event.target.value))}
        />
      </label>
    )}
    {mode === 'cost' && (
      <>
        <label>
          {book.scenes.dailyBudgetUsd}
          <input
            type="number"
            min={1}
            data-scene-daily-micros
            value={dailyMaximumMicros}
            onChange={(event) => setDailyMaximumMicros(Number(event.target.value))}
          />
        </label>
        <label>
          {book.scenes.costPerImageUsd}
          <input
            type="number"
            min={1}
            data-scene-per-image-micros
            value={costPerImageMicros}
            onChange={(event) => setCostPerImageMicros(Number(event.target.value))}
          />
        </label>
      </>
    )}
    <p className="settings-note">
      {book.scenes.usageToday.replace('{calls}', String(settings.usageToday.reservedCalls))}
      {settings.usageToday.reservedMicros ? book.scenes.usageCost.replace('{micros}', String(settings.usageToday.reservedMicros.micros)) : ''}
    </p>
    <div className="settings-actions">
      <button type="button" data-scene-save disabled={enabled && (!selectedOption || !selectedOption.available)} onClick={() => void save()}>{book.scenes.save}</button>
    </div>
    {savedNotice && <p className="settings-note" role="status">{book.scenes.saved}</p>}
  </section>
}
