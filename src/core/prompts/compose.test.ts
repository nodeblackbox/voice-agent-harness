import { describe, expect, it } from 'vitest'
import { composeSystemParts, composeSystemPrompt, type PromptContext } from './compose'
import { BUILTIN_STYLES } from './styles'
import { BUILTIN_SKILLS, mergeSkills, skillsBlock } from './skills'

const ctx: PromptContext = {
  agentName: 'Ava',
  userName: 'Sam',
  now: 'Wednesday 17 September 2026, 01:55',
  timezone: 'Europe/London',
  location: 'London',
  projectName: 'voice-agent',
  memoryBlock: '- Preferred gym: Elephant & Castle',
  skillsBlock: '',
  toolNames: ['web_search', 'remember'],
  fillerEnabled: true
}

const style = (id: string) => BUILTIN_STYLES.find((s) => s.id === id)!

describe('composeSystemPrompt', () => {
  it('fills names, context and memory into the prompt', () => {
    const p = composeSystemPrompt(style('short'), ctx)
    expect(p).toContain('You are Ava')
    expect(p).toContain('talking with Sam')
    expect(p).toContain('Now: Wednesday 17 September 2026, 01:55 (Europe/London)')
    expect(p).toContain('Location: London')
    expect(p).toContain('Active project: voice-agent')
    expect(p).toContain('Preferred gym: Elephant & Castle')
    expect(p).toContain('You have tools: web_search, remember')
  })

  it('uses plain speech rules for plain styles and markdown rules otherwise', () => {
    expect(composeSystemPrompt(style('short'), ctx)).toContain('the voice reads them as a list and never says the dash')
    expect(composeSystemPrompt(style('short'), ctx)).toContain('Otherwise no markdown: no headings, bold, tables')
    expect(composeSystemPrompt(style('comprehensive'), ctx)).toContain('code blocks and tables are shown on screen only')
  })

  it('tells the model about the app-spoken filler only when fillers are on', () => {
    expect(composeSystemPrompt(style('short'), ctx)).toContain('the app already says "let me check"')
    expect(composeSystemPrompt(style('short'), { ...ctx, fillerEnabled: false })).toContain('say in a few words what you are doing')
  })

  it('carries the conversational rules the voice agent depends on', () => {
    const p = composeSystemPrompt(style('balanced'), ctx)
    // answer-first applies to every style, not only Short
    expect(p).toContain('Answer first, in one or two short sentences')
    expect(p).toContain('say what you are about to do in one sentence, then do it')
    // interruption note semantics
    expect(p).toContain('the user heard only the text before the note')
    expect(p).toContain('the app replays the rest itself')
    // search economy
    expect(p).toContain('one web_search plus at most one read_page usually answers')
    expect(p).toContain('do not re-search to double-check')
    expect(p).toContain('rather than trying the same page again')
    // memory hints are never spoken
    expect(p).toContain('never read this block out loud')
    // bookkeeping and fragments
    expect(p).toContain('Never write square-bracket notes yourself')
    expect(p).toContain('use update_memory (append or replace)')
    expect(p).toContain('unfinished fragment')
    expect(p).toContain('Never fake enthusiasm ("Great question!"')
  })

  it('adds the about-user line only when set', () => {
    expect(composeSystemPrompt(style('short'), ctx)).not.toContain('About Sam')
    expect(composeSystemPrompt(style('short'), { ...ctx, aboutUser: 'technical, likes direct answers' })).toContain('- About Sam: technical, likes direct answers')
  })

  it('omits tool, memory and skill sections when empty', () => {
    const p = composeSystemPrompt(style('balanced'), { ...ctx, toolNames: [], memoryBlock: '', skillsBlock: '' })
    expect(p).not.toContain('Tools')
    expect(p).not.toContain('What you remember')
    expect(p).not.toContain('Skills (')
  })

  it('keeps everything that changes per turn out of the cacheable part', () => {
    const a = composeSystemParts(style('balanced'), { ...ctx, claudeBlock: '- vidgen [idle]' })
    const b = composeSystemParts(style('balanced'), { ...ctx, now: 'Thursday, 09:00', memoryBlock: '- Something else', claudeBlock: '- vidgen [working]' })
    expect(a.stable).toBe(b.stable) // clock, memory hints and the session list moved: the cached prefix did not
    expect(a.stable).toContain('claude_answer')
    for (const live of ['Now: Wednesday', 'Elephant & Castle', '- vidgen [idle]']) {
      expect(a.live).toContain(live)
      expect(a.stable).not.toContain(live)
    }
    expect(composeSystemPrompt(style('balanced'), ctx)).toBe(`${composeSystemParts(style('balanced'), ctx).stable}

${composeSystemParts(style('balanced'), ctx).live}`)
  })

  it('labels the blocks it is made of, and their sizes add up to the prompt', () => {
    const p = composeSystemParts(style('balanced'), { ...ctx, claudeBlock: '- vidgen [idle]' })
    const sum = (live: boolean): number => {
      const s = p.sections.filter((x) => x.live === live)
      return s.reduce((a, x) => a + x.chars, 0) + Math.max(0, s.length - 1) * 2 // the blank lines between blocks
    }
    expect(sum(false)).toBe(p.stable.length)
    expect(sum(true)).toBe(p.live.length)
    expect(p.sections.map((x) => x.part)).toEqual(expect.arrayContaining(['persona and style', 'Claude Code rules', 'memory', 'Claude Code sessions']))
    expect(p.sections.find((x) => x.part === 'memory')!.live).toBe(true)
  })

  it('includes enabled skills', () => {
    const p = composeSystemPrompt(style('balanced'), { ...ctx, skillsBlock: skillsBlock(BUILTIN_SKILLS) })
    expect(p).toContain('Skills (how to handle specific situations')
    expect(p).toContain('Web research — When asked to find')
    expect(p).not.toContain('Clarify before acting')
  })
})

