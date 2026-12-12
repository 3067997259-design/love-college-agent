import { createHash } from 'node:crypto'

// Process-local admission receipts, never restored from a DSH inbox. This guards the supported
// Agent followup/steer/inject paths; it is not a sandbox against malicious code in the same VM.
export function createInputGate() {
  const pending = new Map()
  const digest = (message) => createHash('sha256').update(JSON.stringify(message)).digest('hex')
  return {
    authorize(root, message) {
      if (typeof message.id !== 'string' || pending.size >= 4096) throw new Error('LCA_INPUT_GATE_FULL')
      pending.set(message.id, { root, hash: digest(message) }); return message
    },
    accepts(root, messages, incoming) {
      const owned = []
      for (const message of messages) {
        const receipt = pending.get(message.id)
        if (receipt?.root === root && receipt.hash === digest(message)) owned.push(message.id)
        else if (!incoming(message)) return false
      }
      for (const id of owned) pending.delete(id)
      return true
    },
    // Claimed inbox messages share this array with DSH's step assembly. Remove
    // only unauthorised entries, preserving valid messages in the same batch.
    filter(root, messages, incoming) {
      const accepted = messages.filter(message => {
        const receipt = pending.get(message.id)
        if (receipt?.root === root && receipt.hash === digest(message)) { pending.delete(message.id); return true }
        return incoming(message)
      })
      const allowed = !messages.length || accepted.length > 0
      messages.splice(0, messages.length, ...accepted)
      return allowed
    },
    clear(root) { for (const [id, receipt] of pending) if (receipt.root === root) pending.delete(id) },
  }
}
