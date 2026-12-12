/**
 * Maintainer prompt compiler and static quality auditor for world-place art production.
 * Codifies lessons from the 2026-11-09 GPT-image 2.6 spike (Argon-directed) vs 2026-11-10 WB11:
 *   1. Prompt authoring, visual critique, and edit recipes require Argon or Gemini Pro+ multimodal models.
 *   2. Full/medium-wide character boards require dual visual anchors (cropped text-free identity + close-up expression/style)
 *      rather than feeding the full 4115x3571 typography-heavy design sheet alone.
 *   3. Character prompts must specify contrapposto weight shift, three-quarter body turn, lived-in asymmetric hands,
 *      explicit turnaround-pose isolation, and natural compositional zones (never raw x=0.47..0.69 float boxes).
 */
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  directorProvenanceSchema,
  directorTierSchema,
  isApprovedDirectorModelId,
  safePath,
  type DirectorProvenance,
  type DirectorTier,
  type ProductionManifest,
} from './place-workflow-core'

export { directorProvenanceSchema, directorTierSchema, isApprovedDirectorModelId, type DirectorProvenance, type DirectorTier }

export const characterBodyTurnSchema = z.enum([
  'front-three-quarter-right',
  'front-three-quarter-left',
  'three-quarter-right',
  'three-quarter-left',
])
export type CharacterBodyTurn = z.infer<typeof characterBodyTurnSchema>

export function ribbonCanonInstruction(bodyTurn: CharacterBodyTurn): {
  expectedFacing: 'front' | 'left' | 'right'
  expectedRibbonScreenSide: 'left' | 'right'
  prose: string
} {
  switch (bodyTurn) {
    case 'front-three-quarter-right':
      return {
        expectedFacing: 'front',
        expectedRibbonScreenSide: 'right',
        prose:
          'A thin dark navy ribbon (#2E3350) is tied in her hair on HER anatomical left side; in this front three-quarter view turned slightly toward image right, it sits on the RIGHT side of her head on screen with two short straight tails like a bookmark ribbon.',
      }
    case 'front-three-quarter-left':
      return {
        expectedFacing: 'front',
        expectedRibbonScreenSide: 'right',
        prose:
          'A thin dark navy ribbon (#2E3350) is tied in her hair on HER anatomical left side; because her head and torso angle gently toward image left, her left temple faces the camera and the ribbon is clearly visible above her left ear (on the right side of her head on screen) with two short straight bookmark tails.',
      }
    case 'three-quarter-left':
      return {
        expectedFacing: 'left',
        expectedRibbonScreenSide: 'right',
        prose:
          'A thin dark navy ribbon (#2E3350) is tied on HER anatomical left side; as she faces three-quarter toward image left, her left side faces the viewer so the ribbon and its two short bookmark-like tails are clearly visible above her left ear (on the right side of her head silhouette).',
      }
    case 'three-quarter-right':
      return {
        expectedFacing: 'right',
        expectedRibbonScreenSide: 'left',
        prose:
          'A thin dark navy ribbon (#2E3350) is tied on HER anatomical left side; as she faces three-quarter toward image right, her left side is on the far side away from the camera, so at most a tiny tip of the navy tail peeks at the far left contour — never move the ribbon onto her right ear.',
      }
  }
}

const nonEmptyLine = z.string().min(8).max(1200)
const referenceBindingSchema = z.strictObject({
  index: z.number().int().min(1).max(8),
  role: z.enum([
    'identity-cropped-no-text',
    'expression-closeup-anchor',
    'style-palette-only',
    'layout-mood-only',
    'edit-target-base',
    'mask-guide',
  ]),
  instruction: nonEmptyLine,
})

const characterDirectionSchema = z.strictObject({
  outfit: z.enum(['outdoor-capelet', 'indoor-cardigan']),
  bodyTurn: characterBodyTurnSchema,
  postureMode: z.enum(['standing', 'seated', 'railing-lean', 'medium-framed']).optional(),
  weightAndStance: nonEmptyLine,
  handAndPropAction: nonEmptyLine,
  headAndGaze: nonEmptyLine,
  compositionalPlacement: nonEmptyLine,
})

