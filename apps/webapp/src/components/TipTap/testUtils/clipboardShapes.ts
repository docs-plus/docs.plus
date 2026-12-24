// Jest and Cypress paste the same shapes, so this file imports nothing.

// Clipboard shapes of the named apps, as each one writes them.
const ghInput = (checked = false) =>
  `<input type="checkbox" id="" disabled="" class="task-list-item-checkbox" aria-label="${checked ? 'Completed' : 'Incomplete'} task"${checked ? ' checked=""' : ''}>`
const ghList = (items: string) => `<ul class="contains-task-list" dir="auto">${items}</ul>`
const ghItem = (body: string, checked = false) =>
  `<li class="task-list-item">${ghInput(checked)} ${body}</li>`

export const GITHUB = `<meta charset='utf-8'>${ghList(
  ghItem(`done\n${ghList(ghItem('child <strong>open</strong>'))}\n`, true) + ghItem('open')
)}`

export const GITHUB_LOOSE = `<meta charset='utf-8'>${ghList(
  `<li class="task-list-item">\n<p dir="auto">${ghInput(true)} done</p>\n</li>\n<li class="task-list-item">\n<p dir="auto">${ghInput()} open</p>\n</li>`
)}`

export const GITHUB_NUMBERED = `<meta charset='utf-8'><ol start="4" dir="auto">\n<li class="task-list-item">${ghInput(true)} four</li>\n<li class="task-list-item">${ghInput()} five</li>\n<li>six</li>\n</ol>`

export const NOTION = `<meta charset='utf-8'><!-- notionvc: 1f2e -->\n<ul>\n<li>one\n<ol>\n<li>two\n<ul>\n<li><input type="checkbox" checked disabled> three done</li>\n<li><input type="checkbox" disabled> three open</li>\n</ul>\n</li>\n</ol>\n</li>\n<li>four</li>\n</ul>`

export const NOTION_MARKERS = `<meta charset='utf-8'><!-- notionvc: 1f2e --><ul>\n<li>[ ] open</li>\n<li>[x] <em>done</em></li>\n</ul>`

const docs = (body: string) =>
  `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-7f">${body}</b><br class="Apple-interchange-newline">`
const docsText = (text: string, struck = false) =>
  `<p dir="ltr" role="presentation" style="line-height:1.38;margin-top:0pt;display:inline-block;"><span style="font-size:11pt;${struck ? 'text-decoration:line-through;' : ''}white-space:pre-wrap;">${text}</span></p>`
const docsBox = (checked: boolean) =>
  `<img src="data:image/png;base64,iVBORw0KGgo=" width="17" height="17" alt="${checked ? 'checked' : 'unchecked'}" aria-roledescription="checkbox" style="margin-right:5px;" />`
const docsTask = (level: number, text: string, checked = false) =>
  `<li dir="ltr" role="checkbox" aria-checked="${checked}" style="list-style-type:none;" aria-level="${level}">${docsBox(checked)}${docsText(text, checked)}</li>`
const docsItem = (level: number, text: string, style = 'disc') =>
  `<li dir="ltr" style="list-style-type:${style};" aria-level="${level}">${docsText(text)}</li>`
const docsUl = (body: string) => `<ul style="margin-top:0;padding-inline-start:28px;">${body}</ul>`

// Google Docs puts a sub-list beside its item, not inside it.
export const GDOCS = docs(
  docsUl(
    docsTask(1, 'done', true) +
      docsUl(docsTask(2, 'child') + docsUl(docsItem(3, 'bullet', 'square'))) +
      docsTask(1, 'open')
  )
)

export const GDOCS_PLAIN = docs(
  docsUl(docsItem(1, 'x') + docsUl(docsItem(2, 'y', 'circle')) + docsItem(1, 'z'))
)

export const word = (body: string) =>
  `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns="http://www.w3.org/TR/REC-html40">\r\n<head>\r\n<meta name=Generator content="Microsoft Word 15">\r\n<style>\r\n<!--\r\np.MsoNormal {margin:0cm; font-size:12.0pt;}\r\n@list l0:level1 {mso-level-number-format:bullet;}\r\n-->\r\n</style>\r\n</head>\r\n<body>\r\n<!--StartFragment-->\r\n${body}\r\n<!--EndFragment-->\r\n</body>\r\n</html>`
export const wordItem = (list: string, level: number, marker: string, text: string) =>
  `<p class=MsoListParagraphCxSpMiddle style='text-indent:-18.0pt;mso-list:${list} level${level} lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;\r\n</span></span></span><![endif]>${text}<o:p></o:p></p>\r\n`

export const WORD = word(
  wordItem('l0', 1, '·', 'one') +
    wordItem('l0', 2, 'o', 'two <b>bold</b>') +
    wordItem('l0', 3, '§', 'three') +
    wordItem('l0', 1, '·', 'four') +
    wordItem('l1', 1, '3.', 'num three') +
    wordItem('l1', 2, 'a.', 'sub a') +
    wordItem('l1', 2, 'b.', 'sub b') +
    wordItem('l1', 1, '4.', 'num four')
)

export const WORD_LETTERS = word(
  `<p class=MsoNormal>intro<o:p></o:p></p>\r\n` +
    wordItem('l2', 1, 'c)', 'see') +
    wordItem('l2', 2, 'i.', 'roman') +
    wordItem('l2', 2, 'ii.', 'roman two') +
    `<p class=MsoNormal>outro<o:p></o:p></p>`
)

const wordOnline = (tag: string, level: number, text: string, extra = '') =>
  `<div class="ListContainerWrapper SCXW1 BCX8"><${tag} class="ListStyle SCXW1" role="list"${extra}><li data-leveltext="" data-listid="1" data-aria-posinset="1" data-aria-level="${level}" class="OutlineElement Ltr SCXW1"><p class="Paragraph SCXW1"><span data-contrast="auto" class="TextRun SCXW1"><span class="NormalTextRun SCXW1">${text}</span></span><span class="EOP SCXW1" data-ccp-props="{}">&nbsp;</span></p></li></${tag}></div>`

export const WORD_ONLINE =
  `<meta charset='utf-8'>` +
  wordOnline('ol', 1, 'one', ' start="1"') +
  wordOnline('ul', 2, 'sub bullet') +
  wordOnline('ol', 3, 'deep', ' start="1"') +
  wordOnline('ol', 1, 'two', ' start="2"')

// A checked task with a child, so a lost box or a lost level shows.
export const MIXED = `<meta charset='utf-8'>${ghList(
  ghItem(`x\n${ghList(ghItem('y'))}`, true) + ghItem('z')
)}`
