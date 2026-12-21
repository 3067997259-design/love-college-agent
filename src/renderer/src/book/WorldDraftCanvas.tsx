import React from 'react'
import type { WorldDraftStage, WorldDraftSurfaceTrace } from '../../../shared'

export interface WorldDraftCanvasProps {
  placeLabel: string
  stage: WorldDraftStage
  label?: string
  surfaceTraces?: readonly WorldDraftSurfaceTrace[]
  backdropSrc?: string | null
  disabled?: boolean
  onSketch?: () => void
  onErase?: () => void
  onCommit?: () => void
}

const TRACE_LABELS: Record<WorldDraftSurfaceTrace, string> = {
  rain_puddle: '≋ 雨后积水反光',
  footprints: '👣 留下的鞋印',
}

/**
 * Interactive world pencil-draft canvas (Coastal Footpath 3-record lifecycle:
 * blank -> pencil_draft [dashed graphite 6 4] -> committed [double navy solid]).
 * Fixes U4 permanently: `.wash-demo-canvas` explicitly spans full box (`min-height: 360px`)
 * and `.wash-line-layer` uses `object-fit: cover` so the canvas NEVER collapses to 2px.
 */
export function WorldDraftCanvas({
  placeLabel,
  stage,
  label = '海岸铅笔小径',
  surfaceTraces = [],
  backdropSrc,
  disabled = false,
  onSketch,
  onErase,
  onCommit,
}: WorldDraftCanvasProps): React.JSX.Element {
  return (
    <div
      className="wash-demo-canvas plate-fill"
      data-draft-stage={stage}
      data-growth={stage === 'committed' ? 'washed' : stage === 'pencil_draft' ? 'pencil' : 'blank'}
      style={{ position: 'relative', width: '100%', height: '100%', minHeight: 360 }}
    >
      {backdropSrc && (
        <img
          className="wash-line-layer"
          src={backdropSrc}
          alt={placeLabel}
          draggable={false}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
        />
      )}

      {/* Red-green color-weakness quadruple-coded vector draft overlay */}
      <svg
        className="draft-vector-overlay"
        viewBox="0 0 600 420"
        role="img"
        aria-label={`${placeLabel}：${label}（${stage === 'blank' ? '空白纸面' : stage === 'pencil_draft' ? '铅笔试画虚线' : '已落笔双层实线'}）`}
      >
        {stage === 'pencil_draft' && (
          <g>
            <path
              d="M90 350 Q220 270 330 240 T520 130"
              fill="none"
              stroke="var(--graphite, #3d3935)"
              strokeWidth="3"
              strokeDasharray="6 4"
              strokeLinecap="round"
            />
            <circle cx="90" cy="350" r="8" fill="#fbf7ee" stroke="var(--navy, #2e3350)" strokeWidth="2.2" />
            <circle cx="90" cy="350" r="3" fill="var(--navy, #2e3350)" />
            <circle cx="520" cy="130" r="8" fill="#fbf7ee" stroke="var(--navy, #2e3350)" strokeWidth="2.2" />
            <circle cx="520" cy="130" r="3" fill="var(--navy, #2e3350)" />
          </g>
        )}

        {stage === 'committed' && (
          <g>
            <path
              d="M90 350 Q220 270 330 240 T520 130"
              fill="none"
              stroke="var(--navy, #2e3350)"
              strokeWidth="5.5"
              strokeLinecap="round"
              opacity="0.35"
            />
            <path
              d="M90 350 Q220 270 330 240 T520 130"
              fill="none"
              stroke="var(--navy, #2e3350)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <circle cx="90" cy="350" r="7" fill="#fbf7ee" stroke="var(--navy, #2e3350)" strokeWidth="2.2" />
            <circle cx="520" cy="130" r="7" fill="#fbf7ee" stroke="var(--navy, #2e3350)" strokeWidth="2.2" />
          </g>
        )}

        {surfaceTraces.includes('rain_puddle') && (
          <g>
            <ellipse cx="295" cy="260" rx="44" ry="15" fill="#d8e3ef" fillOpacity="0.65" stroke="var(--navy, #2e3350)" strokeWidth="1.6" strokeDasharray="4 3" />
          </g>
        )}
        {surfaceTraces.includes('footprints') && (
          <g fill="var(--graphite, #3d3935)" opacity="0.82">
            <ellipse cx="215" cy="292" rx="6" ry="3.2" transform="rotate(-18 215 292)" />
            <ellipse cx="242" cy="278" rx="6" ry="3.2" transform="rotate(-15 242 278)" />
            <ellipse cx="272" cy="266" rx="6" ry="3.2" transform="rotate(-12 272 266)" />
          </g>
        )}
      </svg>

      {stage === 'blank' && (
        <div className="blank-page-prompt">
          <p>{placeLabel}这一侧还留着空白纸面。</p>
          {onSketch && (
            <button type="button" className="paper-action-btn" disabled={disabled} onClick={onSketch}>
              ✎ 铅笔试画一条小路
            </button>
          )}
        </div>
      )}

      {stage === 'pencil_draft' && (
        <div className="pencil-draft-tag">
          <span>✎ 铅笔试画：{label}（虚线草稿，未落笔）</span>
          <div className="pencil-draft-btns">
            {onCommit && (
              <button type="button" disabled={disabled} onClick={onCommit}>
                ✓ 落笔成路
              </button>
            )}
            {onErase && (
              <button type="button" className="muted" disabled={disabled} onClick={onErase}>
                擦掉
              </button>
            )}
          </div>
        </div>
      )}

      {stage === 'committed' && (
        <div className="pencil-draft-tag committed">
          <span>◎ 已落笔：{label}</span>
          {surfaceTraces.length > 0 && (
            <span className="draft-trace-badges">
              {surfaceTraces.map((t) => (
                <em key={t}>{TRACE_LABELS[t]}</em>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
