#!/usr/bin/env python3
"""
Studio image pool: one unified, background-free presentation image per
inventory row, built from the original photos extracted from FM+336.pdf
(spec §3).

For every unique source photo:

  1. Segmentation  - BiRefNet (rembg) predicts a soft foreground mask.
  2. Isolation     - the mask is split at thin connections (hang-tag strings);
                     only the largest object (the watch) is kept. Price tags,
                     QR labels, bags and props are dropped and the removed
                     share is recorded.
  3. Colour decontamination - edge pixels are un-mixed from the old background
                     with closed-form foreground estimation (pymatting), so a
                     green or grey backdrop does not leave a halo.
  4. Straightening - a fully visible watch photographed at a slight angle
                     (2-20 deg) is rotated upright. Rotation is the only
                     geometric change.
  5. Light         - ONE global levels stretch computed on the watch's
                     luminance and applied identically to R, G and B (hue and
                     gold tone are preserved; gain is capped). Then a gentle
                     global unsharp mask after resampling.
  6. Standard frame - every watch is scaled so its case width is the same
                     share of a 4:5 frame and its case sits on the same
                     optical centre. Straps that were cut off in the original
                     photo dissolve into the frame edge with a soft fade.
  7. Shadow        - a soft contact shadow is derived from the watch's own
                     silhouette.

Clipping paths: where the model counts a tag, bag or loose sleeve as part of
the watch, a retoucher-style clipping path can be supplied per source photo in
<images>/studio/overrides.json (restricted). Paths only decide which original
pixels are kept; they never add or repaint any:

  { "<sha12>": { "include": [...],                   # watch pixels the model missed (optional)
                 "keep":  [[[x%, y%], ...], ...],   # polygons to keep (optional)
                 "erase": [[[x%, y%], ...], ...],   # polygons to drop (optional)
                 "flags": ["..."], "note": "why" } }

Coordinates are percentages of the source photo's width and height.

Nothing inside the watch is generated, repainted, retouched or locally edited:
dial, numerals, hands, case, gold tone, diamonds, logo, strap and markings come
from the original pixels. Every output still needs human visual QA in the back
office before publication.

Outputs (restricted until approved - never commit):

  <images>/studio/masks/<sha12>.png        cached soft masks
  <images>/studio/overrides.json           optional manual clipping paths (input)
  <images>/derivatives/<inv>/tile.webp     1200x1500 RGBA cut-out (site uses a CSS backdrop)
  <images>/derivatives/<inv>/thumb.webp    480x600  RGBA cut-out
  <images>/derivatives/<inv>/square.webp   1200x1200 opaque studio image (social / structured data)
  <images>/derivatives/<inv>/studio.webp   1200x1500 opaque studio image (messaging, print)
  <images>/image_manifest.json             'studio' block per record (mode, metrics, flags)
  <images>/studio_sheet.html               QA sheet: original vs studio, flags

Usage:
  python -I scripts/studio_images.py --images "../gwv-restricted/images"
  python -I scripts/studio_images.py --images ... --only 1,6,33 --sheet-only
"""
from __future__ import annotations

import argparse
import html
import json
import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

try:
    import numpy as np
    import cv2
    from PIL import Image, ImageFilter
    from pymatting import estimate_foreground_ml
    from rembg import new_session, remove
except ImportError as exc:  # pragma: no cover
    sys.exit(f"Missing dependency: {exc}. pip install rembg[cpu] pymatting opencv-python pillow numpy")

MODEL = "birefnet-general"
FRAME = (1200, 1500)          # 4:5 editorial frame
THUMB = (480, 600)
SQUARE = (1200, 1200)
CASE_SHARE = 0.50             # case width as a share of frame width
CASE_CENTRE_Y = 0.47          # optical centre of the case in the frame
MAX_FULL_HEIGHT = 0.86        # a full watch taller than this bleeds off the frame
FADE_SHARE = 0.16             # soft fade length at a cut strap end
MAX_GAIN = 1.25               # cap on the global levels stretch
# Opaque studio backdrop (matches the site's --tile tokens): warm black with a soft key light.
BACK_CENTRE = np.array([46, 41, 34], dtype=np.float32)
BACK_EDGE = np.array([16, 15, 13], dtype=np.float32)
PROCESS_NOTE = (
    "BiRefNet segmentation + main-object isolation + foreground colour decontamination + "
    "optional upright rotation + one global hue-preserving levels stretch + global unsharp + "
    "uniform scale/position + silhouette shadow; no generative or local edits to the watch"
)


