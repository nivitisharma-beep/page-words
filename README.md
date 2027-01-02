# Page Words

Photograph a page of a novel, then tap any word for its meaning. Everything runs on the phone, with no AI, account or server.

- Reading the page: Tesseract's classic pattern-matching engine (its neural network is not used).
- PDFs: pdf.js. Pages with real text are read directly; scanned pages go through Tesseract. The last PDF and your page are kept on the phone.
- The fixed "No Exit" button opens a PDF the reader adds once; it is stored only on their phone. Never commit book files here: this site is public.
- Meanings: Simple English Wiktionary first (written for learners), WordNet for words it lacks. Both are bundled in `data/words-2.json`.
- Highlights: every word outside roughly the 800 most used, by SUBTLEX counts; rarer words are a stronger yellow. The cut-offs are `COMMON` and `RARE` in `words.js`.

## Put it on an iPhone

iPhones only install web apps from an `https://` address.

1. Upload this whole folder to any static host (Netlify, GitHub Pages, Cloudflare Pages).
2. Open the address in Safari on the iPhone.
3. Tap Share, then Add to Home Screen.
4. Open the app once online and wait for "Ready. Works offline."

After changing any file, raise `VERSION` in `sw.js` and upload again. If you change `data/`, `vendor/pdf/` or `vendor/core/`, raise `LARGE` too.

## Try it on this computer

`npx serve .` in this folder, then open the address it prints.

Tesseract.js and pdf.js: Apache-2.0 (fonts: see `vendor/pdf/fonts/`). WordNet: see `data/WORDNET-LICENSE.txt`.
Simple English Wiktionary text, via kaikki.org: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), shortened and combined with WordNet; `data/words-2.json` is shared under the same licence.
