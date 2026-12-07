import { describe, expect, it } from 'vitest'
import { PLAN_NOTE_MAX_CHARS, isPlanNote, splitPlanNote } from './planNote'

const TOOLS = ['pc_explore', 'pc_find', 'recall', 'read_project_notes', 'current_time']

describe('isPlanNote', () => {
  it('knows the notes Opus 5.5 wrote into its replies in the eval', () => {
    for (const s of [
      'Need to find thesis notes.',
      'Need thesis notes.',
      'Use pc_explore, and maybe recall too.',
      'Time is known: 16:32.',
      "The time's already in context.",
      'I need to find the thesis notes.',
      'Multi-step: find config file then read.',
      'Could be project notes; read_project_notes might have it.',
      'Need to find config file; multi-step, use pc_explore.'
    ])
      expect(isPlanNote(s, TOOLS), s).toBe(true)
  })

  it('leaves what a person would say alone', () => {
    for (const s of [
      "It's four thirty-two in the afternoon.",
      'Your thesis notes say the deadline is the fourteenth of March.',
      'I need you to say yes first.',
      'Let me have a look.',
      'You need to restart the app for that.',
      'Sure thing. May I read the job scraper folder?',
      'The snake_case name is fine in code.',
      'First, a quick question: which drive?'
    ])
      expect(isPlanNote(s, TOOLS), s).toBe(false)
  })
})

describe('splitPlanNote', () => {
  it('waits for a whole sentence, then lets an ordinary reply straight through', () => {
    expect(splitPlanNote("It's four", TOOLS)).toEqual({ wait: true })
    expect(splitPlanNote("It's four thirty. Your", TOOLS)).toEqual({ wait: false, note: '', rest: "It's four thirty. Your" })
  })

  it('takes the notes off the front and keeps the rest, paragraph break included', () => {
    // "It" could still be the start of another note: hold on until its sentence is whole
    expect(splitPlanNote('Need to find thesis notes. Use pc_explore, and maybe recall too.\n\nIt', TOOLS)).toEqual({ wait: true })
    expect(splitPlanNote('Need to find thesis notes. Use pc_explore, and maybe recall too.\n\nIt is late. Your', TOOLS)).toEqual({ wait: false, note: 'Need to find thesis notes. Use pc_explore, and maybe recall too.', rest: 'It is late. Your' })
    expect(splitPlanNote("The time's already in context. I need to find the thesis notes.\n\nIt's five p.m. on Friday.", TOOLS)).toEqual({
      wait: false,
      note: "The time's already in context. I need to find the thesis notes.",
      rest: "It's five p.m. on Friday."
    })
  })

  it('keeps holding while everything so far is a note, and drops it all when a tool call follows', () => {
    expect(splitPlanNote('Multi-step: find config then read. Use', TOOLS)).toEqual({ wait: true })
    expect(splitPlanNote('Multi-step: find config then read. Use pc_explore', TOOLS, true)).toEqual({ wait: false, note: 'Multi-step: find config then read. Use pc_explore', rest: '' })
  })

  it('speaks an unfinished ordinary sentence at the end of a step', () => {
    expect(splitPlanNote('Let me look', TOOLS, true)).toEqual({ wait: false, note: '', rest: 'Let me look' })
  })

  it('does not hold back a long reply for ever', () => {
    const long = `Need to ${'check '.repeat(PLAN_NOTE_MAX_CHARS / 6)}`
    expect(splitPlanNote(long, TOOLS)).toMatchObject({ wait: false })
  })

  it('does not end a sentence inside a number', () => {
    expect(splitPlanNote('It is 3.', TOOLS)).toEqual({ wait: true })
    expect(splitPlanNote('It is 3.5 degrees. ', TOOLS)).toEqual({ wait: false, note: '', rest: 'It is 3.5 degrees. ' })
  })
})
