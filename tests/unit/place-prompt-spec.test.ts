import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditPlacePrompt,
  auditProductionManifest,
  compilePlacePrompt,
  isApprovedDirectorModelId,
  ribbonCanonInstruction,
} from '../../art/tools/place-prompt-spec'
import {
  beginRequest,
  canonical,
  digest,
  finishRequest,
  initializeBatch,
  productionManifestSchema,
} from '../../art/tools/place-workflow-core'

const repoRoot = resolve(__dirname, '../..')

describe('Argon/Gemini-tier prompt compiler, static auditor and critic-tier ledger gates', () => {
  it('preserves exact canonical SHA-256 of historical WB11 production manifests', () => {
    const raw = JSON.parse(readFileSync(join(repoRoot, 'art/prompts/2026-11-10-bookstore/boards-manifest.json'), 'utf8'))
    const parsed = productionManifestSchema.parse(raw)
    expect(digest(canonical(parsed))).toBe('9a042b7b3f290ff8567110940641af0eaa63770fec606b56410f175bf1f70595')
  })

  it('catches WB11 character-board prompt, single-sheet and tight face-mask defects without false positives on object slots', () => {
    const boardsRaw = JSON.parse(readFileSync(join(repoRoot, 'art/prompts/2026-11-10-bookstore/boards-manifest.json'), 'utf8'))
    const boardsAudit = auditProductionManifest(productionManifestSchema.parse(boardsRaw), repoRoot)
    expect(boardsAudit.ok).toBe(false)
    expect(boardsAudit.manifestIssues.map(i => i.code)).toContain('MISSING_DIRECTOR_PROVENANCE')

    const dayReport = boardsAudit.requestReports.find(r => r.id === 'board-day')!
    expect(dayReport.ok).toBe(false)
    expect(dayReport.issues.map(i => i.code)).toEqual(
      expect.arrayContaining([
        'MISSING_STRICT_CHARACTER_GATES',
        'SINGLE_UNCROPPED_DESIGN_SHEET',
        'RAW_FLOAT_COORDINATES_IN_PROMPT',
        'SYMMETRIC_TURNAROUND_POSE_RISK',
        'MISSING_EXPRESSION_FACE_CONTOUR_LOCK',
      ]),
    )

    const bookmarkReport = boardsAudit.requestReports.find(r => r.id === 'detail-bookmark-day')!
    expect(bookmarkReport.issues.map(i => i.code)).not.toContain('FACE_MASK_TOO_TIGHT')

    const faceProbeRaw = JSON.parse(
      readFileSync(join(repoRoot, 'art/prompts/2026-11-10-bookstore/face-probe/manifest.json'), 'utf8'),
    )
    // face-probe references raw/board-day.png which lives on maintainer art workspace; replace only edit-target path with an existing tracked PNG to test mask & prompt rules offline
    const calmPath = 'src/renderer/src/assets/character/taozi/approved/facing-user_calm.png'
    const calmBytes = readFileSync(join(repoRoot, calmPath))
    const syntheticFaceManifest = structuredClone(faceProbeRaw)
    syntheticFaceManifest.requests[0].inputs[0].source.file = {
      ...syntheticFaceManifest.requests[0].inputs[0].source.file,
      path: calmPath,
      sha256: digest(calmBytes),
      bytes: calmBytes.length,
    }
    const faceAudit = auditProductionManifest(productionManifestSchema.parse(syntheticFaceManifest), repoRoot)
    expect(faceAudit.requestReports[0].issues.map(i => i.code)).toContain('FACE_MASK_TOO_TIGHT')
  })

  it('compiles the v2 bookstore day spec into a clean, zero-issue prompt matching board-day.txt', () => {
    const spec = JSON.parse(
      readFileSync(join(repoRoot, 'art/prompts/2026-11-11-bookstore-v2/board-day-spec.json'), 'utf8'),
    )
    const compiled = compilePlacePrompt(spec)
    const saved = readFileSync(join(repoRoot, 'art/prompts/2026-11-11-bookstore-v2/board-day.txt'), 'utf8')
    expect(compiled.prompt + '\n').toBe(saved)
    expect(compiled.derivedPolicyHint).toEqual({
      expectedFacing: 'front',
      expectedRibbonScreenSide: 'right',
    })

    const audit = auditPlacePrompt(compiled.prompt, { depictsCharacter: true, kind: 'board', usesReferenceSheet: true })
    expect(audit).toEqual({ ok: true, issues: [] })

    // Verify all 4 body-turn ribbon mappings remain consistent with art-spec.md
    expect(ribbonCanonInstruction('three-quarter-left').expectedRibbonScreenSide).toBe('right')
    expect(ribbonCanonInstruction('three-quarter-right').expectedRibbonScreenSide).toBe('left')

    // Catch perspective lunge-split, cross-step, and double-heel tiptoe balance defects
    const doubleTiptoeLunge = auditPlacePrompt(
      'One foot rests slightly ahead of the other with both brown leather loafers poised lightly on the balls of her feet and her heels lifted gently while she turns her head.',
      { depictsCharacter: true, kind: 'detail-edit' },
    )
    expect(doubleTiptoeLunge.ok).toBe(false)
    expect(doubleTiptoeLunge.issues.map(i => i.code)).toContain('UNSTABLE_FOOT_GROUNDING_RISK')

    const halfStepSplit = auditPlacePrompt(
      'Her front right loafer plants softly while her back left foot rests half a step behind with the heel lifted.',
      { depictsCharacter: true, kind: 'detail-edit' },
    )
    expect(halfStepSplit.ok).toBe(false)
    expect(halfStepSplit.issues.map(i => i.code)).toContain('UNSTABLE_FOOT_GROUNDING_RISK')

    const wrenchedNeck = auditPlacePrompt(
      'Her torso angles at a 45-degree angle toward the right wooden bookcase while her left foot plants flat on the floor beneath her hip plumb line, and she turns her head smoothly back across her chest toward image-left.',
      { depictsCharacter: true, kind: 'detail-edit' },
    )
    expect(wrenchedNeck.ok).toBe(false)
    expect(wrenchedNeck.issues.map(i => i.code)).toContain('OVER_ROTATED_NECK_RISK')

    // Catch rubber S-curve hip-pop lean and support clean leaning / medium-framed poses without vertical-plumb injection
    const rubberSCurve = auditPlacePrompt(
      'She shifts her waist into an S-curve toward the railing while her feet stay vertical underneath.',
      { depictsCharacter: true, kind: 'detail-edit' },
    )
    expect(rubberSCurve.ok).toBe(false)
    expect(rubberSCurve.issues.map(i => i.code)).toContain('RUBBER_S_CURVE_LEAN_RISK')

    const leaningSpec = structuredClone(spec)
    leaningSpec.character.postureMode = 'railing-lean'
    leaningSpec.character.weightAndStance =
      'Leaning back casually against the rooftop railing in one straight relaxed diagonal line, legs angling forward away from the wall with weight resting comfortably along the parapet.'
    const compiledLean = compilePlacePrompt(leaningSpec)
    expect(compiledLean.prompt).not.toContain('within half a shoe-width')
    expect(compiledLean.prompt).toContain('ONE coherent gravity-supported straight diagonal')
    expect(auditPlacePrompt(compiledLean.prompt, { depictsCharacter: true, kind: 'board', usesReferenceSheet: true })).toEqual({
      ok: true,
      issues: [],
    })
  })

  it('accepts only Argon or Gemini Pro+ director/critic models when director governance is declared', () => {
    expect(isApprovedDirectorModelId('argon')).toBe(true)
    expect(isApprovedDirectorModelId('argon-v2')).toBe(true)
    expect(isApprovedDirectorModelId('gemini-3-pro')).toBe(true)
    expect(isApprovedDirectorModelId('gemini-2.5-pro')).toBe(true)
    expect(isApprovedDirectorModelId('gpt-image-2.6-sunburst')).toBe(false)
    expect(isApprovedDirectorModelId('gemini-2.5-flash-lite')).toBe(false)

    const spec = JSON.parse(
      readFileSync(join(repoRoot, 'art/prompts/2026-11-11-bookstore-v2/board-day-spec.json'), 'utf8'),
    )
    expect(() =>
      compilePlacePrompt({
        ...spec,
        director: { ...spec.director, modelId: 'gpt-4o-mini' },
      }),
    ).toThrow(/PROMPT_SPEC_DIRECTOR_MODEL_NOT_APPROVED/)

    // Ledger-level enforcement: a governed batch rejects sub-tier VLM observation receipts
    const work = mkdtempSync(join(tmpdir(), 'lca-prompt-spec-'))
    try {
      const inputsDir = join(work, 'inputs')
      rmSync(inputsDir, { recursive: true, force: true })
      const blueprintBytes = readFileSync(join(repoRoot, 'art/prompts/2026-11-10-bookstore/boards-blueprint.json'))
      const briefBytes = readFileSync(join(repoRoot, 'art/prompts/2026-11-10-bookstore/board-day-brief.json'))
      const promptBytes = Buffer.from('Observe character proportions and posture.\n', 'utf8')
      const targetPng = readFileSync(join(repoRoot, 'src/renderer/src/assets/character/taozi/approved/facing-user_calm.png'))
      writeFileSync(join(work, 'blueprint.json'), blueprintBytes)
      writeFileSync(join(work, 'brief.json'), briefBytes)
      writeFileSync(join(work, 'prompt.txt'), promptBytes)
      writeFileSync(join(work, 'target.png'), targetPng)

      const fileRef = (name: string, bytes: Buffer) => ({
        path: name,
        sha256: digest(bytes),
        bytes: bytes.length,
        origin: 'unit-test',
        license: 'test-only',
        permissionRef: 'synthetic-test',
      })
      const blueprintLayoutHash = digest(blueprintBytes)
      const briefObj = {
        ...JSON.parse(briefBytes.toString('utf8')),
        layoutHash: blueprintLayoutHash,
      }
      const adjustedBriefBytes = Buffer.from(JSON.stringify(briefObj), 'utf8')
      writeFileSync(join(work, 'brief.json'), adjustedBriefBytes)

      const manifest = productionManifestSchema.parse({
        version: 1,
        id: 'critic-gate-batch',
        mode: 'fixture',
        director: {
          tier: 'gemini-pro-or-above',
          modelId: 'gemini-3-pro',
          authoredBy: 'AfterRain',
          critiqueTier: 'gemini-pro-or-above',
        },
        layout: fileRef('blueprint.json', blueprintBytes),
        currency: 'USD',
        maxCalls: 1,
        maxCostMicros: 0,
        failureCounts: true,
        unknownCounts: true,
        stopOnFailure: true,
        retry: 'never',
        requests: [
          {
            id: 'observe-day',
            kind: 'observation',
            provider: 'local-critic',
            requestedModel: 'gemini-3-pro',
            prompt: fileRef('prompt.txt', promptBytes),
            brief: fileRef('brief.json', adjustedBriefBytes),
            reviewPolicy: {
              version: '1.1.0',
              depictsCharacter: true,
              expectedRibbonScreenSide: 'right',
              expectedFacing: 'front',
              bookRequired: false,
              requireCharacterFidelityGates: true,
            },
            inputs: [{ role: 'edit-target', source: { kind: 'file', file: fileRef('target.png', targetPng) } }],
            reserveMicros: 0,
            parameters: { width: 1536, height: 1024, format: 'json', quality: 'default', transparent: false },
          },
        ],
      })
      const batch = initializeBatch(work, work, manifest, {
        manifestHash: digest(canonical(manifest)),
        reference: 'synthetic-unit-test',
        reviewerAlias: 'fixture',
        atMs: 1,
      })
      const issued = beginRequest(batch.root, 'observe-day')
      const makeObs = (modelName: string) =>
        Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            id: 'obs-1',
            imageHash: digest(targetPng),
            atMs: 2,
            observer: { kind: 'model', model: modelName, requestId: 'req-1' },
            visiblePeople: 1,
            identity: 'consistent',
            adultAppearance: 'adult',
            faceProportionFidelity: 'matches-expression-sheet',
            poseNaturalness: 'natural-lived-in',
            ribbonScreenSide: 'right',
            facing: 'front',
            bookOrientation: 'not-visible',
            surfaceRelation: 'coherent-with-camera',
            hands: 'coherent',
            perspective: 'coherent',
            light: 'consistent',
            readableText: 'absent',
            notes: ['Unit test observation'],
          }),
          'utf8',
        )

      expect(() =>
        finishRequest(batch.root, 'observe-day', issued.ticket, {
          state: 'succeeded',
          output: makeObs('gemini-flash-lite'),
          receipt: {
            reportedModel: 'gemini-flash-lite',
            providerRequestId: 'req-1',
            usage: { inputTokens: 10, outputTokens: 10, costMicros: 0 },
            evidenceRef: 'unit-test',
          },
        }),
      ).toThrow(/OBSERVATION_CRITIC_TIER/)

      finishRequest(batch.root, 'observe-day', issued.ticket, {
        state: 'succeeded',
        output: makeObs('gemini-3-pro'),
        receipt: {
          reportedModel: 'gemini-3-pro',
          providerRequestId: 'req-1',
          usage: { inputTokens: 10, outputTokens: 10, costMicros: 0 },
          evidenceRef: 'unit-test',
        },
      })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
