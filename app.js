const $ = id => document.getElementById(id);
const POS = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb', p: 'preposition', c: 'joining word', o: 'pronoun', d: 'determiner', i: 'exclamation', t: 'short form' };
const LEGACY_ENGINE = 0; // Tesseract's classic pattern matcher, not its neural network
let page = null;   // the page on screen: { items, listed }
let pinned = null; // the PDF behind the fixed button: { name, blob }
let book = null;   // the open PDF: { doc, name, size, pages, n }
let current = null, dictionary = null, previewUrl = null, onProgress = () => {};

// ---------- loading ----------
const getDictionary = once(async () => {
  const r = await fetch('data/words-2.json');
  if (!r.ok) throw new Error('dictionary ' + r.status);
  return r.json();
});

const getReader = once(() => {
  const at = p => new URL(p, location.href).href;
  return Tesseract.createWorker('eng', LEGACY_ENGINE, {
    workerPath: at('vendor/worker.min.js'),
    workerBlobURL: false,
    corePath: at('vendor/core'),
    langPath: at('data'),
    cacheMethod: 'none', // the service worker already stores it
    legacyCore: true,
    legacyLang: true,
    logger: m => onProgress(m),
    errorHandler: () => {}
  });
});

// ---------- image ----------
async function prepare(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const long = Math.max(img.naturalWidth, img.naturalHeight);
    const scale = Math.min(2, 2600 / long);
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    evenLight(data.data, w, h);
    ctx.putImageData(data, 0, 0);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

// Greyscale, then divide by the local average so shadows on the page disappear.
function evenLight(px, w, h) {
  const grey = new Uint8Array(w * h);
  let total = 0;
  for (let i = 0, j = 0; j < grey.length; i += 4, j++) total += grey[j] = px[i] * .3 + px[i + 1] * .59 + px[i + 2] * .11;
  if (total / grey.length < 100) for (let j = 0; j < grey.length; j++) grey[j] = 255 - grey[j]; // light text on dark
  const W = w + 1, sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) {
    row += grey[y * w + x];
    sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
  }
  const r = Math.max(20, Math.round(w / 30));
  for (let y = 0; y < h; y++) {
    const t = Math.max(0, y - r), b = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - r), e = Math.min(w, x + r + 1);
      const mean = (sum[b * W + e] - sum[t * W + e] - sum[b * W + l] + sum[t * W + l]) / ((b - t) * (e - l));
      const v = Math.min(255, grey[y * w + x] / (mean || 1) * 225), i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
    }
  }
}

// ---------- screen ----------
function show(id, on) { $(id).hidden = !on; }
function stage(text, value) {
  $('stage').textContent = text;
  if (value == null) $('amount').removeAttribute('value'); else $('amount').value = value;
}
function el(tag, text, parent, className) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (className) n.className = className;
  if (parent) parent.append(n);
  return n;
}

// Zoom the photo to its text. The reader straightens tilted pages first, so turn positions back.
function cropToText(items, { width, height }, tilt) {
  const xs = [], ys = [];
  for (const { boxes } of items.filter(i => i.freq || i.entry)) for (const b of boxes)
    for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]]) {
      const dx = x - width / 2, dy = y - height / 2;
      xs.push(width / 2 + dx * Math.cos(tilt) - dy * Math.sin(tilt));
      ys.push(height / 2 + dx * Math.sin(tilt) + dy * Math.cos(tilt));
    }
  const pad = width * .025, low = a => a.reduce((m, v) => Math.min(m, v)), high = a => a.reduce((m, v) => Math.max(m, v));
  let x0 = Math.max(0, low(xs) - pad), x1 = Math.min(width, high(xs) + pad);
  const least = width * .6; // don't blow up a page with only a few words
  if (x1 - x0 < least) { x0 = Math.min(width - least, Math.max(0, (x0 + x1 - least) / 2)); x1 = x0 + least; }
  const y0 = Math.max(0, low(ys) - pad), y1 = Math.min(height, high(ys) + pad);
  $('page').style.aspectRatio = (x1 - x0) + ' / ' + (y1 - y0);
  Object.assign($('sheetOfPaper').style, {
    width: width / (x1 - x0) * 100 + '%',
    transform: 'translate(' + -x0 / width * 100 + '%,' + -y0 / height * 100 + '%)'
  });
}

