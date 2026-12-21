import React from 'react'
import type { Tier0PaperArtifactSpec } from '../../../shared'

/**
 * Deterministic Tier 0 paper artifacts (100% offline, red-green color-weakness accessible:
 * high luminance contrast >= 3:1 + >= 1.3px dark ink outline + distinct line dash & glyph coding).
 * Zero spoilers: `half-penciled` NEVER mentions future Day 102 or Qingxi's later name in SVG/alt!
 */
export function TracingLeafSheet({
  stage,
  compact = false,
  labelOverride,
}: {
  stage: 'half-penciled' | 'watercolor-finished'
  compact?: boolean
  labelOverride?: string
}): React.JSX.Element {
  const finished = stage === 'watercolor-finished'
  const aria = labelOverride ?? (finished ? '上完水彩的高山栎叶脉画稿' : '半描的高山栎叶脉描图纸（上缘锯齿尚未描完）')
  return (
    <svg className="paper-artifact-svg" viewBox="0 0 320 220" role="img" aria-label={aria}>
      <defs>
        <linearGradient id="lcaWoodBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#cfb79c" />
          <stop offset="100%" stopColor="#ad8d6e" />
        </linearGradient>
        <linearGradient id="lcaVellum" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fdfbf6" stopOpacity={finished ? '0.98' : '0.9'} />
          <stop offset="100%" stopColor="#f2eadc" stopOpacity={finished ? '0.96' : '0.84'} />
        </linearGradient>
        <radialGradient id="lcaLeafWash" cx="0.48" cy="0.52" r="0.46">
          <stop offset="0%" stopColor="#e8be7b" stopOpacity="0.76" />
          <stop offset="58%" stopColor="#b89258" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#5c6c7d" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect width="320" height="220" rx="8" fill="url(#lcaWoodBg)" />
      <path d="M0 44 Q110 38 320 49 M0 118 Q160 125 320 114 M0 182 Q140 176 320 186" stroke="#7d5f43" strokeOpacity="0.28" strokeWidth="1.4" fill="none" />

      <g transform="rotate(-3.2 160 110)">
        <rect x="34" y="20" width="252" height="180" rx="3" fill="url(#lcaVellum)" stroke="#5b544c" strokeWidth="1.4" />
        <path d="M34 38 L52 20 L52 38 Z" fill="#e5dccb" stroke="#6f675d" strokeWidth="1.3" />

        {finished && (
          <>
            <ellipse cx="158" cy="112" rx="86" ry="54" fill="url(#lcaLeafWash)" />
            <path d="M84 126 C96 82, 146 58, 226 68 C210 118, 172 154, 98 146 Z" fill="#d9ad6b" fillOpacity="0.42" />
          </>
        )}

        <path d="M78 134 C94 152, 158 160, 228 72" fill="none" stroke={finished ? '#3a2a1e' : '#3f4248'} strokeWidth="1.8" strokeLinecap="round" />
        <path
          d="M78 134 C92 84, 148 56, 228 72"
          fill="none"
          stroke={finished ? '#3a2a1e' : '#4b4e56'}
          strokeWidth={finished ? '1.8' : '1.45'}
          strokeDasharray={finished ? undefined : '6 4'}
          strokeLinecap="round"
        />
        <path d="M66 142 Q146 112 228 72" fill="none" stroke={finished ? '#2e2218' : '#3c3f46'} strokeWidth="1.9" strokeLinecap="round" />
        <path
          d="M106 124 L98 98 M132 114 L124 82 M160 102 L154 72 M188 90 L185 69 M120 119 L144 138 M150 107 L176 126 M180 94 L202 108"
          fill="none"
          stroke={finished ? '#3a2a1e' : '#4a4d54'}
          strokeWidth="1.35"
          strokeLinecap="round"
        />

        {!compact && (
          <text x="48" y="184" fontSize="11.5" fill="#3a2a1e" fontFamily="var(--font-body)">
            {labelOverride ?? (finished ? '水彩上色版高山栎叶脉' : '半描铅笔叶脉纸（上缘未描完）')}
          </text>
        )}
      </g>
    </svg>
  )
}

