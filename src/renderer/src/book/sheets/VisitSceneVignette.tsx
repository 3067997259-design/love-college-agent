import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../../shared'
import type { ArtifactProviderCommand } from '../../../../shared/artifact-providers'
import type { WorldSceneCommand, WorldSceneVignetteView } from '../../../../shared/world-scenes'
import book from '../../voice/book.zh.json'
import { sendCommand } from '../command'
import { awaySceneSrc } from '../life/awayAssets'

export function VisitSceneVignette({ vignette, placeLabel, snapshot, bridge, compact = false }: {
  vignette: WorldSceneVignetteView
  placeLabel: string
  snapshot: AppSnapshot
  bridge: AppBridge
  compact?: boolean
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState('')
  const token = vignette.status === 'ready' && !vignette.hidden ? vignette.viewToken : null
  const latestToken = useRef(token)
  useEffect(() => { latestToken.current = token }, [token])

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | null = null
    setBlobUrl(null)
    setReadFailed(false)
    if (!token || !vignette.artifact || !bridge.readArtifact) {
      return () => { cancelled = true }
    }
    const targetRef = vignette.artifact
    void (async () => {
      try {
        const chunks: Uint8Array[] = []
        let offset = 0
        let totalBytes = 0
        while (true) {
          const currentToken = latestToken.current
          if (!currentToken) throw new Error('unavailable')
          const reply = await bridge.readArtifact!(currentToken, offset)
          if (cancelled) return
          if (
            !reply.ok
            || reply.ref.id !== targetRef.id
            || reply.ref.sha256 !== targetRef.sha256
            || reply.offset !== offset
            || reply.mime !== 'image/png'
            || reply.totalBytes <= 0
          ) {
            throw new Error('unavailable')
          }
          totalBytes = reply.totalBytes
          const chunk = Uint8Array.from(atob(reply.base64), char => char.charCodeAt(0))
          if (!chunk.length || chunk.length > 1048576 || offset + chunk.length > totalBytes) throw new Error('invalid')
          chunks.push(chunk)
          offset += chunk.length
          if (offset >= totalBytes) break
        }
        const bytes = new Uint8Array(totalBytes)
        let cursor = 0
        for (const chunk of chunks) {
          bytes.set(chunk, cursor)
          cursor += chunk.length
        }
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
          .map(value => value.toString(16).padStart(2, '0'))
          .join('')
        if (cancelled) return
        if (digest !== targetRef.sha256) throw new Error('integrity')
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
        setBlobUrl(objectUrl)
      } catch {
        if (!cancelled) setReadFailed(true)
      }
    })()
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [token, vignette.artifact?.id, vignette.artifact?.sha256, bridge])

  const [fallbackFailedUrl, setFallbackFailedUrl] = useState<string | null>(null)
  const fallbackSrc = vignette.fallbackMediaUrl ?? (vignette.fallbackAssetKey ? awaySceneSrc(vignette.fallbackAssetKey) : undefined)
  const showGenerated = vignette.status === 'ready' && !vignette.hidden && !!blobUrl && !readFailed
  const showFallback = !vignette.hidden && !showGenerated && !!fallbackSrc && fallbackFailedUrl !== fallbackSrc

  const dispatchArtifact = async (body: ArtifactProviderCommand) => {
    setPending(true)
    setActionError('')
    try {
      const result = await sendCommand(bridge, snapshot.epoch, body)
      if (!result.ok) setActionError(result.code)
    } finally {
      setPending(false)
    }
  }

  const dispatchScene = async (body: WorldSceneCommand) => {
    setPending(true)
    setActionError('')
    try {
      const result = await sendCommand(bridge, snapshot.epoch, body)
      if (!result.ok) setActionError(result.code)
    } finally {
      setPending(false)
    }
  }

  const canToggleHide = !vignette.historical && !!vignette.artifact && !!vignette.viewToken
  const showActions = canToggleHide || (!vignette.historical && vignette.canRegenerate)

  return (
    <figure
      className="visit-scene-vignette"
      data-visit-vignette={vignette.visitId}
      data-vignette-status={vignette.status}
      data-compact={compact ? 'true' : undefined}
    >
      {vignette.hidden ? (
        <p className="visit-vignette-hidden">{book.scenes.hiddenNote}</p>
      ) : showGenerated ? (
        <img
          className="visit-vignette-img"
          data-vignette-source="generated"
          src={blobUrl}
          alt={`${placeLabel}场景小图`}
        />
      ) : showFallback ? (
        <img
          className="visit-vignette-img"
          data-vignette-source="static-fallback"
          src={fallbackSrc}
          alt={`${placeLabel}${book.scenes.staticFallback}`}
          onError={() => setFallbackFailedUrl(fallbackSrc!)}
        />
      ) : null}
      <figcaption className="visit-vignette-bar">
        <span className="visit-vignette-meta">
          {vignette.sourceLabel}
          {vignette.status === 'generating' ? ` · ${book.scenes.generating}` : ''}
          {vignette.historical ? ` · ${book.scenes.historical}` : ''}
          {readFailed ? ` · ${book.scenes.readError}` : ''}
        </span>
        {showActions && (
          <span className="visit-vignette-actions">
            {canToggleHide && (
              <button
                type="button"
                className="btn btn-small btn-ghost"
                data-action="toggle-hide"
                disabled={pending}
                onClick={() => void dispatchArtifact({
                  type: vignette.hidden ? 'artifact.show' : 'artifact.hide',
                  viewToken: vignette.viewToken!,
                })}
              >
                {vignette.hidden ? book.scenes.show : book.scenes.hide}
              </button>
            )}
            {!vignette.historical && vignette.canRegenerate && (
              <button
                type="button"
                className="btn btn-small btn-ghost"
                data-action="regenerate"
                disabled={pending || vignette.status === 'generating'}
                onClick={() => void dispatchScene({
                  type: 'world.scenes.regenerate',
                  visitId: vignette.visitId,
                })}
              >
                {book.scenes.regenerate}
              </button>
            )}
          </span>
        )}
      </figcaption>
      {actionError && <p className="extension-feedback" role="status">{actionError}</p>}
    </figure>
  )
}
