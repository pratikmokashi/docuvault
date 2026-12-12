"""Randomised hard test scenes for document edge detection, using real photo textures
from scikit-image as backgrounds, plus clutter, occlusion, shadows, colour casts, blur, JPEG."""
import cv2, numpy as np, json, os, sys
import skimage.data as sd

out = sys.argv[1] if len(sys.argv) > 1 else "hard"; N = int(sys.argv[2]) if len(sys.argv) > 2 else 80
os.makedirs(out, exist_ok=True)
rng = np.random.default_rng(int(os.environ.get("SEED", 1234)))

def rgb2bgr(a): return a[..., ::-1].copy() if a.ndim == 3 else cv2.cvtColor(a, cv2.COLOR_GRAY2BGR)
TEX = {
    'brick': rgb2bgr(sd.brick()), 'gravel': rgb2bgr(sd.gravel()), 'grass': rgb2bgr(sd.grass()),
    'coffee': rgb2bgr(sd.coffee()), 'rocket': rgb2bgr(sd.rocket()), 'camera': rgb2bgr(sd.camera()),
    'astronaut': rgb2bgr(sd.astronaut()), 'hubble': rgb2bgr(sd.hubble_deep_field()),
}
PAGE_IMG = rgb2bgr(sd.page()); TEXT_IMG = rgb2bgr(sd.text())

def wood(H, W):
    x = np.linspace(0, 1, W)[None, :]; y = np.linspace(0, 1, H)[:, None]
    f = rng.uniform(20, 60); g = 0.5 + 0.5 * np.sin(f * x + 6 * np.sin(rng.uniform(2, 7) * y) + 3 * y)
    base = np.array(rng.choice([[60, 90, 130], [90, 120, 160], [150, 170, 190], [40, 55, 70]]), float)
    return np.clip(base[None, None, :] + g[..., None] * 40 + rng.normal(0, 3, (H, W, 1)), 0, 255)

