import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../src/shared'
import type { createAppController } from '../../src/main/bridge/controller'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, input?: unknown) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (key: string, handler: (event: unknown, input?: unknown) => unknown) => handlers.set(key, handler), removeHandler: (key: string) => handlers.delete(key) } }))
import { registerAppBridge } from '../../src/main/bridge/ipc'

it('binds private original reads and view tokens to each actual book main frame', async () => {
  const read = vi.fn(async () => ({ ok: true, title: 'source', text: 'private', truncated: false })), readAsset = vi.fn(() => ({ ok: false, error: 'not-found' })), snapshot = vi.fn(), dispatch = vi.fn(), release = vi.fn()
  const controller = { readExtensionOriginal: read, readExtensionAsset: readAsset, getSnapshot: snapshot, dispatch, releaseClient: release, subscribe: () => () => {} } as unknown as ReturnType<typeof createAppController>
  const bridge = registerAppBridge(controller)
  const window = (id: number) => ({ isDestroyed: () => false, webContents: { id, mainFrame: {} }, once: vi.fn() })
  const book = window(1), otherBook = window(2), mini = window(3), diagnostics = window(4)
  for (const target of [book, otherBook]) bridge.attach(target as unknown as BrowserWindow, 'book')
  bridge.attach(mini as unknown as BrowserWindow, 'mini'); bridge.attach(diagnostics as unknown as BrowserWindow, 'diagnostics')
  const event = (target: ReturnType<typeof window>) => ({ sender: target.webContents, senderFrame: target.webContents.mainFrame })
  for (const target of [book, otherBook]) {
    handlers.get(IPC_CHANNELS.snapshot)!(event(target))
    expect(snapshot).toHaveBeenLastCalledWith('book:' + target.webContents.id)
    await handlers.get(IPC_CHANNELS.extensionOriginal)!(event(target), 'opaque-token')
    expect(read).toHaveBeenLastCalledWith('opaque-token', 'book:' + target.webContents.id)
    handlers.get(IPC_CHANNELS.extensionAsset)!(event(target), 'asset-token')
    expect(readAsset).toHaveBeenLastCalledWith('asset-token', 'book:' + target.webContents.id)
    handlers.get(IPC_CHANNELS.command)!(event(target), { client: 'forged' })
    expect(dispatch).toHaveBeenLastCalledWith({ client: 'forged' }, 'book', 'book:' + target.webContents.id)
  }
  for (const target of [mini, diagnostics]) {
    handlers.get(IPC_CHANNELS.snapshot)!(event(target)); expect(snapshot).toHaveBeenLastCalledWith(undefined)
    expect(() => handlers.get(IPC_CHANNELS.extensionOriginal)!(event(target), 'opaque-token')).toThrow('Restricted user read')
    expect(() => handlers.get(IPC_CHANNELS.extensionAsset)!(event(target), 'asset-token')).toThrow('Restricted user read')
  }
  expect(() => handlers.get(IPC_CHANNELS.extensionOriginal)!({ sender: book.webContents, senderFrame: {} }, 'opaque-token')).toThrow('Unauthorized renderer')
  expect(() => handlers.get(IPC_CHANNELS.extensionAsset)!({ sender: book.webContents, senderFrame: {} }, 'asset-token')).toThrow('Unauthorized renderer')
  expect(read).toHaveBeenCalledTimes(2)
  expect(readAsset).toHaveBeenCalledTimes(2)
  book.once.mock.calls[0][1](); expect(release).toHaveBeenLastCalledWith('book:1')
  bridge.dispose(); expect(handlers.has(IPC_CHANNELS.extensionOriginal)).toBe(false); expect(handlers.has(IPC_CHANNELS.extensionAsset)).toBe(false)
})
