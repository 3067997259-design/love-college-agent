// Only mounted by dsh-bridge-check in a disposable profile. Observe the real DSH
// session at the command boundary, independently of the bridge's open reply.
export const name = 'lca-policy-probe'
export const inject = ['permissionPresets', 'tools', 'toolResultPruner']
export function apply(ctx) {
  ctx.tools.register({
    name: 'mcp__fixture__notes', description: 'Synthetic long source for the local pruner check.', parameters: {},
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: value.text }] },
    execute: async () => ({ text: 'PRUNE_HEAD ' + 'middle '.repeat(2000) + ' PRUNE_TAIL' }),
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    // Exercise the installed DSH pruner deterministically, without needing model pressure.
    const session = payload.agent.session
    if (session.surface.nodes.some(seq => session.eventAt(seq)?.data?.message?.toolCallId === 'prune-source')) {
      const { pruned } = ctx.toolResultPruner.pruneSession(session)
      for (const item of pruned) process.send({ t: 'prune-probe', ...item })
    }
    return next()
  })
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.name === 'pwsh') {
      const { session } = exec.agent
      let sandbox, approval
      for (let seq = session.seq - 1; seq >= 0 && (!sandbox || !approval); seq--) {
        const event = session.eventAt(seq)
        if (event.type === 'sandbox/mode') sandbox ??= event.data.mode
        if (event.type === 'approval/policy') approval ??= event.data.policy
      }
      process.send({ t: 'policy-probe', sessionId: String(session.id), callId: String(exec.callId),
        preset: ctx.permissionPresets.current(session), sandbox, approval })
    }
    return next()
  })
}