# ----------------------------------------------------------------------------- mask

def load_overrides(root: Path) -> dict:
    p = root / "studio" / "overrides.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def polygon_mask(shape: tuple[int, int], polys: list) -> np.ndarray:
    """Anti-aliased 0..1 mask of percentage polygons (drawn at 4x, area-downsampled)."""
    h, w = shape
    big = np.zeros((h * 4, w * 4), np.uint8)
    for poly in polys:
        pts = np.array([[x / 100 * w * 4, y / 100 * h * 4] for x, y in poly], np.int32)
        cv2.fillPoly(big, [pts], 255)
    return cv2.resize(big, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0


def apply_clipping_path(alpha: np.ndarray, ov: dict) -> np.ndarray:
    if ov.get("include"):
        alpha = np.maximum(alpha, polygon_mask(alpha.shape, ov["include"]))
    if ov.get("keep"):
        alpha = alpha * polygon_mask(alpha.shape, ov["keep"])
    if ov.get("erase"):
        alpha = alpha * (1.0 - polygon_mask(alpha.shape, ov["erase"]))
    return alpha


def soft_mask(session, img: Image.Image, cache: Path) -> np.ndarray:
    if cache.exists():
        return np.asarray(Image.open(cache).convert("L"), dtype=np.float32) / 255.0
    m = remove(img, session=session, only_mask=True, post_process_mask=False)
    m = m.convert("L")
    if m.size != img.size:
        m = m.resize(img.size, Image.LANCZOS)
    cache.parent.mkdir(parents=True, exist_ok=True)
    m.save(cache)
    return np.asarray(m, dtype=np.float32) / 255.0


def isolate_main_object(alpha: np.ndarray) -> tuple[np.ndarray, float, int]:
    """Keep only the largest object; thin strings (hang tags) are broken first."""
    h, w = alpha.shape
    hard = (alpha > 0.5).astype(np.uint8)
    total = int(hard.sum())
    if total == 0:
        return alpha, 0.0, 0
    k = max(3, int(round(min(h, w) * 0.012)) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    opened = cv2.morphologyEx(hard, cv2.MORPH_OPEN, kernel)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
    if n <= 1:
        keep = hard
    else:
        # even with a single body left, hairline attachments far from it (a clear
        # tag sleeve's outline, a looped string) must not survive the regrow
        main = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        core = (labels == main).astype(np.uint8)
        # grow back the thin parts of the main object that opening removed
        region = cv2.dilate(core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)))
        nn, ll = cv2.connectedComponents(hard * region, connectivity=8)
        if nn > 2:
            counts = np.bincount(ll.ravel())[1:]
            keep = (ll == 1 + int(np.argmax(counts))).astype(np.uint8)
        else:
            keep = hard * region
    removed = 1.0 - float(keep.sum()) / total
    # soft edge: original soft alpha inside a 2px band around the kept object
    band = cv2.dilate(keep, np.ones((5, 5), np.uint8))
    out = alpha * band
    # fill pin-holes inside the object that the model left semi-transparent (glare on crystal)
    filled = keep.copy()
    contours, hier = cv2.findContours(keep, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hier is not None:
        for i, c in enumerate(contours):
            if hier[0][i][3] >= 0 and cv2.contourArea(c) < 0.0015 * h * w:
                cv2.drawContours(filled, [c], -1, 1, thickness=-1)
    out = np.maximum(out, filled.astype(np.float32) * (cv2.erode(filled, np.ones((3, 3), np.uint8)) > 0))
    return np.clip(out, 0, 1), removed, n - 1


def remove_tags(rgb: np.ndarray, alpha: np.ndarray) -> tuple[np.ndarray, int]:
    """Drop hang tags / price labels: bright, low-saturation, rectangular cards
    that sit on the edge of the object. A white dial is also bright and may be
    rectangular, but it is enclosed by the case; a tag borders the background."""
    h, w = alpha.shape
    hsv = cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)
    bright = ((hsv[..., 2] > 175) & (hsv[..., 1] < 50) & (alpha > 0.5)).astype(np.uint8)
    k = max(3, int(round(min(h, w) * 0.025)) | 1)
    closed = cv2.morphologyEx(bright, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(closed, connectivity=8)
    removed = 0
    ring_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1))
    gray = cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32)
    texture = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    ys, xs = np.nonzero(alpha > 0.5)
    cy, cx = (int(ys.mean()), int(xs.mean())) if len(xs) else (h // 2, w // 2)
    for i in range(1, n):
        area = stats[i, cv2.CC_STAT_AREA]
        if not (0.003 * h * w <= area <= 0.2 * h * w):
            continue
        comp = (labels == i).astype(np.uint8)
        pts = cv2.findNonZero(comp)
        (_, _), (rw, rh), _ = cv2.minAreaRect(pts)
        if rw * rh == 0:
            continue
        fill = area / (rw * rh)
        aspect = max(rw, rh) / max(1.0, min(rw, rh))
        # A printed card is an almost perfect rectangle, mostly genuinely white and flat.
        # Diamond pave and white dials fail at least one of these (measured on the
        # inventory: tags fill>=0.95, white>=0.8, texture~3; pave fill<=0.8, white<=0.6, texture>=12).
        if fill < 0.9 or not (1.6 <= aspect <= 5.5):
            continue
        if comp[cy, cx]:
            continue  # contains the watch's centre of mass: it is the watch
        if bright[comp > 0].mean() < 0.7 or float(np.median(texture[comp > 0])) > 8.0:
            continue
        ring = cv2.dilate(comp, ring_k) - comp
        bg_share = float((alpha[ring > 0] < 0.5).mean()) if ring.any() else 0.0
        if bg_share < 0.3:
            continue  # enclosed: a dial or a bright case part, keep it
        alpha = alpha * (1 - cv2.dilate(comp, np.ones((5, 5), np.uint8)))
        removed += 1
    return alpha, removed


def qr_present(rgb: np.ndarray, alpha: np.ndarray) -> bool:
    """Safety net: any QR code left in the cut-out means a label survived.

    The raw finder-pattern detector also fires on dials (numerals, guilloché,
    pavé), so a detection only counts when it decodes, or when it looks like a
    printed code: a near-square quad surrounded by a white quiet zone. Measured
    on the 336 rows: real tag codes have side ratio <= 1.05 and quiet share 1.0;
    dial false positives have ratio >= 1.21 or quiet share <= 0.95.
    """
    comp = (rgb * alpha[..., None] + (1 - alpha[..., None])) * 255
    img = cv2.cvtColor(comp.astype(np.uint8), cv2.COLOR_RGB2GRAY)
    det = cv2.QRCodeDetector()
    for scale in (1.0, 2.0):
        im = img if scale == 1.0 else cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        try:
            ok, pts = det.detect(im)
            if not ok:
                continue
            text, _, _ = det.detectAndDecode(im)
        except cv2.error:
            continue
        if text:
            return True
        q = pts.reshape(-1, 2).astype(np.float32)
        sides = [float(np.linalg.norm(q[i] - q[(i + 1) % 4])) for i in range(4)]
        if min(sides) < 12 or max(sides) / min(sides) > 1.15:
            continue
        quad = np.zeros(im.shape, np.uint8)
        cv2.fillConvexPoly(quad, q.astype(np.int32), 1)
        k = int(max(sides) * 0.25) + 2
        ring = cv2.dilate(quad, np.ones((k, k), np.uint8)) - quad
        if ring.any() and float((im[ring > 0] > 170).mean()) >= 0.9:
            return True
    return False


def edge_contact(alpha: np.ndarray, tol: int = 3) -> dict[str, float]:
    """Share of each border touched by the object (cut straps / tight crops)."""
    a = alpha > 0.5
    return {
        "top": float(a[:tol].any(axis=0).mean()),
        "bottom": float(a[-tol:].any(axis=0).mean()),
        "left": float(a[:, :tol].any(axis=1).mean()),
        "right": float(a[:, -tol:].any(axis=1).mean()),
    }


# ----------------------------------------------------------------------------- geometry

def axis_tilt(alpha: np.ndarray) -> tuple[float, float]:
    """(degrees between the object's principal axis and vertical, elongation)."""
    ys, xs = np.nonzero(alpha > 0.5)
    if len(xs) < 50:
        return 0.0, 1.0
    c = np.cov(np.vstack([xs - xs.mean(), ys - ys.mean()]))
    vals, vecs = np.linalg.eigh(c)
    vx, vy = vecs[:, 1]
    if vy < 0:
        vx, vy = -vx, -vy
    elong = math.sqrt(max(vals[1], 1e-9) / max(vals[0], 1e-9))
    return math.degrees(math.atan2(vx, vy)), elong


def upright_angle(alpha: np.ndarray) -> float:
    """Rotation that stands an elongated, fully visible watch upright (0 if not confident).
    Both directions are tried and the one that actually leaves the axis vertical wins."""
    tilt, elong = axis_tilt(alpha)
    if elong < 1.5 or not (3.0 <= abs(tilt) <= 35.0):
        return 0.0
    best, best_res = 0.0, abs(tilt)
    for cand in (tilt, -tilt):
        res = abs(axis_tilt(rotate(alpha, cand, 0))[0])
        if res < best_res:
            best, best_res = cand, res
    return best if best_res < 2.0 else 0.0


def solidity(alpha: np.ndarray) -> float:
    a = (alpha > 0.5).astype(np.uint8)
    cnts, _ = cv2.findContours(a, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return 1.0
    c = max(cnts, key=cv2.contourArea)
    hull = cv2.contourArea(cv2.convexHull(c))
    return float(a.sum()) / hull if hull else 1.0


def rotate(arr: np.ndarray, deg: float, border) -> np.ndarray:
    h, w = arr.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), deg, 1.0)
    cos, sin = abs(m[0, 0]), abs(m[0, 1])
    nw, nh = int(h * sin + w * cos), int(h * cos + w * sin)
    m[0, 2] += nw / 2 - w / 2
    m[1, 2] += nh / 2 - h / 2
    return cv2.warpAffine(arr, m, (nw, nh), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=border)


