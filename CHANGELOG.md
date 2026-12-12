# Changelog

## 1.2.2 (first public release)
- Text recognition (OCR) on the phone: pre-fills the title and document date from page 1; full text of every page is read in the background and included in search; "Text on the pages" with Copy in the document view; English, Hindi, Marathi
- New edge detector (colour gradients, Hough lines, scored quadrilaterals): finds the page in ~78% of hard cluttered/low-contrast test scenes vs. ~42% before; corners accurate to a few pixels
- Faster: instant previews, Next/Done return immediately, full-resolution pages processed in the background
- Categories: add, rename, reorder, delete; create from the save screen; Categories view on the home screen; included in backups
- Android app: no internet permission; screenshots blocked; storage excluded from cloud backup
- Fixes: Scan button could be blocked by a month header; titles from logos read as a stray "I"

## 1.0
- Camera scanning with edge detection, perspective correction and enhancement
- Encrypted vault with timeline, search, PDF export, encrypted backups and computer-side extractor
