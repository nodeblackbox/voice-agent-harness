/**
 * A small, safe Markdown reader for the project file viewer: text in, plain data out (never HTML strings), so the
 * view builds React nodes from it. Covers headings, paragraphs, lists (nested, tasks), fenced code, tables,
 * block quotes, rules, images, links, bold, italic, strikethrough and inline code.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'b' | 'i' | 'del'; c: Inline[] }
  | { t: 'a'; href: string; c: Inline[] }
  | { t: 'img'; src: string; alt: string }
  | { t: 'br' }

export interface ListItem {
  text: string
  /** '1.' style marker for ordered lists, null for bullets. */
  marker: string | null
  depth: number
  /** null: not a task; otherwise whether its box is ticked. */
  task: boolean | null
}

export type Block =
  | { t: 'heading'; level: number; text: string }
  | { t: 'para'; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'list'; items: ListItem[] }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'table'; head: string[]; align: Array<'left' | 'center' | 'right' | null>; rows: string[][] }
  | { t: 'hr' }

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

const cells = (line: string): string[] => {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

const startsBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || HR.test(line) || ITEM.test(line) || /^\s{0,3}>/.test(line)

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let i = 0
  // YAML front matter at the very top is shown as a code block, not as a rule and a paragraph
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, n) => n > 0 && (l.trim() === '---' || l.trim() === '...'))
    if (end > 1) {
      out.push({ t: 'code', lang: 'yaml', text: lines.slice(1, end).join('\n') })
      i = end + 1
    }
  }
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const f = FENCE.exec(line)
    if (f) {
      const mark = f[1]!
      const body: string[] = []
      for (i++; i < lines.length && !new RegExp(`^\\s{0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`).test(lines[i]!); i++) body.push(lines[i]!)
      i++
      out.push({ t: 'code', lang: f[2] ?? '', text: body.join('\n') })
      continue
    }
    const h = HEADING.exec(line)
    if (h) { out.push({ t: 'heading', level: h[1]!.length, text: h[2]! }); i++; continue }
    if (HR.test(line)) { out.push({ t: 'hr' }); i++; continue }
    if (/^\s{0,3}>/.test(line)) {
      const inner: string[] = []
      while (i < lines.length && /^\s{0,3}>/.test(lines[i]!)) inner.push(lines[i++]!.replace(/^\s{0,3}>\s?/, ''))
      out.push({ t: 'quote', blocks: parseBlocks(inner.join('\n')) })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes('-') && (lines[i + 1]!.includes('|') || cells(line).length > 1)) {
      const head = cells(line)
      const align = cells(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null)) as Array<'left' | 'center' | 'right' | null>
      const rows: string[][] = []
      for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes('|'); i++) {
        const r = cells(lines[i]!)
        rows.push(head.map((_, c) => r[c] ?? ''))
      }
      out.push({ t: 'table', head, align, rows })
      continue
    }
    if (ITEM.test(line)) {
      const items: ListItem[] = []
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!)
        if (m) {
          const task = /^\[( |x|X)\]\s+/.exec(m[3]!)
          items.push({ text: task ? m[3]!.slice(task[0].length) : m[3]!, marker: /\d/.test(m[2]!) ? m[2]! : null, depth: Math.min(4, Math.floor(m[1]!.replace(/\t/g, '  ').length / 2)), task: task ? task[1] !== ' ' : null })
          i++
        } else if (lines[i]!.trim() && /^\s{2,}\S/.test(lines[i]!) && items.length && !FENCE.test(lines[i]!)) {
          items[items.length - 1]!.text += ' ' + lines[i++]!.trim() // a wrapped line of the item above
        } else if (!lines[i]!.trim() && ITEM.test(lines[i + 1] ?? '')) {
          i++ // a loose list: blank lines between items
        } else break
      }
      out.push({ t: 'list', items })
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() && !(para.length && startsBlock(lines[i]!))) para.push(lines[i++]!)
    out.push({ t: 'para', text: para.map((l, n) => (n < para.length - 1 && /( {2,}|\\)$/.test(l) ? l.replace(/( {2,}|\\)$/, '') + '\u0000' : l.trim())).join(' ').replace(/\u0000 ?/g, '\n') })
  }
  return out
}

const INLINE = /(`+)([\s\S]+?)\1(?!`)|!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|\[((?:[^\]\\]|\\.)+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|\*\*(?=\S)([\s\S]+?)\*\*|__(?=\S)([\s\S]+?)__|~~(?=\S)([\s\S]+?)~~|\*(?=[^\s*])([\s\S]*?[^\s*])\*|(?<![\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\w])|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/

export function parseInline(text: string): Inline[] {
  // a regex of its own per call: the nested calls below must not reset this one's position
  const re = new RegExp(INLINE.source, 'g')
  const out: Inline[] = []
  const push = (v: string): void => {
    const parts = v.split('\n')
    parts.forEach((p, n) => {
      if (n > 0) out.push({ t: 'br' })
      if (p) out.push({ t: 'text', v: p.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1') })
    })
  }
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) push(text.slice(last, m.index))
    if (m[2] !== undefined) out.push({ t: 'code', v: m[2].replace(/^ (.*[^ ].*) $/, '$1') })
    else if (m[4] !== undefined) out.push({ t: 'img', alt: m[3] ?? '', src: m[4] })
    else if (m[6] !== undefined) out.push({ t: 'a', href: m[6], c: parseInline(m[5]!) })
    else if (m[7] !== undefined) out.push({ t: 'b', c: parseInline(m[7]) })
    else if (m[8] !== undefined) out.push({ t: 'b', c: parseInline(m[8]) })
    else if (m[9] !== undefined) out.push({ t: 'del', c: parseInline(m[9]) })
    else if (m[10] !== undefined) out.push({ t: 'i', c: parseInline(m[10]) })
    else if (m[11] !== undefined) out.push({ t: 'i', c: parseInline(m[11]) })
    else if (m[12] !== undefined) out.push({ t: 'a', href: m[12], c: [{ t: 'text', v: m[12] }] })
    last = m.index + m[0].length
  }
  if (last < text.length) push(text.slice(last))
  return out
}

/** A link or image target relative to the Markdown file's own folder, as a project-relative path; null for web links and anchors. */
export function resolveRelative(fromFile: string, target: string): string | null {
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('//')) return null
  const path = decodeSafe(target.split(/[?#]/)[0]!)
  if (!path) return null
  const stack = path.startsWith('/') ? [] : fromFile.split('/').slice(0, -1)
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') { if (!stack.length) return null; stack.pop() } else stack.push(seg)
  }
  return stack.length ? stack.join('/') : null
}

const decodeSafe = (s: string): string => {
  try { return decodeURIComponent(s) } catch { return s }
}