describe('mergeSkills', () => {
  it('returns built-ins untouched when nothing is stored', () => {
    expect(mergeSkills([])).toEqual(BUILTIN_SKILLS)
  })

  it('applies stored toggles and edits to built-ins and appends customs', () => {
    const custom = { id: 'x', name: 'X', trigger: 'When x', procedure: 'Do x', enabled: true, kind: 'custom' as const }
    const edited = { ...BUILTIN_SKILLS[0]!, enabled: false, procedure: 'changed' }
    const merged = mergeSkills([edited, custom])
    expect(merged[0]).toMatchObject({ id: BUILTIN_SKILLS[0]!.id, enabled: false, procedure: 'changed', kind: 'built-in' })
    expect(merged.at(-1)).toEqual(custom)
    expect(merged).toHaveLength(BUILTIN_SKILLS.length + 1)
  })

  it('ignores a stored custom that shadows a built-in id', () => {
    const shadow = { ...BUILTIN_SKILLS[1]!, kind: 'custom' as const, name: 'Shadow' }
    const merged = mergeSkills([shadow])
    expect(merged.filter((s) => s.id === shadow.id)).toHaveLength(1)
  })

  it('tells the model which voice is speaking, in the live part', () => {
    const { live } = composeSystemParts(style('short'), { ...ctx, voiceLine: 'Inworld, voice "Hana" (inworld-tts-2-flash); delivery cues are on' })
    expect(live).toContain('Your voice right now: Inworld, voice "Hana" (inworld-tts-2-flash); delivery cues are on.')
    expect(composeSystemParts(style('short'), ctx).live).not.toContain('Your voice right now')
  })

  it('tells the model what it runs on, in the live part', () => {
    const models = { chat: 'Claude Haiku 5.5 (Anthropic)', stt: 'nemo-parakeet-tdt-0.6b-v2, running locally', tts: 'Inworld, voice "Hana" (inworld-tts-2-flash)' }
    const { live, stable } = composeSystemParts(style('short'), { ...ctx, voiceLine: 'Inworld, voice "Hana"', models })
    expect(live).toContain('- Chat model right now: Claude Haiku 5.5 (Anthropic). Speech to text: nemo-parakeet-tdt-0.6b-v2, running locally. Text to speech: Inworld, voice "Hana" (inworld-tts-2-flash).')
    // same always-current block as the voice line, right after it
    expect(live.indexOf('Chat model right now')).toBeGreaterThan(live.indexOf('Your voice right now'))
    expect(live.slice(0, live.indexOf('Chat model right now'))).not.toContain('\n\n')
    expect(stable).not.toContain('Chat model right now')
    expect(composeSystemParts(style('short'), ctx).live).not.toContain('Chat model right now')
  })

  it('puts the delivery-cue guide in the cached part, before the tool rules, only when given', () => {
    const { stable, live } = composeSystemParts(style('short'), { ...ctx, expressiveBlock: 'Delivery cues: [laughs] is fine.' })
    expect(stable.indexOf('Delivery cues:')).toBeGreaterThan(0)
    expect(stable.indexOf('Delivery cues:')).toBeLessThan(stable.indexOf('You have tools:'))
    expect(live).not.toContain('Delivery cues:')
    expect(composeSystemParts(style('short'), ctx).stable).not.toContain('Delivery cues:')
  })

  it('teaches drawing only when the diagram tools exist, and lists this chat\'s diagrams in the live part', () => {
    const off = composeSystemParts(style('short'), ctx)
    expect(off.stable).not.toContain('diagram_create')
    const on = composeSystemParts(style('short'), { ...ctx, toolNames: ['diagram_create', 'diagram_edit'], diagramsBlock: '- "Making tea" (Flowchart, id d1, version 2)' })
    expect(on.stable).toContain('never say you cannot show or render one')
    expect(on.stable).toContain('red and green diff')
    expect(on.live).toContain('Diagrams in this chat\n- "Making tea" (Flowchart, id d1, version 2)')
    expect(on.stable).not.toContain('Making tea')
  })

  it('explains Linear only when its tools exist', () => {
    expect(composeSystemParts(style('short'), ctx).stable).not.toContain('linear_find_issues')
    const on = composeSystemParts(style('short'), { ...ctx, toolNames: ['linear_find_issues', 'linear_update_issue'] })
    expect(on.stable).toContain("Sam's tasks live in Linear")
    expect(on.stable).toContain('EVI twelve')
  })

  it('tells the voice model to act on every part of a message, and to keep tasks short when the app writes the brief', () => {
    const self = composeSystemParts(style('balanced'), { ...ctx, claudeBlock: '- vidgen [idle]' }).stable
    expect(self).toContain('Deal with every part in the same reply')
    expect(self).toContain('call both together and the second waits its turn')
    expect(self).toContain('complete, self-contained instruction')
    const handed = composeSystemParts(style('balanced'), { ...ctx, claudeBlock: '- vidgen [idle]', handoffOn: true }).stable
    expect(handed).toContain("puts Sam's own words under it")
    expect(handed).not.toContain('complete, self-contained instruction')
    expect(handed).not.toContain('{brief_rule}')
  })
})
