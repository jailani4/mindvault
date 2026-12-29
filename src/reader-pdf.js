// PDF text, loaded only when a PDF is added.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';

globalThis.pdfjsWorker = worker; // we are already inside a worker, so it runs right here
self.MVPdf = async (bytes) => {
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  let size = 0;
  for (let i = 1; i <= doc.numPages && size < 1200000; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    let text = ''; let y = null;
    items.forEach((it) => {
      const top = it.transform ? it.transform[5] : y;
      if (y !== null && Math.abs(top - y) > 3 && !text.endsWith('\n')) text += '\n';
      text += it.str + (it.hasEOL ? '\n' : ''); y = top;
    });
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    size += text.length;
    pages.push(text ? `[Page ${i}]\n${text}` : '');
    page.cleanup();
  }
  const letters = pages.reduce((n, p) => n + p.replace(/^\[Page \d+\]\n/, '').length, 0);
  const info = (await doc.getMetadata().catch(() => ({}))).info || {};
  const m = String(info.ModDate || info.CreationDate || '').match(/^D:(\d{4})(\d{2})(\d{2})/);
  const n = doc.numPages;
  await doc.destroy?.();
  const scanned = letters < n * 40;
  return { text: scanned ? '' : pages.filter(Boolean).join('\n\n'), scanned, pages: n, saved: m ? `${m[1]}-${m[2]}-${m[3]}` : null, author: info.Author || '' };
};
