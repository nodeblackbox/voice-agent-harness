/**
 * Syntax colours for a piece of code that is shown, not edited (a fenced block in rendered Markdown): the same
 * grammars and colours as the editor, without mounting an editor per block. Grammars load on first use.
 */
import { highlightTree, tagHighlighter } from '@lezer/highlight'
import { languageFor } from './languages'
import { SYNTAX_GROUPS } from './syntaxTheme'

export interface Run {
  text: string
  color?: string
  italic?: boolean
}

/** Names people put after ``` mapped to a file name the editor's language table understands. */
const FENCE_NAMES: Record<string, string> = {
  python: 'py', python3: 'py', py: 'py', typescript: 'ts', ts: 'ts', tsx: 'tsx', javascript: 'js', js: 'js', jsx: 'jsx', node: 'js',
  json: 'json', jsonc: 'json', shell: 'sh', sh: 'sh', bash: 'sh', zsh: 'sh', console: 'sh', powershell: 'ps1', pwsh: 'ps1', ps1: 'ps1',
  yaml: 'yml', yml: 'yml', toml: 'toml', ini: 'ini', html: 'html', xml: 'xml', css: 'css', scss: 'scss', sql: 'sql', rust: 'rs', rs: 'rs',
  go: 'go', golang: 'go', java: 'java', c: 'c', cpp: 'cpp', 'c++': 'cpp', ruby: 'rb', rb: 'rb', lua: 'lua', diff: 'diff', patch: 'diff', dockerfile: 'Dockerfile', md: 'md', markdown: 'md'
}

/** The file name to look a fenced block's grammar up by, or null when its language is unknown or absent. */
export function fenceFile(lang: string): string | null {
  const key = lang.trim().toLowerCase().split(/[\s{,]/)[0] ?? ''
  const n = FENCE_NAMES[key]
  if (!n) return null
  return n === 'Dockerfile' ? n : `code.${n}`
}

const MAX_CHARS = 30_000
const classes = SYNTAX_GROUPS.map((_, i) => `g${i}`)
const highlighter = tagHighlighter(SYNTAX_GROUPS.flatMap((g, i) => g.tags.map((tag) => ({ tag, class: classes[i]! }))))

/** The code cut into coloured runs, or null when it has no grammar (the caller shows it plain). */
export async function highlightRuns(code: string, file: string | null): Promise<Run[] | null> {
  if (!file || code.length > MAX_CHARS) return null
  const lang = languageFor(file)
  if (!lang) return null
  const ext = (await lang.load()) as { language?: { parser?: { parse(s: string): unknown } }; parser?: { parse(s: string): unknown } }
  const parser = ext.language?.parser ?? ext.parser
  if (!parser) return null
  const tree = parser.parse(code) as Parameters<typeof highlightTree>[0]
  const runs: Run[] = []
  let at = 0
  const plain = (to: number): void => {
    if (to > at) runs.push({ text: code.slice(at, to) })
    at = to
  }
  highlightTree(tree, highlighter, (from, to, cls) => {
    const g = SYNTAX_GROUPS[classes.indexOf(cls.split(' ')[0]!)]
    plain(from)
    if (to > at) runs.push({ text: code.slice(at, to), color: g?.color, italic: g?.italic })
    at = Math.max(at, to)
  })
  plain(code.length)
  return runs
}
