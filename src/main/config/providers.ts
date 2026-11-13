import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import type { ReasoningEffort } from '../../shared'
import type { ManualModelCapabilities } from '../../shared/model-capabilities'
import { capabilityRegistrySchema, declaredCapabilities } from './model-capabilities'

const mailSchema = z.object({
  host: z.string().min(1), port: z.number().int().min(1).max(65535), tls: z.literal(true),
  user: z.string().min(1), auth_code: z.string().min(1), folder: z.literal('桃子'),
})
export type MailCredentials = z.infer<typeof mailSchema>

/** Main-only bootstrap. No serialized return path to renderer, logs, or debug tools. */
export async function readMailCredentials(filename: string): Promise<MailCredentials> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filename, 'utf8'))
    return z.object({ mail: mailSchema }).parse(parsed).mail
  } catch {
    throw new Error('MAIL_CONFIG_UNAVAILABLE')
  }
}

export const PROVIDER_SLOTS = ['chat', 'work', 'background', 'chat_google', 'chat_claude', 'privacy'] as const
export type ProviderSlot = typeof PROVIDER_SLOTS[number]
/** Backup exclusion guard. Never serialize these values or expose them through errors/debugging. */
export async function readPrivateCredentialValues(filename: string): Promise<readonly string[]> {
  try {
    const parsed = z.object({ providers: z.record(z.string(), z.unknown()).optional(), mail: z.unknown().optional() }).parse(JSON.parse(await readFile(filename, 'utf8')))
    const keys = Object.values(parsed.providers ?? {}).flatMap((entry) => { const provider = z.object({ api_key: z.string() }).safeParse(entry); return provider.success && provider.data.api_key ? [provider.data.api_key] : [] })
    const mail = z.object({ auth_code: z.string() }).safeParse(parsed.mail)
    return [...keys, ...(mail.success && mail.data.auth_code ? [mail.data.auth_code] : [])]
  } catch { return [] }
}
export interface ProviderConfig { base_url: string; api_key: string; model: string; capabilities?: ManualModelCapabilities }

/** Called only by main. Empty/malformed slots remain unavailable; values never leave this boundary. */
export async function readModelProviders(filename: string): Promise<ReadonlyMap<ProviderSlot, ProviderConfig>> {
  try {
    const parsed = z.object({ providers: z.record(z.string(), z.unknown()), modelCapabilities: capabilityRegistrySchema.optional() }).parse(JSON.parse(await readFile(filename, 'utf8')))
    const result = new Map<ProviderSlot, ProviderConfig>()
    const schema = z.object({ base_url: z.string().url(), api_key: z.string().min(1), model: z.string().min(1) })
    for (const slot of PROVIDER_SLOTS) {
      const entry = schema.safeParse(parsed.providers[slot])
      if (!entry.success) continue
      const url = new URL(entry.data.base_url)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) continue
      const capabilities = declaredCapabilities(parsed.modelCapabilities, entry.data)
      result.set(slot, Object.freeze({ ...entry.data, ...(capabilities ? { capabilities } : {}) }))
    }
    return result
  } catch { return new Map() }
}

export interface ModelRouting { background: 'follow-main' | 'independent'; privacy: 'follow-main' | 'independent'; work: 'follow-main' | 'independent' }
export function inferModelRouting(value: { providers: Record<string, unknown>; routing?: Partial<ModelRouting> }): ModelRouting {
  const infer = (slot: 'background' | 'privacy' | 'work') => value.routing?.[slot] ?? (Object.hasOwn(value.providers, slot) ? 'independent' : 'follow-main')
  return { background: infer('background'), privacy: infer('privacy'), work: infer('work') }
}
const routingSchema = z.object({ background: z.enum(['follow-main', 'independent']).optional(), privacy: z.enum(['follow-main', 'independent']).optional(), work: z.enum(['follow-main', 'independent']).optional() })
export async function readModelRouting(filename: string): Promise<ModelRouting> {
  try {
    const value = z.object({ providers: z.record(z.string(), z.unknown()), routing: routingSchema.optional() }).parse(JSON.parse(await readFile(filename, 'utf8')))
    return inferModelRouting(value)
  } catch (error) {
    // A missing fresh-install file defaults to follow-main; malformed existing policy must fail closed.
    // Work following the chat model is no isolation boundary, so it may follow in both cases.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { background: 'follow-main', privacy: 'follow-main', work: 'follow-main' }
    return { background: 'independent', privacy: 'independent', work: 'follow-main' }
  }
}

export const REASONING_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly ReasoningEffort[]
export interface ModelEfforts { chat?: ReasoningEffort; work?: ReasoningEffort }
export const effortsSchema = z.object({ chat: z.enum(REASONING_EFFORTS).optional(), work: z.enum(REASONING_EFFORTS).optional() })
/** Thinking level per role; a missing or unreadable choice falls back to the provider's default. */
export async function readModelEfforts(filename: string): Promise<ModelEfforts> {
  try {
    const value = z.object({ efforts: effortsSchema.optional() }).parse(JSON.parse(await readFile(filename, 'utf8')))
    return value.efforts ?? {}
  } catch { return {} }
}
export function resolveModelProviders(providers: ReadonlyMap<ProviderSlot, ProviderConfig>, routing: ModelRouting): Map<ProviderSlot, ProviderConfig> {
  const resolved = new Map(providers)
  if (routing.background === 'follow-main') { resolved.delete('background'); const chat = providers.get('chat'); if (chat) resolved.set('background', chat) }
  if (routing.work === 'follow-main') { resolved.delete('work'); const chat = providers.get('chat'); if (chat) resolved.set('work', chat) }
  // Privacy is a policy, never an alias: trusted-main processing has a separate, explicit port.
  if (routing.privacy === 'follow-main') resolved.delete('privacy')
  return resolved
}

export interface ImageServiceConfig {
  baseUrl: string
  apiKey: string
  model: string
}

const imageServiceEntrySchema = z.object({
  base_url: z.string().min(1).max(4096),
  api_key: z.string().min(1).max(8192),
  model: z.string().min(1).max(256),
})

/** Reads main-only `providers.image` credentials; never returns keys to renderer/DSH. */
export async function readImageServiceConfig(filename: string): Promise<ImageServiceConfig | null> {
  try {
    const parsed = z.object({ providers: z.record(z.string(), z.unknown()).optional() }).parse(JSON.parse(await readFile(filename, 'utf8')))
    const entry = imageServiceEntrySchema.safeParse(parsed.providers?.image)
    if (!entry.success) return null
    const url = new URL(entry.data.base_url.trim())
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
    return {
      baseUrl: entry.data.base_url.trim(),
      apiKey: entry.data.api_key.trim(),
      model: entry.data.model.trim(),
    }
  } catch {
    return null
  }
}
