/* PDF import: loads pdf.js from a CDN when needed, then renders chosen pages as JPEG images. */

const PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let loading = null;

export function loadPdfJs() {
  if (typeof window !== 'undefined' && window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_URL;
      script.async = true;
      script.onload = () => {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_URL;
          resolve(window.pdfjsLib);
        } else {
          loading = null;
          reject(new Error('Could not start the PDF reader.'));
        }
      };
      script.onerror = () => {
        loading = null;
        reject(new Error('Could not load the PDF reader. Check your internet connection and try again.'));
      };
      document.head.appendChild(script);
    });
  }
  return loading;
}

export async function openPdfDocument(file) {
  if (!file) throw new Error('Choose a PDF file.');
  if (file.size > 80 * 1024 * 1024) throw new Error('This PDF is too large. Use a file under 80 MB.');
  const pdfjs = await loadPdfJs();
  let data;
  try {
    data = await file.arrayBuffer();
  } catch {
    throw new Error('Could not read this file.');
  }
  try {
    const doc = await pdfjs.getDocument({ data }).promise;
    if (!doc || !doc.numPages) throw new Error('empty');
    return doc;
  } catch (err) {
    if (err && (err.name === 'PasswordException' || /password/i.test(String(err.message || '')))) {
      throw new Error('This PDF is password protected. Remove the password and try again.');
    }
    throw new Error('Could not read this PDF file. It may be damaged.');
  }
}

/** Parse "1-3, 5, 8-" into a sorted list of page numbers (1-based). Empty text means all pages. */
export function parsePageRange(text, total) {
  const raw = String(text || '').trim();
  const max = Math.max(1, Number(total) || 1);
  if (!raw) return Array.from({ length: max }, (_, i) => i + 1);
  const picked = new Set();
  const parts = raw.split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Enter page numbers like 1-3, 5. Leave it empty for all pages.');
  for (const part of parts) {
    const m = /^(\d+)\s*(?:-\s*(\d+)?)?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a page number or range. Use numbers like 1-3, 5.`);
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : (m[2] === '' ? max : Number(m[2]));
    if (from < 1 || to < 1 || from > max || to > max) {
      throw new Error(`Pages must be between 1 and ${max}.`);
    }
    const a = Math.min(from, to);
    const b = Math.max(from, to);
    for (let p = a; p <= b; p += 1) picked.add(p);
  }
  if (!picked.size) throw new Error('Choose at least one page.');
  if (picked.size > 60) throw new Error('Choose 60 pages or fewer at a time.');
  return Array.from(picked).sort((a, b) => a - b);
}

/** Render one PDF page to a compressed JPEG data URL. */
export async function renderPdfPage(doc, pageNumber, maxWidth = 1400) {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2.4, maxWidth / Math.max(1, base.width));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  let quality = 0.82;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  // Keep single pages small so saving stays fast.
  while (dataUrl.length > 900000 && quality > 0.45) {
    quality -= 0.12;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  }
  return { dataUrl, pixelWidth: canvas.width, pixelHeight: canvas.height };
}
