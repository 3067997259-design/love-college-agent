import { randomUUID } from 'node:crypto'
import type { BookWriterView, Scope, WriterAddress } from '../../shared'

interface DraftFiles { ticket: string; ids: string[]; revoked: boolean }
interface WindowState { revision: string; conversation: string; files?: DraftFiles }

/** Only the main process binds native imports to one private conversation.
 * No location, viewing position, time tick or membership enters a delivery address. */
export function createBookWriter(context: () => {
  scope: Scope; epoch: string; branch: string; project: string; game?: boolean; readable(id: string): boolean
}) {
  let owner = '', book = ''
  const windows = new Map<string, WindowState>()
  function current(client: string) {
    const { scope, epoch, branch, project, game, readable } = context()
    const key = JSON.stringify([scope.userId, scope.characterId])
    if (key !== owner) {
      windows.clear()
      owner = key
      book = randomUUID()
    }
    const revision = JSON.stringify([scope.sessionId, epoch, branch, project, !!game])
    let row = windows.get(client)
    if (!row || row.revision !== revision) {
      row = { revision, conversation: randomUUID(), files: row?.files }
      if (row.files) row.files.revoked = true
      windows.set(client, row)
    }
    if (row.files && row.files.ids.some(id => !readable(id))) row.files.revoked = true
    return row
  }
  function view(client: string): BookWriterView {
    const { files, conversation } = current(client)
    return { book, address: { channel: 'private', recipient: 'taozi', conversation, attachment: files?.ticket ?? null },
      documentIds: files?.ids.slice() ?? [], available: !files?.revoked }
  }
  function matches(client: string, address: WriterAddress) {
    const { conversation, files } = current(client)
    return address.channel === 'private' && address.recipient === 'taozi' && address.conversation === conversation &&
      address.attachment === (files?.ticket ?? null)
  }
  return {
    view, matches,
    stage(client: string, address: WriterAddress, accepted: readonly string[]) {
      if (!matches(client, address)) return false
      const row = current(client)
      if (row.files?.revoked) return false
      const ids = [...new Set([...(row.files?.ids ?? []), ...accepted.filter(context().readable)])]
      if (ids.length) row.files = { ticket: randomUUID(), ids, revoked: false }
      return true
    },
    detach(client: string, address: WriterAddress) {
      if (!address.attachment || !matches(client, address)) return false
      delete current(client).files
      return true
    },
    release(client: string) { windows.delete(client) },
  }
}
