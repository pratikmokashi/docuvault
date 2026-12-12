"""Render realistic document pages with known title/date, then 'photograph' them (perspective,
lighting, blur, JPEG) so OCR is tested on what the scanner actually produces."""
import json, os, sys
import numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else "ocr"
os.makedirs(OUT, exist_ok=True)
F = "/usr/share/fonts/truetype/"
def font(name, size): return ImageFont.truetype(F + name, size)
SANS, SANSB = "dejavu/DejaVuSans.ttf", "dejavu/DejaVuSans-Bold.ttf"
LIB, LIBB = "liberation/LiberationSans-Regular.ttf", "liberation/LiberationSans-Bold.ttf"
SERIF, SERIFB = "liberation/LiberationSerif-Regular.ttf", "liberation/LiberationSerif-Bold.ttf"
W, H = 1654, 2339  # A4 @ 200 dpi
rng = np.random.default_rng(5)
_text = ImageDraw.ImageDraw.text
def _text_dark(self, xy, text, fill=None, font=None, **kw):
    return _text(self, xy, text, fill=fill if fill is not None else (20, 20, 20), font=font, **kw)
ImageDraw.ImageDraw.text = _text_dark

def page():
    im = Image.new("RGB", (W, H), (252, 252, 250)); return im, ImageDraw.Draw(im)
def center(d, y, text, f, fill=(20, 20, 20)):
    w = d.textlength(text, font=f); d.text(((W - w) / 2, y), text, font=f, fill=fill)
def body(d, y0, n=18, f=None, x=120):
    f = f or font(LIB, 30); words = "item quantity rate amount description service total paid balance account reference charges".split()
    for i in range(n):
        line = " ".join(rng.choice(words) for _ in range(int(rng.integers(6, 11))))
        d.text((x, y0 + i * 46), line.capitalize(), font=f, fill=(40, 40, 40))

DOCS = []
def doc(name, title_has, date, fn):
    im, d = page(); fn(im, d); DOCS.append((name, im, title_has, date))

def inv(im, d):
    d.rectangle([0, 0, W, 16], fill=(30, 70, 160))
    d.text((120, 90), "ACME TRADERS PVT LTD", font=font(LIBB, 64), fill=(30, 70, 160))
    d.text((120, 175), "Plot 12, Industrial Estate Road, Springfield 400001", font=font(LIB, 28), fill=(60, 60, 60))
    d.text((120, 215), "GSTIN: 27AAACN1234F1Z5   Email: accounts@acme.example", font=font(LIB, 28), fill=(60, 60, 60))
    center(d, 310, "TAX INVOICE", font(LIBB, 52))
    d.text((120, 420), "Invoice No: NT/2026/1187", font=font(LIB, 32), fill=(20, 20, 20))
    d.text((1050, 420), "Date: 28/11/2026", font=font(LIB, 32), fill=(20, 20, 20))
    d.text((120, 470), "Due Date: 28/12/2026", font=font(LIB, 32), fill=(20, 20, 20))
    body(d, 600)
doc("invoice", ["invoice", "acme"], "2026-11-28", inv)

def ebill(im, d):
    d.text((120, 80), "State Electricity Distribution Co. Ltd.", font=font(SANSB, 40), fill=(10, 60, 30))
    center(d, 170, "ELECTRICITY BILL", font(SANSB, 50))
    d.text((120, 290), "Consumer No: 031520459821     Billing Unit: 4637", font=font(SANS, 28))
    d.text((120, 340), "Bill Date: 03.10.2026", font=font(SANS, 30)); d.text((900, 340), "Due Date: 20.10.2026", font=font(SANS, 30))
    body(d, 460, f=font(SANS, 28))
doc("ebill", ["electricity", "bill"], "2026-10-03", ebill)

def letter(im, d):
    d.text((120, 100), "Bluebird Engineering Works", font=font(SERIFB, 58))
    d.text((120, 180), "Industrial Area, Phase 2, Springfield", font=font(SERIF, 30))
    d.line([120, 240, W - 120, 240], fill=(0, 0, 0), width=3)
    d.text((1100, 290), "Date: 5th March 2025", font=font(SERIF, 32))
    d.text((120, 360), "To,", font=font(SERIF, 32)); d.text((120, 405), "Mr. A. Kumar", font=font(SERIF, 32))
    d.text((120, 500), "Subject: Offer of Employment", font=font(SERIFB, 34))
    body(d, 600, f=font(SERIF, 30))