def case_metrics(alpha: np.ndarray) -> tuple[float, float, float, tuple[int, int, int, int]]:
    """Case width (robust widest rows), the case's vertical centre and its
    horizontal midline (median row midpoint, so a crown does not pull it)."""
    a = alpha > 0.5
    ys, xs = np.nonzero(a)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    widths = np.zeros(a.shape[0])
    mids = np.zeros(a.shape[0])
    for y in range(y0, y1 + 1):
        row = np.nonzero(a[y])[0]
        if len(row):
            widths[y] = row[-1] - row[0] + 1
            mids[y] = (row[0] + row[-1]) / 2
    wmax = np.percentile(widths[y0:y1 + 1], 97)
    rows = np.nonzero(widths >= 0.9 * wmax)[0]
    centre = float(np.median(rows)) if len(rows) else (y0 + y1) / 2
    cx = float(np.median(mids[rows])) if len(rows) else (x0 + x1) / 2
    return float(wmax), centre, cx, (int(x0), int(y0), int(x1), int(y1))


# ----------------------------------------------------------------------------- tone

def levels(rgb: np.ndarray, alpha: np.ndarray) -> tuple[np.ndarray, dict]:
    """Single global stretch on watch luminance, same gain/offset for R, G, B."""
    lum = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
    sel = lum[alpha > 0.6]
    if sel.size < 100:
        return rgb, {"gain": 1.0, "offset": 0.0}
    lo, hi = np.percentile(sel, 0.4), np.percentile(sel, 99.6)
    gain = min(MAX_GAIN, 0.985 / max(hi - lo, 1e-3))
    offset = -lo * gain + 0.008
    if gain <= 1.02:
        return rgb, {"gain": 1.0, "offset": 0.0}
    return np.clip(rgb * gain + offset, 0, 1), {"gain": round(float(gain), 3), "offset": round(float(offset), 3)}


