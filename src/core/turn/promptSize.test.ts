import { describe, expect, it } from 'vitest'
import { tool, type ModelMessage } from 'ai'
import { z } from 'zod'
import { historyToolChars, toolGroupSizes } from './promptSize'

const t = (description: string) => tool({ description, inputSchema: z.object({ q: z.string().describe('what to look for') }), execute: async () => 'ok' })

describe('toolGroupSizes', () => {
  it('groups tools by shared prefix and MCP server, measuring descriptions and schemas', () => {
    const g = toolGroupSizes({
      linear_find_issues: t('Find issues'),
      linear_move_issue: t('Move an issue'),
      claude_send: t('Send a prompt'),
      recall: t('Look something up in memory'),
      mcp__github__search: t('Search GitHub'),
      mcp__github__get: t('Get a file')
    })
    expect(Object.keys(g).sort()).toEqual(['MCP github', 'linear', 'other'])
    expect(g.linear!.tools).toBe(2)
    expect(g.other!.tools).toBe(2) // claude_send is alone, so it is not a family
    // the schema counts: more than the names and descriptions alone
    expect(g.linear!.chars).toBeGreaterThan('linear_find_issuesFind issueslinear_move_issueMove an issue'.length + 40)
  })
})

describe('historyToolChars', () => {
  it('counts tool calls and results, not what was said', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'what time is it' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: '1', toolName: 'current_time', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'current_time', output: { type: 'text', value: '05:30' } }] },
      { role: 'assistant', content: 'Half five.' }
    ]
    const n = historyToolChars(messages)
    expect(n).toBeGreaterThan(50)
    expect(n).toBeLessThan(JSON.stringify(messages).length)
    expect(historyToolChars([{ role: 'user', content: 'hi' }])).toBe(0)
  })
})
