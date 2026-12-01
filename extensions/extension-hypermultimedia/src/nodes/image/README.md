# Image

Block or inline image node with hover resize grippers, the shared media toolbar, captions, and clipboard paste handling.

> **Restrictions:** renders images only — uploading files to your server is the host's job; see [Paste behavior](#paste-behavior) for the upload hook.

## Install

```sh
npm install @docs.plus/extension-hypermultimedia
```

Or use `pnpm add @docs.plus/extension-hypermultimedia`, `yarn add @docs.plus/extension-hypermultimedia`, or `bun add @docs.plus/extension-hypermultimedia`.

```js
import { HyperMultimediaKit } from '@docs.plus/extension-hypermultimedia'

HyperMultimediaKit.configure({
  Image: { inline: false }
})
```

## Settings

### inline

Renders the node inline instead of as a block.

- Target: `Node`
- Default: `false`

```js
HyperMultimediaKit.configure({
  Image: {
    inline: true
  }
})
```

### allowBase64

Allows base64 images (`<img src="data:image/jpg;base64...">`). When `false` (the default), `data:` URLs are rejected on parse **and** on plain-text paste.

- Target: `Node`
- Default: `false`

```js
HyperMultimediaKit.configure({
  Image: {
    allowBase64: true
  }
})
```

### resizeGripper

Opt the node out of the hover resize grippers (eight drag handles around the image).

- Target: `Kit`
- Default: `true`

```js
HyperMultimediaKit.configure({
  Image: {
    resizeGripper: false
  }
})
```

### HTMLAttributes

Custom HTML attributes added to the rendered `<img>` tag.

- Target: `Node`
- Default: `{}`

```js
HyperMultimediaKit.configure({
  Image: {
    HTMLAttributes: {
      class: 'my-custom-class',
      'data-custom': 'value'
    }
  }
})
```

## Resize

Hover the image (desktop) or tap it (touch) to activate the gripper. Four side handles resize one axis. Four corner handles resize both axes and always keep the aspect ratio. Sizes clamp to a minimum of 160×80 and to the editor content column. A corner drag keeps the ratio at those limits too. Committed `width` / `height` live on the node attributes, so resizes persist and sync through collaboration. Press Escape during a drag to cancel without committing.

## Toolbar

The shared media toolbar mounts in the image's top-right corner — inline: alignment, wrap margin, caption, view original, download; overflow `…`: Replace URL, Alt text, copy, delete. Save on Alt text updates the `alt` attribute and live `<img>` in one undoable transaction, and Markdown export writes `![alt](src)`. Customize it with the kit-level `mediaActions` / `mediaToolbar` hooks — see the [media toolbar guide](https://github.com/docs-plus/docs.plus/blob/main/extensions/extension-hypermultimedia/docs/media-toolbar.md).

## Caption

Add a caption from the toolbar; the text is stored in the node `caption` attribute
and persists via collaboration and JSON. HTML carries the caption as
`<figure>/<figcaption>` on every media node, so copy and paste keep it. Image, video,
and audio also expose a Download action.

## Paste behavior

Two clipboard paths, both handled by `HyperImagePastePlugin` (wired automatically):

- **Image URL as plain text** → inserts an `image` node directly, when the URL ends in an image file extension. A URL with no extension stays text. `data:` URLs follow `allowBase64`.
- **HTML with an `<img>`** → keeps any absolute `http(s)` or `//` `src`, with or without a file extension, because the tag already says it is an image. Relative and unsafe `src` values are dropped.
- **Image file** (screenshot, copied image) → the plugin calls `preventDefault()` and dispatches one `CustomEvent('editorFileUpload')` on `document` with `{ files, editor }` in `detail`, carrying every image on the clipboard. The host uploads (or creates a blob URL) and inserts the nodes itself:

```js
document.addEventListener('editorFileUpload', (event) => {
  const { files, editor } = event.detail
  for (const file of files) {
    const objectUrl = URL.createObjectURL(file)
    editor.commands.setImage({ src: objectUrl, alt: file.name })
    // setImage leaves a NodeSelection on the new node; collapse past it or the
    // next insert replaces it.
    editor.commands.setTextSelection(editor.state.doc.content.size)
  }
})
```

Without a listener, pasted image files are dropped silently — no base64 ever lands in the document.

## Commands

### setImage(options)

Inserts an image node; each insert mints a unique `keyId`.

```js
// Basic usage
editor.commands.setImage({
  src: 'https://example.com/image.png'
})

// With metadata
editor.commands.setImage({
  src: 'https://example.com/image.png',
  alt: 'Professional image'
})

// With layout control
editor.commands.setImage({
  src: 'https://example.com/image.png',
  width: 400,
  height: 300,
  float: 'left',
  clear: 'none',
  display: 'block',
  margin: '0.5in'
})
```

### updateImageDimensions(options)

Sets the `width` / `height` attributes of the image with the given `keyId`.

```js
editor.commands.updateImageDimensions({
  keyId: 'img-abc123',
  width: 500,
  height: 350
})
```

### Options

| Option  | Description                                    | Default | Optional |
| ------- | ---------------------------------------------- | ------- | -------- |
| src     | The URL of the image                           | `null`  |          |
| width   | Image width in pixels                          | `null`  | ✅       |
| height  | Image height in pixels                         | `null`  | ✅       |
| float   | CSS `float` property (`left`, `right`, `none`) | `null`  | ✅       |
| clear   | CSS `clear` property                           | `none`  | ✅       |
| display | CSS `display` property                         | `block` | ✅       |
| margin  | CSS `margin` property (supports inch units)    | `auto`  | ✅       |
| alt     | Alternative text for accessibility             | `null`  | ✅       |
| title   | Image title attribute                          | `null`  | ✅       |

## Markdown syntax

With `@tiptap/markdown` loaded:

```text
![alt text](https://example.com/foobar.png)
![alt text](https://example.com/foobar.png "Figure 1"){width=300 float=left margin=0.5in}
```

The title slot holds the caption, not the `title` attribute, which Markdown drops. Keys, values and defaults: [Caption and options](../../../docs/paste-and-import.md#caption-and-options).

## Source code

- [Main Implementation](./image.ts) — core image node, attributes, and commands
- [Helper Functions](./helper.ts) — URL detection and input rules
- [Plugin System](./plugin.ts) — clipboard paste detection
- [Resize System](../../extensions/decoration/) — resize grippers and drag handling
- [Toolbar System](../../toolbar/) — declarative action registry and renderer
