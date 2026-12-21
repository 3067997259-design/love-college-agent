import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AtelierLightbox } from '../../src/renderer/src/book/AtelierLightbox'
import { WorldDraftCanvas } from '../../src/renderer/src/book/WorldDraftCanvas'
import { InlineErrorCard } from '../../src/renderer/src/design/InlineErrorCard'
import { TracingLeafSheet } from '../../src/renderer/src/book/PaperArtifacts'

describe('Phase 4 ui-next promotion — React SSR component invariants (U1, U4, Cherry Studio)', () => {
  it('U1: inspect_original Day 13 lightbox renders ZERO Day 102 or Qingxi spoiler text in DOM or alt', () => {
    const html = renderToStaticMarkup(
      React.createElement(AtelierLightbox, {
        payload: {
          purpose: 'inspect_original',
          slotId: 'slot:local:main:d13',
          entityId: 'spec:oak-leaf',
          stateRevision: 1,
          artifactVariant: 'oak-leaf-half-penciled',
          labelAtPage: '半描的高山栎叶脉纸',
          pageDay: 13,
          caption: '上缘锯齿还未描完',
        },
        onClose: () => {},
      }),
    )

    expect(html).toContain('半描的高山栎叶脉纸')
    expect(html).toContain('第 13 页')
    expect(html).not.toContain('晴汐')
    expect(html).not.toContain('第 102 天')
    expect(html).not.toContain('第 64 天')
    expect(html).not.toContain('role="tablist"')

    // Direct TracingLeafSheet half-penciled SVG also has zero spoilers and preserves dashed outline
    const svgHtml = renderToStaticMarkup(React.createElement(TracingLeafSheet, { stage: 'half-penciled' }))
    expect(svgHtml).not.toContain('晴汐')
    expect(svgHtml).toContain('stroke-dasharray="6 4"')
  })

  it('U4: WorldDraftCanvas enforces min-height >= 360px and quadruple-coded dashed/solid strokes + traces', () => {
    const pencilHtml = renderToStaticMarkup(
      React.createElement(WorldDraftCanvas, {
        placeLabel: '海堤',
        stage: 'pencil_draft',
        label: '海岸铅笔小径',
        surfaceTraces: ['rain_puddle'],
        onCommit: () => {},
        onErase: () => {},
      }),
    )
    expect(pencilHtml).toContain('min-height:360px')
    expect(pencilHtml).toContain('stroke-dasharray="6 4"')
    expect(pencilHtml).toContain('落笔成路')
    expect(pencilHtml).toContain('擦掉')

    const readonlyPencilHtml = renderToStaticMarkup(
      React.createElement(WorldDraftCanvas, {
        placeLabel: '海堤',
        stage: 'pencil_draft',
        label: '海岸铅笔小径',
      }),
    )
    expect(readonlyPencilHtml).not.toContain('落笔成路')

    const committedHtml = renderToStaticMarkup(
      React.createElement(WorldDraftCanvas, {
        placeLabel: '海堤',
        stage: 'committed',
        label: '海岸铅笔小径',
        surfaceTraces: ['rain_puddle', 'footprints'],
      }),
    )
    expect(committedHtml).toContain('雨后积水反光')
    expect(committedHtml).toContain('留下的鞋印')
  })

  it('renders Cherry Studio InlineErrorCard with warning glyph, plain summary, and collapsible details without secrets', () => {
    const html = renderToStaticMarkup(
      React.createElement(InlineErrorCard, {
        error: { code: 'connection-failed', retryable: true, detailsId: 'err-123' },
      }),
    )
    expect(html).toContain('⚠')
    expect(html).toContain('草稿和原画都已保留')
    expect(html).toContain('错误详情')
  })
})
