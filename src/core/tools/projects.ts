// Voice tools for projects: add, open, list, describe, keep notes, and tie Claude Code sessions to a project.
// A project is a name, a one-line description and an optional folder.
import fs from 'node:fs'
import path from 'node:path'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { CC_MODES, type CcMode } from '@shared/claude'
import { PROJECT_DESCRIPTION_MAX, PROJECT_NOTE_KINDS, type Project } from '@shared/types'
import { sessionsForProject } from '@shared/projectSessions'
import { formatNotes } from '@shared/projects'
import type { ClaudeSessionManager } from '../claude/manager'
import type { MemoryStore } from '../memory/store'

export interface ProjectToolDeps {
  store: MemoryStore
  /** Folders inside the projects folder (the Claude workspace root). */
  folders(): Array<{ name: string; path: string }>
  /** Make this the active project. */
  activate(id: string): void
  /** The project list or a project's notes changed: refresh the panel. */
  changed(): void
  /** Show this project in the Projects view. */
  show(id: string): void
  /** The id of the active project, '' or 'global' when none. */
  activeId(): string
  /** Claude Code sessions, to link them to projects and start them from one. Absent when Claude Code is off. */
  claude?: Pick<ClaudeSessionManager, 'find' | 'start' | 'list'>
  isDir?(p: string): boolean
}

const isDirDefault = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

const norm = (p: string): string => path.resolve(p).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
const words = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** A project by what was said: exact name, then a name containing it, then every word of it present. */
export function findProject(projects: Project[], said: string): Project | undefined {
  const w = words(said)
  if (!w) return undefined
  const named = projects.map((p) => ({ p, n: words(p.name) }))
  return (
    named.find((x) => x.n === w)?.p ??
    named.find((x) => x.n.includes(w) || w.includes(x.n))?.p ??
    named.find((x) => w.split(' ').every((t) => x.n.includes(t)))?.p
  )
}

const errorOf = (e: unknown): { error: string } => ({ error: (e as Error)?.message ?? String(e) })