export const placePromptSpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('character-board'),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    director: directorProvenanceSchema,
    canvas: z.strictObject({ width: z.number().int().min(512).max(4096), height: z.number().int().min(512).max(4096) }),
    recommendedModel: z.enum(['gpt-image-2.6-sunburst', 'builtin-image-gen']),
    references: z.array(referenceBindingSchema).min(2).max(6),
    sceneDescription: nonEmptyLine,
    character: characterDirectionSchema,
    spatialReserveProse: z.array(nonEmptyLine).min(1).max(6),
    lightingAndStyle: nonEmptyLine,
    extraAvoid: z.array(z.string().min(2).max(240)).max(12).optional(),
  }),
  z.strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('daypart-board'),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    director: directorProvenanceSchema,
    daypart: z.enum(['evening', 'night']),
    canvas: z.strictObject({ width: z.number().int().min(512).max(4096), height: z.number().int().min(512).max(4096) }),
    references: z.array(referenceBindingSchema).min(2).max(4),
    lightingShift: nonEmptyLine,
    invariants: nonEmptyLine,
  }),
  z.strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('detail-edit'),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    director: directorProvenanceSchema,
    slotId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
    canvas: z.strictObject({ width: z.number().int().min(512).max(4096), height: z.number().int().min(512).max(4096) }),
    references: z.array(referenceBindingSchema).min(2).max(4),
    targetChange: nonEmptyLine,
    surroundingInvariants: nonEmptyLine,
  }),
])
export type PlacePromptSpec = z.infer<typeof placePromptSpecSchema>

const OUTFIT_CANON: Record<'outdoor-capelet' | 'indoor-cardigan', string> = {
  'outdoor-capelet':
    'white blouse with a small rounded collar, short dark navy capelet covering the shoulders to the elbows with a small round gold clasp at the neck, pale lavender pleated calf-length skirt (#E1D4E6), white crew socks, brown leather loafers.',
  'indoor-cardigan':
    'white blouse with a small rounded collar, cream knit cardigan (#FDF5E2), pale lavender calf-length skirt (#E1D4E6), white socks, light grey indoor slippers.',
}

const FACE_CANON =
  'chin-length pastel peach-pink bob (#F1D0C6 highlight, #E8C2D1 soft lavender-pink inward tips), soft rounded cheek-to-jawline contour with a gentle chin matching her adopted close-up expression sheets, wide-set muted greyish-amber eyes (#9C8C83), calm closed-mouth expression, slender young-adult college-student proportions (never sharp V-chin anime narrowing, oversized childlike eyes, or chibi proportions).'

const FOOT_GROUNDING_CANON =
  'Her primary standing foot plants full-soled and completely flat on the floor (both heel and forefoot firmly grounded) directly beneath her hip and torso vertical plumb line, aligned with the room walking direction. Keep both feet compactly close together at nearly the same floor depth (within half a shoe-width, knees softly gathered rather than split front-to-back). If the non-weight-bearing accent foot has a gentle heel lift, keep it tucked right beside the flat-planted support foot at the same floor depth with its forefoot solidly on the floor and its heel raised at most 2.5 centimeters.'

const LEAN_BIOMECHANICS_CANON =
  'Her torso, hips, and legs follow ONE coherent gravity-supported straight diagonal or gentle single-arc C-line into her railing or wall support (never an unanchored sideways waist S-bend twisting away from her legs or collar).'

const NECK_KINEMATICS_CANON =
  'Share any turn smoothly across pelvis, ribcage, and neck: keep her upper chest and gold collar clasp rotated within 20 to 25 degrees of her gaze direction so her chin stays comfortably above her inner collarbone near the collar clasp (never wrenching her neck so her chin aligns over the middle of her shoulder, and never tilting her head backward or jutting her chin upward).'

