# DocuVault

**Scan, clean up and keep your documents in an encrypted vault on your phone.**
Everything runs on the phone: edge detection, image enhancement, text recognition (OCR) and encryption. The Android app doesn't even request internet permission.

<p>
<img src="docs/screenshots/1-camera.jpg" width="160" alt="Live edge detection">
<img src="docs/screenshots/2-review.jpg" width="160" alt="Enhanced page">
<img src="docs/screenshots/3-ocr-prefill.jpg" width="160" alt="Title and date read from the page">
<img src="docs/screenshots/4-timeline.jpg" width="160" alt="Timeline">
<img src="docs/screenshots/5-categories.jpg" width="160" alt="Categories">
<img src="docs/screenshots/6-document.jpg" width="160" alt="Document with recognised text">
</p>

## Features

**Scanning**
- Live camera with automatic page-edge detection and auto-capture when the page is steady
- Perspective correction (flattening), with A4/Letter proportions snapped automatically
- One-tap enhancement: removes shadows and uneven light, neutralises colour casts, makes paper white and ink crisp. Filters: Auto colour, Grayscale, B&W, Original
- Blur and glare warnings with one-tap retake; manual corner adjustment with a magnifier; rotate; multi-page documents; import from the gallery
- Fast: previews render from a reduced copy, and full-resolution pages are processed in the background while you keep scanning

**Text recognition (OCR, on the phone)**
- Pre-fills the **title** (most prominent heading plus document type, e.g. "Tax Invoice – Acme Traders Pvt Ltd") and the **document date** (prefers "Date / Invoice Date / Bill Date / Dated"; ignores "Due Date", "Valid till", date of birth and statement periods; understands 28/11/2026, 5th March 2025, Devanagari digits)
- Reads the full text of every page in the background, so **search finds words printed inside your documents**
- English, plus optional Hindi and Marathi

**Vault**
- Timeline grouped by month, a Categories view, category filters, tags, notes and full-text search
- Categories you can add, rename, reorder and delete
- Export or share any document as a PDF

**Security and backups**
- Everything (images, titles, notes, recognised text, category list) is encrypted with **AES-256-GCM** before it is stored. The data key is wrapped with a key derived from your passphrase (**PBKDF2-SHA256, 600,000 iterations**). There is no recovery if you forget the passphrase.
- Auto-lock after inactivity or time in the background; screenshots and the recent-apps preview are blocked; storage is excluded from Android/Google cloud backup
- **Encrypted backup** to a single `.dvault` file, protected by a separate backup passphrase. Copy it to your computer and open it there with [`tools/dvault_extract.py`](tools/dvault_extract.py), which writes every document as JPEG pages, a PDF, its text and an index CSV.

## Install (Android 7.0+)

1. Download `DocuVault-<version>.apk` from the [latest release](../../releases/latest) on your phone.
2. Open it and allow installing from that source when Android asks. Play Protect may warn about an unknown developer: tap **More details → Install anyway**.
3. Open DocuVault, create your passphrase and tap **Scan**.

Updates install over the previous version and keep your vault. **Uninstalling the app or clearing its storage deletes the vault**, so keep a recent backup.

**Verify your download (optional):** each release lists the APK's SHA-256 checksum and the signing certificate fingerprint. Check them with `sha256sum DocuVault-*.apk` and `apksigner verify --print-certs DocuVault-*.apk`.

## Open a backup on a computer

```bash
pip install cryptography
python tools/dvault_extract.py DocuVault-backup-2026-12-12.dvault my_documents
```

The `.dvault` format is documented at the top of the script: AES-256-GCM with a PBKDF2-SHA256 key, then a JSON manifest followed by the page images.

## Build from source

The app is plain HTML/JavaScript (`app/`) hosted in a small native Android WebView shell (`android/`). No Gradle or Android Studio is needed.

```bash
# Ubuntu / Debian / WSL
sudo apt-get install aapt apksigner zipalign android-sdk-platform-23 dalvik-exchange default-jdk
cd android
VERSION_CODE=5 VERSION_NAME=1.2.2 ./build.sh      # asks for the keystore password
```

The first build creates `android/docuvault-release.jks`. **Keep that key safe and out of git** (`.gitignore` already excludes it): updates must be signed with the same key to install over an existing copy.

The web app also runs as an installable PWA from any HTTPS host (the camera needs HTTPS): serve the `app/` folder.

### How it works

| Part | File |
|---|---|
| Edge detection (colour gradients → Hough lines → scored quadrilaterals), perspective warp, enhancement | `app/imgproc.js` |
| Background processing (live detection, previews, full-resolution pages) | `app/worker.js` |
| Encrypted storage (IndexedDB + WebCrypto), backups | `app/vault.js` |
| OCR (bundled Tesseract engine and models) and title/date extraction | `app/ocr.js`, `app/ocrparse.js`, `app/ocr/` |
| PDF export | `app/pdf.js` |
| Android shell: serves `app/` from a private in-app address, camera permission, save/share, back button | `android/src/…/MainActivity.java` |

### Tests

```bash
cd tests
npm install tesseract.js@7
python3 ocr_docs.py ocr && node ocr_test.js                  # OCR title/date accuracy on photographed documents
python3 make_hard.py hard 80 && SIDE=640 node bench.js hard   # edge detection on cluttered, shadowed scenes
```

## Limitations

- Android is the primary target. The PWA is tested in Chrome; iOS Safari is untested.
- Edge detection is classical computer vision, not machine learning. It can be confused by a second sheet of paper overlapping the document, or by objects lying right along its edge; you can always drag the corners.
- OCR reads printed text; handwriting is not supported.

## License

[MIT](LICENSE). Bundled third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
