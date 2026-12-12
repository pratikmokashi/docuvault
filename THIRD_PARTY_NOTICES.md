# Third-party notices

DocuVault bundles the following components in `app/ocr/`. Their licenses are included next to them.

| Component | Files | License |
|---|---|---|
| [Tesseract.js](https://github.com/naptha/tesseract.js) v7 | `tesseract.min.js`, `worker.min.js` | Apache-2.0 (`LICENSE-tesseract.js.txt`) |
| [tesseract.js-core](https://github.com/naptha/tesseract.js-core) v7 (Tesseract OCR engine compiled to WebAssembly) | `core/*.wasm.js` | Apache-2.0 (`LICENSE-tesseract-core.txt`) |
| Tesseract trained models `eng`, `hin`, `mar` (`4.0.0_best_int`, from [tessdata](https://github.com/tesseract-ocr/tessdata) via `@tesseract.js-data`) | `lang/*.traineddata.gz` | Apache-2.0 |

Fonts used only by the test generator (`tests/ocr_docs.py`) are system fonts and are not distributed.