/** Compile a structured Argon/Gemini-directed spec into a clean, natural-language image prompt. */
export function compilePlacePrompt(input: unknown): {
  prompt: string
  derivedPolicyHint?: { expectedFacing: 'front' | 'left' | 'right'; expectedRibbonScreenSide: 'left' | 'right' }
} {
  const spec = placePromptSpecSchema.parse(input)
  if (!isApprovedDirectorModelId(spec.director.modelId)) {
    throw new Error(`PROMPT_SPEC_DIRECTOR_MODEL_NOT_APPROVED:${spec.director.modelId}`)
  }
  const refLines = [...spec.references]
    .sort((a, b) => a.index - b.index)
    .map(ref => `Image ${ref.index} (${ref.role}): ${ref.instruction}`)
    .join(' ')

  if (spec.kind === 'character-board') {
    const hasIdentity = spec.references.some(ref => ref.role === 'identity-cropped-no-text')
    const hasFaceOrStyle = spec.references.some(ref => ref.role === 'expression-closeup-anchor' || ref.role === 'style-palette-only')
    if (!hasIdentity || !hasFaceOrStyle) {
      throw new Error('PROMPT_SPEC_DUAL_ANCHOR_REQUIRED')
    }
    const ribbon = ribbonCanonInstruction(spec.character.bodyTurn)
    const postureMode = spec.character.postureMode
    const isSeated = postureMode === 'seated' || /\b(?:sitting|seated|sits)\b/i.test(spec.character.weightAndStance)
    const isLeanOrMedium = postureMode === 'railing-lean' || postureMode === 'medium-framed'
    const stanceCanon = isSeated ? '' : isLeanOrMedium ? `${LEAN_BIOMECHANICS_CANON} ` : `${FOOT_GROUNDING_CANON} `
    const avoid = [
      'standing stiffly at attention',
      'copied turnaround A-pose with symmetric hanging arms or parallel locked feet',
      'front-to-back mini-lunge split stance, crossed-ankle step perpendicular to the walkway, or lifting both heels off the floor',
      'over-rotated owl neck with chin aligned over the middle of her shoulder, or backward-tilted head / raised chin',
      ...(isLeanOrMedium ? ['unanchored sideways waist S-bend or twisted spine against a flat railing'] : []),
      'sharp narrowed V-chin or generic anime face drift',
      'mirrored character or ribbon on her right side',
      'tabletops or book pages flattened toward the viewer against room perspective',
      'readable text, book titles, signs, logos, watermarks, panel borders, extra people',
      ...(spec.extraAvoid ?? []),
    ].join('; ')

    const sections = [
      `References: ${refLines} Create one new original ${spec.canvas.width}x${spec.canvas.height} single-panel illustration. Do NOT copy the standing turnaround A-pose, grid layout, or neutral mannequin posture from the character sheet.`,
      `Scene & Camera: ${spec.sceneDescription}`,
      `Character & Lived-In Posture: Taozi, the exact same young adult college student shown in the identity and close-up expression references. ${spec.character.compositionalPlacement} ${spec.character.weightAndStance} ${stanceCanon}${spec.character.handAndPropAction} ${spec.character.headAndGaze} ${NECK_KINEMATICS_CANON}`,
      `Face, Hair & Ribbon Lock: ${FACE_CANON} ${ribbon.prose}`,
      `Outfit: ${OUTFIT_CANON[spec.character.outfit]}`,
      `Spatial Composition & Object Orientation: ${spec.spatialReserveProse.join(' ')} All shelves, tabletops, floorboards, and props share one coherent camera perspective; surfaces and any handled object orient naturally to the room and user rather than rotating flat toward the viewer.`,
      `Lighting & Style: ${spec.lightingAndStyle}`,
      `Avoid: ${avoid}.`,
    ]
    return {
      prompt: sections.join('\n\n'),
      derivedPolicyHint: {
        expectedFacing: ribbon.expectedFacing,
        expectedRibbonScreenSide: ribbon.expectedRibbonScreenSide,
      },
    }
  }

  if (spec.kind === 'daypart-board') {
    const sections = [
      `References: ${refLines}`,
      `Daypart Relighting (${spec.daypart}): Output one ${spec.canvas.width}x${spec.canvas.height} PNG preserving the exact camera, room geometry, furniture perspective, props, and character drawing of the base board while changing illumination only: ${spec.lightingShift}`,
      `Strict Invariants: ${spec.invariants} Keep Taozi's exact facial contour, eye spacing, pastel peach bob, navy ribbon on her anatomical left, outfit folds, contrapposto stance, and hand positions unchanged. No readable text, signs, watermarks, or added people.`,
    ]
    return { prompt: sections.join('\n\n') }
  }

  const sections = [
    `References: ${refLines}`,
    `Bounded Slot Edit (${spec.slotId}): Output a ${spec.canvas.width}x${spec.canvas.height} PNG at identical framing and scale (recommended complexity: low). Modify only the masked target region: ${spec.targetChange}`,
    `Preserve Outside Mask: ${spec.surroundingInvariants} Keep all furniture perspective coherent with the existing camera; no readable text, labels, or lighting shift outside the edited detail.`,
  ]
  return { prompt: sections.join('\n\n') }
}

