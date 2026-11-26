#!/usr/bin/env python3
"""
Extract original watch photographs from FM+336.pdf and bind each one to its
inventory row, page and position (spec §3).

Outputs go to a RESTRICTED directory that must never be committed or served
publicly (the source PDF contains serials and supplier prices):

  <out>/source/<inv>.<ext>        exact original image bytes (unmodified)
  <out>/derivatives/<inv>/*.webp  editorial tile / thumbnail / square crop
  <out>/image_manifest.json       provenance + quality flags per inventory no.
  <out>/contact_sheet.html        visual QA sheet (restricted, local only)

Derivatives are *presentation-only*: conservative border trim, global tone
normalisation, and placement on a uniform canvas. The watch pixels are never
generated, repainted, retouched, or locally edited. Every derivative still
requires human visual QA before publication (image_qa = 'approved').

Usage:
  python -I scripts/extract_pdf_images.py --pdf "../FM+336.pdf" --out "../gwv-restricted/images"
"""
from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

try:
    import fitz  # PyMuPDF
    from PIL import Image, ImageFilter, ImageOps, ImageDraw
except ImportError as exc:  # pragma: no cover
    sys.exit(f"Missing dependency: {exc}. pip install pymupdf pillow")

ROW_NUMBER_MAX_X = 70        # the '#' column sits left of x=70pt
PICTURE_MIN_X = 470          # the PICTURE column starts right of x=470pt
LOW_RES_MIN_SIDE = 400       # below this the photo cannot carry a luxury tile
TILE = (1200, 1500)          # 4:5 editorial tile
THUMB = (480, 600)
SQUARE = (900, 900)
CANVAS = (15, 14, 12)        # "vault" charcoal
HAIRLINE = (176, 141, 87)    # muted champagne gold


def parse_rows(page: "fitz.Page"):
    """Return rows on a page as dicts with inventory number, text and y-span."""
    words = page.get_text("words")
    nums = sorted(
        (w for w in words if w[0] < ROW_NUMBER_MAX_X and re.fullmatch(r"\d+", w[4])),
        key=lambda w: w[1],
    )
    header_bottom = max((w[3] for w in words if w[4] in ("MODEL", "PICTURE")), default=0)
    rows = []
    prev_bottom = header_bottom
    for w in nums:
        y0, y1 = w[1], w[3]
        line = sorted((x for x in words if abs(x[1] - y0) < 3 and x[0] >= ROW_NUMBER_MAX_X), key=lambda x: x[0])
        model = " ".join(x[4] for x in line if x[0] < 310)
        serial = " ".join(x[4] for x in line if 310 <= x[0] < 365)
        price = "".join(x[4] for x in line if x[0] >= 420 and x[4] != "$")
        rows.append({
            "inventory_no": int(w[4]),
            "model_ref_pdf": model,
            "serial_pdf": serial,
            "retail_hkd_pdf": float(price.replace(",", "")) if price else None,
            "cell_top": prev_bottom,
            "cell_bottom": y1,
        })
        prev_bottom = y1
    return rows


def trim_uniform_border(img: Image.Image, tol: int = 12) -> Image.Image:
    """Remove only flat, uniform borders (scan margins); never cuts into the subject."""
    rgb = img.convert("RGB")
    corner = rgb.getpixel((0, 0))
    bg = Image.new("RGB", rgb.size, corner)
    from PIL import ImageChops
    delta = ImageChops.difference(rgb, bg).convert("L").point(lambda v: 255 if v > tol else 0)
    box = delta.getbbox()
    if not box:
        return rgb
    w, h = rgb.size
    # keep a safety margin so we never crop tight to the watch
    pad = int(0.03 * max(w, h))
    box = (max(0, box[0] - pad), max(0, box[1] - pad), min(w, box[2] + pad), min(h, box[3] + pad))
    # ignore trims that would remove < 2% (not a real border)
    if (box[2] - box[0]) * (box[3] - box[1]) > 0.96 * w * h:
        return rgb
    return rgb.crop(box)


def tone_normalise(img: Image.Image) -> Image.Image:
    """Global, invertible-in-spirit tone correction: gentle autocontrast only."""
    return ImageOps.autocontrast(img, cutoff=0.5, preserve_tone=True)