def background(H, W):
    kind = rng.choice(['tex', 'tex', 'wood', 'flat', 'white'])
    if kind == 'tex':
        t = TEX[rng.choice(list(TEX))].astype(float)
        sc = rng.uniform(1.5, 4)
        t = cv2.resize(t, None, fx=sc, fy=sc)
        reps = (H // t.shape[0] + 2, W // t.shape[1] + 2)
        t = np.tile(t, (reps[0], reps[1], 1))[:H, :W]
        tint = rng.uniform(0.7, 1.1, 3)
        return np.clip(t * tint, 0, 255), kind
    if kind == 'wood': return wood(H, W), kind
    if kind == 'white':
        return np.clip(np.full((H, W, 3), rng.uniform(205, 235)) * rng.uniform(0.95, 1.03, 3) + rng.normal(0, 3, (H, W, 1)), 0, 255), kind
    c = rng.uniform(30, 200, 3)
    return np.clip(np.full((H, W, 3), c) + rng.normal(0, 4, (H, W, 1)), 0, 255), kind

def make_doc():
    kind = rng.choice(['invoice', 'page', 'receipt', 'card', 'letter'])
    if kind == 'card':
        W, H = 856, 540
        d = np.full((H, W, 3), rng.uniform(150, 250, 3), np.uint8)
        cv2.rectangle(d, (40, 40), (260, 300), tuple(int(v) for v in rng.uniform(40, 200, 3)), -1)
        for i in range(5): cv2.putText(d, "NAME SURNAME 1234", (300, 100 + 60 * i), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (30, 30, 30), 2, cv2.LINE_AA)
        return d, kind
    if kind == 'receipt':
        W, H = 600, 1700
    else:
        W, H = 1240, 1754
    d = np.full((H, W, 3), int(rng.uniform(235, 255)), np.uint8)
    if kind == 'page':
        p = cv2.resize(PAGE_IMG, (W - 120, int((W - 120) * PAGE_IMG.shape[0] / PAGE_IMG.shape[1])))
        y = 80
        while y + p.shape[0] < H - 60: d[y:y + p.shape[0], 60:60 + p.shape[1]] = p; y += p.shape[0] + 20
    else:
        f = 0.9 if kind != 'receipt' else 0.8
        if rng.random() < 0.5: cv2.rectangle(d, (60, 60), (W // 2, 180), tuple(int(v) for v in rng.uniform(20, 220, 3)), -1)
        y = 260
        while y < H - 80:
            x = 60
            while x < W - 150:
                w = int(rng.integers(3, 10)); cv2.putText(d, "x" * w, (x, y), cv2.FONT_HERSHEY_SIMPLEX, f, (35, 35, 35), 2, cv2.LINE_AA); x += 18 * w + 30
            y += int(rng.uniform(32, 48))
        if rng.random() < 0.5: cv2.rectangle(d, (50, 230), (W - 50, H - 60), (40, 40, 40), 2)
    return d, kind

def clutter(img, H, W):
    for _ in range(int(rng.integers(0, 5))):
        t = rng.choice(['pen', 'paper', 'phone', 'blob'])
        c = tuple(float(v) for v in rng.uniform(0, 255, 3))
        cx, cy = rng.uniform(0, W), rng.uniform(0, H); ang = rng.uniform(0, 180)
        if t == 'pen': size = (rng.uniform(0.2, 0.4) * W, 0.015 * W)
        elif t == 'paper': size = (rng.uniform(0.2, 0.5) * W, rng.uniform(0.2, 0.5) * H); c = tuple([float(rng.uniform(200, 250))] * 3)
        elif t == 'phone': size = (0.12 * W, 0.24 * W); c = (20.0, 20.0, 25.0)
        else: size = (rng.uniform(0.05, 0.2) * W,) * 2
        box = cv2.boxPoints(((cx, cy), size, ang)).astype(np.int32)
        if t == 'blob': cv2.ellipse(img, (int(cx), int(cy)), (int(size[0] / 2), int(size[1] / 3)), ang, 0, 360, c, -1, cv2.LINE_AA)
        else: cv2.fillPoly(img, [box], c, cv2.LINE_AA)

def scene(i):
    portrait = rng.random() < 0.5
    W, H = (1500, 2000) if portrait else (2000, 1500)
    bg, bgk = background(H, W)
    bg = bg.astype(np.float32); clutter(bg, H, W)
    doc, dk = make_doc()
    dh, dw = doc.shape[:2]
    # placement: random scale/rotation/perspective, all corners inside the frame
    for _ in range(200):
        area = rng.uniform(0.18, 0.75)
        s = np.sqrt(area * W * H / (dw * dh))
        ang = np.deg2rad(rng.uniform(-35, 35)) + (np.pi / 2 if (dw > dh) != (W > H) and rng.random() < 0.5 else 0)
        cx, cy = rng.uniform(0.3, 0.7) * W, rng.uniform(0.3, 0.7) * H
        pts = np.array([[-dw / 2, -dh / 2], [dw / 2, -dh / 2], [dw / 2, dh / 2], [-dw / 2, dh / 2]]) * s
        R = np.array([[np.cos(ang), -np.sin(ang)], [np.sin(ang), np.cos(ang)]])
        pts = pts @ R.T
        # perspective: shrink one side
        k = rng.uniform(0.0, 0.25); side = rng.integers(4)
        a, b = side, (side + 1) % 4; mid = (pts[a] + pts[b]) / 2
        pts[a] = mid + (pts[a] - mid) * (1 - k); pts[b] = mid + (pts[b] - mid) * (1 - k)
        pts += [cx, cy]
        if pts[:, 0].min() > W * 0.01 and pts[:, 0].max() < W * 0.99 and pts[:, 1].min() > H * 0.01 and pts[:, 1].max() < H * 0.99: break
    # GT ordered TL,TR,BR,BL by the same convention as the detector (min x+y first, clockwise)
    src = np.float32([[0, 0], [dw, 0], [dw, dh], [0, dh]])
    M = cv2.getPerspectiveTransform(src, np.float32(pts))
    warped = cv2.warpPerspective(doc, M, (W, H), flags=cv2.INTER_AREA).astype(np.float32)
    mask = cv2.warpPerspective(np.full((dh, dw), 255, np.uint8), M, (W, H), flags=cv2.INTER_AREA).astype(np.float32)[..., None] / 255
    img = bg * (1 - mask) + warped * mask
    # occluding finger/thumb on an edge
    if rng.random() < 0.3:
        e = rng.integers(4); t = rng.uniform(0.25, 0.75); p = pts[e] + (pts[(e + 1) % 4] - pts[e]) * t
        cv2.ellipse(img, (int(p[0]), int(p[1])), (int(0.05 * W), int(0.09 * W)), rng.uniform(0, 180), 0, 360, (120, 150, 205), -1, cv2.LINE_AA)
    # lighting: gradient + shadow + vignette + cast
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    gx, gy = rng.uniform(-0.4, 0.4, 2)
    illum = 1 + gx * (xx / W - 0.5) + gy * (yy / H - 0.5)
    if rng.random() < 0.6:
        sx, sy = rng.uniform(0, W), rng.uniform(0, H); r = rng.uniform(0.15, 0.4) * W
        illum *= 1 - rng.uniform(0.25, 0.55) * np.exp(-(((xx - sx) ** 2 + (yy - sy) ** 2) / r ** 2))
    illum *= 1 - 0.25 * (((xx / W - 0.5) ** 2 + (yy / H - 0.5) ** 2) * 2)
    cast = rng.uniform(0.82, 1.08, 3)
    img = img * illum[..., None] * cast * rng.uniform(0.7, 1.05)
    blur = rng.uniform(0.6, 2.2)
    img = cv2.GaussianBlur(img, (0, 0), blur)
    if rng.random() < 0.15:
        kz = int(rng.integers(7, 17)); kern = np.zeros((kz, kz)); kern[kz // 2] = 1 / kz
        img = cv2.filter2D(img, -1, cv2.warpAffine(kern, cv2.getRotationMatrix2D((kz / 2, kz / 2), rng.uniform(0, 180), 1), (kz, kz)))
    img += rng.normal(0, rng.uniform(2, 7), img.shape)
    img = np.clip(img, 0, 255).astype(np.uint8)
    ok, enc = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(70, 92))])
    img = cv2.imdecode(enc, 1)
    name = f"h{i:03d}"
    cv2.imwrite(f"{out}/{name}.jpg", img)
    cv2.cvtColor(img, cv2.COLOR_BGR2RGBA).tofile(f"{out}/{name}.rgba")
    json.dump({"w": W, "h": H, "corners": pts.tolist(), "bg": bgk, "doc": dk}, open(f"{out}/{name}.json", "w"))

for i in range(N): scene(i)
print("made", N)
