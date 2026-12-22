import type { ArtifactTaskRequest, SceneReceipt } from '../../shared/artifact-providers'
import type { SceneInspection } from '../../shared/world-scenes'

/** Main-process port. An adapter may decline; callers must never supply model credentials or expected answers. */
export type SceneInspector = (input: {
  requestId: string
  png: Buffer
  deadlineAtMs: number
}) => Promise<SceneInspection | undefined>

export type SceneGate = (candidate: Buffer, request: ArtifactTaskRequest, reviewDeadlineAtMs: number) => Promise<{
  bytes: Buffer
  receipt: SceneReceipt
} | undefined>
