import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ExploreSettings } from '@shared/types'
import { APPROVAL_WINDOW_MS, FolderApprovals, checkApprovable, withAbout, withApproved } from './approve'
import { editFile } from './edit'
import { PcExplorer } from './fs'
import { noteFor } from './roots'

let tmp: string
let home: string
let app: string
let scraper: string
let backupDir: string

let settings: ExploreSettings
let message: string | null
let clock: number
let seen: Array<{ root: string; about: string }>
let approvals: FolderApprovals
let ex: PcExplorer

const write = (rel: string, text: string): string => {
  const p = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
  return p
}

beforeAll(() => {
  // the temp folder is inside the real AppData, which may not be approved: these tests get a home of their own
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'va-approve-')))
  home = path.join(tmp, 'Users', 'sam')
  app = path.join(tmp, 'Code', 'app')
  scraper = path.join(tmp, 'Downloads', 'job-scraper')
  backupDir = path.join(tmp, 'backups')
  write('Code/app/README.md', '# App')
  write('Downloads/job-scraper/README.md', '# Job scraper\nFinds jobs.')
  write('Downloads/job-scraper/scrape.py', 'PAGES = 5\n')
  write('Downloads/job-scraper/.env', 'LINKEDIN_PASSWORD=hunter2')
  write('Downloads/job-scraper/.credentials.json', '{"token":"abc"}')
  write('Downloads/job-scraper/config/secrets.yml', 'key: abc')
  write('Downloads/job-scraper/keys/server.pem', '-----BEGIN PRIVATE KEY-----')
  write('Downloads/job-scraper/.ssh/id_rsa', 'key')
  write('Downloads/other/notes.txt', 'not asked for')
  write('Users/sam/AppData/Roaming/thing/x.txt', 'x')
  write('Users/sam/.ssh/config', 'Host x')
  write('Users/sam/Documents/a.txt', 'a')
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

beforeEach(() => {
  settings = { enabled: true, agent: true, edit: true, terminal: true, seeded: true, roots: [app] }
  message = 'm1'
  clock = 1_000_000
  seen = []
  approvals = new FolderApprovals({
    current: () => settings,
    save: (next) => (settings = next),
    userMessage: () => message,
    describe: (root) => (root === app ? 'This app' : undefined),
    approved: (root, about) => seen.push({ root, about }),
    now: () => clock,
    home
  })
  // reads the list and the notes fresh, as the agent's explorer does
  ex = new PcExplorer(() => settings.roots, { note: (root) => noteFor(settings.notes, root) })
})

/** The user says yes: their next message arrives, then the assistant confirms. */
const yes = (p: string, about = '') => {
  message = `after-${message}`
  return approvals.request({ path: p, about, confirmed: true })
}

