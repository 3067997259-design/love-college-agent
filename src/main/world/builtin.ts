/// <reference types="vite/client" />
import { createWorldRegistry } from './registry'
import type { WorldPackInput, WorldRegistry, WorldRegistryOptions } from './registry'

// Raw imports inventory every file without executing it, including accidental code that must be rejected.
const bundledFiles = import.meta.glob<string>('../../../packs/builtin/**/*', { eager: true, exhaustive: true, query: '?raw', import: 'default' })

export function builtinWorldPacks(): WorldPackInput[] {
  const packs = new Map<string, WorldPackInput>()
  for (const [path, content] of Object.entries(bundledFiles).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const match = /^\.\.\/\.\.\/\.\.\/packs\/builtin\/([^/]+)\/(.+)$/.exec(path)
    if (!match) throw new Error('Invalid bundled world pack path')
    const [, directoryId, file] = match
    const pack = packs.get(directoryId) ?? { directoryId, builtin: true, files: {} }
    packs.set(directoryId, { ...pack, files: { ...pack.files, [file]: content } })
  }
  return [...packs.values()]
}
export const createBuiltinWorldRegistry = (options?: WorldRegistryOptions): WorldRegistry => createWorldRegistry(builtinWorldPacks(), options)

let initialized: WorldRegistry | undefined
/** Startup validation is wired in WB02; life and snapshot consumers migrate in WB03. */
export function initializeBuiltinWorldRegistry(options: WorldRegistryOptions): void {
  initialized = createBuiltinWorldRegistry(options)
}
export function getBuiltinWorldRegistry(): WorldRegistry {
  if (!initialized) throw new Error('World registry has not been initialized')
  return initialized
}
