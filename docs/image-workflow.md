# Image workflow — source of truth `FM+336.pdf`

Spec §3. Script: `scripts/extract_pdf_images.py`.

## Extraction and binding

* The PDF is a 31-page table: `#`, `MODEL #`, `SERIAL #`, `RETAIL PRICE (HKD)`, `PICTURE`. Every page has exactly one picture placement per row.
* For each row, the cell's vertical span (previous row's text baseline → this row's baseline) is computed from the text layer; the single image placement whose centre falls in that span in the PICTURE column is bound to the row. Any cell with 0 or >1 placements is a binding error.
* The **exact original bytes** of each embedded image are written to `<restricted>/images/source/NNN.<ext>` with SHA-256, page number, bbox and PDF xref in `image_manifest.json`.
* `import_inventory.py` cross-checks model, serial and price of every row between the workbook and the PDF text layer.

**Result of the run on the supplied files:** 336 rows, 336 placements, 256 unique images, **0 binding errors**, **0 workbook/PDF mismatches**.

## Quality flags (automatic, conservative)

| Flag | Count | Meaning / action |
|---|---|---|
| `low_resolution` | 83 | shortest side < 400 px → needs real photography |
| `ambiguous_shared_image_different_model` | 27 | same picture used for rows with different references → cannot be the photo of this piece |
| `shared_image_same_model_not_item_specific` | 85 | same picture reused for several serials of one model → representative, not item-specific |
| `possible_catalogue_image_confirm_rights` | 67 | clean white studio render → likely brand/catalogue imagery: confirm usage rights and obtain item photos |
| `needs_real_world_photography` | 104 | union of the blocking flags; `image_qa` starts as `needs_photography` |

All other rows start as `image_qa = pending`. **Nothing is published without a human setting `image_qa = approved`** in the back office, where the original and the derivative are shown side by side.

## Presentation derivatives (no generative edits)

`derivatives/NNN/{tile 1200×1500, thumb 480×600, square 900×900}.webp`

1. Trim **uniform** borders only (with a 3 % safety margin).
2. Global auto-contrast (0.5 % clip) — a lighting adjustment, no local retouching.
3. If the photo's own background is uniform on all four sides → "seamless studio" tile: canvas = that background colour; only the uniform background edge is feathered.
   Otherwise → "framed" tile: the photo, uniformly scaled, on a blurred, darkened copy of itself with a hairline frame.

The watch pixels are never generated, repainted or locally altered. AI-based relighting or background replacement may be added later only with the same QA gate and a per-image diff check; dial, numerals, hands, case, gold tone, diamonds, logo, strap and markings must remain identical.

## What is never published

* The PDF itself, original extracted images, the manifest and the QA contact sheet live in a restricted directory **outside the repository and the web root** (`../gwv-restricted/` by default; `.gitignore` + `npm run check:restricted` guard against commits).
* Public delivery: `/api/media/<opaque key>/<variant>` resolves only for published watches with approved image QA. In production, copy approved derivatives to a public storage bucket at publication time and keep the source bucket private.
