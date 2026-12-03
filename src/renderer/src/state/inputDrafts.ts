/**
 * Unsent text in an input box, kept per box (the chat, each Claude session) across view switches and restarts.
 * The last text that was sent, or left behind when switching away, can be brought back with Ctrl+Z in an empty
 * box: that is how a half-written message follows you into a new chat.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

const PREFIX = 'va.draft.'
const LAST = `${PREFIX}__last`
/** Drafts longer than this are cut when saved (a pasted log should not fill storage). */
const MAX = 20_000

function read(k: string): string {
  try { return localStorage.getItem(k) ?? '' } catch { return '' }
}
function write(k: string, v: string): void {
  try {
    if (v) localStorage.setItem(k, v.slice(0, MAX))
    else localStorage.removeItem(k)
  } catch { /* storage full or unavailable: the draft just isn't kept */ }
}

export const readDraft = (key: string): string => read(PREFIX + key)
export const lastDraft = (): string => read(LAST)
function remember(text: string): void { if (text.trim()) write(LAST, text) }

export interface InputDraft {
  text: string
  setText: (v: string | ((prev: string) => string)) => void
  /** Call after sending: clears the box and keeps the text for Ctrl+Z. */
  sent: (text: string) => void
  /** Put on the textarea: Ctrl+Z in an empty box restores the last sent or left-behind text. */
  onUndoKey: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean
}

export function useDraft(key: string): InputDraft {
  const [state, setState] = useState(() => ({ key, text: readDraft(key) }))
  const current = useRef(state)
  current.current = state
  // switched to another chat/session: keep what was left behind for Ctrl+Z, load this one's draft
  if (state.key !== key) {
    const next = { key, text: readDraft(key) }
    current.current = next
    setState(next)
  }
  const prevKey = useRef(key)
  const prevText = useRef(state.text)
  useEffect(() => {
    if (prevKey.current !== key) remember(prevText.current)
    prevKey.current = key
  }, [key])
  useEffect(() => { prevText.current = state.text }, [state.text])

  const setText = useCallback((v: string | ((prev: string) => string)) => {
    const { key: k, text } = current.current
    const next = typeof v === 'function' ? v(text) : v
    current.current = { key: k, text: next }
    write(PREFIX + k, next)
    setState({ key: k, text: next })
  }, [])
  const sent = useCallback((text: string) => {
    remember(text)
    setText('')
  }, [setText])
  const onUndoKey = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return false
    if (current.current.text) return false // normal undo inside the text
    const last = lastDraft()
    if (!last) return false
    e.preventDefault()
    setText(last)
    return true
  }, [setText])
  return { text: state.text, setText, sent, onUndoKey }
}