export function BookmarkDeskPlate({
  version,
  labelOverride,
}: {
  version: 'v1-flat' | 'v2-creased' | 'candidate-left'
  labelOverride?: string
}): React.JSX.Element {
  const creased = version === 'v2-creased'
  const onLeft = version === 'candidate-left'
  const bookX = onLeft ? 148 : 34
  const markX = onLeft ? 54 : 278

  return (
    <svg
      className="paper-artifact-svg"
      viewBox="0 0 400 232"
      role="img"
      aria-label={
        labelOverride ?? (creased
          ? '窗边木桌与右下角压出折痕的圆孔书签'
          : onLeft
            ? '画室候选构图：书签在左'
            : '窗边木桌与平整的圆孔书签')
      }
    >
      <defs>
        <linearGradient id="lcaDeskSun" x1="0" y1="0" x2="1" y2="0.8">
          <stop offset="0%" stopColor="#dfc9ae" />
          <stop offset="55%" stopColor="#c6a887" />
          <stop offset="100%" stopColor="#a78667" />
        </linearGradient>
      </defs>

      <rect width="400" height="232" fill="url(#lcaDeskSun)" />
      <polygon points="0,0 190,0 120,232 0,232" fill="#fff7e8" fillOpacity="0.24" />
      <path d="M0 58 H400 M0 128 H400 M0 194 H400" stroke="#7d5f43" strokeOpacity="0.22" strokeWidth="1.3" />

      <g stroke="#2e2318" strokeOpacity="0.6" strokeWidth="1.6" fill="none">
        <path d="M8 20 V8 H20" />
        <path d="M380 8 H392 V20" />
        <path d="M8 212 V224 H20" />
        <path d="M380 224 H392 V212" />
      </g>

      <g transform={`translate(${bookX}, 34)`}>
        <rect x="0" y="4" width="212" height="162" rx="4" fill="#3a3340" opacity="0.28" />
        <rect x="0" y="0" width="106" height="160" rx="3" fill="#faf5eb" stroke="#5d5348" strokeWidth="1.4" />
        <rect x="106" y="0" width="106" height="160" rx="3" fill="#f6efe2" stroke="#5d5348" strokeWidth="1.4" />
        <line x1="106" y1="2" x2="106" y2="158" stroke="#4f453b" strokeWidth="1.8" />
      </g>

      <g transform={`translate(${markX}, 44) rotate(${onLeft ? -4 : 5})`}>
        <rect x="3" y="4" width="54" height="142" rx="2" fill="#2c241d" opacity="0.22" />
        <path
          fill="#e4e3de"
          stroke="#3e3b36"
          strokeWidth="1.6"
          fillRule="evenodd"
          d={
            creased
              ? 'M0 0 H54 V124 L38 142 H0 Z M27 18 a5.2 5.2 0 1 0 0.01 0 Z'
              : 'M0 0 H54 V142 H0 Z M27 18 a5.2 5.2 0 1 0 0.01 0 Z'
          }
        />
        {creased && (
          <>
            <polygon points="38,124 54,124 38,142" fill="#faf7f0" stroke="#2e2a25" strokeWidth="1.5" strokeLinejoin="round" />
            <circle cx="45" cy="132" r="13" fill="none" stroke="#1f2540" strokeWidth="1.6" strokeDasharray="4 2.5" />
          </>
        )}
      </g>
    </svg>
  )
}

export function HanaikadaPaperPlate({
  variant = 'hanaikada-band',
  labelOverride,
}: {
  variant?: string
  labelOverride?: string
}): React.JSX.Element {
  const scattered = variant.includes('scatter')
  return (
    <svg
      className="paper-artifact-svg"
      viewBox="0 0 360 220"
      role="img"
      aria-label={labelOverride ?? (scattered ? '散开的河湾落花纸本版画' : '沿河湾漂流的花筏纸本版画')}
    >
      <rect width="360" height="220" rx="8" fill="#efe6d6" stroke="#4b433a" strokeWidth="1.6" />
      <path d="M0 128 Q90 98 180 124 T360 118 L360 220 L0 220 Z" fill="#cfd8e3" stroke="#2d3a4b" strokeWidth="1.5" />
      <path d="M18 146 Q110 132 204 148 T344 142" fill="none" stroke="#2d3a4b" strokeWidth="1.4" strokeDasharray="8 5" />
      <path d="M30 176 Q140 162 248 178 T338 170" fill="none" stroke="#2d3a4b" strokeWidth="1.3" strokeDasharray="5 5" />
      {(scattered
        ? [[68, 134], [136, 152], [202, 138], [264, 166], [308, 144]]
        : [[76, 136], [102, 140], [128, 138], [156, 142], [184, 144], [212, 140], [240, 145], [268, 142]]
      ).map(([x, y], idx) => (
        <ellipse
          key={idx}
          cx={x}
          cy={y}
          rx="11"
          ry="6"
          transform={`rotate(${(idx % 3 - 1) * 14} ${x} ${y})`}
          fill="#fbf5e8"
          stroke="#2c2432"
          strokeWidth="1.5"
        />
      ))}
      <text x="16" y="204" fontSize="11.5" fill="#2c2432" fontFamily="var(--font-body)">
        {labelOverride ?? (scattered ? '◇ 散落的河湾花瓣（离线纸本版画）' : '❖ 河湾花筏带（离线纸本版画）')}
      </text>
    </svg>
  )
}

export function Tier0ArtifactGraphic({
  artifact,
  compact = false,
}: {
  artifact: Pick<Tier0PaperArtifactSpec, 'variant' | 'label' | 'stateRevision'>
  compact?: boolean
}): React.JSX.Element {
  const v = artifact.variant
  if (v.includes('oak-leaf') || v.includes('leaf') || v.includes('tracing')) {
    const finished = v.includes('color') || v.includes('finish') || artifact.stateRevision >= 2
    return <TracingLeafSheet stage={finished ? 'watercolor-finished' : 'half-penciled'} compact={compact} labelOverride={artifact.label} />
  }
  if (v.includes('bookmark')) {
    const creased = v.includes('creased') || artifact.stateRevision >= 2
    return <BookmarkDeskPlate version={creased ? 'v2-creased' : 'v1-flat'} labelOverride={artifact.label} />
  }
  if (v.includes('hanaikada') || v.includes('petal')) {
    return <HanaikadaPaperPlate variant={v} labelOverride={artifact.label} />
  }
  return (
    <svg className="paper-artifact-svg" viewBox="0 0 320 200" role="img" aria-label={artifact.label}>
      <rect width="320" height="200" rx="8" fill="#f7f1e4" stroke="#3c352d" strokeWidth="1.6" />
      <rect x="24" y="24" width="272" height="152" rx="5" fill="#fdfaf2" stroke="#5a5046" strokeWidth="1.4" strokeDasharray="5 4" />
      <circle cx="160" cy="88" r="24" fill="none" stroke="#2e3350" strokeWidth="1.8" />
      <circle cx="160" cy="88" r="7" fill="#2e3350" />
      <text x="160" y="148" textAnchor="middle" fontSize="13" fill="#2e241b" fontFamily="var(--font-body)">
        {artifact.label}（v{artifact.stateRevision}）
      </text>
    </svg>
  )
}