doc("letter", ["bluebird"], "2025-03-05", letter)

def bank(im, d):
    d.rectangle([120, 80, 220, 180], fill=(0, 50, 120)); d.text((250, 95), "NORTHWIND BANK", font=font(LIBB, 70), fill=(0, 50, 120))
    center(d, 260, "Account Statement", font(LIBB, 48))
    d.text((120, 380), "Statement Date: 01-Nov-2026", font=font(LIB, 30))
    d.text((120, 430), "Period: 01-Oct-2026 to 31-Oct-2026", font=font(LIB, 30))
    d.text((120, 480), "Account No: XXXXXXXX4417", font=font(LIB, 30))
    body(d, 600)
doc("bank", ["statement"], "2026-11-01", bank)

def receipt(im, d):
    center(d, 120, "PAYMENT RECEIPT", font(SANSB, 56))
    center(d, 210, "Green Park Housing Society", font(SANS, 36))
    d.text((120, 330), "Receipt No. 4521", font=font(SANS, 30)); d.text((1000, 330), "Dated 12 Dec 2026", font=font(SANS, 30))
    d.text((120, 400), "Received with thanks from Flat B-204 the sum of Rs. 3,500", font=font(SANS, 28))
    body(d, 520, f=font(SANS, 28))
doc("receipt", ["receipt"], "2026-12-12", receipt)

def cert(im, d):
    d.rectangle([60, 60, W - 60, H - 60], outline=(150, 110, 30), width=10)
    center(d, 260, "CERTIFICATE OF COMPLETION", font(SERIFB, 66), (120, 80, 10))
    center(d, 420, "This is to certify that", font(SERIF, 38))
    center(d, 500, "A. Kumar", font(SERIFB, 60))
    center(d, 610, "has successfully completed the course on VLSI Design", font(SERIF, 36))
    body(d, 760, n=8, f=font(SERIF, 30), x=200)
    d.text((200, 1900), "Date: December 1, 2026", font=font(SERIF, 32)); d.text((1050, 1900), "Director", font=font(SERIF, 32))
doc("certificate", ["certificate"], "2026-12-01", cert)

def policy(im, d):
    d.text((120, 90), "Sunrise General Insurance", font=font(LIBB, 50), fill=(150, 30, 20))
    center(d, 200, "Two Wheeler Policy Schedule", font(LIBB, 46))
    d.text((120, 320), "Insured Name: A. Kumar      DOB: 12/08/1985", font=font(LIB, 30))
    d.text((120, 370), "Policy No: 3005/2011/123456", font=font(LIB, 30))
    d.text((120, 420), "Policy Issue Date: 2026-04-15", font=font(LIB, 30))
    d.text((120, 470), "Valid till: 14/04/2027", font=font(LIB, 30))
    body(d, 580)
doc("policy", ["policy"], "2026-04-15", policy)

def rx(im, d):
    d.text((120, 90), "Dr. R. Mehta, MBBS MD", font=font(SANSB, 46))
    d.text((120, 160), "Mehta Clinic, Springfield   Reg. No. 2011/04/1234", font=font(SANS, 28))
    d.line([120, 220, W - 120, 220], fill=(0, 0, 0), width=2)
    d.text((1150, 260), "Date: 7/6/26", font=font(SANS, 32))
    d.text((120, 330), "Name: A. Kumar    Age: 34", font=font(SANS, 30))
    body(d, 450, n=10, f=font(SANS, 30))
doc("prescription", ["mehta"], "2026-06-07", rx)

def po(im, d):
    d.text((120, 90), "PURCHASE ORDER", font=font(LIBB, 60))
    d.text((1150, 105), "PO No: 0098", font=font(LIB, 32))
    d.text((120, 200), "Acme Traders Pvt Ltd", font=font(LIB, 36))
    d.text((120, 300), "PO Date: 15-Jan-2026", font=font(LIB, 30)); d.text((800, 300), "Delivery Date: 30-Jan-2026", font=font(LIB, 30))
    body(d, 420)
