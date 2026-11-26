/** Labels for decoded reference-code attributes (from the brand's published code key). */
export type Locale = 'en' | 'ar';

export const SPEC_LABELS: Record<string, Record<string, { en: string; ar: string }>> = {
  material: {
    yellow_gold_18k: { en: '18K yellow gold', ar: 'ذهب أصفر عيار 18' },
    rose_gold_18k: { en: '18K rose gold', ar: 'ذهب وردي عيار 18' },
    white_gold_18k: { en: '18K white gold', ar: 'ذهب أبيض عيار 18' },
    platinum: { en: 'Platinum', ar: 'بلاتين' },
    stainless_steel: { en: 'Stainless steel', ar: 'فولاذ مقاوم للصدأ' },
    titanium: { en: 'Titanium', ar: 'تيتانيوم' },
    black_pvd: { en: 'Black PVD', ar: 'طلاء PVD أسود' },
    two_tone: { en: 'Two-tone', ar: 'ثنائي اللون' },
  },
  movement: {
    quartz: { en: 'Quartz', ar: 'كوارتز' },
    automatic: { en: 'Automatic', ar: 'أوتوماتيكي' },
    manual_winding: { en: 'Manual winding', ar: 'تعبئة يدوية' },
  },
  complication: {
    chronograph: { en: 'Chronograph', ar: 'كرونوغراف' },
    date: { en: 'Date', ar: 'التاريخ' },
    crazy_hours: { en: 'Crazy Hours', ar: 'Crazy Hours (الساعات المتقافزة)' },
    master_banker: { en: 'Master Banker (three time zones)', ar: 'Master Banker (ثلاث مناطق زمنية)' },
    perpetual_calendar: { en: 'Perpetual calendar', ar: 'تقويم دائم' },
    grand_date: { en: 'Grand date', ar: 'تاريخ كبير' },
    tourbillon: { en: 'Tourbillon', ar: 'توربيون' },
    skeleton: { en: 'Skeleton', ar: 'هيكل مفرّغ' },
  },
  gems: {
    diamond_case: { en: 'Diamond-set case', ar: 'علبة مرصّعة بالألماس' },
    diamond_case_single_row: { en: 'Single row of diamonds on case', ar: 'صف واحد من الألماس على العلبة' },
    diamond_case_and_dial: { en: 'Diamond-set case and dial', ar: 'علبة وميناء مرصّعان بالألماس' },
    diamond_central_ring: { en: 'Central diamond ring on dial', ar: 'حلقة ألماس وسط الميناء' },
    baguette_diamonds: { en: 'Baguette-cut diamonds', ar: 'ألماس بقطع الباغيت' },
  },
  dial: {
    relief_numerals: { en: 'Relief numerals', ar: 'أرقام بارزة' },
    mother_of_pearl: { en: 'Mother-of-pearl dial', ar: 'ميناء من الصدف' },
    diamond_dial: { en: 'Diamond-paved dial', ar: 'ميناء مرصّع بالألماس' },
  },
};

export const SPEC_GROUPS = ['material', 'movement', 'complication', 'gems', 'dial'] as const;

export const SPEC_GROUP_LABELS: Record<(typeof SPEC_GROUPS)[number], { en: string; ar: string }> = {
  material: { en: 'Case material', ar: 'مادة العلبة' },
  movement: { en: 'Movement', ar: 'الحركة' },
  complication: { en: 'Functions', ar: 'الوظائف' },
  gems: { en: 'Gem setting', ar: 'الترصيع' },
  dial: { en: 'Dial', ar: 'الميناء' },
};

export type Specs = Partial<Record<(typeof SPEC_GROUPS)[number] | 'undecoded', string[]>> & { basis?: string };

export function specLabel(group: string, value: string, locale: Locale): string {
  return SPEC_LABELS[group]?.[value]?.[locale] ?? value;
}

export const EVIDENCE_TIER_LABEL: Record<string, { en: string; ar: string }> = {
  A: { en: 'Reference supported by brand sources', ar: 'المرجع مدعوم بمصادر العلامة التجارية' },
  B: { en: 'Reference corroborated by professional sources', ar: 'المرجع مؤكَّد من مصادر متخصصة' },
  C: { en: 'Collection inferred from reference code', ar: 'المجموعة مستنتجة من رمز المرجع' },
  D: { en: 'Pending verification', ar: 'قيد التحقق' },
};

/** Deterministic, factual copy generated only from verified/decoded fields (no invented claims). */
export function factualTitle(collection: string | null, reference: string, locale: Locale): string {
  const c = collection ?? 'Franck Muller';
  return locale === 'ar' ? `فرانك مولر ${c} — المرجع ${reference}` : `Franck Muller ${c} — Ref. ${reference}`;
}

export function factualDescription(collection: string | null, reference: string, specs: Specs, locale: Locale): string {
  const parts: string[] = [];
  for (const g of SPEC_GROUPS) {
    const vals = specs[g] ?? [];
    if (vals.length) parts.push(vals.map((v) => specLabel(g, v, locale)).join(locale === 'ar' ? '، ' : ', '));
  }
  if (locale === 'ar') {
    return `ساعة فرانك مولر${collection ? ` من مجموعة ${collection}` : ''}، المرجع ${reference}. ` +
      (parts.length ? `يشير رمز المرجع إلى: ${parts.join('؛ ')}. ` : '') +
      'التفسير مبني على دليل رموز المراجع المنشور من العلامة التجارية، ويُؤكَّد لكل قطعة قبل البيع. قطعة واحدة فعلية مع صور حقيقية.';
  }
  return `A Franck Muller${collection ? ` ${collection}` : ''} wristwatch, reference ${reference}. ` +
    (parts.length ? `The reference code indicates: ${parts.join('; ')}. ` : '') +
    "Interpretation follows the brand's published reference-code key and is confirmed for this individual piece before sale. One physical piece, shown in real photographs.";
}