function resetPhoto() {
  page = null;
  select(null);
  $('marks').textContent = '';
  $('page').style.aspectRatio = '';
  $('sheetOfPaper').removeAttribute('style');
  $('page').classList.add('waiting');
}

function render(items, size, tilt) {
  const seen = new Set();
  const listed = items.filter(i => i.listed && !seen.has(i.entry) && seen.add(i.entry));
  page = { items, listed };
  $('marks').style.transform = 'rotate(' + tilt + 'rad)';
  for (const item of items) item.marks = item.boxes.map(b => {
    const pad = (b.y1 - b.y0) * .12;
    const m = el('button', '', $('marks'), 'mark' + (item.listed ? ' listed' : '') + (item.listed && item.rare ? ' rare' : ''));
    m.type = 'button'; m.item = item; m.setAttribute('aria-label', item.seen);
    if (!item.listed) m.tabIndex = -1;
    m.style.left = (b.x0 - pad) / size.width * 100 + '%';
    m.style.top = (b.y0 - pad) / size.height * 100 + '%';
    m.style.width = (b.x1 - b.x0 + 2 * pad) / size.width * 100 + '%';
    m.style.height = (b.y1 - b.y0 + 2 * pad) / size.height * 100 + '%';
    return m;
  });
  cropToText(items, size, tilt);
  $('page').classList.remove('waiting');
  $('count').textContent = listed.length === 1 ? '1 word on this page' : listed.length + ' words on this page';
  $('list').textContent = '';
  for (const item of listed) {
    const b = el('button', '', el('li', '', $('list')));
    b.type = 'button';
    el('b', item.entry, b);
    el('span', PageWords.meanings(item, dictionary)[0].senses[0][1], b);
    b.addEventListener('click', () => select(item));
  }
  show('results', true);
}

// ---------- meaning card ----------
function select(item) {
  if (current) current.marks.forEach(m => m.classList.remove('on'));
  current = item;
  show('card', !!item); show('bar', !item);
  document.body.classList.toggle('reading', !!item);
  if (!item) return;
  item.marks.forEach(m => m.classList.add('on'));
  const box = $('meaning'); box.textContent = ''; box.scrollTop = 0;
  el('h3', item.entry || item.seen, box);
  if (item.entry && item.seen !== item.entry) el('div', 'on the page: ' + item.seen, box, 'seen');
  const groups = PageWords.meanings(item, dictionary);
  if (!groups.length) el('p', 'No meaning found. It may be a name, or the photo wasn’t clear here.', box);
  for (const { from, senses } of groups) {
    if (from) el('div', from + ':', box, 'seen');
    for (const [pos, meaning, example] of senses) {
      const p = el('p', '', box);
      el('i', POS[pos], p);
      p.append(' ' + meaning);
      if (example) el('q', example, p);
    }
  }
  // Keep the word itself in view above the card.
  const word = item.marks[0].getBoundingClientRect(), room = $('card').getBoundingClientRect().top;
  if (word.top < 60 || word.bottom > room - 24) scrollTo({ top: scrollY + word.top - room / 2 });
}

function step(by) {
  if (!page || !page.listed.length) return;
  const { items, listed } = page;
  let i = listed.findIndex(l => l.entry === current.entry);
  if (i < 0) { // tapped an everyday word: continue from its place on the page
    const at = items.indexOf(current);
    const after = listed.findIndex(l => items.indexOf(l) > at);
    i = by > 0 ? (after < 0 ? 0 : after) : (after < 0 ? listed.length : after) - 1;
  } else i += by;
  select(listed[(i + listed.length) % listed.length]);
}
$('next').addEventListener('click', () => step(1));
$('prev').addEventListener('click', () => step(-1));
$('close').addEventListener('click', () => select(null));

// Words are small on a phone, so a tap picks the nearest one within a finger's width.
$('page').addEventListener('click', e => {
  if (!page) return;
  let best = null, near = 22;
  for (const m of $('marks').children) {
    const r = m.getBoundingClientRect();
    const d = e.detail === 0 ? (m === e.target ? 0 : Infinity) // keyboard or VoiceOver
      : Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
    if (d < near) { near = d; best = m; }
  }
  select(best && best.item);
});

