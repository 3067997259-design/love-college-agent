import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps pnpm commands in Engineering checks runnable after scripts are retired', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
  const workflow = readFileSync('.github/workflows/checks.yml', 'utf8')
  const commands = [...workflow.matchAll(/\brun:\s+pnpm\s+(?:run\s+)?([\w:.-]+)/g)].map(match => match[1])
  expect(commands).toEqual(expect.arrayContaining(['typecheck', 'lint', 'test']))
  for (const name of commands) {
    if (name === 'install') continue
    expect(scripts, `Unknown pnpm command in checks.yml: ${name}`).toHaveProperty(name)
  }
})