describe('approving a folder by asking', () => {
  it('approves nothing on the first call, and adds the folder once the user has answered', async () => {
    expect(await ex.read(path.join(scraper, 'README.md'))).toEqual({ error: expect.stringContaining('outside the folders') })

    const asked = approvals.request({ path: scraper, about: 'The job scraper project' })
    expect(asked).toMatchObject({ status: 'needs_confirmation', folder: scraper, about: 'The job scraper project' })
    expect(String(asked.note)).toContain('Nothing is approved yet')
    expect(settings.roots).toEqual([app])
    expect(await ex.read(path.join(scraper, 'README.md'))).toEqual({ error: expect.stringContaining('outside the folders') })

    expect(yes(scraper, 'The job scraper project')).toMatchObject({ status: 'approved', folder: scraper, about: 'The job scraper project', read_only: true })
    expect(settings.roots).toEqual([app, scraper])
    expect(settings.notes).toEqual([{ path: scraper, about: 'The job scraper project', readOnly: true }])
    expect(seen).toEqual([{ root: scraper, about: 'The job scraper project' }])
    expect(await ex.read(path.join(scraper, 'README.md'))).toMatchObject({ text: '# Job scraper\nFinds jobs.' })
    // only that folder: its neighbour is still outside
    expect(await ex.read(path.join(tmp, 'Downloads', 'other', 'notes.txt'))).toEqual({ error: expect.stringContaining('outside the folders') })
  })

  it('does not take a yes the assistant gives itself: same message, no question, or too late', () => {
    // confirmed straight away, with no question asked
    expect(approvals.request({ path: scraper, confirmed: true })).toMatchObject({ status: 'not_approved' })
    // asked and confirmed while still answering the same message of the user's
    expect(approvals.request({ path: scraper })).toMatchObject({ status: 'needs_confirmation' })
    expect(approvals.request({ path: scraper, confirmed: true })).toMatchObject({ status: 'not_approved' })
    expect(approvals.request({ path: scraper, confirmed: true })).toMatchObject({ status: 'not_approved' })
    // a turn that no message of the user's started
    message = null
    expect(approvals.request({ path: scraper, confirmed: true })).toMatchObject({ status: 'not_approved' })
    // the question has gone stale
    message = 'm2'
    clock += APPROVAL_WINDOW_MS + 1
    expect(approvals.request({ path: scraper, confirmed: true })).toMatchObject({ status: 'not_approved' })
    expect(settings.roots).toEqual([app])
    expect(seen).toEqual([])
    // and a yes for one folder is not a yes for another
    approvals.request({ path: scraper })
    expect(yes(path.join(tmp, 'Downloads', 'other'))).toMatchObject({ status: 'not_approved' })
    expect(settings.roots).toEqual([app])
  })

  it('describes the folder from what the app knows when the assistant gives no description', () => {
    settings = { ...settings, roots: [] }
    expect(approvals.request({ path: app })).toMatchObject({ status: 'needs_confirmation', about: 'This app' })
    expect(yes(app)).toMatchObject({ status: 'approved', about: 'This app' })
    approvals.request({ path: scraper })
    expect(yes(scraper)).toEqual(expect.not.objectContaining({ about: expect.anything() }))
    expect(noteFor(settings.notes, scraper)).toEqual({ path: scraper, readOnly: true })
  })

  it('says so when the folder is approved already, and saves a description for it without asking', () => {
    expect(approvals.request({ path: app })).toMatchObject({ status: 'already_approved', folder: app })
    expect(approvals.request({ path: path.join(app, '..', 'app') + path.sep, confirmed: true })).toMatchObject({ status: 'already_approved' })
    write('Code/app/src/x.ts', 'x')
    expect(approvals.request({ path: path.join(app, 'src'), about: 'sources' })).toMatchObject({ status: 'already_approved', folder: app })
    expect(settings.notes ?? []).toEqual([])
    expect(approvals.request({ path: app, about: '  My   voice app ' })).toEqual({ status: 'described', folder: app, about: 'My voice app' })
    expect(settings.notes).toEqual([{ path: app, about: 'My voice app' }])
    expect(settings.roots).toEqual([app])
  })

  it('refuses what is too wide or holds credentials, whatever the user is said to have answered', () => {
    const drive = path.parse(tmp).root
    const tries: Array<[string, string]> = [
      [drive, 'whole drive'],
      [home, 'whole user folder'],
      [path.dirname(home), 'whole user folder'],
      [path.join(home, 'AppData', 'Roaming', 'thing'), 'AppData'],
      [path.join(home, '.ssh'), 'credentials'],
      [path.join(scraper, '.ssh'), 'credentials'],
      [path.join(tmp, 'nowhere'), 'no folder'],
      [path.join(scraper, 'README.md'), 'file'],
      ['Downloads/job-scraper', 'full path'],
      ['\\\\server\\share', 'Network'],
      ['', 'Type a folder']
    ]
    for (const [p, why] of tries) {
      approvals.request({ path: p })
      expect(yes(p), p).toEqual({ status: 'refused', refused: expect.stringContaining(why) })
    }
    expect(settings.roots).toEqual([app])
    if (process.platform === 'win32') {
      const sys = process.env.SystemRoot ?? 'C:\\Windows'
      expect(checkApprovable(sys, home)).toEqual({ ok: false, error: expect.stringContaining('belongs to Windows') })
    }
    // a folder inside the user folder is fine
    expect(checkApprovable(path.join(home, 'Documents'), home)).toEqual({ ok: true, path: path.join(home, 'Documents') })
  })
})

