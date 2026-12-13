import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type LoadedPdfDocument = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;

export interface PdfSession {
  doc: LoadedPdfDocument;
  fileName: string;
  numPages: number;
  close: () => Promise<void>;
}

const MAX_PDF_BYTES = 60 * 1024 * 1024; // 60 MB local read limit
const MAX_UPLOAD_BASE64_CHARS = 8_800_000; // safely below Express 10MB image limit

export async function openPdfFile(file: File): Promise<PdfSession> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    throw new Error('Please choose a valid .pdf file.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('PDF file is larger than 60 MB. Please choose a smaller PDF.');
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
    const doc = await loadingTask.promise;
    return {
      doc,
      fileName: file.name,
      numPages: doc.numPages,
      close: async () => {
        await doc.cleanup().catch(() => {});
        await loadingTask.destroy().catch(() => {});
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('password')) {
      throw new Error('This PDF is password-protected. Please unlock it before uploading.');
    }
    throw new Error('Could not read this PDF file. Please verify it is not corrupted.');
  }
}

export async function renderPdfPageToDataUrl(
  doc: LoadedPdfDocument,
  pageNumber: number,
  targetMaxDim = 2000
): Promise<string> {
  const page = await doc.getPage(pageNumber);
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);

    const renderAtMaxDim = async (maxDim: number, mime: 'image/png' | 'image/jpeg', quality?: number): Promise<string> => {
      const scale = Math.min(3.5, Math.max(0.35, maxDim / longestSide));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('Browser canvas is unavailable to render PDF pages.');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
        canvas,
      }).promise;

      const dataUrl = mime === 'image/jpeg' ? canvas.toDataURL('image/jpeg', quality ?? 0.94) : canvas.toDataURL('image/png');
      canvas.width = 0;
      canvas.height = 0;
      return dataUrl;
    };

    let dataUrl = await renderAtMaxDim(targetMaxDim, 'image/png');
    if (dataUrl.length > MAX_UPLOAD_BASE64_CHARS && targetMaxDim > 1400) {
      dataUrl = await renderAtMaxDim(1500, 'image/png');
    }
    if (dataUrl.length > MAX_UPLOAD_BASE64_CHARS) {
      dataUrl = await renderAtMaxDim(Math.min(targetMaxDim, 1800), 'image/jpeg', 0.93);
    }
    return dataUrl;
  } finally {
    page.cleanup();
  }
}
