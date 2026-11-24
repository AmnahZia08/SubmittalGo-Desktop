const byteCache = new WeakMap<Blob, Promise<Uint8Array>>();

/**
 * Copy PDF bytes once per Blob. pdf.js may transfer (detach) any buffer it is
 * given — callers must `bytes.slice()` before passing data into the worker.
 */
export function getPdfBytes(file: Blob): Promise<Uint8Array> {
  let cached = byteCache.get(file);
  if (!cached) {
    cached = file
      .arrayBuffer()
      .then((buf) => new Uint8Array(buf.slice(0)))
      .catch((err) => {
        byteCache.delete(file);
        throw err;
      });
    byteCache.set(file, cached);
  }
  return cached;
}
