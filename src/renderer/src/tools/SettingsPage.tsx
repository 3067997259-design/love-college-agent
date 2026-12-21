import type { AppBridge, AppSnapshot } from '../../../shared'
import { SettingsSpread } from './SettingsSpread'
import './tools.css'

/** Settings spread entrypoint (backward-compatible wrapper around dual-page SettingsSpread). */
export function SettingsPage({
  bridge,
  snapshot,
  folded = false,
  onBackToChat,
  onOpenPlugins,
}: {
  bridge: AppBridge
  snapshot: AppSnapshot
  folded?: boolean
  onBackToChat?: () => void
  onOpenPlugins?: () => void
}) {
  return (
    <SettingsSpread
      bridge={bridge}
      snapshot={snapshot}
      folded={folded}
      onBackToChat={onBackToChat}
      onOpenPlugins={onOpenPlugins}
    />
  )
}
