import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { typedToolSchema } from '../../src/main/harness/tool-schema'

/** Every tool LCA hands a model must be readable by a provider that demands an explicit type. */
function untyped(node: unknown, path: string, problems: string[]): void {
  if (!node || typeof node !== 'object') return
  const value = node as Record<string, unknown>
  if (value.type === undefined) problems.push(`${path || '(root)'}${Array.isArray(value.enum) ? ' enum=' + value.enum.join('|') : ''}`)
  for (const [key, child] of Object.entries((value.properties ?? {}) as Record<string, unknown>)) untyped(child, `${path}.${key}`, problems)
  if (value.items) untyped(value.items, `${path}[]`, problems)
  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    for (const [index, child] of ((value[keyword] ?? []) as unknown[]).entries()) untyped(child, `${path}<${keyword}${index}>`, problems)
  }
}

describe('tool schema typing', () => {
  it('gives an enum-only property the type a strict provider requires', () => {
    const parameters = {
      type: 'object', additionalProperties: false, required: ['objectId'],
      properties: { objectId: { enum: ['cup', 'leaf'] }, motif: { enum: ['plain', 'stars'] }, note: { type: 'string' } },
    }
    expect(typedToolSchema(parameters)).toEqual({
      type: 'object', additionalProperties: false, required: ['objectId'],
      properties: { objectId: { type: 'string', enum: ['cup', 'leaf'] }, motif: { type: 'string', enum: ['plain', 'stars'] }, note: { type: 'string' } },
    })
  })
  it('infers nested objects, arrays and non-string enums, and keeps a declared type', () => {
    const parameters = {
      type: 'object',
      properties: {
        nested: { properties: { step: { enum: [1, 2] } } },
        list: { items: { enum: [true, false] } },
        declared: { type: 'integer', enum: [1, 2] },
        mixed: { enum: ['a', 1] },
      },
    }
    expect(typedToolSchema(parameters)).toEqual({
      type: 'object',
      properties: {
        nested: { type: 'object', properties: { step: { type: 'number', enum: [1, 2] } } },
        list: { type: 'array', items: { type: 'boolean', enum: [true, false] } },
        declared: { type: 'integer', enum: [1, 2] },
        mixed: { enum: ['a', 1] },
      },
    })
  })
  it('leaves the caller’s own declaration untouched', () => {
    const parameters = { type: 'object', properties: { place: { enum: ['coast'] } } }
    typedToolSchema(parameters)
    expect(parameters).toEqual({ type: 'object', properties: { place: { enum: ['coast'] } } })
  })
  it('keeps every declared tool schema in the repository typed', () => {
    const files = ['harness', 'pomodoro', 'minecraft', 'life', 'gifts', 'notifications'].flatMap((folder) => {
      const dir = join(process.cwd(), 'src/main', folder)
      try {
        return readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => ({ file: join(dir, name), label: `${folder}/${name}` }))
      } catch { return [] }
    })
    expect(files.length).toBeGreaterThan(0)
    const problems: string[] = []
    for (const { file, label } of files) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | unknown[]
      const tools = Array.isArray(parsed) ? parsed : [parsed]
      for (const [index, tool] of tools.entries()) {
        const entry = tool as Record<string, unknown>
        if (entry.parameters) untyped(typedToolSchema(entry.parameters as Record<string, unknown>), `${label}[${String(entry.name ?? index)}]`, problems)
      }
    }
    expect(problems).toEqual([])
  })
})
