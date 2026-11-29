import { describe, expect, it } from 'vitest'
import { parseBlocks, parseInline, resolveRelative } from './markdownBlocks'

describe('parseBlocks', () => {
  it('reads headings, paragraphs, rules and fenced code with its language', () => {
    const b = parseBlocks('# Title\n\nSome *text*\nmore text\n\n---\n\n```python\nprint("hi")\n```\n')
    expect(b.map((x) => x.t)).toEqual(['heading', 'para', 'hr', 'code'])
    expect(b[0]).toEqual({ t: 'heading', level: 1, text: 'Title' })
    expect(b[1]).toEqual({ t: 'para', text: 'Some *text* more text' })
    expect(b[3]).toEqual({ t: 'code', lang: 'python', text: 'print("hi")' })
  })

  it('keeps blank lines and markdown-looking text inside a code fence, and tolerates an unclosed one', () => {
    expect(parseBlocks('```\n# not a heading\n\n- not a list\n```')[0]).toEqual({ t: 'code', lang: '', text: '# not a heading\n\n- not a list' })
    expect(parseBlocks('```sh\nls -la')[0]).toEqual({ t: 'code', lang: 'sh', text: 'ls -la' })
    expect(parseBlocks('````md\n```\ninner\n```\n````')[0]).toEqual({ t: 'code', lang: 'md', text: '```\ninner\n```' })
  })

  it('reads nested bullet, numbered and task lists, with wrapped item lines', () => {
    const [list] = parseBlocks('- one\n  - nested\n- [x] done\n- [ ] todo\n  wraps here')
    expect(list).toMatchObject({ t: 'list' })
    const items = (list as { items: Array<{ text: string; depth: number; task: boolean | null; marker: string | null }> }).items
    expect(items.map((i) => [i.text, i.depth, i.task])).toEqual([['one', 0, null], ['nested', 1, null], ['done', 0, true], ['todo wraps here', 0, false]])
    const b = parseBlocks('1. first\n2) second')
    expect((b[0] as { items: Array<{ marker: string | null }> }).items.map((i) => i.marker)).toEqual(['1.', '2)'])
  })

  it('reads tables with alignment and pads short rows', () => {
    const [t] = parseBlocks('| Name | Qty | Note |\n|:--|--:|:-:|\n| a | 1 |\n| b \\| c | 2 | ok |')
    expect(t).toEqual({ t: 'table', head: ['Name', 'Qty', 'Note'], align: ['left', 'right', 'center'], rows: [['a', '1', ''], ['b | c', '2', 'ok']] })
  })

  it('does not take a line with a pipe for a table without the rule row', () => {
    expect(parseBlocks('a | b\nc | d')[0]!.t).toBe('para')
  })

  it('reads block quotes (with blocks inside) and front matter', () => {
    const b = parseBlocks('---\ntitle: x\n---\n# Doc\n> quoted\n> - item')
    expect(b[0]).toEqual({ t: 'code', lang: 'yaml', text: 'title: x' })
    expect(b[1]).toMatchObject({ t: 'heading' })
    expect(b[2]).toMatchObject({ t: 'quote', blocks: [{ t: 'para', text: 'quoted' }, { t: 'list' }] })
  })

  it('never loops on odd input', () => {
    for (const s of ['', '\n\n', '>', '-', '|', '```', '#', '1.', '- \n- ', '| a |\n|---|']) expect(() => parseBlocks(s)).not.toThrow()
  })
})

describe('parseInline', () => {
  it('reads code, bold, italic, strikethrough, links and images', () => {
    expect(parseInline('a `x` **b** *c* ~~d~~')).toEqual([
      { t: 'text', v: 'a ' }, { t: 'code', v: 'x' }, { t: 'text', v: ' ' }, { t: 'b', c: [{ t: 'text', v: 'b' }] }, { t: 'text', v: ' ' },
      { t: 'i', c: [{ t: 'text', v: 'c' }] }, { t: 'text', v: ' ' }, { t: 'del', c: [{ t: 'text', v: 'd' }] }
    ])
    expect(parseInline('[the **docs**](docs/a.md "t")')).toEqual([{ t: 'a', href: 'docs/a.md', c: [{ t: 'text', v: 'the ' }, { t: 'b', c: [{ t: 'text', v: 'docs' }] }] }])
    expect(parseInline('![logo](img/a b.png)')).toEqual([{ t: 'text', v: '![logo](img/a b.png)' }]) // a space ends the target, so it is no image: shown as typed
    expect(parseInline('![logo](img/a.png)')).toEqual([{ t: 'img', alt: 'logo', src: 'img/a.png' }])
  })

  it('leaves snake_case and stray stars alone, and shows code verbatim', () => {
    expect(parseInline('my_var_name and 2 * 3 * 4')).toEqual([{ t: 'text', v: 'my_var_name and 2 * 3 * 4' }])
    expect(parseInline('`**not bold**`')).toEqual([{ t: 'code', v: '**not bold**' }])
  })

  it('turns bare web addresses into links without swallowing trailing punctuation', () => {
    expect(parseInline('see https://example.com/a.')).toEqual([{ t: 'text', v: 'see ' }, { t: 'a', href: 'https://example.com/a', c: [{ t: 'text', v: 'https://example.com/a' }] }, { t: 'text', v: '.' }])
  })

  it('does not produce HTML: markup in text stays text', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([{ t: 'text', v: '<img src=x onerror=alert(1)>' }])
  })
})

describe('resolveRelative', () => {
  it('resolves against the file folder and refuses to leave the project', () => {
    expect(resolveRelative('docs/guide/intro.md', '../img/a.png')).toBe('docs/img/a.png')
    expect(resolveRelative('README.md', './src/index.ts#L3')).toBe('src/index.ts')
    expect(resolveRelative('docs/a.md', '/LICENSE')).toBe('LICENSE')
    expect(resolveRelative('a.md', '../outside.txt')).toBeNull()
    expect(resolveRelative('a.md', 'https://x.dev')).toBeNull()
    expect(resolveRelative('a.md', '#top')).toBeNull()
    expect(resolveRelative('a.md', 'mailto:me@x.dev')).toBeNull()
  })
})
