#!/usr/bin/env python3
"""
Import the 336-row Franck Muller inventory from the master workbook, cross-check
every row against FM+336.pdf (via the image manifest) and write a RESTRICTED
seed file. Raw identifiers, serials and source prices are preserved for the
Commercial Secrets Vault; nothing here is publication-approved.

  python -I scripts/import_inventory.py \
      --workbook "../Franck_Muller_Master_Workbook_v4.xlsx" \
      --manifest "../gwv-restricted/images/image_manifest.json" \
      --out "../gwv-restricted/inventory/inventory_restricted.json"

Spec references: §1 (keep inventory no./reference/grades/links), §4.2, §9, §12.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import openpyxl

SHEET_INVENTORY = "库存336"
SHEET_REVIEW18 = "最后18款复核"
SHEET_OVERVIEW = "总览"

# Collection candidates (workbook labels) -> public-safe English label + confidence.
COLLECTIONS = {
    "Cintrée Curvex / 相近系列（待逐款核验）": ("Cintrée Curvex", "tentative"),
    "Infinity / Oval / Round 相关表壳": ("Infinity / Round family", "tentative"),
    "Long Island（较高可信）": ("Long Island", "probable"),
    "Master Square": ("Master Square", "probable"),
    "Vanguard（高可信）": ("Vanguard", "probable"),
    "Cintrée Curvex 及相关表壳": ("Cintrée Curvex", "tentative"),
    "Round / 复杂功能系列（待逐款核验）": ("Round Complications", "tentative"),
    "Casablanca / Cintrée Curvex": ("Casablanca / Cintrée Curvex", "tentative"),
    "Infinity（Infiniti）": ("Infinity", "probable"),
    "Heart": ("Heart", "probable"),
    "Cintrée Curvex / Casablanca 相关": ("Cintrée Curvex / Casablanca", "tentative"),
    "Grand Complications / Tourbillon 候选": ("Grand Complications", "tentative"),
    "Long Island / 长方形表壳候选": ("Long Island", "tentative"),
    "Tourbillon / Master Banker 复杂功能候选": ("Tourbillon / Master Banker", "tentative"),
    "Galet": ("Galet", "probable"),
    "Conquistador": ("Conquistador", "probable"),
    "Giga Tourbillon / Cintrée Curvex": ("Giga Tourbillon", "tentative"),
    "Long Island Secret Hours": ("Long Island Secret Hours", "probable"),
    "女士复杂功能 / Master Calendar 候选": ("Ladies' Complications", "tentative"),
    "Round / 手动上链相关款": ("Round", "tentative"),
    "Aeternitas Skeleton Tourbillon": ("Aeternitas Skeleton Tourbillon", "probable"),
    "Double Mystery": ("Double Mystery", "probable"),
    "Revolution": ("Revolution", "probable"),
    "Grand Complications 万年历/追针/陀飞轮": ("Grand Complications", "probable"),
    "Revolution Tourbillon 候选": ("Revolution Tourbillon", "tentative"),
}

# Workbook evidence grades -> tier (A strongest .. D weakest) + English label.
GRADES = {
    "官网直接支持": ("A", "Directly supported by brand website"),
    "官网区域站型号佐证": ("A", "Brand regional website reference"),
    "品牌系列官网 + 专业资料": ("A", "Brand collection page + professional sources"),
    "产品名称直接出现于库存": ("B", "Product name present in source inventory"),
    "系列名称直接出现于库存": ("B", "Collection name present in source inventory"),
    "专业来源佐证": ("B", "Corroborated by professional sources"),
    "专业拍卖资料支持": ("B", "Supported by auction records"),
    "专业零售型号佐证": ("B", "Professional retailer reference"),
    "专业腕表数据库支持": ("B", "Professional watch database"),
    "官方系列层级线索": ("C", "Collection-level clue from brand"),
    "专业数据库/代码推断": ("C", "Inferred from reference code"),
    "结构推断，待品牌核验": ("D", "Structural inference, pending brand check"),
}

# Code key from the workbook's '官方代码字典' sheet (Franck Muller USA reference guide).
CODES = {
    "material": {"3N": "yellow_gold_18k", "5N": "rose_gold_18k", "WG": "white_gold_18k", "PT": "platinum",
                 "AC": "stainless_steel", "TT": "titanium", "NR": "black_pvd", "STG": "two_tone"},
    "gems": {"D": "diamond_case", "DP": "diamond_case_single_row", "DCD": "diamond_case_and_dial",
             "1P": "diamond_central_ring", "BAG": "baguette_diamonds"},
    "movement": {"QZ": "quartz", "SC": "automatic", "AT": "automatic", "S6": "manual_winding"},
    "complication": {"CC": "chronograph", "DT": "date", "CH": "crazy_hours", "MB": "master_banker",
                     "QP": "perpetual_calendar", "GD": "grand_date", "T": "tourbillon", "SQT": "skeleton"},
    "dial": {"REL": "relief_numerals", "MOP": "mother_of_pearl", "CD": "diamond_dial"},
}
CODE_INDEX = {code: (kind, value) for kind, table in CODES.items() for code, value in table.items()}
MATERIAL_SUFFIX = re.compile(r"^(?P<prefix>[A-Z0-9]*?)(?P<mat>3N|5N|WG|PT|AC|TT|NR)$")


def image_flags(pdf: dict | None) -> list[str]:
    """Extraction flags + studio-pipeline flags. A BLOCKING studio flag (a label or
    QR code may still be visible) routes the row to 'needs_photography' through the
    same gate as needs_real_world_photography; a person must review before approval."""
    if not pdf:
        return ["no_pdf_row"]
    flags = list(pdf.get("flags", []))
    for f in (pdf.get("studio") or {}).get("flags", []):
        tagged = f"studio:{f}"
        if tagged not in flags:
            flags.append(tagged)
        if f.startswith("BLOCKING_") and "needs_real_world_photography" not in flags:
            flags.append("needs_real_world_photography")
    return flags


def decode_reference(ref: str) -> dict:
    """Interpret tokens strictly against the code key. Unknown or ambiguous
    tokens are kept verbatim in `undecoded` rather than guessed."""
    out: dict[str, list] = {k: [] for k in CODES}
    out["undecoded"] = []
    tokens = ref.split()
    for i, tok in enumerate(tokens):
        if i == 0 and re.fullmatch(r"\d+[A-Z]?", tok):
            continue  # case/base number
        if tok in CODE_INDEX:
            kind, val = CODE_INDEX[tok]
            if val not in out[kind]:
                out[kind].append(val)
            continue
        m = MATERIAL_SUFFIX.match(tok)
        if m and i == len(tokens) - 1:
            # glued trailing material code, e.g. RELWG -> REL + WG, D5N -> D + 5N
            kind, val = CODE_INDEX[m["mat"]]
            out[kind].append(val)
            if m["prefix"]:
                if m["prefix"] in CODE_INDEX:
                    k2, v2 = CODE_INDEX[m["prefix"]]
                    if v2 not in out[k2]:
                        out[k2].append(v2)
                else:
                    out["undecoded"].append(m["prefix"])
            continue
        out["undecoded"].append(tok)
    out["basis"] = "Interpretation of the brand's published reference-code key; not brand-certified for this item."
    return out


def load_rows(ws, header_row: int):
    header = [c.value for c in ws[header_row]]
    for r in ws.iter_rows(min_row=header_row + 1, values_only=True):
        if r[0] is None:
            continue
        yield dict(zip(header, r))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workbook", required=True)
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    wb_path = Path(a.workbook).resolve()
    wb = openpyxl.load_workbook(wb_path, data_only=True)
    manifest = json.loads(Path(a.manifest).read_text(encoding="utf-8"))
    pdf_rows = {r["inventory_no"]: r for r in manifest["records"]}

    overview = {r[0]: r for r in wb[SHEET_OVERVIEW].iter_rows(values_only=True) if r and r[0]}
    purchase_discount = wb[SHEET_OVERVIEW]["F3"].value
    hkd_aed = wb[SHEET_OVERVIEW]["F4"].value

    review18 = {int(r["库存编号"]): r for r in load_rows(wb[SHEET_REVIEW18], 5)}

    items, mismatches = [], []
    for r in load_rows(wb[SHEET_INVENTORY], 5):
        inv = int(r["编号"])
        ref = str(r["完整原型号"]).strip()
        serial = str(r["序列号"]).strip() if r["序列号"] is not None else None
        price = float(r["原零售价 HKD"]) if r["原零售价 HKD"] is not None else None
        pdf = pdf_rows.get(inv)
        if not pdf:
            mismatches.append({"inventory_no": inv, "issue": "missing_in_pdf"})
        else:
            for field, wv, pv in (("model_ref", ref, pdf["model_ref_pdf"]),
                                  ("serial", serial, pdf["serial_pdf"]),
                                  ("retail_hkd", price, pdf["retail_hkd_pdf"])):
                if (wv or None) != (pv or None):
                    mismatches.append({"inventory_no": inv, "field": field, "workbook": wv, "pdf": pv})

        coll_label = r["系列候选"]
        coll_en, coll_conf = COLLECTIONS.get(coll_label, (None, "unknown"))
        grade_raw = r["系列证据等级"]
        tier, grade_en = GRADES.get(grade_raw, ("D", "Unclassified"))
        rv = review18.get(inv)
        evidence = [u for u in {r.get("证据网址"), rv and rv.get("资料链接")} if u]

        items.append({
            "inventory_no": inv,
            "model_ref": ref,
            "base_no": str(r["主编号"]) if r["主编号"] is not None else None,
            # --- restricted (pdz_commercial) ---
            "serial": serial,
            "source_retail_hkd": price,
            "source_price_label": "Supplier list price from FM+336.pdf — NOT a verified MSRP",
            # --- verification provenance ---
            "collection_candidate_raw": coll_label,
            "collection_en": coll_en,
            "collection_confidence": coll_conf,
            "evidence_grade_raw": grade_raw,
            "evidence_tier": tier,
            "evidence_grade_en": grade_en,
            "brand_certified": False,
            "certification_status_raw": r["完整型号认证"],
            "verification_method_raw": r["验证方法"],
            "code_source": r["代码依据来源"],
            "evidence_urls": evidence,
            "verification_limits_raw": r["验证范围/限制"],
            "next_check_raw": r["下一步核查"],
            "market_candidates": r["市场候选数"] or 0,
            "external_reference": rv and {"collection": rv["识别系列"], "reference": rv["外部参考型号"],
                                          "match_level": rv["匹配层级"], "url": rv["资料链接"],
                                          "unresolved": rv["未解决配置"]},
            "decoded": decode_reference(ref),
            # --- image provenance (FM+336.pdf) ---
            "source_pdf_page": pdf and pdf["source_pdf_page"],
            "image": pdf and pdf.get("image"),
            "image_flags": image_flags(pdf),
            "image_derivatives": pdf and pdf.get("derivatives"),
        })

    items.sort(key=lambda x: x["inventory_no"])
    if len(items) != 336:
        print(f"ERROR: expected 336 rows, found {len(items)}", file=sys.stderr)
        return 2

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "classification": "RESTRICTED — pdz_commercial. Contains serials and supplier prices. Never commit or publish.",
        "workbook": wb_path.name,
        "workbook_sha256": hashlib.sha256(wb_path.read_bytes()).hexdigest(),
        "source_pdf_sha256": manifest["source_pdf_sha256"],
        "commercial_parameters": {"purchase_discount_of_source_price": purchase_discount, "hkd_to_aed": hkd_aed},
        "row_count": len(items),
        "pdf_crosscheck_mismatches": mismatches,
        "items": items,
    }
    p = Path(a.out).resolve()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"rows={len(items)} pdf_mismatches={len(mismatches)} -> {p}")
    for m in mismatches[:15]:
        print("  ", m)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
