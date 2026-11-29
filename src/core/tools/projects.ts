// Voice tools for projects: list, add, open, and keep notes. A project is a name plus an optional folder.
import fs from 'node:fs'
import path from 'node:path'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { Project } from '@shared/types'
import { sessionsForProject } from '@shared/projectSessions'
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
  /** Claude Code sessions, to say which work in a project's folder. */
  sessions?(): Array<{ name: string; status: string; workspace: string }>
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

  return {
    project_list: tool({
      description: 'List the projects: name, folder, notes, and the Claude sessions working in each. Say which one is active.',
      inputSchema: z.object({}),
      execute: async () => {
        const active = deps.activeId()
        const sessions = deps.sessions?.() ?? []
        const lines = deps.store.projects().map((p) => {
          const cc = sessionsForProject(sessions, p).map((s) => `${s.name} (${s.status})`)
          return [`${p.name}${p.id === active ? ' (active)' : ''}`, p.path ?? 'no folder', `${deps.store.notes(p.id).length} notes`, cc.length ? `Claude: ${cc.join(', ')}` : null].filter(Boolean).join(' | ')
        })
        return { projects: lines.join('\n') || 'No projects yet.' }
      }
    }),

    project_open: tool({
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

    project_notes: tool({
      description:
        'Notes kept with a project (separate from memory): read them, add one, edit one, or remove one. Defaults to the active project. Notes are plain text about that project\'s work: decisions, todos, things to remember. Write the corrected wording, not the raw transcript.',
      inputSchema: z.object({
        action: z.enum(['list', 'add', 'edit', 'remove']),
        project: z.string().optional().describe('Project name; empty = the active project'),
        text: z.string().optional().describe('The note, for add and edit'),
        id: z.number().int().optional().describe('Note id (from list), for edit and remove')
      }),
      execute: async ({ action, project: said, text, id }) => {
        try {
          const all = deps.store.projects()
          const active = deps.activeId()
          const project = said?.trim() ? findProject(all, said) : all.find((p) => p.id === active)
          if (!project) return { error: said?.trim() ? `No project matches "${said}".` : 'No project is active. Say which project.' }
          const mine = deps.store.notes(project.id)
          if (action === 'list') {
            return { project: project.name, notes: mine.map((n) => `#${n.id} ${n.text}`).join('\n') || 'No notes yet.' }
          }
          if (action === 'add') {
            if (!text?.trim()) return { error: 'Give the note text.' }
            const n = deps.store.addNote(project.id, text, 'agent')
            deps.changed()
            return { status: 'added', project: project.name, id: n.id }
          }
          const note = mine.find((n) => n.id === id)
          if (!note) return { error: `No note #${id ?? '?'} in ${project.name}. Use list to see the ids.` }
          if (action === 'remove') {
            deps.store.deleteNote(note.id)
            deps.changed()
            return { status: 'removed', project: project.name, was: note.text.slice(0, 80) }
          }
          if (!text?.trim()) return { error: 'Give the new note text.' }
          deps.store.updateNote(note.id, text)
          deps.changed()
          return { status: 'edited', project: project.name, id: note.id }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    project_add: tool({
      description:
        'Add a project to the Projects panel. Give a name; give "folder" (a full path, or the name of a folder inside the projects folder) when the user says where it lives. Does not create folders. Say it was added; switch to it only if the user asks.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Project name, as the user says it'),
        folder: z.string().optional().describe('Full folder path, or a folder name inside the projects folder'),
        activate: z.boolean().optional().describe('Make it the active project')
      }),
      execute: async ({ name, folder, activate }) => {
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
          const project: Project = { id: crypto.randomUUID(), name: name.trim(), path: dir, createdAt: Date.now() }
          deps.store.saveProject(project)
          if (activate) deps.activate(project.id)
          deps.changed()
          return { status: 'added', project: project.name, folder: dir ?? 'no folder', active: !!activate }
        } catch (e) {
          return errorOf(e)
        }
      }
    })
  }
}