def border_profile(photo: Image.Image):
    """Per-side background analysis: (median colour, {side: is_uniform})."""
    import statistics
    w, h = photo.size
    s = max(2, int(0.025 * min(w, h)))
    strips = {
        "top": photo.crop((0, 0, w, s)), "bottom": photo.crop((0, h - s, w, h)),
        "left": photo.crop((0, 0, s, h)), "right": photo.crop((w - s, 0, w, h)),
    }
    uniform, colours = {}, []
    for side, strip in strips.items():
        px = list(strip.get_flattened_data() if hasattr(strip, 'get_flattened_data') else strip.getdata())
        lum = [0.299 * r + 0.587 * g + 0.114 * b for r, g, b in px]
        uniform[side] = statistics.pstdev(lum) < 9
        colours.extend(px[:: max(1, len(px) // 400)])
    med = tuple(int(statistics.median(c[i] for c in colours)) for i in range(3))
    return med, uniform


def editorial_tile(photo: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Seamless studio tile when the photo's own background is uniform on all
    sides (canvas = that background colour; only uniform background edges are
    feathered). Otherwise fall back to a framed tile on an ambient backdrop."""
    W, H = size
    bg, uniform = border_profile(photo)
    if all(uniform.values()):
        canvas = Image.new("RGB", size, bg)
        scale = min(W * 0.86 / photo.width, H * 0.80 / photo.height, 2.5)
        pw, ph = max(1, int(photo.width * scale)), max(1, int(photo.height * scale))
        shown = photo.resize((pw, ph), Image.LANCZOS)
        f = max(2, int(0.025 * min(pw, ph)))
        mask = Image.new("L", (pw, ph), 0)
        ImageDraw.Draw(mask).rectangle((f, f, pw - f - 1, ph - f - 1), fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(f / 2))
        canvas.paste(shown, ((W - pw) // 2, (H - ph) // 2), mask)
        return canvas
    canvas = Image.new("RGB", size, CANVAS)
    # ambient backdrop: the same photo, heavily blurred and darkened (no new content)
    amb = ImageOps.fit(photo, size, method=Image.LANCZOS)
    amb = amb.filter(ImageFilter.GaussianBlur(radius=max(W, H) // 18))
    amb = Image.blend(Image.new("RGB", size, CANVAS), amb, 0.28)
    canvas.paste(amb)
    # the original photograph, scaled uniformly (aspect preserved), never upscaled > 2.5x
    max_w, max_h = int(W * 0.78), int(H * 0.70)
    scale = min(max_w / photo.width, max_h / photo.height, 2.5)
    pw, ph = max(1, int(photo.width * scale)), max(1, int(photo.height * scale))
    shown = photo.resize((pw, ph), Image.LANCZOS)
    x, y = (W - pw) // 2, int((H - ph) * 0.42)
    # soft shadow
    shadow = Image.new("L", size, 0)
    ImageDraw.Draw(shadow).rectangle((x + 6, y + 14, x + pw + 6, y + ph + 14), fill=150)
    shadow = shadow.filter(ImageFilter.GaussianBlur(18))
    canvas.paste(Image.new("RGB", size, (0, 0, 0)), mask=shadow)
    canvas.paste(shown, (x, y))
    ImageDraw.Draw(canvas).rectangle((x - 1, y - 1, x + pw, y + ph), outline=HAIRLINE, width=1)
    return canvas


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdf", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    pdf_path = Path(args.pdf).resolve()
    out = Path(args.out).resolve()
    (out / "source").mkdir(parents=True, exist_ok=True)
    (out / "derivatives").mkdir(parents=True, exist_ok=True)

    doc = fitz.open(pdf_path)
    pdf_sha = hashlib.sha256(pdf_path.read_bytes()).hexdigest()
    records = []
    errors = []

    for pno, page in enumerate(doc, start=1):
        rows = parse_rows(page)
        placements = [
            (i["xref"], i["bbox"]) for i in page.get_image_info(xrefs=True) if i["bbox"][0] >= PICTURE_MIN_X
        ]
        for row in rows:
            hits = [
                (xref, bbox) for xref, bbox in placements
                if row["cell_top"] - 2 <= (bbox[1] + bbox[3]) / 2 <= row["cell_bottom"] + 2
            ]
            rec = {**row, "source_pdf_page": pno, "image": None, "flags": []}
            del rec["cell_top"], rec["cell_bottom"]
            if len(hits) != 1:
                rec["flags"].append("no_image" if not hits else "multiple_images_in_cell")
                errors.append((row["inventory_no"], len(hits)))
            else:
                xref, bbox = hits[0]
                rec["image"] = {"xref": xref, "bbox_pt": [round(v, 1) for v in bbox]}
            records.append(rec)

    if len(records) != 336 or sorted(r["inventory_no"] for r in records) != list(range(1, 337)):
        print(f"WARNING: expected rows 1..336, got {len(records)}", file=sys.stderr)

    # detect photographs reused for more than one inventory row
    by_xref = defaultdict(list)
    for r in records:
        if r["image"]:
            by_xref[r["image"]["xref"]].append(r)

    for r in records:
        img = r["image"]
        if not img:
            r["flags"].append("needs_real_world_photography")
            continue
        raw = doc.extract_image(img["xref"])
        data, ext = raw["image"], raw["ext"]
        sha = hashlib.sha256(data).hexdigest()
        src_name = f"{r['inventory_no']:03d}.{ext}"
        (out / "source" / src_name).write_bytes(data)
        pil = Image.open(io.BytesIO(data))
        pil.load()
        if pil.mode not in ("RGB", "L"):
            pil = pil.convert("RGB")
        img.update({"ext": ext, "width": pil.width, "height": pil.height, "sha256": sha, "source_file": f"source/{src_name}"})

        siblings = [s for s in by_xref[img["xref"]] if s is not r]
        if siblings:
            img["shared_with_inventory_nos"] = [s["inventory_no"] for s in siblings]
            if any(s["model_ref_pdf"] != r["model_ref_pdf"] for s in siblings):
                r["flags"].append("ambiguous_shared_image_different_model")
            else:
                r["flags"].append("shared_image_same_model_not_item_specific")
        if min(pil.width, pil.height) < LOW_RES_MIN_SIDE:
            r["flags"].append("low_resolution")
        if "low_resolution" in r["flags"] or "ambiguous_shared_image_different_model" in r["flags"]:
            r["flags"].append("needs_real_world_photography")

        photo = tone_normalise(trim_uniform_border(pil.convert("RGB")))
        bg, uni = border_profile(photo)
        if all(uni.values()) and min(bg) >= 245 and min(pil.width, pil.height) >= LOW_RES_MIN_SIDE:
            # clean pure-white studio renders are often brand/catalogue imagery,
            # not a photo of this physical item: confirm usage rights + item photos
            r["flags"].append("possible_catalogue_image_confirm_rights")
        ddir = out / "derivatives" / f"{r['inventory_no']:03d}"
        ddir.mkdir(exist_ok=True)
        editorial_tile(photo, TILE).save(ddir / "tile.webp", "WEBP", quality=86, method=4)
        editorial_tile(photo, THUMB).save(ddir / "thumb.webp", "WEBP", quality=82, method=4)
        editorial_tile(photo, SQUARE).save(ddir / "square.webp", "WEBP", quality=84, method=4)
        r["derivatives"] = {
            "tile": f"derivatives/{r['inventory_no']:03d}/tile.webp",
            "thumb": f"derivatives/{r['inventory_no']:03d}/thumb.webp",
            "square": f"derivatives/{r['inventory_no']:03d}/square.webp",
            "processing": "border-trim(uniform only) + autocontrast(0.5%) + uniform canvas; no generative edits",
        }
        r["image_qa"] = "pending_manual_review"

    manifest = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source_pdf": pdf_path.name,
        "source_pdf_sha256": pdf_sha,
        "pages": len(doc),
        "rows": len(records),
        "unique_images": len(by_xref),
        "binding_errors": errors,
        "records": sorted(records, key=lambda r: r["inventory_no"]),
    }
    (out / "image_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    write_contact_sheet(out, manifest)

    flags = defaultdict(int)
    for r in records:
        for f in r["flags"]:
            flags[f] += 1
    print(f"rows={len(records)} unique_images={len(by_xref)} binding_errors={len(errors)}")
    for k, v in sorted(flags.items()):
        print(f"  {k}: {v}")
    return 0 if not errors else 2


def write_contact_sheet(out: Path, manifest: dict) -> None:
    cards = []
    for r in manifest["records"]:
        thumb = r.get("derivatives", {}).get("thumb")
        src = r.get("image", {}) or {}
        cards.append(
            f"<figure><div class=pair>"
            f"<img src='{html.escape(src.get('source_file', ''))}' alt='source'>"
            f"<img src='{html.escape(thumb or '')}' alt='derivative'></div>"
            f"<figcaption><b>#{r['inventory_no']}</b> p.{r['source_pdf_page']} · {html.escape(r['model_ref_pdf'])}"
            f"<br><small>{src.get('width', '?')}×{src.get('height', '?')} · {', '.join(r['flags']) or 'ok'}</small>"
            f"</figcaption></figure>"
        )
    (out / "contact_sheet.html").write_text(
        "<!doctype html><meta charset=utf-8><title>RESTRICTED – FM336 image QA</title>"
        "<style>body{font:13px system-ui;background:#111;color:#ddd;margin:16px}"
        "main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}"
        "figure{margin:0;background:#1b1b1b;padding:8px;border:1px solid #333}"
        ".pair{display:grid;grid-template-columns:1fr 1fr;gap:6px;align-items:center}"
        ".pair img{width:100%;height:150px;object-fit:contain;background:#000}small{color:#c9a96e}</style>"
        "<h1>RESTRICTED — internal visual QA (do not publish)</h1>"
        "<p>Left: original bytes from FM+336.pdf. Right: presentation derivative. Approve only if the watch is unchanged.</p>"
        f"<main>{''.join(cards)}</main>",
        encoding="utf-8",
    )


if __name__ == "__main__":
    raise SystemExit(main())
