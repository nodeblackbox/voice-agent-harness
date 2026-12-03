import { describe, expect, it } from 'vitest'
import { shouldThink } from './thinking'

const auto = (t: string) => shouldThink(t, 'auto')

describe('shouldThink', () => {
  it('off and on are absolute', () => {
    expect(shouldThink('think it through please', 'off').think).toBe(false)
    expect(shouldThink('hi', 'on')).toEqual({ think: true, reason: 'always on' })
  })

  it('thinks when asked', () => {
    expect(auto('Can you think this through before you answer?')).toEqual({ think: true, reason: 'asked to think' })
    expect(auto('take your time with this one')).toMatchObject({ think: true })
    expect(auto('go step by step')).toMatchObject({ think: true })
  })

  it('thinks for planning, design, comparisons, working out, decisions and analysis', () => {
    expect(auto('Make a plan for the job scraper refactor')).toMatchObject({ think: true, reason: 'planning' })
    expect(auto('design a schema for the jobs table')).toMatchObject({ think: true, reason: 'design' })
    expect(auto('Groq or Haiku for the thinking model, pros and cons?')).toMatchObject({ think: true, reason: 'comparing options' })
    expect(auto("why does the preview show a blank page")).toMatchObject({ think: true, reason: 'working something out' })
    expect(auto('what is the best way to cache the input field')).toMatchObject({ think: true, reason: 'a decision' })
    expect(auto('research what thinking sounds other assistants use')).toMatchObject({ think: true, reason: 'analysis' })
  })

  it('stays quick for chat, plain requests and when asked for speed', () => {
    expect(auto('hello, hello, are you there?')).toMatchObject({ think: false })
    expect(auto("what's the time")).toMatchObject({ think: false })
    expect(auto('start a session called landing page')).toMatchObject({ think: false })
    expect(auto('quickly, which is better, tea or coffee?')).toEqual({ think: false, reason: 'asked for a quick answer' })
  })

  it('thinks on a long, detailed message', () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    expect(auto(long)).toEqual({ think: true, reason: 'long message' })
  })
})
