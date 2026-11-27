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

## Studio image pool (unified presentation, no generative edits)

Script: `scripts/studio_images.py` (run after extraction; re-runs reuse cached masks).

Every watch is presented the same way: background removed, upright, same case size and position in a 4:5 frame, on one warm-black studio backdrop.

| Step | What happens | What it can never do |
|---|---|---|
| Segmentation | BiRefNet (`birefnet-general` via rembg, runs locally) predicts a soft foreground mask. Masks are cached by image hash. | It never runs a generative model; the mask only decides which original pixels are kept. |
| Isolation | Thin connections such as hang-tag strings are split, and only the largest object is kept. A tag detector drops bright rectangular cards that border the background. Hairline leftovers far from the watch, such as a clear tag sleeve's outline or a looped string, are dropped even when the watch is the only solid object. | A dial is kept even when bright and rectangular, because it is enclosed by the case. |
| Edge clean-up | Closed-form foreground estimation (pymatting) un-mixes edge pixels from the old backdrop (no green or grey halo). | It does not touch interior pixels. |
| Straightening | An elongated, fully visible watch tilted 3–35° is rotated upright. The direction is verified so the result is vertical. | Rotation is the only geometric change. |
| Light | One global levels stretch on the watch's luminance, applied identically to R, G and B (gain ≤ 1.25), then a global unsharp mask. | No white balance, no local retouching, and the gold tone is unchanged. |
| Framing | Case width = 50 % of frame width. The case itself (not the bounding box, so a crown or strap stub cannot pull it) is centred horizontally, with its centre at 47 % height. A strap cut off in the original dissolves with a soft fade where it ends; it is never pulled to the frame edge, which would push the case off-centre when the other strap is invisible in the source. A tight crop of the case is fitted and flagged `partial_view`. | — |
| Shadow | A soft shadow is derived from the watch's own silhouette. | — |
| Clipping paths (manual) | When the model counts a tag, bag or loose sleeve as part of the watch, a retoucher draws a clipping path for that source photo in `../gwv-restricted/images/studio/overrides.json`. It has `erase` / `keep` polygons and an `include` polygon for strap pixels the model missed, in percent of the photo. Rows get the flag `manual_clipping_path_verify_edges`. | A path only chooses which original pixels are kept. It cannot remove anything lying *on* the watch (a string across the strap, film over the case); those stay visible and flagged. |

Outputs per row: `tile.webp` / `thumb.webp` (RGBA cut-outs; the site draws the identical backdrop in CSS, `--tile`) and `square.webp` / `studio.webp` (opaque studio images for social cards, structured data and messaging).

Automatic QA flags (written to `image_manifest.json` → `studio.flags` and carried into `image_flags` as `studio:*`):

* `BLOCKING_label_or_qr_still_visible`: a QR code is still detected (e.g. a price tag sealed in a bag). The importer routes the row to `needs_photography`, so a person must inspect it. A detection counts only if it decodes, or if it is a near-square code (side ratio up to 1.15) inside a white quiet zone. The raw OpenCV detector also fires on dials, and on this catalogue it flagged 44 rows, of which 2 were real tags.
* `hang_tag_removed_verify_no_label_text`: a tag was removed; check that no label text or price is left.
* `irregular_outline_check_packaging_or_props`: the outline is irregular (plastic bag, cord, prop). Check it.
* `partial_view_case_cropped_in_original`, `heavy_upscale_soft_detail`, `uncertain_mask_edges`, `secondary_object_removed`.

The QA sheet `studio_sheet.html` (restricted) shows each original next to its studio image. The publication gate is unchanged: nothing is public until a person sets `image_qa = approved` after comparing the original and the derivative in the back office.

Plastic film lying directly over a case, and straps that are invisible in the source (black on black, white on white), cannot be fixed without inventing pixels. The parts of a sleeve, bag or tag that stick out past the watch are clipped off. What lies over the watch stays visible and is flagged (`clear_film_over_case_visible`, `string_over_strap_visible`), and real photography remains the proper fix.

## What is never published

* The PDF itself, original extracted images, the manifest and the QA contact sheet live in a restricted directory **outside the repository and the web root** (`../gwv-restricted/` by default; `.gitignore` + `npm run check:restricted` guard against commits).
* Public delivery: `/api/media/<opaque key>/<variant>` resolves only for published watches with approved image QA. In production, copy approved derivatives to a public storage bucket at publication time and keep the source bucket private.