export type PromptAuditIssue = {
  code:
    | 'RAW_FLOAT_COORDINATES_IN_PROMPT'
    | 'SYMMETRIC_TURNAROUND_POSE_RISK'
    | 'UNSTABLE_FOOT_GROUNDING_RISK'
    | 'RUBBER_S_CURVE_LEAN_RISK'
    | 'OVER_ROTATED_NECK_RISK'
    | 'MISSING_TURNAROUND_POSE_ISOLATION'
    | 'MISSING_EXPRESSION_FACE_CONTOUR_LOCK'
    | 'MISSING_RIBBON_ANATOMICAL_CANON'
    | 'MISSING_SPATIAL_ORIENTATION_GUARD'
    | 'UNAPPROVED_DIRECTOR_TIER'
    | 'MISSING_DIRECTOR_PROVENANCE'
    | 'SINGLE_UNCROPPED_DESIGN_SHEET'
    | 'MISSING_STRICT_CHARACTER_GATES'
    | 'FACE_MASK_TOO_TIGHT'
  severity: 'error' | 'warning'
  message: string
}

export function auditPlacePrompt(
  promptText: string,
  options: { depictsCharacter: boolean; kind?: 'board' | 'detail-edit' | 'icon'; usesReferenceSheet?: boolean },
): { ok: boolean; issues: PromptAuditIssue[] } {
  const issues: PromptAuditIssue[] = []
  const text = promptText.trim()
  const positiveText = text.replace(/\n\s*Avoid:[\s\S]*$/i, '')

  if (/\b[xy]\s*=\s*0\.\d+\s*\.\.\s*0\.\d+/i.test(text)) {
    issues.push({
      code: 'RAW_FLOAT_COORDINATES_IN_PROMPT',
      severity: 'error',
      message:
        'Prompt embeds raw normalized float coordinates (e.g. x=0.47..0.69). Keep numeric anchor bounds in PlaceSceneLayout and describe placement in natural compositional thirds so gpt-image does not stiffen into a diagram.',
    })
  }

  if (options.depictsCharacter) {
    const hasPerspectiveStrideSplit =
      /\b(?:half[-\s]+a[-\s]+step|half[-\s]+step)\s+(?:forward|behind|back|ahead)\b/i.test(positiveText) ||
      /\bone\s+foot\s+(?:rests\s+)?(?:slightly\s+)?ahead\s+of\s+the\s+other\b/i.test(positiveText)
    const hasDoubleHeelLift = /\bboth\b[^.\n]{0,80}\bheels\s+(?:lifted|raised)\b/i.test(positiveText)
    const hasHeelLiftOrTiptoe = /\b(?:tiptoe|heels?\s+(?:lifted|raised))\b/i.test(positiveText)
    const hasFlatPlumbSupport = /\b(?:full-soled|flat\s+on\s+the\s+floor|flat-planted|plumb\s+line)\b/i.test(positiveText)
    const isSeated = /\b(?:sitting|seated|sits)\b/i.test(positiveText)
    const isLeanOrMedium =
      /\b(?:leaning\s+(?:back|forward)(?:\s+\w+){0,2}\s+(?:against|over|onto)|leans\s+(?:back|forward)(?:\s+\w+){0,2}\s+(?:against|over|onto)|gravity-supported\s+straight\s+diagonal|forearms?\s+rest(?:ing|s)?\s+(?:along|on)\s+the\s+(?:top\s+)?(?:metal\s+)?railing|knee-up|mid-thigh-up|waist-up|medium\s+three-quarter\s+shot)\b/i.test(
        positiveText,
      )
    const missingBoardGrounding = options.kind !== 'detail-edit' && !isSeated && !isLeanOrMedium && !hasFlatPlumbSupport

    if (hasPerspectiveStrideSplit || hasDoubleHeelLift || (hasHeelLiftOrTiptoe && !hasFlatPlumbSupport) || missingBoardGrounding) {
      issues.push({
        code: 'UNSTABLE_FOOT_GROUNDING_RISK',
        severity: 'error',
        message:
          'Standing/tiptoe character prompt risks foreshortened mini-lunge, sideways cross-step, or off-balance double-tiptoe. Anchor one primary support foot full-soled and flat directly beneath her hip plumb line, keep both feet compactly close at the same floor depth, and limit any heel lift to a non-weight-bearing accent foot beside the planted foot.',
      })
    }

    const asksForRubberSCurve = /\b(?:s-curve|s-bend|hip\s+juts?\s+sideways)\b/i.test(
      positiveText.replace(/never\s+an\s+unanchored\s+sideways\s+waist\s+s-bend/gi, ''),
    )
    if (asksForRubberSCurve) {
      issues.push({
        code: 'RUBBER_S_CURVE_LEAN_RISK',
        severity: 'error',
        message:
          'Prompt asks for a sideways S-curve / hip-pop lean, which twists the waist and neck against a flat railing. Use ONE coherent straight diagonal or gentle single-arc C-line into the support with an oblique camera angle (see character-pose-dynamics skill).',
      })
    }

    const torsoTurnedIntoRightShelf =
      /\b(?:torso|body|chest|shoulders)[\s\S]{0,60}\b(?:45[-\s]+degree|half-toward\s+the\s+right|facing\s+front-right|toward\s+the\s+(?:right\s+)?(?:wooden\s+)?bookcase|toward\s+the\s+shelves)\b/i.test(
        positiveText,
      )
    const headWrenchedOpposite =
      /\bturns\s+her\s+head\s+(?:smoothly\s+)?back\s+across\s+her\s+chest\b/i.test(positiveText) ||
      /\bover\s+her\s+(?:right|left)\s+shoulder\b/i.test(positiveText)
    if (torsoTurnedIntoRightShelf && headWrenchedOpposite) {
      issues.push({
        code: 'OVER_ROTATED_NECK_RISK',
        severity: 'error',
        message:
          'Prompt points chest/shoulders toward one side while turning the head back across the chest to the opposite side, wrenching the chin over the middle of the shoulder. Share rotation across pelvis, ribcage, and neck so chest/collar clasp stays within 20-25 degrees of her gaze.',
      })
    }
  }

  if (options.depictsCharacter && options.kind !== 'detail-edit') {
    const hasContrappostoOrTurn =
      /\b(contrapposto|three-quarter|weight\s+(?:shifted|resting|on\s+her)|asymmetric|slightly\s+angled|leaning\s+lightly)\b/i.test(text)
    const hasPassiveFrontalTrigger =
      /\bfaces\s+mostly\s+forward\b/i.test(text) && /\bhands\s+rest\s+naturally,\s*empty\b/i.test(text)

    if (hasPassiveFrontalTrigger || !hasContrappostoOrTurn) {
      issues.push({
        code: 'SYMMETRIC_TURNAROUND_POSE_RISK',
        severity: 'error',
        message:
          'Character board prompt lacks contrapposto / three-quarter body turn / weight-shift direction or uses passive frontal empty-hand phrasing that triggers a stiff military/turnaround A-pose.',
      })
    }

    if (options.usesReferenceSheet !== false && !/\bnot\s+copy\b[\s\S]{0,80}\b(turnaround|A-pose|standing\s+pose|mannequin)/i.test(text)) {
      issues.push({
        code: 'MISSING_TURNAROUND_POSE_ISOLATION',
        severity: 'warning',
        message:
          'Prompt references a character sheet without explicitly instructing the model not to copy the standing turnaround A-pose.',
      })
    }

    const hasFaceContourLock =
      /\b(cheek|jawline|rounded\s+cheek|expression\s+sheet|expression\s+reference|V-chin)\b/i.test(text)
    if (!hasFaceContourLock) {
      issues.push({
        code: 'MISSING_EXPRESSION_FACE_CONTOUR_LOCK',
        severity: 'error',
        message:
          'Character board prompt does not lock cheek/jawline fullness against adopted expression sheets (risking generic V-chin facial drift at wide/medium-wide scale).',
      })
    }

    if (!/\b(anatomical\s+left|her\s+own\s+left)\b/i.test(text)) {
      issues.push({
        code: 'MISSING_RIBBON_ANATOMICAL_CANON',
        severity: 'error',
        message: 'Character board prompt must state that the navy ribbon is tied on her anatomical left and map its screen side.',
      })
    }

    if (!/\b(perspective|orient|flattened\s+toward\s+the\s+viewer|coherent\s+camera)\b/i.test(text)) {
      issues.push({
        code: 'MISSING_SPATIAL_ORIENTATION_GUARD',
        severity: 'warning',
        message: 'Prompt should guard against props or oblique furniture surfaces flattening toward the viewer.',
      })
    }
  }

  return {
    ok: !issues.some(issue => issue.severity === 'error'),
    issues,
  }
}

