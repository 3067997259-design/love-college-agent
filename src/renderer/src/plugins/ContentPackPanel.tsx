import { useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../shared'
import type { ContentPackCommand, ContentPackErrorCode, ContentPackItemView } from '../../../shared/content-packs'
import { sendCommand } from '../book/command'

const ERROR_TEXT: Record<ContentPackErrorCode, string> = {
  'invalid-manifest': '清单格式或内容不符合 v2 内容包规范。',
  'invalid-file-path': '包含不允许的相对路径、特殊字符或隐藏目录。',
  'symlink-or-link-escape': '检测到符号链接、硬链接或越界目录，已拒绝加载。',
  'code-content': '检测到脚本或可执行代码文件，内容包禁止携带代码。',
  'prohibited-gif-format': '不支持 GIF 动图，请改用 PNG/WebP 序列或无声 WebM。',
  'undeclared-pack-file': '存在未在清单或资源表中声明的多余文件。',
  'missing-pack-file': '清单引用的文件缺失，无法通过完整性核验。',
  'reserved-pack-namespace': '第三方包禁止使用内置命名空间前缀 lca.。',
  'builtin-assets-not-allowed': '第三方内容包不得引用宿主内置私有资源。',
  'permission-denied': '该内容包请求了超出 world 范围的权限或能力。',
  'incompatible-host-api': '内容包要求的宿主 API 版本不兼容。',
  'duplicate-pack': '已存在相同 ID 的内容包。',
  'duplicate-place': '地点 ID 与已启用包冲突。',
  'duplicate-souvenir': '纪念物 ID 与已启用包冲突。',
  'duplicate-asset': '资源 ID 与已启用包冲突。',
  'pack-too-large': '内容包文件总数或总体积超过上限（256 项 / 64 MiB）。',
  'asset-too-large': '单个图片（16 MiB）或无声视频（12 MiB）超过体积上限。',
  'unsupported-asset-mime': '媒体文件格式不受支持、校验损坏或包含音轨。',
  'asset-dimension-invalid': '媒体像素尺寸超出范围（1–4096）或与声明不一致。',
  'asset-hash-mismatch': '媒体文件的 SHA-256 与清单声明不一致。',
  'artifact-integrity-mismatch': '校验阶段前后内容发生变化或包内文件已损坏。',
  'invalid-place-content': '地点文案或内容事件结构无效。',
  'invalid-scene-layout': '场景图层布局定义无效。',
  'invalid-animation': '场景动态层声明无效。',
  'dependency-missing': '缺少所需的依赖内容包，或仍有已启用包依赖此包。',
  'dependency-cycle': '内容包依赖关系存在循环依赖。',
  'dependency-version-mismatch': '依赖包版本不满足版本范围要求。',
  'version-conflict': '同一版本号对应了不同的内容摘要，请递增版本号。',
  'downgrade-rejected': '禁止直接安装低于已批准最高版本的内容包。',
  'active-pack-busy': '当前正在使用相关功能或保存资料，请稍后再操作此内容包。',
  'approval-rejected': '待确认内容包指纹已失效，请重新选择文件夹校验。',
  'pack-not-found': '找不到对应内容包或缓存版本。',
  unavailable: '内容包服务暂不可用。',
}

const STATUS_LABEL: Record<ContentPackItemView['status'], { label: string; tone: string }> = {
  active: { label: '已启用', tone: 'ready' },
  'installed-disabled': { label: '已停用', tone: 'disabled' },
  failed: { label: '校验失败', tone: 'unknown' },
  removing: { label: '正在移除', tone: 'disabled' },
}

export function ContentPackPanel({ snapshot, bridge, search }: { snapshot: AppSnapshot; bridge: AppBridge; search: string }) {
  const view = snapshot.contentPacks
  const [selectedVersions, setSelectedVersions] = useState<Record<string, string>>({})
  const [dispatchError, setDispatchError] = useState('')
  const [pending, setPending] = useState(false)

  if (!view) return null

  const query = search.trim().toLowerCase()
  const matchesQuery = (...fields: (string | null | undefined)[]) =>
    !query || fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(query))

  const visibleItems = view.items.filter((item) => matchesQuery(item.name, item.id, item.description, ...item.placeIds))
  const visibleMissing = view.missingPacks.filter((missing) => matchesQuery(missing.packId, ...missing.placeLabels))
  const busy = pending || view.busy

  const send = async (body: ContentPackCommand) => {
    setPending(true)
    setDispatchError('')
    try {
      const result = await sendCommand(bridge, snapshot.epoch, body)
      if (!result.ok && result.code !== 'invalid-command') {
        setDispatchError(result.code)
      }
    } finally {
      setPending(false)
    }
  }

  const receipt = view.lastReceipt

  return (
    <section className="artifact-panel content-pack-panel" aria-label="世界内容包" data-content-packs-section>
      <div className="plugin-section-head">
        <div>
          <h3 className="plugin-section">世界内容包</h3>
          <p className="plugin-meta">仅加载声明 JSON 与静态/无声媒体 · 启用前需核对校验摘要</p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-small"
          data-action="content-pack-install"
          disabled={busy}
          onClick={() => void send({ type: 'content.pack.install' })}
        >
          选择内容包文件夹…
        </button>
      </div>

      {receipt && (
        <div className="plugin-notice content-pack-receipt" role="status" data-content-pack-receipt={receipt.status}>
          <span>
            {receipt.status === 'ok'
              ? `已完成${receipt.packId ? ` ${receipt.packId}` : ''}`
              : receipt.status === 'cancelled'
                ? '已取消内容包操作'
                : `${receipt.error ? ERROR_TEXT[receipt.error] ?? receipt.error : '内容包操作未通过'}${receipt.error ? `（${receipt.error}）` : ''}`}
          </span>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            data-action="content-pack-dismiss"
            disabled={busy}
            onClick={() => void send({ type: 'content.pack.dismiss' })}
          >
            知道了
          </button>
        </div>
      )}

      {dispatchError && !receipt && (
        <p className="plugin-dialog-error" role="alert">操作未能完成：<code>{dispatchError}</code></p>
      )}

      {view.pendingProposal && (
        <article className="artifact-card content-pack-proposal" data-content-pack-proposal={view.pendingProposal.packId}>
          <div className="artifact-card-head">
            <strong>
              {view.pendingProposal.action === 'upgrade' ? '确认升级内容包：' : '确认安装内容包：'}
              {view.pendingProposal.name}
            </strong>
            <span className="extension-badge" data-tone="pending">
              {view.pendingProposal.previousVersion
                ? `v${view.pendingProposal.previousVersion} → v${view.pendingProposal.version}`
                : `v${view.pendingProposal.version}`}
            </span>
          </div>
          <p className="plugin-meta">
            ID：<code>{view.pendingProposal.packId}</code> · {view.pendingProposal.fileCount} 个文件 · {Math.max(1, Math.ceil(view.pendingProposal.totalBytes / 1024))} KiB · 地点 {view.pendingProposal.placeIds.length} 处
          </p>
          <p className="plugin-meta">
            校验摘要：<code data-archive-digest={view.pendingProposal.archiveDigest}>{view.pendingProposal.archiveDigest.slice(0, 16)}…</code> · 卸载策略：
            {view.pendingProposal.retention.historicalAssets === 'retain-verified-media' ? '保留已获纪念物图片' : '仅保留文字墓碑'}
          </p>
          <div className="card-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              data-action="content-pack-approve"
              disabled={busy}
              onClick={() => void send({
                type: 'content.pack.approve',
                stageId: view.pendingProposal!.stageId,
                archiveDigest: view.pendingProposal!.archiveDigest,
              })}
            >
              确认启用
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              data-action="content-pack-cancel"
              disabled={pending}
              onClick={() => void send({ type: 'content.pack.cancel', stageId: view.pendingProposal!.stageId })}
            >
              取消
            </button>
          </div>
        </article>
      )}

      {visibleItems.map((item) => {
        const badge = STATUS_LABEL[item.status]
        const selected = selectedVersions[item.id] ?? item.activeVersion ?? item.cachedVersions[0]?.version ?? ''
        return (
          <article className="artifact-card" key={item.id} data-content-pack-id={item.id} data-pack-status={item.status}>
            <div className="artifact-card-head">
              <strong>{item.name}</strong>
              <span className="extension-badge" data-tone={badge.tone}>
                {badge.label}{item.activeVersion ? ` · v${item.activeVersion}` : ''}
              </span>
            </div>
            {item.description && <p className="plugin-meta">{item.description}</p>}
            <p className="plugin-meta">
              <code>{item.id}</code> · 地点 {item.placeIds.length} · 纪念物 {item.souvenirIds.length} · {item.retention.historicalAssets === 'retain-verified-media' ? '保留已获纪念物图片' : '仅保留文字墓碑'}
            </p>
            {item.lastError && (
              <p className="plugin-dialog-error" role="alert">
                {ERROR_TEXT[item.lastError] ?? item.lastError} <code>{item.lastError}</code>
              </p>
            )}
            <div className="artifact-card-actions">
              <div className="card-actions">
                {item.cachedVersions.length > 1 && (
                  <label className="artifact-provider">
                    <span>版本</span>
                    <select
                      aria-label={`${item.name} 缓存版本`}
                      value={selected}
                      disabled={busy}
                      onChange={(event) => setSelectedVersions((prev) => ({ ...prev, [item.id]: event.target.value }))}
                    >
                      {item.cachedVersions.map((ver) => (
                        <option key={ver.version} value={ver.version}>v{ver.version}</option>
                      ))}
                    </select>
                  </label>
                )}
                {item.status === 'active' ? (
                  <>
                    {item.cachedVersions.length > 1 && selected && selected !== item.activeVersion && (
                      <button
                        type="button"
                        className="btn btn-small btn-ghost"
                        data-action="content-pack-switch"
                        disabled={busy}
                        onClick={() => void send({ type: 'content.pack.enable', packId: item.id, version: selected })}
                      >
                        切换至 v{selected}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-small btn-ghost"
                      data-action="content-pack-disable"
                      disabled={busy}
                      onClick={() => void send({ type: 'content.pack.disable', packId: item.id })}
                    >
                      停用
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-small btn-primary"
                    data-action="content-pack-enable"
                    disabled={busy}
                    onClick={() => void send({ type: 'content.pack.enable', packId: item.id, ...(selected ? { version: selected } : {}) })}
                  >
                    启用
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  data-action="content-pack-remove"
                  disabled={busy}
                  onClick={() => void send({ type: 'content.pack.remove', packId: item.id })}
                >
                  移除
                </button>
              </div>
            </div>
          </article>
        )
      })}

      {visibleMissing.length > 0 && (
        <div className="content-pack-missing-list" aria-label="已卸载内容包的历史记录">
          {visibleMissing.map((missing) => (
            <article className="artifact-card" key={missing.packId} data-missing-pack-id={missing.packId}>
              <div className="artifact-card-head">
                <strong>{missing.placeLabels.join('、') || missing.packId}</strong>
                <span className="extension-badge" data-tone="disabled">缺失内容包 · v{missing.lastKnownVersion}</span>
              </div>
              <p className="plugin-meta">
                <code>{missing.packId}</code> · 曾到访 {missing.outingCount} 次 · 纪念物 {missing.souvenirCount} 件 ·{' '}
                {missing.historicalFallback === 'retained-media'
                  ? `已安全保留 ${missing.retainedMediaCount} 份核验图片`
                  : '当前以文字墓碑与线稿显示'}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