// ---------- reading pages ----------
// Errors carry the sentence to show the reader.
const problem = (text, cause) => Object.assign(new Error(text, { cause }), { shown: text });
const orSay = (promise, text) => promise.catch(e => { throw e.shown ? e : problem(text, e); });

async function work(job) {
  resetPhoto();
  for (const id of ['welcome', 'results', 'message', 'actions', 'pager', 'readPicture']) show(id, false);
  show('progress', true);
  stage('Opening…');
  scrollTo({ top: 0, behavior: 'instant' });
  try {
    await job();
  } catch (e) {
    console.warn(e, e.cause || '');
    page = null;
    $('message').textContent = e.shown || 'Something went wrong. Close the app, reopen it and try again.';
    show('message', true);
  } finally {
    onProgress = () => {};
    $('page').classList.remove('waiting');
    show('progress', false);
    show('pager', !!book); show('actions', !book); show('bookHead', !!book);
    $('scanText').textContent = 'Scan next page';
  }
}

function showPicture(blob) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  $('preview').src = previewUrl = URL.createObjectURL(blob);
  show('page', true);
}

async function loadDictionary() {
  dictionary = await orSay(getDictionary(), 'The dictionary couldn’t load. Check your connection and try again.');
}

// Read a picture of text.
async function recognise(canvas) {
  stage('Loading the reader…');
  const reader = await orSay(getReader(), 'The page reader couldn’t load. Check your connection and try again.');
  onProgress = m => { if (m.status === 'recognizing text') stage('Reading the page…', m.progress); };
  const stopped = new Promise((_, no) => {
    $('stop').onclick = () => { reader.terminate(); getReader.reset(); no(problem('Stopped reading this page.')); };
  });
  show('stop', true);
  const { data } = await orSay(Promise.race([reader.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true }), stopped]),
    'The page couldn’t be read. Close the app, reopen it and try again.').finally(() => show('stop', false));
  const lines = (data.blocks || []).flatMap(b => b.paragraphs).flatMap(p => p.lines).map(l => l.words);
  return { items: PageWords.read(lines, dictionary), tilt: -(data.rotateRadians || 0) };
}
const hasWords = items => items.some(i => i.entry && i.seen.length > 2);

const readPhoto = file => work(async () => {
  book = null; show('bookHead', false);
  showPicture(file);
  stage('Preparing the photo…');
  const canvas = await prepare(file).catch(e => {
    show('page', false);
    throw problem('That file couldn’t be opened. Choose a photo or a PDF.', e);
  });
  await loadDictionary();
  const { items, tilt } = await recognise(canvas);
  const size = { width: canvas.width, height: canvas.height };
  canvas.width = canvas.height = 0; // give the memory back to iOS
  if (!hasWords(items)) throw problem('No English words found. Try a sharper, closer photo with the page upright.');
  render(items, size, tilt);
});

// ---------- PDFs ----------
const openBook = (name, blob, slot) => // slot: where to keep a newly chosen PDF
   work(async () => {
  show('page', false); show('bookHead', false);
  if (book) { book.doc.destroy(); book = null; }
  stage('Opening the PDF…');
  const doc = await openPdf(blob).catch(e => {
    throw problem(e.name === 'PasswordException' ? 'This PDF is locked with a password, so it can’t be opened here.'
      : 'That PDF couldn’t be opened. It may be damaged or not fully downloaded.', e);
  });
  book = { doc, name, size: blob.size, pages: doc.numPages };
  $('bookName').textContent = name;
  $('pages').textContent = 'of ' + book.pages;
  $('pageNo').style.width = Math.max(3, String(book.pages).length) + 1.5 + 'ch';
  if (slot) {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    saveBook(slot, name, blob).then(offerBook, e => console.warn('PDF not saved for next time', e));
  }
  await readPdfPage(getPlace(name, blob.size));
});

