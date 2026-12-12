#!/usr/bin/env python3
"""
DocuVault backup extractor (runs on your computer).

Decrypts a .dvault backup made by the DocuVault phone app and writes every
document out as a folder of JPEG pages plus a PDF, with an index.csv.

    pip install cryptography
    python dvault_extract.py DocuVault-backup-2026-12-06.dvault  output_folder

You will be asked for the backup passphrase (it is never stored).

File format (v1):
    "DVLT" | version(1 byte)=1 | PBKDF2 iterations (uint32 BE) | salt(16) | iv(12) | AES-256-GCM ciphertext
    key = PBKDF2-HMAC-SHA256(passphrase (NFC, UTF-8), salt, iterations, 32 bytes)
    plaintext = "DVP1" | manifest length (uint32 BE) | manifest JSON (UTF-8) | page bytes...
    manifest.pages[i] = {id, docId, mime, offset, length}  (offset relative to end of manifest)
"""
import csv, getpass, json, os, re, struct, sys, unicodedata

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    from cryptography.hazmat.primitives import hashes
except ImportError:
    sys.exit("Missing dependency. Run:  pip install cryptography")


def decrypt_backup(path, passphrase):
    data = open(path, "rb").read()
    if data[:4] != b"DVLT" or data[4] != 1:
        raise ValueError("Not a DocuVault v1 backup file")
    iterations = struct.unpack(">I", data[5:9])[0]
    salt, iv, ct = data[9:25], data[25:37], data[37:]
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations).derive(
        unicodedata.normalize("NFC", passphrase).encode("utf-8"))
    try:
        plain = AESGCM(key).decrypt(iv, ct, None)
    except Exception:
        raise ValueError("Wrong passphrase, or the file is damaged")
    if plain[:4] != b"DVP1":
        raise ValueError("Unknown payload")
    mlen = struct.unpack(">I", plain[4:8])[0]
    manifest = json.loads(plain[8:8 + mlen].decode("utf-8"))
    return manifest, memoryview(plain)[8 + mlen:]


def jpegs_to_pdf(pages, title):
    """pages: list of (jpeg_bytes, w, h). Minimal PDF, A4 width, aspect kept."""
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offs = {}
    def obj(n, *parts):
        offs[n] = len(out); out.extend(f"{n} 0 obj\n".encode())
        for p in parts: out.extend(p if isinstance(p, (bytes, bytearray)) else p.encode("latin-1"))
        out.extend(b"\nendobj\n")
    n = len(pages)
    kids = " ".join(f"{4 + i * 3} 0 R" for i in range(n))
    safe = re.sub(r"[^\x20-\x7e]", "?", title).replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
    obj(2, f"<< /Type /Pages /Count {n} /Kids [{kids}] >>")
    obj(3, f"<< /Title ({safe}) /Producer (DocuVault extractor) >>")
    for i, (jpg, w, h) in enumerate(pages):
        pn = 4 + i * 3; W = 595.28; H = round(W * h / w, 2)
        obj(pn, f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {W} {H}] /Resources << /XObject << /Im0 {pn + 1} 0 R >> >> /Contents {pn + 2} 0 R >>")
        obj(pn + 1, f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpg)} >>\nstream\n", jpg, "\nendstream")
        cs = f"q {W} 0 0 {H} 0 0 cm /Im0 Do Q"
        obj(pn + 2, f"<< /Length {len(cs)} >>\nstream\n{cs}\nendstream")
    total = 4 + n * 3; xref = len(out)
    out.extend(f"xref\n0 {total}\n0000000000 65535 f \n".encode())
    for i in range(1, total): out.extend(f"{offs[i]:010d} 00000 n \n".encode())
    out.extend(f"trailer\n<< /Size {total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(out)


def safe_name(s):
    s = re.sub(r"[^\w .-]+", " ", s, flags=re.UNICODE)
    return re.sub(r"\s+", " ", s).strip()[:80] or "document"


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    src, dst = sys.argv[1], sys.argv[2]
    pw = os.environ.get("DVAULT_PASSPHRASE") or getpass.getpass("Backup passphrase: ")
    manifest, blob = decrypt_backup(src, pw)
    pages = {p["id"]: p for p in manifest["pages"]}
    os.makedirs(dst, exist_ok=True)
    rows = []
    for d in sorted(manifest["docs"], key=lambda d: d["docDate"]):
        folder = os.path.join(dst, f'{d["docDate"]} {safe_name(d["title"])}')
        base, k = folder, 2
        while os.path.exists(folder): folder = f"{base} ({k})"; k += 1
        os.makedirs(folder)
        pdf_pages = []
        for i, p in enumerate(d["pages"], 1):
            e = pages[p["id"]]
            jpg = bytes(blob[e["offset"]:e["offset"] + e["length"]])
            open(os.path.join(folder, f"page-{i:02d}.jpg"), "wb").write(jpg)
            pdf_pages.append((jpg, p["w"], p["h"]))
        open(os.path.join(folder, safe_name(d["title"]) + ".pdf"), "wb").write(jpegs_to_pdf(pdf_pages, d["title"]))
        texts = [(i, p.get("text")) for i, p in enumerate(d["pages"], 1) if p.get("text")]
        if texts:
            with open(os.path.join(folder, "text.txt"), "w", encoding="utf-8") as tf:
                tf.write("\n\n".join(f"--- Page {i} ---\n{t}" for i, t in texts))
        meta = {k: v for k, v in d.items() if k != "thumb"}
        json.dump(meta, open(os.path.join(folder, "details.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)
        rows.append([d["docDate"], d["title"], d["category"], ", ".join(d.get("tags", [])), len(d["pages"]), d.get("notes", ""), os.path.basename(folder)])
    with open(os.path.join(dst, "index.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f); w.writerow(["date", "title", "category", "tags", "pages", "notes", "folder"]); w.writerows(rows)
    print(f"Extracted {len(rows)} document(s), {len(pages)} page(s) to {dst}")


if __name__ == "__main__":
    try:
        main()
    except ValueError as e:
        sys.exit(str(e))
