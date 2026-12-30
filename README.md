# Page Words

Photograph a page; get its difficult words with meanings. Everything runs on the phone, with no AI, account or server.

- Reading the page: Tesseract's classic pattern-matching engine (its neural network is not used).
- Meanings: WordNet dictionary, bundled in `data/dictionary.json`.
- "Difficult" means rarely used, according to SUBTLEX word counts. The cut-offs are the `value`s of the level buttons in `index.html`.

## Put it on an iPhone

iPhones only install web apps from an `https://` address.

1. Upload this whole folder to any static host (Netlify, GitHub Pages, Cloudflare Pages).
2. Open the address in Safari on the iPhone.
3. Tap Share, then Add to Home Screen.
4. Open the app once online and wait for "Ready. Works offline."

After changing any file, raise `VERSION` in `sw.js` and upload again. If you change `data/` or `vendor/core/`, raise `LARGE` too.

## Try it on this computer

`npx serve .` in this folder, then open the address it prints.

Tesseract.js: Apache-2.0. WordNet: see `data/WORDNET-LICENSE.txt`.
