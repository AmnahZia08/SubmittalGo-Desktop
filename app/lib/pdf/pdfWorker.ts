let workerReady = false;
let workerPromise: Promise<void> | null = null;

/** Configure the pdf.js worker once for previews, merges, and text extraction. */
export async function ensurePdfWorker() {
  if (workerReady || typeof window === "undefined") return;
  if (!workerPromise) {
    workerPromise = (async () => {
      const { pdfjs } = await import("react-pdf");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      workerReady = true;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  await workerPromise;
}

export const ensurePdfJsWorker = ensurePdfWorker;