# ----------------------------------------------------------------------------- compose

def place(fg: np.ndarray, alpha: np.ndarray, contact: dict, frame=FRAME) -> tuple[np.ndarray, dict]:
    """Return an RGBA float frame with the watch at the standard scale/position."""
    W, H = frame
    cut = {k: v > 0.04 for k, v in contact.items()}
    case_w, case_cy, case_cx, (x0, y0, x1, y1) = case_metrics(alpha)
    partial = cut["left"] or cut["right"]
    obj_h, obj_w = y1 - y0 + 1, x1 - x0 + 1
    if partial:
        # tight crop of the case itself: fit, never pretend it is a full watch
        s = min(0.84 * W / obj_w, 0.84 * H / obj_h)
        mode = "partial_view"
    else:
        s = CASE_SHARE * W / case_w
        if obj_h * s > MAX_FULL_HEIGHT * H and not (cut["top"] or cut["bottom"]):
            mode = "full_bleed_strap"
        elif cut["top"] or cut["bottom"]:
            mode = "cut_strap_fade"
        else:
            mode = "full_watch"
            # keep very tall full watches inside the frame
            s = min(s, MAX_FULL_HEIGHT * H / obj_h)
    # crop to object box first (keeps memory small), then resize
    pad = 2
    yy0, yy1 = max(0, y0 - pad), min(alpha.shape[0], y1 + pad + 1)
    xx0, xx1 = max(0, x0 - pad), min(alpha.shape[1], x1 + pad + 1)
    rgba = np.dstack([fg[yy0:yy1, xx0:xx1], alpha[yy0:yy1, xx0:xx1]])
    nw, nh = max(1, int(round((xx1 - xx0) * s))), max(1, int(round((yy1 - yy0) * s)))
    interp = cv2.INTER_AREA if s < 1 else cv2.INTER_LANCZOS4
    # premultiply to avoid dark fringes when resampling
    pm = rgba.copy()
    pm[..., :3] *= pm[..., 3:4]
    pm = cv2.resize(pm, (nw, nh), interpolation=interp)
    pm = np.clip(pm, 0, 1)
    a = pm[..., 3:4]
    rgb = np.where(a > 1e-4, pm[..., :3] / np.maximum(a, 1e-4), 0)
    # cut strap ends dissolve into the frame
    fade = np.ones((nh, 1), np.float32)
    flen = max(8, int(FADE_SHARE * H))
    if cut["top"] or mode == "full_bleed_strap":
        fade[:flen, 0] = np.minimum(fade[:flen, 0], np.linspace(0, 1, flen) ** 1.4)
    if cut["bottom"] or mode == "full_bleed_strap":
        fade[-flen:, 0] = np.minimum(fade[-flen:, 0], np.linspace(1, 0, flen) ** 1.4)
    a = a * fade[:, :, None] if a.ndim == 3 else a * fade
    # position: case centre on the optical centre (partial views: centred)
    if mode == "partial_view":
        ox, oy = (W - nw) // 2, (H - nh) // 2
    else:
        ox = int(round(W / 2 - (case_cx - xx0) * s))
        oy = int(round(CASE_CENTRE_Y * H - (case_cy - yy0) * s))
        if mode == "full_watch":
            oy = min(max(oy, int(0.05 * H)), H - nh - int(0.07 * H))
        # cut strap ends are NOT pulled to the frame edge: that pushed the case
        # off-centre whenever the opposite strap was invisible in the source
        # (white on white, black on black). The case always sits on the optical
        # centre and a cut end simply dissolves where it ends.
    out = np.zeros((H, W, 4), np.float32)
    sx0, sy0 = max(0, -ox), max(0, -oy)
    dx0, dy0 = max(0, ox), max(0, oy)
    cw, ch = min(nw - sx0, W - dx0), min(nh - sy0, H - dy0)
    if cw > 0 and ch > 0:
        out[dy0:dy0 + ch, dx0:dx0 + cw, :3] = rgb[sy0:sy0 + ch, sx0:sx0 + cw]
        out[dy0:dy0 + ch, dx0:dx0 + cw, 3] = a[sy0:sy0 + ch, sx0:sx0 + cw, 0]
    # pass the strap fade information through to the edges of the frame too
    return out, {"mode": mode, "scale": round(float(s), 3), "case_width_px": round(case_w, 1)}


