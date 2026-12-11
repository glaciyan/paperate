import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { buildDocText, toPageText, type DocText } from "./textmodel.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PDFDoc = pdfjs.PDFDocumentProxy;
export type PageViewport = pdfjs.PageViewport;

export interface LoadedPdf {
  name: string;
  doc: PDFDoc;
  /** Viewports at scale 1, one per page. */
  viewports: PageViewport[];
  text: DocText;
  /** pdf.js text content per page, kept for the selectable text layer. */
  contents: Awaited<ReturnType<pdfjs.PDFPageProxy["getTextContent"]>>[];
}

export async function loadPdf(name: string, bytes: Uint8Array): Promise<LoadedPdf> {
  // pdf.js takes ownership of the buffer it is given; keep the caller's copy intact.
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const viewports: PageViewport[] = [];
  const contents: LoadedPdf["contents"] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    viewports.push(page.getViewport({ scale: 1 }));
    contents.push(await page.getTextContent());
  }
  const text = buildDocText(contents.map(toPageText));
  return { name, doc, viewports, text, contents };
}

export { pdfjs };
