/**
 * Download and decode images, reporting real progress from 0 to 1. Progress counts bytes when every
 * file says how long it is, and finished files otherwise. It never goes backwards.
 */
export async function loadImages(
  urls: string[],
  onProgress: (progress: number) => void,
  signal: AbortSignal,
): Promise<ImageBitmap[]> {
  const files = urls.map(() => ({ received: 0, total: 0, done: false }));
  let best = 0;

  function report() {
    const total = files.reduce((sum, f) => sum + f.total, 0);
    const progress = files.every((f) => f.total > 0)
      ? files.reduce((sum, f) => sum + f.received, 0) / total
      : files.filter((f) => f.done).length / files.length;
    best = Math.max(best, Math.min(1, progress));
    onProgress(best);
  }

  return Promise.all(
    urls.map(async (url, i) => {
      const file = files[i]!;
      const res = await fetch(url, { signal });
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
}
