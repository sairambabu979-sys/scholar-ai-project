import { preload } from "react-dom";
import markedPages from "./pages-marked.webp";
import plainPages from "./pages-plain.webp";

/** The same floating pages twice, aligned pixel for pixel: plain, and highlighted with notes. */
export type Pages = { plain: ImageBitmap; marked: ImageBitmap };

const URLS = [plainPages.src, markedPages.src];

let loading: Promise<Pages> | null = null;
let ready = false;
let progress = 0;
const watchers = new Set<(progress: number) => void>();

/** Ask for the artwork early. The loader reads it with fetch(), so preload it the same way. */
export function preloadPages() {
  for (const url of URLS) preload(url, { as: "fetch", crossOrigin: "anonymous" });
}

/** True once this browser tab holds the artwork: from then on no page has to wait for it. */
export function pagesReady() {
  return ready;
}

/**
 * Download and decode the artwork once per tab, reporting real progress from 0 to 1. Progress counts
 * bytes when every file says how long it is, and finished files otherwise. It never goes backwards.
 */
export function loadPages(onProgress: (progress: number) => void): Promise<Pages> {
  watchers.add(onProgress);
  onProgress(progress);
  loading ??= download().catch((err: unknown) => {
    loading = null; // The next page tries again.
    throw err;
  });
  return loading.finally(() => watchers.delete(onProgress));
}

async function download(): Promise<Pages> {
  const files = URLS.map(() => ({ received: 0, total: 0, done: false }));

  function report() {
    const total = files.reduce((sum, f) => sum + f.total, 0);
    const now = files.every((f) => f.total > 0)
      ? files.reduce((sum, f) => sum + f.received, 0) / total
      : files.filter((f) => f.done).length / files.length;
    progress = Math.max(progress, Math.min(1, now));
    for (const watch of watchers) watch(progress);
  }

  const [plain, marked] = await Promise.all(
    URLS.map(async (url, i) => {
      const file = files[i]!;
      const res = await fetch(url);
      if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`);
      file.total = Number(res.headers.get("content-length")) || 0;

      const chunks: BlobPart[] = [];
      const reader = res.body.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        chunks.push(part.value);
        file.received += part.value.byteLength;
        report();
      }
      file.done = true;
      report();
      return createImageBitmap(
        new Blob(chunks, { type: res.headers.get("content-type") ?? "image/webp" }),
      );
    }),
  );
  ready = true;
  return { plain: plain!, marked: marked! };
}
