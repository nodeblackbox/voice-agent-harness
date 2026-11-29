/** One icon and one tint per kind of file, for every file tree. */
import { File, FileArchive, FileAudio, FileCode, FileCog, FileImage, FileJson, FileText, FileTerminal, FileVideo, Globe, type LucideIcon } from 'lucide-react'
import { T } from '../../theme'
import { ext, isAudio, isHtml, isImage, isPdf, isVideo } from './feed'
import { AUDIO_TINT, VIDEO_TINT } from './Media'

const CODE_EXT = new Set(['js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'css', 'scss', 'less', 'html', 'htm', 'py', 'pyi', 'rs', 'go', 'java', 'rb', 'lua', 'xml', 'sql', 'c', 'cpp', 'cc', 'h', 'hpp', 'vue', 'svelte'])
const SHELL_EXT = new Set(['sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd'])
const CONFIG_EXT = new Set(['yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'lock', 'properties', 'editorconfig', 'gitignore', 'npmrc'])
const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz'])
const TEXT_EXT = new Set(['md', 'markdown', 'mdx', 'txt', 'log', 'rst', 'csv'])

const base = (p: string): string => (p.split('/').pop() ?? p).toLowerCase()
/** `.env`, `.gitignore` and the like have no extension to the eye; the whole name says what they are. */
const kind = (p: string): string => (base(p).startsWith('.') && !base(p).slice(1).includes('.') ? base(p).slice(1) : ext(p))

export function iconFor(p: string): LucideIcon {
  const e = kind(p)
  if (isImage(p)) return FileImage
  if (isVideo(p)) return FileVideo
  if (isAudio(p)) return FileAudio
  if (isPdf(p)) return FileText
  if (isHtml(p)) return Globe
  if (e === 'json' || e === 'jsonc' || e === 'jsonl') return FileJson
  if (SHELL_EXT.has(e)) return FileTerminal
  if (CONFIG_EXT.has(e) || base(p).startsWith('.env') || base(p).startsWith('dockerfile')) return FileCog
  if (CODE_EXT.has(e)) return FileCode
  if (ARCHIVE_EXT.has(e)) return FileArchive
  if (TEXT_EXT.has(e)) return FileText
  return File
}

export function colorFor(p: string): string {
  const e = kind(p)
  if (isHtml(p)) return '#F0883E'
  if (['css', 'scss', 'less'].includes(e)) return '#79C0FF'
  if (['js', 'mjs', 'cjs', 'jsx'].includes(e)) return '#E3C04A'
  if (['ts', 'tsx', 'mts', 'cts'].includes(e)) return '#4F9CF9'
  if (e === 'json' || e === 'jsonc' || e === 'jsonl') return '#C6A0F6'
  if (['py', 'pyi'].includes(e)) return '#7BC4A4'
  if (SHELL_EXT.has(e)) return '#9ED99A'
  if (['rs', 'go', 'java', 'rb', 'c', 'cpp', 'cc', 'h', 'hpp', 'lua', 'sql'].includes(e)) return '#E8A27C'
  if (CONFIG_EXT.has(e) || base(p).startsWith('.env')) return '#B0A0D8'
  if (isImage(p)) return T.green
  if (isVideo(p)) return VIDEO_TINT
  if (isAudio(p)) return AUDIO_TINT
  if (isPdf(p)) return '#F87171'
  if (ARCHIVE_EXT.has(e)) return T.amber
  if (['md', 'markdown', 'mdx'].includes(e)) return T.cyan
  return T.text3
}
