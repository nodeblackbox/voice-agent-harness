import { describe, expect, it } from 'vitest'
import { splitBySentences, splitInterrupted, plainInline, replyBlocks, segsIn, spanOffsets } from './spoken'

const text = 'The first sentence is short. The second one has eight words in it. A third that never started.'
const chunks = [
  { seq: 0, text: 'Let me check.', kind: 'filler' as const },
  { seq: 1, text: 'The first sentence is short.', kind: 'speech' as const },
  { seq: 2, text: 'The second one has eight words in it.', kind: 'speech' as const },
  { seq: 3, text: 'A third that never started.', kind: 'speech' as const }
]

describe('splitBySentences', () => {
  it('marks spoken, current and upcoming sentences, ignoring fillers', () => {
    const spans = splitBySentences(text, chunks, 2)
    expect(spans.map((s) => [s.state, s.text.trim()])).toEqual([
      ['spoken', 'The first sentence is short.'],
      ['current', 'The second one has eight words in it.'],
      ['upcoming', 'A third that never started.']
    ])
  })

  it('treats streamed text after the last chunk as upcoming', () => {
    const spans = splitBySentences(text, chunks.slice(0, 2), 1)
    expect(spans.at(-1)).toEqual({ text: ' The second one has eight words in it. A third that never started.', state: 'upcoming' })
  })

  it('falls back to plain when chunks cannot be located or nothing is playing', () => {
    expect(splitBySentences(text, [{ seq: 0, text: 'nope', kind: 'speech' }], 0)).toEqual([{ text, state: 'plain' }])
    expect(splitBySentences(text, chunks, null)).toEqual([{ text, state: 'plain' }])
  })

  it('locates chunks despite newlines in the transcript', () => {
    const md = 'First line.\n\nSecond line here.'
    const spans = splitBySentences(md, [{ seq: 0, text: 'First line.', kind: 'speech' }, { seq: 1, text: 'Second line here.', kind: 'speech' }], 1)
    expect(spans.map((s) => s.state)).toEqual(['spoken', 'current'])
  })
})

describe('splitInterrupted', () => {
  it('splits heard and unheard text', () => {
    expect(splitInterrupted('One. Two. Three.', 'One.', 'Two. Three.')).toEqual({ heard: 'One. ', rest: 'Two. Three.' })
    expect(splitInterrupted('One. Two.', '', undefined)).toEqual({ heard: '', rest: 'One. Two.' })
    expect(splitInterrupted('One. Two.', 'One. Two.', '')).toBeNull()
  })
})

describe('replyBlocks', () => {
  const kinds = (text: string, done = true) => replyBlocks(text, done).map((b) => [b.kind, text.slice(b.start, b.end)])

  it('splits a reply into paragraphs, list items and the closing question', () => {
    const text = 'Done. I queued the commit.\n\nHere is what I heard:\n- a separate thinking section\n- a clear hierarchy\n\nDo you want the fix in the UI?'
    expect(kinds(text)).toEqual([
      ['p', 'Done. I queued the commit.'],
      ['p', 'Here is what I heard:'],
      ['li', 'a separate thinking section'],
      ['li', 'a clear hierarchy'],
      ['ask', 'Do you want the fix in the UI?']
    ])
  })

  it('keeps a single-line break inside a paragraph, and trims the blocks', () => {
    const text = 'One line\nand the next.\n\n\n  Then another.  '
    expect(kinds(text)).toEqual([['p', 'One line\nand the next.'], ['p', 'Then another.']])
  })

  it('only sets a question apart when the reply is finished and has other parts', () => {
    expect(kinds('Which one?')).toEqual([['p', 'Which one?']])
    expect(kinds('Sent.\n\nWhich one?', false)).toEqual([['p', 'Sent.'], ['p', 'Which one?']])
    expect(kinds('Sent.\n\nWhich one?')).toEqual([['p', 'Sent.'], ['ask', 'Which one?']])
    expect(kinds('Sent.\n\n- one\n- two?')[2]).toEqual(['li', 'two?'])
  })

  it('does not take a dash in the middle of a sentence, or a bare dash, for a list', () => {
    expect(kinds('It is fine - really.\n-\n-not a list')).toEqual([['p', 'It is fine - really.\n-\n-not a list']])
    expect(replyBlocks('', true)).toEqual([])
  })
})

describe('laying the spoken highlight over blocks', () => {
  it('turns spans into offsets and clips them to a block', () => {
    const segs = spanOffsets([{ text: 'Said. ', state: 'spoken' }, { text: 'Saying now.\n\nNot yet.', state: 'current' }])
    expect(segs).toEqual([{ start: 0, end: 6, state: 'spoken' }, { start: 6, end: 27, state: 'current' }])
    expect(segsIn(segs, { start: 0, end: 17 })).toEqual([{ start: 0, end: 6, state: 'spoken' }, { start: 6, end: 17, state: 'current' }])
    expect(segsIn(segs, { start: 19, end: 27 })).toEqual([{ start: 19, end: 27, state: 'current' }])
  })

  it('drops bold stars', () => {
    expect(plainInline('a **bold** word')).toBe('a bold word')
  })
})