def sharpen(rgba: np.ndarray, scale: float) -> np.ndarray:
    """Global unsharp mask; slightly stronger after big upscales, never local."""
    amount = 0.35 if scale <= 1.2 else (0.55 if scale <= 2.5 else 0.7)
    rgb = rgba[..., :3]
    blur = cv2.GaussianBlur(rgb, (0, 0), 1.1)
    sharp = np.clip(rgb + amount * (rgb - blur), 0, 1)
    out = rgba.copy()
    out[..., :3] = sharp
    return out


def with_shadow(rgba: np.ndarray) -> np.ndarray:
    """Add a soft silhouette shadow below the watch (premultiplied 'over')."""
    H, W = rgba.shape[:2]
    a = rgba[..., 3]
    sh = cv2.GaussianBlur(a, (0, 0), 22)
    M = np.float32([[1, 0, 0], [0, 1, 0.022 * H]])
    sh = cv2.warpAffine(sh, M, (W, H)) * 0.55
    out_a = a + sh * (1 - a)
    rgb = rgba[..., :3] * a[..., None]  # premultiplied fg; shadow colour is black
    out_rgb = np.where(out_a[..., None] > 1e-4, rgb / np.maximum(out_a[..., None], 1e-4), 0)
    return np.dstack([out_rgb, out_a])


