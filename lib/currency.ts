/**
 * GCC currency display. Offers are approved and charged in AED; other GCC
 * currencies are shown as clearly-labelled indicative conversions only.
 * AED, SAR, QAR, BHD and OMR are USD-pegged; KWD is basket-linked (floats).
 */
export const CURRENCIES = ['AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR'] as const;
export type Currency = (typeof CURRENCIES)[number];

// AED per 1 unit of currency (derived from official USD pegs; KWD approximate).
export const AED_PER_UNIT: Record<Currency, number> = {
  AED: 1,
  SAR: 3.6725 / 3.75,
  QAR: 3.6725 / 3.64,
  KWD: 3.6725 * 3.25,
  BHD: 3.6725 / 0.376,
  OMR: 3.6725 / 0.3845,
};
export const RATES_AS_OF = '2026-11-26';

export const REGION_CURRENCY: Record<string, Currency> = {
  AE: 'AED', SA: 'SAR', QA: 'QAR', KW: 'KWD', BH: 'BHD', OM: 'OMR',
};

const DECIMALS: Record<Currency, number> = { AED: 0, SAR: 0, QAR: 0, KWD: 0, BHD: 0, OMR: 0 };

export function fromAed(amountAed: number, to: Currency): number {
  return amountAed / AED_PER_UNIT[to];
}

export function formatMoney(amount: number, currency: Currency, locale: 'en' | 'ar'): string {
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-AE' : 'en-AE', {
    style: 'currency', currency, maximumFractionDigits: DECIMALS[currency], minimumFractionDigits: 0,
    numberingSystem: 'latn',
  }).format(amount);
}
