import type { ExtensionArtifact } from '../../src/shared/extension-contract'
export function canonicalJson(value: unknown): string
export function extensionDigest(value: unknown): string
export function fingerprintExtensionArtifact(root: string): ExtensionArtifact