def backdrop(W: int, H: int) -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((xx - W / 2) / (0.62 * W)) ** 2 + ((yy - 0.44 * H) / (0.62 * H)) ** 2)
    t = np.clip(d, 0, 1) ** 1.25
    bg = BACK_CENTRE * (1 - t[..., None]) + BACK_EDGE * t[..., None]
    # tiny dither so the gradient never bands
    bg += np.random.default_rng(7).uniform(-0.6, 0.6, bg.shape).astype(np.float32)
    return bg / 255.0


def flatten(rgba: np.ndarray) -> np.ndarray:
    H, W = rgba.shape[:2]
    bg = backdrop(W, H)
    a = rgba[..., 3:4]
    return rgba[..., :3] * a + bg * (1 - a)


def to_square(rgba: np.ndarray) -> np.ndarray:
    H, W = rgba.shape[:2]
    S = W
    y = int(round(CASE_CENTRE_Y * H - S / 2))
    y = min(max(y, 0), H - S)
    return rgba[y:y + S]


def save(arr: np.ndarray, path: Path, size=None, alpha=True, quality=90):
    img = Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA" if alpha else "RGB")
    if size and img.size != size:
        img = img.resize(size, Image.LANCZOS)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "WEBP", quality=quality, method=5, alpha_quality=95, exact=False)


# ----------------------------------------------------------------------------- pipeline

