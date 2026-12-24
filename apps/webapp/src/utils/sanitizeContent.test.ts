import { sanitizeChunk, sanitizeMessageContent } from './sanitizeContent'

// A message keeps its numbering, or a list from 5 reads as a list from 1 (F-13).
const LIST = '<ol start="5" type="a"><li><p>five</p></li></ol>'

test('a message and a message chunk keep the start and type of a numbered list', () => {
  expect(sanitizeMessageContent(LIST, 'five').sanitizedHtml).toBe(LIST)
  expect(sanitizeChunk(LIST, 'five').sanitizedHtmlChunk).toBe(LIST)
})
