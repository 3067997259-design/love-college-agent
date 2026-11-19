import { join } from 'node:path'

/** Shared by the project chooser and the DSH host's filesystem guard. */
export const privateRoots = (...roots: string[]) => [...new Set(roots)].flatMap(root => [
  'connections', 'journals', 'dsh-home', 'continuous-work', 'extensions.json', 'extension-events.jsonl',
  'extension-ports', 'extension-services', 'extension-candidates', 'managed-artifacts', 'extension-history',
  'skills-imports.json', 'skill-events.jsonl', 'skill-candidates', 'runtime-resources', 'memory', 'continuity.json',
  'memory.sqlite', 'campus.sqlite', 'documents.sqlite', 'projections.sqlite', 'settings.json',
  'world-reading', 'world-reading-history', 'world-scenes', 'world-scenes-history',
  'content-packs', 'content-pack-history',
].map(name => join(root, name)))
