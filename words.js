// Finds difficult words in text. Plain lookups: a dictionary plus how often each word is used.
(function (root) {
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // Undo regular endings: "languished" -> "languish", "vestiges" -> "vestige".
  const RULES = [
    ['ies', 'y'], ['sses', 'ss'], ['shes', 'sh'], ['ches', 'ch'], ['xes', 'x'], ['zes', 'z'], ['ves', 'f'], ['ves', 'fe'],
    ['men', 'man'], ['s', ''], ['ied', 'y'], ['ed', 'e'], ['ed', ''], ['ying', 'ie'], ['ing', 'e'], ['ing', ''],
    ['iest', 'y'], ['ier', 'y'], ['est', 'e'], ['est', ''], ['er', 'e'], ['er', '']
  ];
  function baseForms(word, dict) {
    const out = [];
    const add = w => { if (w.length > 2 && has(dict.w, w) && !out.includes(w)) out.push(w); };
    if (has(dict.x, word)) dict.x[word].forEach(add);
    for (const [end, put] of RULES) {
      if (!word.endsWith(end) || (end === 's' && word.endsWith('ss'))) continue;
      const stem = word.slice(0, -end.length);
      add(stem + put);
      if (!put && /([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1)); // "abetted" -> "abet"
    }
    return out;
  }

  function lookup(word, dict) {
    const bases = baseForms(word, dict);
    const entry = has(dict.w, word) ? word : bases[0];
    const freq = Math.max(0, ...[word, ...bases].map(w => has(dict.f, w) ? dict.f[w] : 0));
    return { entry, freq };
  }

  // "dissipated" also gets the verb "dissipate"; "surreptitiously" also gets "surreptitious".
  function related(entry, dict) {
    let base;
    if (/(ed|ing)$/.test(entry)) base = baseForms(entry, dict)[0];
    else if (entry.endsWith('ly')) base = [entry.slice(0, -2), entry.slice(0, -3) + 'y', entry.slice(0, -1) + 'e', entry.slice(0, -4)]
      .find(w => w.length > 2 && has(dict.w, w) && dict.w[w].some(s => s[0] === 'a'));
    if (!base || base === entry) return null;
    const pos = entry.endsWith('ly') ? 'a' : 'v';
    const senses = dict.w[base].filter(s => s[0] === pos).slice(0, 2);
    return senses.length ? { word: base, senses } : null;
  }

  // Dictionary entry for a word as printed, allowing for "ti" misread as the "fi" ligature.
  function resolve(word, dict) {
    const hit = lookup(word, dict);
    if (!hit.entry && !hit.freq && word.includes('fi')) {
      const alt = word.replace(/fi/g, 'ti'), altHit = lookup(alt, dict);
      if (altHit.entry) return { word: alt, ...altHit };
    }
    return { word, ...hit };
  }

  const splitToken = (token, dict) =>
    token.includes('-') && !has(dict.w, token.toLowerCase()) ? token.split('-') : [token];

  // Match listed words to their places on the page. ocr: [{ text, bbox }] in reading order.
  function locate(ocr, words, dict) {
    const listed = new Set(words.map(w => w.word)), out = [];
    const add = (entry, ...items) => {
      if (!listed.has(entry)) return false;
      for (const o of items) out.push({ word: entry, bbox: o.bbox });
      return true;
    };
    for (let i = 0; i < ocr.length; i++) {
      const text = clean(ocr[i].text);
      const start = text.match(/([A-Za-z]+)[-\u2010\u2013\u2014][lIi1|.,:;'!]?$/);
      if (start) { // split across lines: the rest is the next word, or the one after a stray mark
        const rest = ocr.slice(i + 1, i + 3).find(o => {
          const m = clean(o.text).match(/^[a-z]+/);
          return m && add(lookup((start[1] + m[0]).toLowerCase(), dict).entry, ocr[i], o);
        });
        if (rest) continue;
      }
      for (const m of text.matchAll(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g)) {
        const token = m[0].replace(/'s$/i, '');
        if (token.includes("'")) continue;
        if (splitToken(token, dict).some(p => p.length > 3 && add(resolve(p.toLowerCase(), dict).entry, ocr[i]))) break;
      }
    }
    return out;
  }

  function clean(text) {
    return text.normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/\u00ad/g, '-');
  }

  function analyse(raw, dict) {
    let text = clean(raw);
    // Rejoin words split across lines, keeping real hyphens ("well-known").
    // The page's edge can be misread as a stray mark on either side of the break, so allow one.
    text = text.replace(/([A-Za-z]+)[-\u2010\u2013\u2014](\s*[lIi1|.,:;'!]?\s+)([a-z]+)/g, (m, a, gap, b) => {
      if (lookup((a + b).toLowerCase(), dict).entry) return a + b;
      return !gap.trim() && gap.includes('\n') ? a + '-' + b : m;
    });
    const found = new Map(), unknown = new Map();
    for (const line of text.split('\n')) {
      const inLine = line.match(/[A-Za-z]+/g) || [];
      const caps = inLine.filter(w => /^[A-Z]/.test(w)).length;
      const heading = caps > inLine.length / 2;
      for (const m of line.matchAll(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g)) {
        const before = line.slice(0, m.index);
        const starts = !/[A-Za-z0-9,;]["')\]]*\s*$/.test(before);
        const token = m[0].replace(/'s$/i, '');
        if (token.includes("'")) continue;
        const parts = splitToken(token, dict);
        for (const part of parts) {
          if (part.length < 4) continue;
          const isName = /^[A-Z]/.test(part) && !starts && !heading;
          if (isName) continue;
          const hit = resolve(part.toLowerCase(), dict), word = hit.word;
          if (hit.entry) {
            if (!found.has(hit.entry)) found.set(hit.entry, { word: hit.entry, seen: word, freq: hit.freq, senses: dict.w[hit.entry], related: related(hit.entry, dict) });
          } else if (!hit.freq) unknown.set(word, part);
        }
      }
    }
    return { text: text.trim(), words: [...found.values()], unknown: [...unknown.values()] };
  }

  root.PageWords = { analyse, locate };
  if (typeof module !== 'undefined') module.exports = root.PageWords;
})(typeof self !== 'undefined' ? self : globalThis);
