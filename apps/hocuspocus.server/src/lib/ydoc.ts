import * as Y from 'yjs'

/** Zero-copy Uint8Array view over a Buffer or Uint8Array. */
export function toUint8ArrayView(bytes: Uint8Array | Buffer): Uint8Array {
  return bytes instanceof Buffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes
}

/** Zero-copy Buffer view over a Buffer or Uint8Array. */
export function toBufferView(bytes: Uint8Array | Buffer): Buffer<ArrayBuffer> {
  return (
    Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)
  ) as Buffer<ArrayBuffer>
}

/**
 * Decode `bytes` into a fresh `Y.Doc`, run `fn`, and always `destroy()` in `finally`.
 * Passing `null` or `undefined` runs `fn` against an empty `Y.Doc`.
 */
export function withYdoc<T>(
  bytes: Uint8Array | Buffer | null | undefined,
  fn: (ydoc: Y.Doc) => T
): T {
  const ydoc = new Y.Doc()
  try {
    if (bytes && bytes.byteLength > 0) {
      Y.applyUpdate(ydoc, toUint8ArrayView(bytes))
    }
    return fn(ydoc)
  } finally {
    ydoc.destroy()
  }
}
