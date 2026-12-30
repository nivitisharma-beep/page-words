// Turns the words read from a page into dictionary entries. Plain lookups, no AI.
// dict: w = meanings, x = irregular and other word forms, f = how often a word is used.
(function (root) {
  const COMMON = 5000; // words used more than this (about the top 800) aren't highlighted, but can be tapped
  const RARE = 200;    // words used less than this get the stronger highlight
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // Undo regular endings: "languished" -> "languish", "vestiges" -> "vestige".
  const RULES = [
    ['ies', 'y'], ['sses', 'ss'], ['shes', 'sh'], ['ches', 'ch'], ['xes', 'x'], ['zes', 'z'], ['ves', 'f'], ['ves', 'fe'],
    ['men', 'man'], ['s', ''], ['ied', 'y'], ['ed', 'e'], ['ed', ''], ['ying', 'ie'], ['ing', 'e'], ['ing', ''],
    ['iest', 'y'], ['ier', 'y'], ['est', 'e'], ['est', ''], ['er', 'e'], ['er', '']
  ];
  function byRules(word, dict) {
    const out = [];
    const add = w => { if (w.length > 2 && has(dict.w, w) && !out.includes(w)) out.push(w); };
    for (const [end, put] of RULES) {
      if (!word.endsWith(end) || (end === 's' && word.endsWith('ss'))) continue;
      const stem = word.slice(0, -end.length);
      add(stem + put);
      if (!put && /([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1)); // "abetted" -> "abet"
    }
    return out;
  }

  function lookup(word, dict) {
    const own = has(dict.w, word);
    const bases = has(dict.x, word) ? dict.x[word] : own ? [] : byRules(word, dict);
    const freq = Math.max(0, ...[word, ...bases].map(w => has(dict.f, w) ? dict.f[w] : 0));
    return { word, entry: bases[0] || (own ? word : null), freq };
  }

  // "ti" is sometimes misread as the joined letters "fi".
  function resolve(word, dict) {
    const hit = lookup(word, dict);
    if (hit.entry || hit.freq || !word.includes('fi')) return hit;
    const alt = lookup(word.replace(/fi/g, 'ti'), dict);
    return alt.entry ? alt : hit;
  }

  const clean = t => t.normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/[\u00ad\u2010\u2011]/g, '-');

  // lines: [[{ text, bbox }]]. Returns one item per word on the page, in reading order.
  function read(lines, dict) {
    const ocr = lines.flatMap(line => {
      const words = line.map(o => ({ text: clean(o.text), bbox: o.bbox }));
      const letters = words.filter(o => /[A-Za-z]/.test(o.text));
      const heading = letters.filter(o => /^[^A-Za-z]*[A-Z]/.test(o.text)).length > letters.length / 2;
      return words.map(o => ({ ...o, heading: heading && letters.length > 1 }));
    });
    const items = [];
    const push = (hit, boxes, name) => items.push({
      seen: hit.word, entry: hit.entry, freq: hit.freq, boxes,
      listed: !!hit.entry && !name && hit.freq < COMMON && (hit.word.length > 3 || (hit.word.length === 3 && hit.freq > 0)),
      rare: hit.freq < RARE
    });
    const used = new Set();
    for (let i = 0; i < ocr.length; i++) {
      if (used.has(i)) continue;
      const { text, bbox, heading } = ocr[i];
      // Split across lines: the rest is the next word, or the one after a stray mark.
      const start = text.match(/([A-Za-z]+)[-\u2013\u2014][lIi1|.,:;'!]?$/);
      if (start) {
        const j = [i + 1, i + 2].find(j => {
          const m = ocr[j] && ocr[j].text.match(/^[a-z]+/);
          return m && lookup((start[1] + m[0]).toLowerCase(), dict).entry;
        });
        if (j) {
          push(lookup((start[1] + ocr[j].text.match(/^[a-z]+/)[0]).toLowerCase(), dict), [bbox, ocr[j].bbox], false);
          for (let k = i + 1; k <= j; k++) used.add(k);
          continue;
        }
      }
      const before = i ? ocr[i - 1].text : '';
      const midSentence = /[A-Za-z0-9,;]["')\]]*$/.test(before);
      const tokens = text.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g) || [];
      const total = Math.max(1, text.length);
      let from = 0;
      for (const raw of tokens) {
        const at = text.indexOf(raw, from); from = at + raw.length;
        const token = raw.replace(/'s$/i, '');
        const whole = token.toLowerCase();
        const parts = token.includes('-') && !has(dict.w, whole) ? token.split('-') : [token];
        let offset = at;
        for (const part of parts) {
          const x = n => bbox.x0 + (bbox.x1 - bbox.x0) * n / total;
          const box = tokens.length === 1 && parts.length === 1 ? bbox : { ...bbox, x0: x(offset), x1: x(offset + part.length) };
          offset += part.length + 1;
          if (part.length < 2) continue;
          push(resolve(part.toLowerCase(), dict), [box], /^[A-Z]/.test(part) && midSentence && !heading && at === text.search(/[A-Za-z]/));
        }
      }
    }
    return items;
  }

  // Meanings to show for an item, best first: [{ from, senses }].
  function meanings({ entry, seen }, dict) {
    if (!entry) return [];
    let senses = dict.w[entry];
    if (seen !== entry && /(ed|ing)$/.test(seen)) // "couched" is a verb, so not the sofa first
      senses = [...senses.filter(s => s[0] === 'v'), ...senses.filter(s => s[0] !== 'v')];
    const out = [{ from: null, senses }];
    // "surreptitiously: in a surreptitious manner" says nothing, so lead with "surreptitious".
    if (entry.endsWith('ly') && /^(in|to|with) an? /.test(dict.w[entry][0][1])) {
      const base = [entry.slice(0, -2), entry.slice(0, -3) + 'y', entry.slice(0, -1) + 'e', entry.slice(0, -4)]
        .find(w => has(dict.w, w) && dict.w[w].some(s => s[0] === 'a'));
      if (base) out.unshift({ from: base, senses: dict.w[base].filter(s => s[0] === 'a') });
    }
    // "felt" is the past of "feel", and also a cloth.
    if (seen !== entry && has(dict.w, seen)) out.push({ from: seen, senses: dict.w[seen] });
    return out;
  }

  root.PageWords = { read, meanings };
  if (typeof module !== 'undefined') module.exports = root.PageWords;
})(typeof self !== 'undefined' ? self : globalThis);
