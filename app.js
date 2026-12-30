const $ = id => document.getElementById(id);
const POS = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb', p: 'preposition', c: 'joining word', o: 'pronoun', d: 'determiner', i: 'exclamation', t: 'short form' };
const LEGACY_ENGINE = 0; // Tesseract's classic pattern matcher, not its neural network
let page = null;   // the page on screen: { items, listed }
let current = null, dictionary = null, previewUrl = null, onProgress = () => {};

// ---------- loading ----------
const once = make => { let p; return () => p || (p = make().catch(e => { p = null; throw e; })); };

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
  const x0 = Math.max(0, low(xs) - pad), x1 = Math.min(width, high(xs) + pad);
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

// ---------- scanning ----------
async function handle(file) {
  resetPhoto();
  show('welcome', false); show('results', false); show('message', false); show('actions', false); show('progress', true);
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  $('preview').src = previewUrl = URL.createObjectURL(file);
  show('page', true);
  scrollTo({ top: 0, behavior: 'instant' });
  let problem = 'That image couldn’t be opened. Try a JPEG or PNG photo.';
  try {
    stage('Preparing the photo…');
    const canvas = await prepare(file).catch(e => { show('page', false); throw e; });
    problem = 'The page reader couldn’t load. Check your connection and try again.';
    stage('Loading the dictionary…');
    const [reader, dict] = await Promise.all([getReader(), getDictionary()]);
    dictionary = dict;
    problem = 'The page couldn’t be read. Close the app, reopen it and try again.';
    onProgress = m => { if (m.status === 'recognizing text') stage('Reading the page…', m.progress); };
    const { data } = await reader.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true });
    const size = { width: canvas.width, height: canvas.height };
    canvas.width = canvas.height = 0; // give the memory back to iOS
    const lines = (data.blocks || []).flatMap(b => b.paragraphs).flatMap(p => p.lines).map(l => l.words);
    const items = PageWords.read(lines, dict);
    if (!items.some(i => i.entry && i.seen.length > 2)) {
      problem = 'No English words found. Try a sharper, closer photo with the page upright.';
      throw new Error('no text');
    }
    render(items, size, -(data.rotateRadians || 0));
  } catch (e) {
    console.warn(e);
    page = null;
    $('message').textContent = problem; show('message', true);
  } finally {
    onProgress = () => {};
    show('progress', false); show('actions', true);
    $('scanText').textContent = 'Scan next page';
  }
}
for (const id of ['camera', 'library']) $(id).addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) handle(file);
});

// ---------- offline ----------
(async () => {
  if (!('serviceWorker' in navigator)) return;
  try {
    $('offline').textContent = 'Saving for offline use (about 25 MB)…';
    await navigator.serviceWorker.register('sw.js');
    // A new version arrived: switch to it, unless a page is being read or shown.
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!page && $('progress').hidden) location.reload();
    }, { once: true });
    else
      await new Promise(ok => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
    await Promise.all([getReader(), getDictionary()]); // loads through the service worker, which keeps a copy
    $('offline').textContent = 'Ready. Works offline.';
  } catch (e) {
    console.warn(e);
    $('offline').textContent = 'Needs a connection for now.';
  }
})();
