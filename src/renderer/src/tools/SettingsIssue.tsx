import type { AppBridge, PublicError } from '../../../shared'
import { InlineErrorCard } from '../design/InlineErrorCard'
import words from '../voice/settings.zh.json'

/** Unified Cherry Studio style settings error card. */
export function SettingsIssue({
  code,
  error,
  bridge,
}: {
  code?: string | undefined
  error?: PublicError | null
  bridge?: Pick<AppBridge, 'readErrorDetail'>
}) {
  const effectiveCode = error?.code ?? code
  if (!effectiveCode) return null
  const message = Object.hasOwn(words.errors, effectiveCode)
    ? (words.errors as Record<string, string>)[effectiveCode]
    : words.unknownError
  return <InlineErrorCard error={error} code={effectiveCode} summary={message} bridge={bridge} />
}

export const settingStatus = (value: string) =>
  Object.hasOwn(words.status, value)
    ? (words.status as Record<string, string>)[value]
    : Object.hasOwn(words.extraStatus, value)
      ? (words.extraStatus as Record<string, string>)[value]
      : words.unknownStatus
