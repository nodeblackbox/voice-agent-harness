/** The syntax colours, shared by the code editor and the static code blocks in rendered Markdown, so code looks the same everywhere. */
import { tags as t, type Tag } from '@lezer/highlight'

export const C = {
  keyword: '#C4A1FF',
  string: '#9ED99A',
  number: '#F2B36B',
  comment: '#6B7480',
  fn: '#7CC4FF',
  type: '#5FD6E8',
  tag: '#FF9580',
  attr: '#F2B36B',
  prop: '#D6DEE8',
  punct: '#8B96A3'
}

export interface SyntaxGroup {
  tags: Tag[]
  color: string
  italic?: boolean
}

/** Which colour each kind of token gets. Later groups win over earlier ones only through more specific tags. */
export const SYNTAX_GROUPS: SyntaxGroup[] = [
  { tags: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: C.keyword },
  { tags: [t.string, t.special(t.string), t.regexp, t.character], color: C.string },
  { tags: [t.number, t.bool, t.null, t.atom], color: C.number },
  { tags: [t.lineComment, t.blockComment, t.docComment, t.comment], color: C.comment, italic: true },
  { tags: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: C.fn },
  { tags: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: C.type },
  { tags: [t.tagName, t.angleBracket], color: C.tag },
  { tags: [t.attributeName], color: C.attr },
  { tags: [t.propertyName, t.definition(t.propertyName)], color: C.prop },
  { tags: [t.operator, t.punctuation, t.separator, t.bracket, t.derefOperator], color: C.punct },
  { tags: [t.meta, t.processingInstruction, t.annotation], color: C.comment },
  { tags: [t.self, t.special(t.variableName)], color: C.tag }
]
