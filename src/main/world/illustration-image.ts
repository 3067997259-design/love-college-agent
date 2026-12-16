import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'
import { MAX_ILLUSTRATION_BYTES, type IllustrationPlate, type KeptIllustration } from '../../shared/world-illustrations'
import { ArtifactFailure, validatePng } from '../artifacts/managed-store'
import { digest } from '../life/ledger'
import { sanitizePngChunks } from './flare-image-provider'

export const plateHash = (plate: IllustrationPlate) => extensionDigest(plate)
export const isKept = (entry: KeptIllustration) =>
  entry.decision.plateHash === plateHash(entry.plate) && entry.decision.atMs >= entry.plate.createdAtMs

export function verifyPlatePng(plate: IllustrationPlate, bytes: Buffer) {
  if (bytes.length !== plate.bytes || bytes.length > MAX_ILLUSTRATION_BYTES || digest(bytes) !== plate.sha256 ||
    bytes.length < 33 || bytes.readUInt32BE(16) !== plate.width || bytes.readUInt32BE(20) !== plate.height ||
    ![2, 6].includes(bytes[25])) throw new ArtifactFailure('integrity-mismatch')
  validatePng(bytes)
  return bytes
}

/** Verify raw transport first. Only the metadata-free edition is ever stored or displayed. */
export function cleanPlatePng(raw: Buffer) {
  if (raw.length < 33 || raw.length > MAX_ILLUSTRATION_BYTES || ![2, 6].includes(raw[25])) throw new ArtifactFailure('invalid')
  const clean = sanitizePngChunks(raw, true)
  return { clean, metadata: { originalHash: digest(raw), sha256: digest(clean), bytes: clean.length,
    width: clean.readUInt32BE(16), height: clean.readUInt32BE(20) } }
}