function countNonZeroGrayscaleMaskPixels(pngBytes: Buffer): { width: number; height: number } | null {
  if (pngBytes.length < 33 || pngBytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null
  return { width: pngBytes.readUInt32BE(16), height: pngBytes.readUInt32BE(20) }
}

/**
 * Audit a ProductionManifest and its input files against Argon/Gemini-grade character & prompt quality gates.
 * Does not mutate historical manifests or issue network calls.
 */
export function auditProductionManifest(
  manifest: ProductionManifest & { director?: DirectorProvenance },
  inputRoot: string,
): { ok: boolean; requestReports: Array<{ id: string; ok: boolean; issues: PromptAuditIssue[] }>; manifestIssues: PromptAuditIssue[] } {
  const manifestIssues: PromptAuditIssue[] = []
  const hasCharacterImage = manifest.requests.some(req => req.kind === 'image' && req.reviewPolicy.depictsCharacter)

  if (manifest.mode === 'production' && hasCharacterImage) {
    if (!manifest.director) {
      manifestIssues.push({
        code: 'MISSING_DIRECTOR_PROVENANCE',
        severity: 'error',
        message:
          'Production character manifest lacks director provenance; prompt authoring and visual critique must declare an Argon or Gemini Pro+ director.',
      })
    } else if (!isApprovedDirectorModelId(manifest.director.modelId)) {
      manifestIssues.push({
        code: 'UNAPPROVED_DIRECTOR_TIER',
        severity: 'error',
        message: `Director model "${manifest.director.modelId}" is not an approved Argon or Gemini Pro+ multimodal director.`,
      })
    }
  }

  const requestReports = manifest.requests.map(req => {
    const issues: PromptAuditIssue[] = []
    if (req.kind !== 'image') return { id: req.id, ok: true, issues }

    const promptText = readFileSync(safePath(inputRoot, req.prompt.path), 'utf8')
    const hasMask = req.inputs.some(input => input.role === 'mask')
    const hasEditTarget = req.inputs.some(input => input.role === 'edit-target')
    const isBaseCharacterBoard = req.reviewPolicy.depictsCharacter && !hasMask && !hasEditTarget

    if (manifest.mode === 'production' && req.reviewPolicy.depictsCharacter && !req.reviewPolicy.requireCharacterFidelityGates) {
      issues.push({
        code: 'MISSING_STRICT_CHARACTER_GATES',
        severity: 'error',
        message:
          'Production character request must set reviewPolicy.requireCharacterFidelityGates = true so adoption requires explicit face-shape and posture verification.',
      })
    }

    if (isBaseCharacterBoard) {
      const fileInputs = req.inputs.filter(i => i.source.kind === 'file').map(i => (i.source.kind === 'file' ? i.source.file.path : ''))
      const onlyRawFullDesignSheet =
        req.inputs.length === 1 && fileInputs[0]?.endsWith('design-sheet-v2.webp')
      if (onlyRawFullDesignSheet || req.inputs.length < 2) {
        issues.push({
          code: 'SINGLE_UNCROPPED_DESIGN_SHEET',
          severity: 'error',
          message:
            'Base character board supplies fewer than 2 reference anchors or passes the full uncropped design-sheet-v2.webp alone; attach both a cropped text-free identity sheet and a close-up expression/style anchor.',
        })
      }
    }

    const isFaceEdit =
      hasMask &&
      (/\b(?:change|edit|correct|adjust|reshape|modify|fix)\b[^.\n]{0,90}\b(?:face|cheek|jaw|chin)\b/i.test(promptText) ||
        /\bface\b/i.test(req.id))
    if (isFaceEdit) {
      const maskInput = req.inputs.find(input => input.role === 'mask' && input.source.kind === 'file')
      if (maskInput && maskInput.source.kind === 'file') {
        const maskBytes = readFileSync(safePath(inputRoot, maskInput.source.file.path))
        const dims = countNonZeroGrayscaleMaskPixels(maskBytes)
        // Heuristic guard: tiny compressed mask PNGs (< 2.6 KB on 1536x1024, like WB11's 84x84px mask) or missing expression anchor
        const hasExpressionAnchor = req.inputs.filter(i => i.role === 'identity').length >= 2 ||
          req.inputs.some(i => i.role === 'identity' && i.source.kind === 'file' && !i.source.file.path.endsWith('design-sheet-v2.webp'))
        if (!hasExpressionAnchor || (dims && dims.width >= 1024 && maskBytes.length < 2600)) {
          issues.push({
            code: 'FACE_MASK_TOO_TIGHT',
            severity: 'error',
            message:
              'Face-contour inpaint requires a cropped close-up expression anchor and sufficient head/hair/collar mask context (tight ~84px face-only masks cannot reshape jaw/cheek proportions).',
          })
        }
      }
    }

    const promptAudit = auditPlacePrompt(promptText, {
      depictsCharacter: req.reviewPolicy.depictsCharacter,
      kind: hasMask ? 'detail-edit' : !req.reviewPolicy.depictsCharacter ? 'icon' : isBaseCharacterBoard ? 'board' : 'detail-edit',
      usesReferenceSheet: req.inputs.some(i => i.role === 'identity'),
    })
    issues.push(...promptAudit.issues)

    return {
      id: req.id,
      ok: !issues.some(issue => issue.severity === 'error'),
      issues,
    }
  })

  const ok =
    !manifestIssues.some(issue => issue.severity === 'error') &&
    requestReports.every(report => report.ok)

  return { ok, manifestIssues, requestReports }
}
