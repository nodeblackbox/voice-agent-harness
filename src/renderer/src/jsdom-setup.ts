// Test setup for the renderer (jsdom). jsdom has no layout, so text ranges lack the measuring methods the code
// editor (CodeMirror) calls to draw selections; give them empty measurements so its tests run without stack traces.
if (typeof Range !== 'undefined') {
  const empty = (): DOMRect => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) }) as DOMRect
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = empty
}
