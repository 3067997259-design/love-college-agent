// Only mounted by dsh-bridge-check in a disposable profile. Observe the real DSH
// session at the command boundary, independently of the bridge's open reply.
export const name = 'lca-policy-probe'
export const inject = ['permissionPresets']
export function apply(ctx) {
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
