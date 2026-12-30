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

function render() {
  if (!result) return;
  const limit = +document.querySelector('[name=level]:checked').value;
  const words = result.words.filter(w => w.freq < limit);
  $('count').textContent = words.length === 0 ? 'No words at this level. Try “More”.'
    : words.length === 1 ? '1 word, in page order' : words.length + ' words, in page order';
  const list = $('list');
  list.textContent = '';
  for (const w of words) {
    const box = el('div', '', list); box.className = 'word';
    const dt = el('dt', w.word, box);
    if (w.seen !== w.word) el('small', 'on the page: ' + w.seen, dt);
    addSenses(box, w.senses);
    if (w.related) {
      el('dt', 'from ' + w.related.word, box).className = 'from';
      addSenses(box, w.related.senses);
    }
  }
  show('unknownBox', result.unknown.length > 0);
  $('unknown').textContent = result.unknown.join(', ');
  $('text').textContent = result.text;
  show('results', true);
}

async function handle(file) {
  result = null;
  show('results', false); show('message', false); show('progress', true);
  $('pick').classList.add('busy'); $('file').disabled = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  $('preview').src = previewUrl = URL.createObjectURL(file);
  show('preview', true);
  let problem = 'That image couldn’t be opened. Try a JPEG or PNG photo.';
  try {
    stage('Preparing the photo…');
    const canvas = await prepare(file).catch(e => { show('preview', false); throw e; });
    problem = 'The page reader couldn’t load. Check your connection and try again.';
    stage('Loading the reader and dictionary…');
    const [reader, dict] = await Promise.all([getReader(), getDictionary()]);
    problem = 'The page couldn’t be read. Close the app, reopen it and try again.';
    onProgress = m => { if (m.status === 'recognizing text') stage('Reading the page…', m.progress); };
    const { data } = await reader.recognize(canvas, { rotateAuto: true });
    canvas.width = canvas.height = 0; // give the memory back to iOS
    result = PageWords.analyse(data.text, dict);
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
    if (!navigator.serviceWorker.controller)
      await new Promise(ok => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
    await Promise.all([getReader(), getDictionary()]); // loads through the service worker, which keeps a copy
    $('offline').textContent = 'Ready. Works offline.';
  } catch (e) {
    console.warn(e);
    $('offline').textContent = 'Needs a connection for now.';
  }
})();
