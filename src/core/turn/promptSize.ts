/**
 * What a request is made of, measured where it is built: the tool definitions grouped by family (claude_*, linear_*,
 * one MCP server, ...) and how much of the resent conversation is tool calls and their results. Feeds `turn.context`,
 * which the console turns into a per-reply breakdown.
 */
import { asSchema, type ModelMessage, type ToolSet } from 'ai'

export interface ToolGroupSize {
  tools: number
  /** Characters of the descriptions and input schemas the provider is sent. */
  chars: number
}

const measured = new WeakMap<object, number>()

const schemaChars = (schema: unknown): number => {
  if (schema && typeof schema === 'object' && measured.has(schema)) return measured.get(schema)!
  const n = convert(schema)
  if (schema && typeof schema === 'object') measured.set(schema, n)
  return n
}

const convert = (schema: unknown): number => {
  try {
    const js = asSchema(schema as Parameters<typeof asSchema>[0]).jsonSchema
    // a schema that is only known asynchronously is left out rather than awaited on the turn's critical path
    return js && typeof (js as PromiseLike<unknown>).then !== 'function' ? JSON.stringify(js).length : 0
  } catch {
    return 0
  }
}

/** `mcp__server__tool` belongs to its server; `linear_find_issues` to `linear` when that prefix is shared, else "other". */
export function toolGroupSizes(tools: ToolSet): Record<string, ToolGroupSize> {
  const names = Object.keys(tools)
  const prefix = (n: string): string => (n.startsWith('mcp__') ? `MCP ${n.split('__')[1] ?? ''}` : n.includes('_') ? n.slice(0, n.indexOf('_')) : n)
  const counts = new Map<string, number>()
  for (const n of names) counts.set(prefix(n), (counts.get(prefix(n)) ?? 0) + 1)
  const out: Record<string, ToolGroupSize> = {}
  for (const n of names) {
    const p = prefix(n)
    const g = p.startsWith('MCP ') || (counts.get(p) ?? 0) > 1 ? p : 'other'
    const t = tools[n] as { description?: string; inputSchema?: unknown }
    const s = (out[g] ??= { tools: 0, chars: 0 })
    s.tools += 1
    s.chars += n.length + (t.description?.length ?? 0) + schemaChars(t.inputSchema)
  }
  return out
}

/** Characters of the resent conversation that are tool calls and tool results rather than what was said. */
export function historyToolChars(messages: ModelMessage[]): number {
  let chars = 0
  for (const m of messages) {
    if (m.role === 'tool') chars += JSON.stringify(m.content).length
    else if (m.role === 'assistant' && Array.isArray(m.content)) for (const p of m.content) if (p.type === 'tool-call') chars += JSON.stringify(p).length
  }
  return chars
}