doc("po", ["purchase order"], "2026-01-15", po)

def marks(im, d):
    center(d, 100, "STATE BOARD OF SECONDARY AND", font(SERIFB, 46))
    center(d, 160, "HIGHER SECONDARY EDUCATION", font(SERIFB, 46))
    center(d, 260, "STATEMENT OF MARKS", font(SERIFB, 52))
    d.text((120, 380), "Seat No: M123456     Date of issue: 10.06.2024", font=font(SERIF, 30))
    body(d, 500, f=font(SERIF, 30))
doc("marksheet", ["marks"], "2024-06-10", marks)

def warranty(im, d):
    d.rectangle([0, 0, W, 200], fill=(20, 20, 20))
    d.text((120, 60), "BRIGHTTOOLS", font=font(SANSB, 80), fill=(255, 255, 255))
    center(d, 280, "Warranty Card", font(SANSB, 56))
    d.text((120, 400), "Model: GSB 500 RE   Serial: 609 F00 1234", font=font(SANS, 30))
    d.text((120, 450), "Date of Purchase: 22/09/2026", font=font(SANS, 30))
    body(d, 560, f=font(SANS, 28))
doc("warranty", ["warranty"], "2026-09-22", warranty)

def plain(im, d):  # no clear title, date in the body only
    body(d, 150, n=30, f=font(LIB, 30))
    d.text((120, 1650), "Signed on 14 Aug 2026 at Springfield", font=font(LIB, 30))
doc("plain", [], "2026-08-14", plain)

def photograph(im):
    a = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
    PW, PH = 3000, 4000
    bg = np.full((PH, PW, 3), (70, 95, 120), np.float32) + rng.normal(0, 6, (PH, PW, 1))
    s = rng.uniform(0.68, 0.8) * PH / H; dw, dh = W * s, H * s
    cx, cy = PW / 2 + rng.uniform(-100, 100), PH / 2 + rng.uniform(-100, 100)
    pts = np.array([[-dw / 2, -dh / 2], [dw / 2, -dh / 2], [dw / 2, dh / 2], [-dw / 2, dh / 2]])
    ang = np.deg2rad(rng.uniform(-6, 6)); R = np.array([[np.cos(ang), -np.sin(ang)], [np.sin(ang), np.cos(ang)]])
    pts = pts @ R.T; pts[:2, 0] *= rng.uniform(0.88, 0.97); pts += [cx, cy]
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [W, 0], [W, H], [0, H]]), np.float32(pts))
    warped = cv2.warpPerspective(a, M, (PW, PH), flags=cv2.INTER_LINEAR).astype(np.float32)
    mask = cv2.warpPerspective(np.full((H, W), 255, np.uint8), M, (PW, PH)).astype(np.float32)[..., None] / 255
    img = bg * (1 - mask) + warped * mask
    yy, xx = np.mgrid[0:PH, 0:PW].astype(np.float32)
    illum = 1 - 0.3 * (xx / PW) * (yy / PH) - 0.25 * np.exp(-(((xx - 0.3 * PW) ** 2 + (yy - 0.7 * PH) ** 2) / (0.3 * PW) ** 2))
    img = img * illum[..., None] * np.array([0.88, 0.96, 1.04])
    img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.8, 1.4)) + rng.normal(0, 3, img.shape)
    img = np.clip(img, 0, 255).astype(np.uint8)
    img = cv2.imdecode(cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 88])[1], 1)
    return img, pts

truth = {}
for name, im, title_has, date in DOCS:
    im.save(f"{OUT}/{name}_clean.png")
    photo, pts = photograph(im)
    cv2.imwrite(f"{OUT}/{name}.jpg", photo)
    cv2.cvtColor(photo, cv2.COLOR_BGR2RGBA).tofile(f"{OUT}/{name}.rgba")
    json.dump({"w": photo.shape[1], "h": photo.shape[0], "corners": pts.tolist()}, open(f"{OUT}/{name}.json", "w"))
    truth[name] = {"title_has": title_has, "date": date}
json.dump(truth, open(f"{OUT}/truth.json", "w"), indent=1)
print("docs:", len(DOCS))
