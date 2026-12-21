import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { IPC_CHANNELS } from '../../shared'
import type { createAppController } from './controller'
import { createUserEvidenceReader, type UserEvidenceLookup } from './evidence'
import type { WindowSurface } from '../windows/companion'

export function registerAppBridge(controller: ReturnType<typeof createAppController>, evidenceLookup?: UserEvidenceLookup) {
  const windows = new Map<BrowserWindow, WindowSurface>()
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    const trusted = [...windows].find(([window]) => !window.isDestroyed() && window.webContents === event.sender && event.senderFrame === event.sender.mainFrame)
    if (!trusted) {
      throw new Error('Unauthorized renderer.')
    }
    return trusted[1]
  }
  const client = (event: IpcMainInvokeEvent) => 'book:' + event.sender.id
  ipcMain.handle(IPC_CHANNELS.snapshot, (event) => { const surface = assertTrusted(event); return controller.getSnapshot(surface === 'book' ? client(event) : undefined) })
  ipcMain.handle(IPC_CHANNELS.command, (event, input: unknown) => { const surface = assertTrusted(event); return controller.dispatch(input, surface, surface === 'book' ? client(event) : undefined) })
  ipcMain.handle(IPC_CHANNELS.extensionOriginal, (event, token: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readExtensionOriginal(token, client(event)) })
  ipcMain.handle(IPC_CHANNELS.extensionAsset, (event, token: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readExtensionAsset(token, client(event)) })
  ipcMain.handle(IPC_CHANNELS.artifact, (event, input: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readArtifact(input, client(event)) })
  const readEvidence = createUserEvidenceReader(evidenceLookup)
  const assertUserSurface = (event: IpcMainInvokeEvent) => { if (assertTrusted(event) === 'diagnostics') throw new Error('Restricted diagnostics window.') }
  ipcMain.handle(IPC_CHANNELS.evidence, (event, reference: unknown) => { assertUserSurface(event); return readEvidence(reference, controller.getSnapshot().scope) })
  ipcMain.handle(IPC_CHANNELS.files, (event, input: unknown) => { assertUserSurface(event); return controller.importUserFiles(input) })
  ipcMain.handle(IPC_CHANNELS.session, (event, id: unknown) => { assertUserSurface(event); return controller.readSession(id) })
  ipcMain.handle(IPC_CHANNELS.diagnostics, (event) => { assertTrusted(event); return controller.readDiagnostics() })
  ipcMain.handle(IPC_CHANNELS.diary, (event, id: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readDiary(id) })
  ipcMain.handle(IPC_CHANNELS.heartFlow, (event, input: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readHeartFlow(input) })
  ipcMain.handle(IPC_CHANNELS.opticalMemory, (event, id: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readOpticalMemory(id) })
  ipcMain.handle(IPC_CHANNELS.voice, (event, input: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readVoice(input) })
  ipcMain.handle(IPC_CHANNELS.connectionTest, (event, slot: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readConnectionTest(slot) })
  ipcMain.handle(IPC_CHANNELS.memberSteps, (event, address: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readMemberSteps(address) })
  ipcMain.handle(IPC_CHANNELS.bookPage, (event, query: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readBookPage(query) })
  ipcMain.handle(IPC_CHANNELS.atelierAsset, (event, viewToken: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readAtelierAsset(viewToken) })
  ipcMain.handle(IPC_CHANNELS.errorDetail, (event, detailsId: unknown) => { if (assertTrusted(event) !== 'book') throw new Error('Restricted user read.'); return controller.readErrorDetail(detailsId) })
  const unsubscribe = controller.subscribe((event) => {
    for (const [window, surface] of windows) if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.event, { ...event, snapshot: controller.clientSnapshot(event.snapshot, surface === 'book' ? 'book:' + window.webContents.id : undefined) })
  })
  return {
    attach: (window: BrowserWindow, surface: WindowSurface = 'book') => { const id = 'book:' + window.webContents.id; windows.set(window, surface); window.once('closed', () => { windows.delete(window); controller.releaseClient(id) }) },
    dispose: () => { unsubscribe(); for (const channel of [IPC_CHANNELS.snapshot, IPC_CHANNELS.command, IPC_CHANNELS.extensionOriginal, IPC_CHANNELS.extensionAsset, IPC_CHANNELS.artifact, IPC_CHANNELS.evidence, IPC_CHANNELS.files, IPC_CHANNELS.session, IPC_CHANNELS.diagnostics, IPC_CHANNELS.diary, IPC_CHANNELS.heartFlow, IPC_CHANNELS.opticalMemory, IPC_CHANNELS.voice, IPC_CHANNELS.connectionTest, IPC_CHANNELS.memberSteps, IPC_CHANNELS.bookPage, IPC_CHANNELS.atelierAsset, IPC_CHANNELS.errorDetail]) ipcMain.removeHandler(channel); windows.clear() },
  }
}
