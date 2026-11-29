/**
 * Chromium's accessibility support is off unless VA_ACCESSIBILITY=1.
 *
 * Found 2026-11-29 with native stacks of the frozen main thread (scripts/freezelog, stacks.py): once any
 * program on the PC listens through UI Automation (automation tools, the touch keyboard host, dictation
 * helpers), Chromium sends a Windows-wide NotifyWinEvent for every element that moves. Windows delivers each
 * one to every listener and waits, so a long chat page that keeps changing pinned the app's main thread
 * (BrowserAccessibilityManagerWin::FireWinAccessibilityEvent <- SendLocationChangeEvents) and the whole
 * desktop stuttered. The cost: screen readers and UI Automation tools cannot read inside the app window.
 */
export const ACCESSIBILITY_ENV = 'VA_ACCESSIBILITY'

export function accessibilitySwitches(env: Record<string, string | undefined>): string[] {
  return env[ACCESSIBILITY_ENV] === '1' ? [] : ['disable-renderer-accessibility']
}