export function projectTools(deps: ProjectToolDeps): ToolSet {
  const isDir = deps.isDir ?? isDirDefault
  const noClaude = { error: 'Claude Code is switched off, so there are no sessions to use.' }

  /** The project said by name, or the active one when no name was given. */
  const pick = (said?: string): { project: Project } | { error: string } => {
    const all = deps.store.projects()
    if (said?.trim()) {
      const project = findProject(all, said)
      return project ? { project } : { error: `No project matches "${said}".${all.length ? ` Projects: ${all.map((p) => p.name).join(', ')}.` : ''}` }
    }
    const project = all.find((p) => p.id === deps.activeId())
    return project ? { project } : { error: 'No project is active. Say which project.' }
  }

  return {
    list_projects: tool({
      description: 'List the projects: names and one-line descriptions only, and which one is active. For notes, folders or sessions use the other project tools.',
      inputSchema: z.object({}),
      execute: async () => {
        const active = deps.activeId()
        const lines = deps.store.projects().map((p) => `${p.name}${p.id === active ? ' (active)' : ''}${p.description ? `: ${p.description}` : ''}`)
        return { projects: lines.join('\n') || 'No projects yet.' }
      }
    }),

    open_project: tool({
      description:
        'Open a project: make it the active project and show it in the Projects panel. Match a project by name; if none matches, a folder of that name inside the projects folder is added as a project and opened. Use for "open the X project", "switch to X".',
      inputSchema: z.object({ name: z.string().min(1).describe('Project or folder name, as the user says it') }),
      execute: async ({ name }) => {
        try {
          let project = findProject(deps.store.projects(), name)
          let added = false
          if (!project) {
            const w = words(name)
            const folder = deps.folders().find((f) => words(f.name) === w) ?? deps.folders().find((f) => words(f.name).includes(w))
            if (!folder) {
              const have = deps.store.projects().map((p) => p.name)
              return { error: `No project or projects-folder folder matches "${name}".${have.length ? ` Projects: ${have.join(', ')}.` : ''}` }
            }
            project = { id: crypto.randomUUID(), name: folder.name, path: folder.path, createdAt: Date.now() }
            deps.store.saveProject(project)
            added = true
          }
          deps.activate(project.id)
          deps.changed()
          deps.show(project.id)
          return { status: 'opened', project: project.name, folder: project.path ?? 'no folder', ...(added ? { added_from_projects_folder: true } : {}) }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    add_project: tool({
      description:
        'Add a project to the Projects panel. Give a name; give "folder" (a full path, or the name of a folder inside the projects folder) when the user says where it lives, and "description" (one short line) if they say what it is. Does not create folders. Say it was added; open it only if the user asks.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Project name, as the user says it'),
        folder: z.string().optional().describe('Full folder path, or a folder name inside the projects folder'),
        description: z.string().max(PROJECT_DESCRIPTION_MAX).optional().describe('One short line about the project')
      }),
      execute: async ({ name, folder, description }) => {
        try {
          const all = deps.store.projects()
          let dir: string | undefined
          if (folder?.trim()) {
            const said = folder.trim()
            const inRoot = deps.folders().find((f) => f.name.toLowerCase() === said.toLowerCase())
            dir = inRoot?.path ?? (path.isAbsolute(said) ? path.resolve(said) : undefined)
            if (!dir) return { error: `"${said}" is not a full path or a folder in the projects folder. Give the full path.` }
            if (!isDir(dir)) return { error: `There is no folder at ${dir}. Nothing was added.` }
          }
          const dupe = all.find((p) => words(p.name) === words(name) || (dir && p.path && norm(p.path) === norm(dir)))
          if (dupe) return { status: 'exists', project: dupe.name, folder: dupe.path ?? 'no folder' }
          const project: Project = { id: crypto.randomUUID(), name: name.trim(), path: dir, description, createdAt: Date.now() }
          deps.store.saveProject(project)
          deps.changed()
          return { status: 'added', project: project.name, folder: dir ?? 'no folder' }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    set_project_description: tool({
      description: `Set the one-line description shown on a project's card (at most ${PROJECT_DESCRIPTION_MAX} characters, so say it short). An empty description clears it.`,
      inputSchema: z.object({
        project: z.string().optional().describe('Project name; empty = the active project'),
        description: z.string().max(PROJECT_DESCRIPTION_MAX).describe('The short description')
      }),
      execute: async ({ project: said, description }) => {
        try {
          const r = pick(said)
          if ('error' in r) return r
          deps.store.setProjectDescription(r.project.id, description)
          deps.changed()
          return { status: description.trim() ? 'set' : 'cleared', project: r.project.name }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    read_project_notes: tool({
      description:
        "Read ONE project's notes (paragraphs, bullets and todos with [x] done / [ ] open). Only when the user asks to hear or check a project's notes; never to browse. Defaults to the active project.",
      inputSchema: z.object({ project: z.string().optional().describe('Project name; empty = the active project') }),
      execute: async ({ project: said }) => {
        try {
          const r = pick(said)
          if ('error' in r) return r
          return { project: r.project.name, notes: formatNotes(deps.store.notes(r.project.id)) || 'No notes yet.' }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    add_project_note: tool({
      description:
        "Add one entry to a project's notes: kind \"note\" (a sentence or paragraph), \"bullet\" (one bullet point) or \"todo\" (a task with a checkbox). Write the corrected wording, not the raw transcript. Defaults to the active project. Editing and ticking off entries is done by hand in the panel.",
      inputSchema: z.object({
        text: z.string().min(1).describe('The entry'),
        kind: z.enum(PROJECT_NOTE_KINDS as ['note', 'bullet', 'todo']).default('note'),
        project: z.string().optional().describe('Project name; empty = the active project')
      }),
      execute: async ({ project: said, text, kind }) => {
        try {
          const r = pick(said)
          if ('error' in r) return r
          const n = deps.store.addNote(r.project.id, text, 'agent', kind)
          deps.changed()
          return { status: 'added', project: r.project.name, kind: n.kind }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    link_claude_session_to_project: tool({
      description: 'Link an existing Claude Code session to a project, so the project card shows whether it is running. Sessions working inside a project folder already count; use this for the others.',
      inputSchema: z.object({
        project: z.string().min(1).describe('Project name'),
        session: z.string().default('').describe('Claude session name (or part of it). Empty when there is only one session.')
      }),
      execute: async ({ project: said, session }) => {
        try {
          if (!deps.claude) return noClaude
          const r = pick(said)
          if ('error' in r) return r
          const found = deps.claude.find(session)
          if (!found.ok) return { error: found.error }
          if (r.project.sessionIds?.includes(found.session.id)) return { status: 'already_linked', project: r.project.name, session: found.session.name }
          deps.store.linkSession(r.project.id, found.session.id)
          deps.changed()
          return { status: 'linked', project: r.project.name, session: found.session.name }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    start_claude_from_project: tool({
      description:
        "Start a new Claude Code session working in a project's folder, linked to that project. It edits the project's REAL files (fenced to that folder); asking for this counts as the yes, but say where it will work. If a session of the project is already open, say so and use claude_send unless the user wants another (own_session true). Give the task as a full, self-contained brief. Set mode only when the user asks for one.",
      inputSchema: z.object({
        project: z.string().min(1).describe('Project name'),
        task: z.string().default('').describe('The first instruction for Claude Code, written as a clear brief. Empty = just start it.'),
        name: z.string().default('').describe('Short spoken-friendly session name. Empty = the project name.'),
        mode: z.union([z.enum(CC_MODES as [CcMode, ...CcMode[]]), z.literal('')]).default(''),
        own_session: z.boolean().default(false).describe('Start another session even if one of this project is already open')
      }),
      execute: async ({ project: said, task, name, mode, own_session }) => {
        try {
          if (!deps.claude) return noClaude
          const r = pick(said)
          if ('error' in r) return r
          const { project } = r
          if (!project.path) return { error: `${project.name} has no folder, so Claude has nowhere to work. Add one first.` }
          if (!own_session) {
            const open = sessionsForProject(deps.claude.list(), project).find((s) => s.status !== 'stopped' && s.status !== 'error')
            if (open) return { status: 'already_open', session: open.name, state: open.status, hint: 'Use claude_send to give it work, or call again with own_session true.' }
          }
          const started = deps.claude.start(name.trim() || project.name, task || undefined, { folder: project.path, mode: mode || undefined })
          if (!started.ok) return { status: 'failed', error: started.error }
          deps.store.linkSession(project.id, started.session.id)
          deps.changed()
          return { status: 'started', project: project.name, session: started.session.name, folder: project.path }
        } catch (e) {
          return errorOf(e)
        }
      }
    })
  }
}