async function readPdfPage(n, readPictures = false) {
  n = Math.min(book.pages, Math.max(1, n));
  book.n = n;
  $('pageNo').value = n;
  $('back').disabled = n === 1; $('forward').disabled = n === book.pages;
  setPlace(book.name, book.size, n);
  stage('Opening page ' + n + '…');
  const say = 'Page ' + n + ' couldn’t be opened. Try another page.';
  const pdfPage = await orSay(book.doc.getPage(n), say);
  const { canvas, viewport } = await orSay(drawPdfPage(pdfPage), say);
  const size = { width: canvas.width, height: canvas.height };
  showPicture(await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', .9)));
  await loadDictionary();
  let items = PageWords.read(await pdfLines(pdfPage, viewport), dictionary), tilt = 0;
  if (await isScan(pdfPage, items)) {
    // A picture in a book of real text is usually a cover or drawing: slow to read, so only on request.
    if (book.text === undefined) book.text = await hasRealText(book.doc);
    if (book.text && !readPictures) {
      canvas.width = canvas.height = 0;
      $('page').classList.remove('waiting');
      show('readPicture', true);
      if (hasWords(items)) render(items, size, 0);
      return;
    }
    const ctx = canvas.getContext('2d'), data = ctx.getImageData(0, 0, size.width, size.height);
    evenLight(data.data, size.width, size.height);
    ctx.putImageData(data, 0, 0);
    const scan = await recognise(canvas);
    if (!hasWords(items) || scan.items.length > items.length) ({ items, tilt } = scan);
  }
  canvas.width = canvas.height = 0;
  pdfPage.cleanup();
  if (!hasWords(items)) { $('page').classList.remove('waiting'); throw problem('No words found on page ' + n + '.'); }
  render(items, size, tilt);
}

function goTo(n) {
  if (!book || !$('progress').hidden) return;
  if (!Number.isFinite(n) || n === book.n) { $('pageNo').value = book.n; return; }
  work(() => readPdfPage(n));
}
$('readPicture').addEventListener('click', () => work(() => readPdfPage(book.n, true)));
$('back').addEventListener('click', () => goTo(book.n - 1));
$('forward').addEventListener('click', () => goTo(book.n + 1));
$('jump').addEventListener('submit', e => { e.preventDefault(); $('pageNo').blur(); goTo(parseInt($('pageNo').value, 10)); });
$('pageNo').addEventListener('change', () => goTo(parseInt($('pageNo').value, 10)));
$('pageNo').addEventListener('focus', () => $('pageNo').select());
$('closeBook').addEventListener('click', () => {
  if (!$('progress').hidden) return;
  book.doc.destroy(); book = null;
  resetPhoto();
  for (const id of ['page', 'results', 'message', 'pager', 'bookHead', 'readPicture']) show(id, false);
  show('welcome', true); show('actions', true);
  offerBook();
});

// "Continue" on the first screen
async function offerBook() {
  pinned = await loadBook('pinned').catch(() => null);
  if (pinned) $('pinnedNote').textContent = 'Page ' + getPlace(pinned.name, pinned.blob.size);
  const saved = await loadBook('current').catch(() => null);
  if (!saved || !saved.blob) return;
  $('resumeName').textContent = saved.name;
  $('resumePage').textContent = 'Continue from page ' + getPlace(saved.name, saved.blob.size);
  $('resume').onclick = () => openBook(saved.name, saved.blob);
  show('resume', true);
}
offerBook();

// The fixed button. This site is public, so the book itself is never part of it:
// the reader picks their own copy once and it stays on their phone.
const PINNED = 'No Exit';
$('pinned').addEventListener('click', () => pinned ? openBook(pinned.name, pinned.blob) : $('pinnedFile').click());
$('pinnedFile').addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) openBook(PINNED, file, 'pinned');
});

for (const id of ['camera', 'library']) $(id).addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const name = file.name.replace(/\.pdf$/i, '');
    if (/^no[ _-]*exit\b/i.test(name)) openBook(PINNED, file, 'pinned'); else openBook(name, file, 'current');
  }
  else readPhoto(file);
});

// ---------- offline ----------
(async () => {
  if (!('serviceWorker' in navigator)) return;
  try {
    $('offline').textContent = 'Saving for offline use (about 27 MB)…';
    await navigator.serviceWorker.register('sw.js');
    // A new version arrived: switch to it, unless a page is being read or shown.
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!page && !book && $('progress').hidden) location.reload();
    }, { once: true });
    else
      await new Promise(ok => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
    await Promise.all([getReader(), getDictionary(), getPdf()]); // loads through the service worker, which keeps a copy
    $('offline').textContent = 'Ready. Works offline.';
  } catch (e) {
    console.warn(e);
    $('offline').textContent = 'Needs a connection for now.';
  }
})();
