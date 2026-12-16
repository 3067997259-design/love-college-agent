import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot, WriterAddress } from '../../../shared'
import './documents.css'

export function FileIntake({ bridge, snapshot, onBusy }: {
  bridge: AppBridge; snapshot: AppSnapshot; onBusy?(busy: boolean): void
}) {
  const input = useRef<HTMLInputElement>(null)
  const picker = useRef<{ epoch: string; address?: WriterAddress } | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState(false)
  const [acceptedIds, setAcceptedIds] = useState<readonly string[]>([])
  const working = useRef(false)
  const address = snapshot.writer?.address
  const receive = useCallback(async (files: File[], target: { epoch: string; address?: WriterAddress } = { epoch: snapshot.epoch, address }) => {
    if (!bridge.importFiles || !files.length) return
    if (working.current) { setError(true); setNotice('上一份资料还在接收，请稍后再递。'); return }
    working.current = true
    onBusy?.(true)
    try {
      const ack = await bridge.importFiles(files, target.epoch, target.address)
      setAcceptedIds(ack.acceptedIds)
      setError(!!ack.error)
      setNotice(ack.error ? '资料未全部接收，请核对当前对话和文件。' : '')
    } catch {
      setAcceptedIds([]); setError(true); setNotice('文件接收失败')
    } finally { working.current = false; onBusy?.(false) }
  }, [bridge, snapshot.epoch, address, onBusy])
  useEffect(() => {
    if (!bridge.importFiles) return
    const dragover = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }
    const drop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return
      event.preventDefault(); event.stopPropagation()
      void receive(files)
    }
    window.addEventListener('dragover', dragover); window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragover', dragover); window.removeEventListener('drop', drop) }
  }, [bridge, receive])
  if (!bridge.importFiles || !snapshot.documents) return null
  const jobs = snapshot.documents.jobs.filter((job) => acceptedIds.includes(job.id))
  const failed = jobs.find((job) => job.status === 'failed')
  const progress = !acceptedIds.length ? '' : failed ? `资料整理失败：${failed.error?.code ?? '未知原因'}，请在资料卡重试`
    : jobs.some((job) => job.status === 'staged') ? '资料已暂存，等待模型连接或恢复处理'
    : jobs.some((job) => job.status === 'cancelled') ? '资料处理已取消'
    : jobs.length === acceptedIds.length && jobs.every((job) => job.status === 'ready') ? `已整理 ${jobs.length} 份资料，可在交付卡查看`
    : `已接收 ${acceptedIds.length} 份资料，正在整理`
  return <div className="file-intake">
    <button type="button" className="file-clip" aria-label="递给她一份资料" title="递给她一份资料" onClick={() => {
      picker.current = { epoch: snapshot.epoch, address }
      input.current?.click()
    }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 11.8l5.9-5.9a3.4 3.4 0 014.8 4.8l-7.6 7.6a5.1 5.1 0 01-7.2-7.2l7.3-7.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
    </button>
    <input ref={input} className="visually-hidden" type="file" multiple accept=".pdf,.txt,.md" aria-label="选择资料文件" onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''
      const target = picker.current
      picker.current = null
      void receive(files, target ?? undefined)
    }} />
    <span className="file-hint">可拖入 PDF／文本 · {snapshot.privacy.fileFilteringEnabled ? '独立隐私隔离' : snapshot.runtime?.developer.mode === 'developer' ? '暂存，等待开启 /privacy' : snapshot.modelSettings?.configuredSlots.includes('chat') ? '主模型直接整理' : '暂存，等待模型连接'}</span>
    {(notice || progress) && <span role={error || failed ? 'alert' : 'status'} className="file-notice">{[notice, progress].filter(Boolean).join('；')}</span>}
  </div>
}
