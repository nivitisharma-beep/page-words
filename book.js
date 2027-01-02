// PDFs: opening, drawing pages, reading their text, and remembering where you were.

// Run a loader once and share the result; allow a retry if it fails.
const once = make => {
  let p = null;
  const get = () => p || (p = make().catch(e => { p = null; throw e; }));
  get.reset = () => { p = null; };
  return get;
};

const getPdf = once(async () => {
  const lib = await import('./vendor/pdf/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf/pdf.worker.min.mjs', location.href).href;
  return lib;
});

async function openPdf(blob) {
  const lib = await getPdf();
  return lib.getDocument({
    data: await blob.arrayBuffer(),
    standardFontDataUrl: new URL('vendor/pdf/fonts/', location.href).href,
    isEvalSupported: false
  }).promise;
}

async function drawPdfPage(pdfPage) {
  const base = pdfPage.getViewport({ scale: 1 });
  const viewport = pdfPage.getViewport({ scale: 2400 / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
  await pdfPage.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;
  return { canvas, viewport };
}

// The PDF's own text as lines of { text, bbox }, in the shape the photo reader gives.
async function pdfLines(pdfPage, viewport) {
  const { Util } = await getPdf();
  const { items, styles } = await pdfPage.getTextContent();
  const ctx = document.createElement('canvas').getContext('2d');
  const lines = [];
  let last = null, gap = true;
  for (const item of items) {
    if (!item.str) { if (item.hasEOL) gap = true; continue; }
    const m = Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(m[2], m[3]), left = m[4], base = m[5], width = item.width * viewport.scale;
    if (!size || Math.abs(Math.atan2(m[1], m[0])) > .1) continue; // sideways text
    // Place each word using the page's own font; what's left over is the space between words.
    const family = styles[item.fontName] && styles[item.fontName].fontFamily || 'serif';
    ctx.font = `${size}px "${item.fontName}", ${family}`;
    const parts = item.str.split(/(\s+)/).filter(Boolean);
    const widths = parts.map(p => /\S/.test(p) ? ctx.measureText(p).width : 0);
    const letters = widths.reduce((a, b) => a + b, 0), spaces = parts.filter(p => !/\S/.test(p)).join('').length;
    let space = spaces ? (width - letters) / spaces : 0, stretch = 1;
    if (!spaces || space < size * .1) { space = size * .25; stretch = width / (letters + spaces * space || 1); }
    let x = left;
    parts.forEach((text, i) => {
      const w = (/\S/.test(text) ? widths[i] : text.length * space) * stretch, x0 = x;
      x += w;
      if (!/\S/.test(text)) { gap = true; return; }
      const sameLine = last && Math.abs(base - last.base) < size * .4 && x0 > last.bbox.x1 - size * .5;
      if (sameLine && !gap && x0 - last.bbox.x1 < size * .15) { // one word stored in pieces
        last.text += text; last.bbox.x1 = x;
      } else {
        last = { text, base, bbox: { x0, x1: x, y0: base - size * .78, y1: base + size * .22 } };
        if (sameLine) lines[lines.length - 1].push(last); else lines.push([last]);
      }
      gap = false;
    });
    if (item.hasEOL) gap = true;
  }
  return lines;
}

// Does this PDF hold real text? Looks at a few pages from the middle, past covers and title pages.
async function hasRealText(doc) {
  for (const part of [.5, .3, .7]) {
    const page = await doc.getPage(Math.max(1, Math.ceil(doc.numPages * part)));
    const { items } = await page.getTextContent();
    if (items.map(i => i.str || '').join(' ').split(/\s+/).length > 40) return true;
  }
  return false;
}

// Is the PDF's own text worth using, or is this page really a picture of text?
async function isScan(pdfPage, items) {
  const words = items.filter(i => i.seen.length > 2);
  if (!words.length || words.filter(i => i.entry || i.freq).length < words.length / 2) return true;
  if (words.length >= 15) return false;
  const { OPS } = await getPdf(), { fnArray } = await pdfPage.getOperatorList();
  return fnArray.some(f => f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintImageMaskXObject);
}

// ---------- remembering the PDF ----------
function withStore(mode, use) {
  return new Promise((ok, no) => {
    const open = indexedDB.open('page-words', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('book');
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('book', mode), req = use(tx.objectStore('book'));
      tx.oncomplete = () => { db.close(); ok(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); no(tx.error); };
    };
  });
}
// Slots: 'current' is the last PDF opened, 'pinned' is the one behind the fixed button.
const loadBook = slot => withStore('readonly', s => s.get(slot));
const saveBook = (slot, name, blob) => withStore('readwrite', s => s.put({ name, blob }, slot));

const placeKey = (name, size) => 'page:' + size + ':' + name;
function getPlace(name, size) { try { return +localStorage.getItem(placeKey(name, size)) || 1; } catch { return 1; } }
function setPlace(name, size, n) { try { localStorage.setItem(placeKey(name, size), n); } catch {} }