def process(session, src: Path, cache: Path, override: dict | None = None) -> tuple[np.ndarray, dict]:
    img = Image.open(src).convert("RGB")
    # tiny photos: segment on a Lanczos upscale so the mask edge is not blocky
    if min(img.size) < 500:
        f = 500 / min(img.size)
        img = img.resize((int(img.width * f), int(img.height * f)), Image.LANCZOS)
    rgb = np.asarray(img, dtype=np.float32) / 255.0
    alpha = soft_mask(session, img, cache)
    if override:
        alpha = apply_clipping_path(alpha, override)
    alpha, removed, objects = isolate_main_object(alpha)
    alpha, tags = remove_tags(rgb, alpha)
    if tags:
        alpha, removed2, _ = isolate_main_object(alpha)
        removed = max(removed, removed2)
    contact = edge_contact(alpha)
    flags = []
    if override:
        flags.append("manual_clipping_path_verify_edges")
        flags.extend(override.get("flags", []))
    if tags:
        flags.append("hang_tag_removed_verify_no_label_text")
    if qr_present(rgb, alpha):
        flags.append("BLOCKING_label_or_qr_still_visible")
    fg_share = float((alpha > 0.5).mean())
    if fg_share < 0.03:
        flags.append("segmentation_failed")
    # colour decontamination at the edge
    fg = estimate_foreground_ml(rgb.astype(np.float64), alpha.astype(np.float64)).astype(np.float32)
    fg = np.clip(fg, 0, 1)
    deg = 0.0
    if not any(v > 0.04 for v in contact.values()):
        deg = upright_angle(alpha)
        if deg:
            fg = rotate(fg, deg, (0, 0, 0))
            alpha = rotate(alpha, deg, 0)
            alpha = np.clip(alpha, 0, 1)
    fg, tone = levels(fg, alpha)
    framed, geo = place(fg, alpha, contact)
    framed = sharpen(framed, geo["scale"])
    if removed > 0.03:
        flags.append("secondary_object_removed")  # hang tag, label, bag, prop
    if geo["mode"] == "partial_view":
        flags.append("partial_view_case_cropped_in_original")
    if geo["scale"] > 3.0:
        flags.append("heavy_upscale_soft_detail")
    edge_soft = float(((alpha > 0.08) & (alpha < 0.92)).sum()) / max(1.0, float((alpha > 0.5).sum()))
    if edge_soft > 0.16:
        flags.append("uncertain_mask_edges")
    sol = solidity(alpha)
    if sol < 0.78:
        flags.append("irregular_outline_check_packaging_or_props")
    meta = {
        "model": MODEL,
        **geo,
        "rotation_deg": round(float(deg), 2),
        "removed_share": round(removed, 3),
        "objects_detected": int(objects),
        "tags_removed": int(tags),
        "edge_contact": {k: round(v, 3) for k, v in contact.items()},
        "uncertain_edge_ratio": round(edge_soft, 3),
        "solidity": round(sol, 3),
        "tone": tone,
        "clipping_path": (override or {}).get("note"),
        "flags": flags,
        "processing": PROCESS_NOTE,
    }
    return framed, meta


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True, help="restricted images dir (contains image_manifest.json)")
    ap.add_argument("--only", help="comma-separated inventory numbers")
    ap.add_argument("--sheet-only", action="store_true", help="write outputs for --only rows and the QA sheet, do not touch the manifest")
    args = ap.parse_args()

    root = Path(args.images).resolve()
    manifest_path = root / "image_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    records = manifest["records"]
    only = {int(x) for x in args.only.split(",")} if args.only else None
    todo = [r for r in records if (only is None or r["inventory_no"] in only)]

    overrides = load_overrides(root)
    session = new_session(MODEL)
    done: dict[str, tuple[Path, dict]] = {}
    t0 = time.time()
    for i, r in enumerate(todo, 1):
        sha = r["image"]["sha256"]
        inv = f"{r['inventory_no']:03d}"
        out_dir = root / "derivatives" / inv
        if sha in done:
            first_dir, meta = done[sha]
            for name in ("tile.webp", "thumb.webp", "square.webp", "studio.webp"):
                (out_dir / name).parent.mkdir(parents=True, exist_ok=True)
                (out_dir / name).write_bytes((first_dir / name).read_bytes())
        else:
            framed, meta = process(session, root / r["image"]["source_file"], root / "studio" / "masks" / f"{sha[:12]}.png", overrides.get(sha[:12]))
            shadowed = with_shadow(framed)
            save(shadowed, out_dir / "tile.webp")
            save(shadowed, out_dir / "thumb.webp", size=THUMB)
            flat = flatten(shadowed)
            save(flat, out_dir / "studio.webp", alpha=False)
            save(to_square(flat), out_dir / "square.webp", alpha=False)
            done[sha] = (out_dir, meta)
        r["studio"] = meta
        r.setdefault("derivatives", {})
        r["derivatives"].update({
            "tile": f"derivatives/{inv}/tile.webp",
            "thumb": f"derivatives/{inv}/thumb.webp",
            "square": f"derivatives/{inv}/square.webp",
            "studio": f"derivatives/{inv}/studio.webp",
            "processing": PROCESS_NOTE,
        })
        if i % 10 == 0 or i == len(todo):
            el = time.time() - t0
            print(f"{i}/{len(todo)}  {el:.0f}s  ({len(done)} unique)", flush=True)

    if not args.sheet_only:
        manifest["studio_generated_at"] = datetime.now(timezone.utc).isoformat()
        manifest["studio_model"] = MODEL
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    write_sheet(root, todo)
    return 0


def write_sheet(root: Path, records: list[dict]) -> None:
    cells = []
    for r in records:
        inv = f"{r['inventory_no']:03d}"
        s = r.get("studio", {})
        fl = ", ".join(s.get("flags", []) + [f for f in r.get("flags", []) if f != "needs_real_world_photography"])
        cells.append(
            f"<figure><div class=pair><img src='{html.escape(r['image']['source_file'])}' loading=lazy>"
            f"<img class=st src='derivatives/{inv}/studio.webp' loading=lazy></div>"
            f"<figcaption><b>#{inv}</b> {html.escape(s.get('mode', ''))} · rot {s.get('rotation_deg', 0)}° · "
            f"removed {s.get('removed_share', 0):.0%}<br><span>{html.escape(fl)}</span></figcaption></figure>"
        )
    (root / "studio_sheet.html").write_text(
        "<!doctype html><meta charset=utf-8><title>Studio QA (restricted)</title><style>"
        "body{background:#111;color:#ddd;font:12px system-ui;margin:16px}"
        "main{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}"
        "figure{margin:0;background:#1a1916;padding:8px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:6px;align-items:center}"
        ".pair img{width:100%;aspect-ratio:4/5;object-fit:contain;background:#fff}.pair img.st{background:none}"
        "span{color:#d9a54a}</style><h1>Studio image QA - restricted, do not publish</h1><main>"
        + "".join(cells) + "</main>",
        encoding="utf-8",
    )


if __name__ == "__main__":
    raise SystemExit(main())
