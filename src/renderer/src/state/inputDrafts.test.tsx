// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lastDraft, readDraft, useDraft, type InputDraft } from './inputDrafts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let d: InputDraft

function Box({ k }: { k: string }) {
  d = useDraft(k)
  return <textarea value={d.text} onChange={(e) => d.setText(e.target.value)} onKeyDown={(e) => { d.onUndoKey(e) }} />
}
const show = async (k: string) => { await act(async () => root.render(<Box k={k} />)) }
const type = async (text: string) => { await act(async () => d.setText(text)) }
const ctrlZ = async () => {
  const box = host.querySelector('textarea')!
  await act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })) })
}

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('input drafts', () => {
  it('keeps unsent text per box, across unmounting (view switches) and reloads', async () => {
    await show('chat:a')
    await type('half a thought')
    await act(async () => root.unmount())
    root = createRoot(host)
    await show('chat:a')
    expect(d.text).toBe('half a thought')
    expect(readDraft('chat:a')).toBe('half a thought')
  })

  it('each chat has its own draft; the one left behind can be brought into another with Ctrl+Z', async () => {
    await show('chat:a')
    await type('carry me over')
    await show('chat:b')
    expect(d.text).toBe('')
    expect(lastDraft()).toBe('carry me over')
    await ctrlZ()
    expect(d.text).toBe('carry me over')
    await show('chat:a')
    expect(d.text).toBe('carry me over') // still in the first chat too
  })

  it('sending clears the box and Ctrl+Z on the empty box brings the text back', async () => {
    await show('claude:s1')
    await type('build the parser')
    await act(async () => d.sent('build the parser'))
    expect(d.text).toBe('')
    expect(readDraft('claude:s1')).toBe('')
    await ctrlZ()
    expect(d.text).toBe('build the parser')
  })

  it('Ctrl+Z with text in the box is left to the normal undo', async () => {
    await show('chat:c')
    await act(async () => d.sent('old'))
    await type('new words')
    await ctrlZ()
    expect(d.text).toBe('new words')
  })
})