describe('an approved folder', () => {
  beforeEach(() => {
    approvals.request({ path: scraper, about: 'The job scraper project' })
    yes(scraper, 'The job scraper project')
  })

  it('is listed with the others, each with what it is', async () => {
    settings = withAbout(settings, app, 'The voice assistant itself')!
    expect(await ex.list('')).toEqual({
      approved_folders: [
        { path: app, about: 'The voice assistant itself' },
        { path: scraper, about: 'The job scraper project', read_only: true }
      ],
      note: expect.stringContaining('about')
    })
    // a folder nobody described is still listed, by its path alone
    settings = { ...settings, notes: [] }
    expect(await ex.list('')).toMatchObject({ approved_folders: [{ path: app }, { path: scraper }] })
  })

  it('can be read, listed and searched', async () => {
    expect(await ex.read(path.join(scraper, 'scrape.py'))).toMatchObject({ text: expect.stringContaining('PAGES = 5') })
    expect(await ex.list(scraper)).toMatchObject({ files: expect.arrayContaining([expect.stringContaining('README.md')]) })
    expect(await ex.grep('Finds jobs', { path: scraper })).toMatchObject({ files_with_matches: 1 })
  })

  it('cannot be written to, even with edits switched on; other folders still can', async () => {
    const file = path.join(scraper, 'scrape.py')
    const r = await editFile(ex, { path: file, find: 'PAGES = 5', replace: 'PAGES = 50' }, { backupDir })
    expect(r).toEqual({ ok: false, refused: expect.stringContaining('reading only') })
    expect(fs.readFileSync(file, 'utf8')).toBe('PAGES = 5\n')
    expect(fs.existsSync(backupDir)).toBe(false)
    // written another way round: through `..` and in other letters
    const alias = path.join(app, '..', '..', 'Downloads', 'JOB-SCRAPER', 'scrape.py')
    expect(await editFile(ex, { path: alias, find: 'PAGES = 5', replace: 'PAGES = 50' }, { backupDir })).toMatchObject({ ok: false })
    expect(fs.readFileSync(file, 'utf8')).toBe('PAGES = 5\n')
    // a wider folder added by hand later does not lift it
    settings = { ...settings, roots: [...settings.roots, path.join(tmp, 'Downloads', 'other')] }
    expect(await editFile(ex, { path: file, find: 'PAGES = 5', replace: 'PAGES = 50' }, { backupDir })).toMatchObject({ ok: false, refused: expect.stringContaining('reading only') })
    // the folder approved in Settings is not read-only
    const own = write('Code/app/config.ini', 'port = 4100\n')
    expect(await editFile(ex, { path: own, find: '4100', replace: '4200' }, { backupDir })).toMatchObject({ ok: true })
  })

  it('keeps its secret and key files closed', async () => {
    for (const rel of ['.env', '.credentials.json', 'config/secrets.yml', 'keys/server.pem']) {
      expect(await ex.read(path.join(scraper, rel)), rel).toEqual({ error: expect.stringContaining('never read') })
    }
    expect(await ex.read(path.join(scraper, '.ssh', 'id_rsa'))).toEqual({ error: expect.stringContaining('credentials') })
    expect(await ex.list(path.join(scraper, '.ssh'))).toEqual({ error: expect.stringContaining('credentials') })
    expect(((await ex.list(scraper)) as { folders: string[] }).folders).not.toContain('.ssh')
    // and a search does not look inside them
    expect(await ex.grep('hunter2', { path: scraper })).toMatchObject({ matches: [] })
    expect(await ex.grep('BEGIN PRIVATE KEY', { path: scraper })).toMatchObject({ matches: [] })
    expect(await editFile(ex, { path: path.join(scraper, '.env'), find: 'hunter2', replace: 'x' }, { backupDir })).toMatchObject({ ok: false })
  })
})

describe('the saved list', () => {
  const x: ExploreSettings = { enabled: true, agent: true, edit: true, terminal: true, roots: ['D:\\Code\\app', 'D:\\Downloads\\job-scraper\\src'], notes: [{ path: 'D:\\Downloads\\job-scraper\\src', about: 'sources' }, { path: 'D:\\Gone', about: 'removed long ago' }] }

  it('adds a folder with its note, replaces the folders it covers, and drops notes of folders no longer listed', () => {
    if (process.platform !== 'win32') return
    const next = withApproved(x, 'D:\\Downloads\\job-scraper', { about: 'The job scraper', readOnly: true })
    expect(next.roots).toEqual(['D:\\Code\\app', 'D:\\Downloads\\job-scraper'])
    expect(next.notes).toEqual([{ path: 'D:\\Downloads\\job-scraper', about: 'The job scraper', readOnly: true }])
    // a folder inside an approved one changes nothing
    expect(withApproved(next, 'D:\\Code\\app\\src', { about: 'x', readOnly: true }).roots).toEqual(next.roots)
    expect(withApproved(next, 'D:\\Code\\app\\src', { about: 'x', readOnly: true }).notes).toEqual(next.notes)
  })

  it('changes a description without touching read-only, and only for a listed folder', () => {
    if (process.platform !== 'win32') return
    const ro = withApproved(x, 'D:\\Downloads\\job-scraper', { about: 'The job scraper', readOnly: true })
    expect(withAbout(ro, 'd:\\downloads\\job-scraper\\', 'Job hunting scripts')!.notes).toEqual([{ path: 'D:\\Downloads\\job-scraper', about: 'Job hunting scripts', readOnly: true }])
    expect(withAbout(ro, 'D:\\Downloads\\job-scraper', '')!.notes).toEqual([{ path: 'D:\\Downloads\\job-scraper', readOnly: true }])
    expect(withAbout(ro, 'D:\\Elsewhere', 'x')).toBeNull()
  })
})
