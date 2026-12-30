const $ = id => document.getElementById(id);
const POS = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb' };
const LEGACY_ENGINE = 0; // Tesseract's classic pattern matcher, not its neural network
let result = null, previewUrl = null, onProgress = () => {};

// ---------- loading ----------
const once = make => { let p; return () => p || (p = make().catch(e => { p = null; throw e; })); };

const getDictionary = once(async () => {
  const r = await fetch('data/dictionary.json');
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
  if (value == null) $('bar').removeAttribute('value'); else $('bar').value = value;
}
function el(tag, text, parent) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (parent) parent.append(n);
  return n;
}

function addSenses(box, senses) {
  for (const [pos, meaning, example] of senses) {
    const dd = el('dd', '', box);
    el('i', POS[pos], dd);
    dd.append(' ' + meaning);
    if (example) el('q', example, dd);
  }
}

function addWord(box, w) {
  const dt = el('dt', w.word, box);
  if (w.seen !== w.word) el('small', 'on the page: ' + w.seen, dt);
  addSenses(box, w.senses);
  if (w.related) {
    el('dt', 'from ' + w.related.word, box).className = 'from';
    addSenses(box, w.related.senses);
  }
}

// ---------- highlights ----------
function drawMarks(words) {
  const shown = new Set(words.map(w => w.word)), layer = $('marks'), { width, height } = result.size;
  layer.textContent = '';
  layer.style.transform = `rotate(${-result.tilt}rad)`; // the reader straightens tilted pages first
  for (const { word, bbox } of result.places) {
    if (!shown.has(word)) continue;
    const pad = (bbox.y1 - bbox.y0) * .12, b = el('button', '', layer);
    b.type = 'button'; b.className = 'mark'; b.dataset.word = word; b.setAttribute('aria-label', word);
    b.style.left = (bbox.x0 - pad) / width * 100 + '%';
    b.style.top = (bbox.y0 - pad) / height * 100 + '%';
    b.style.width = (bbox.x1 - bbox.x0 + 2 * pad) / width * 100 + '%';
    b.style.height = (bbox.y1 - bbox.y0 + 2 * pad) / height * 100 + '%';
  }
}

function select(word) {
  const w = result && result.words.find(w => w.word === word);
  document.querySelectorAll('.mark').forEach(m => m.classList.toggle('on', !!w && m.dataset.word === word));
  $('meaning').textContent = '';
  if (w) { const box = el('div', '', $('meaning')); box.className = 'word'; addWord(box, w); }
  show('sheet', !!w);
  $('sheet').scrollTop = 0;
}

// Words are small on a phone, so a tap picks the nearest highlight within a finger's width.
$('page').addEventListener('click', e => {
  if (!result) return;
  let best = null, near = 24;
  for (const m of document.querySelectorAll('.mark')) {
    const r = m.getBoundingClientRect();
    const d = e.detail === 0 ? (m === e.target ? 0 : Infinity) // keyboard or VoiceOver
      : Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
    if (d < near) { near = d; best = m; }
  }
  select(best && best.dataset.word);
  if (best) { // keep the tapped word visible above the meaning
    const hiddenBy = best.getBoundingClientRect().bottom + 24 - $('sheet').getBoundingClientRect().top;
    if (hiddenBy > 0) scrollBy({ top: hiddenBy, behavior: 'smooth' });
  }
});
$('close').addEventListener('click', () => select(null));

function render() {
  if (!result) return;
  select(null);
  const limit = +document.querySelector('[name=level]:checked').value;
  const words = result.words.filter(w => w.freq < limit);
  $('count').textContent = words.length === 0 ? 'No words at this level. Try “More”.'
    : words.length === 1 ? '1 word, in page order' : words.length + ' words, in page order';
  const list = $('list');
  list.textContent = '';
  for (const w of words) {
    const box = el('div', '', list); box.className = 'word';
    addWord(box, w);
    if (!result.places.some(p => p.word === w.word)) continue;
    const find = el('button', 'Show on page', el('dd', '', box));
    find.type = 'button'; find.className = 'find';
    find.addEventListener('click', () => {
      select(w.word);
      const mark = document.querySelector('.mark.on');
      scrollTo({ top: scrollY + mark.getBoundingClientRect().top - innerHeight * .25, behavior: 'smooth' });
    });
  }
  drawMarks(words);
  $('page').classList.remove('waiting');
  show('summary', true);
  show('unknownBox', result.unknown.length > 0);
  $('unknown').textContent = result.unknown.join(', ');
  $('text').textContent = result.text;
  show('results', true);
}

async function handle(file) {
  result = null;
  select(null); $('marks').textContent = ''; $('page').classList.add('waiting');
  show('summary', false); show('results', false); show('message', false); show('progress', true);
  $('pick').classList.add('busy'); $('file').disabled = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  $('preview').src = previewUrl = URL.createObjectURL(file);
  show('page', true);
  let problem = 'That image couldn’t be opened. Try a JPEG or PNG photo.';
  try {
    stage('Preparing the photo…');
    const canvas = await prepare(file).catch(e => { show('page', false); throw e; });
    problem = 'The page reader couldn’t load. Check your connection and try again.';
    stage('Loading the reader and dictionary…');
    const [reader, dict] = await Promise.all([getReader(), getDictionary()]);
    problem = 'The page couldn’t be read. Close the app, reopen it and try again.';
    onProgress = m => { if (m.status === 'recognizing text') stage('Reading the page…', m.progress); };
    const { data } = await reader.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true });
    const size = { width: canvas.width, height: canvas.height };
    canvas.width = canvas.height = 0; // give the memory back to iOS
    result = PageWords.analyse(data.text, dict);
    const ocr = (data.blocks || []).flatMap(b => b.paragraphs).flatMap(p => p.lines).flatMap(l => l.words);
    Object.assign(result, { size, tilt: data.rotateRadians || 0, places: PageWords.locate(ocr, result.words, dict) });
    if (!result.words.length) {
      result = null;
      problem = 'No English words found. Try a sharper, closer photo with the page upright.';
      throw new Error('no text');
    }
    render();
  } catch (e) {
    console.warn(e);
    $('message').textContent = problem; show('message', true);
  } finally {
    onProgress = () => {};
    show('progress', false);
    $('pick').classList.remove('busy'); $('file').disabled = false; $('file').value = '';
  }
}

$('file').addEventListener('change', e => { if (e.target.files[0]) handle(e.target.files[0]); });
document.querySelectorAll('[name=level]').forEach(r => r.addEventListener('change', () => {
  try { localStorage.setItem('level', r.value); } catch {}
  render();
}));
try {
  const saved = document.querySelector(`[name=level][value="${parseInt(localStorage.getItem('level'), 10)}"]`);
  if (saved) saved.checked = true;
} catch {}

// ---------- offline ----------
(async () => {
  if (!('serviceWorker' in navigator)) return;
  try {
    $('offline').textContent = 'Saving for offline use (about 25 MB)…';
    await navigator.serviceWorker.register('sw.js');
    // A new version arrived: switch to it, unless a page is being read or shown.
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!result && $('progress').hidden) location.reload();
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
