import { describe, expect, it } from 'vitest'
import { C } from './syntaxTheme'
import { fenceFile, highlightRuns } from './highlightStatic'

const colorOf = (runs: Array<{ text: string; color?: string }> | null, word: string) => runs?.find((r) => r.text === word)?.color

describe('fenceFile', () => {
  it('maps the names people write after ``` to a grammar, and ignores unknown ones', () => {
    expect(fenceFile('python')).toBe('code.py')
    expect(fenceFile('TypeScript')).toBe('code.ts')
    expect(fenceFile('bash')).toBe('code.sh')
    expect(fenceFile('json {1,2}')).toBe('code.json')
    expect(fenceFile('')).toBeNull()
    expect(fenceFile('klingon')).toBeNull()
  })
})

describe('highlightRuns', () => {
  it('colours Python keywords, strings, numbers and comments', async () => {
    const runs = await highlightRuns('def f(x):\n    return "hi" + 3  # note\n', 'a.py')
    expect(colorOf(runs, 'def')).toBe(C.keyword)
    expect(colorOf(runs, '"hi"')).toBe(C.string)
    expect(colorOf(runs, '3')).toBe(C.number)
    expect(colorOf(runs, '# note')).toBe(C.comment)
    expect(runs!.map((r) => r.text).join('')).toBe('def f(x):\n    return "hi" + 3  # note\n')
  })

  it('colours TypeScript and JavaScript', async () => {
    const ts = await highlightRuns('const n: number = 1 // c\ninterface A { b: string }', 'a.ts')
    expect(colorOf(ts, 'const')).toBe(C.keyword)
    expect(colorOf(ts, '// c')).toBe(C.comment)
    expect(colorOf(ts, 'number')).toBe(C.type)
    const js = await highlightRuns('function go() { return `x` }', 'a.js')
    expect(colorOf(js, 'function')).toBe(C.keyword)
    expect(colorOf(js, '`x`')).toBe(C.string)
  })

  it('colours JSON keys, strings and numbers', async () => {
    const runs = await highlightRuns('{"a": "b", "n": 2, "ok": true}', 'a.json')
    expect(colorOf(runs, '"b"')).toBe(C.string)
    expect(colorOf(runs, '2')).toBe(C.number)
    expect(colorOf(runs, 'true')).toBe(C.number)
  })

  it('colours shell keywords, strings and comments', async () => {
    const runs = await highlightRuns('# go\nif [ -f x ]; then echo "yes"; fi\n', 'run.sh')
    expect(colorOf(runs, '# go')).toBe(C.comment)
    expect(colorOf(runs, 'if')).toBe(C.keyword)
    expect(colorOf(runs, '"yes"')).toBe(C.string)
  })

  it('returns null for plain text, unknown types and oversized input, so the caller shows it plain', async () => {
    expect(await highlightRuns('hello', 'notes.txt')).toBeNull()
    expect(await highlightRuns('hello', null)).toBeNull()
    expect(await highlightRuns('x'.repeat(40_000), 'a.py')).toBeNull()
  })
})
