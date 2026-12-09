/**
 * Short blob: URLs for base64 images (stamps / signatures).
 *
 * Rendering `data:image/png;base64,<hundreds of KB>` as an <img src> rebuilds and
 * compares that huge string on every render — e.g. every pointer move while a
 * stamp is dragged. A blob URL is created once per image and is a short string.
 */
import { base64ToBytes } from "./desktop/bridge";

const MAX_URLS = 200;
/** mime → (base64 → url). Lookups reuse V8's cached string hash; no concatenation. */
const urls = new Map<string, Map<string, string>>();
let count = 0;

export function imageObjectUrl(base64: string, mime = "image/png"): string {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return `data:${mime};base64,${base64}`;
  }
  let byMime = urls.get(mime);
  if (!byMime) {
    byMime = new Map();
    urls.set(mime, byMime);
  }
  const hit = byMime.get(base64);
  if (hit) return hit;

  const bytes = base64ToBytes(base64);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  byMime.set(base64, url);
  count += 1;

  if (count > MAX_URLS) {
    // Drop the oldest entry of the largest bucket (rare: hundreds of distinct images).
    for (const bucket of urls.values()) {
      const oldest = bucket.keys().next();
      if (oldest.done) continue;
      const oldUrl = bucket.get(oldest.value);
      bucket.delete(oldest.value);
      count -= 1;
      if (oldUrl && oldUrl !== url) URL.revokeObjectURL(oldUrl);
      break;
    }
  }
  return url;
}
