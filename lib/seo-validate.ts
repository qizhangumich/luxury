/**
 * Factual validation for SEO drafts (spec §11: "AI drafts require factual
 * validation and approval"; no fabricated ratings/reviews/claims).
 * Pure function — unit tested.
 */
const BANNED = [
  /authori[sz]ed (dealer|retailer|reseller)/i, /official (dealer|retailer|store|boutique)/i, /\bwarrant(y|ies|ied)\b/i,
  /\bguarantee[ds]?\b/i, /\bcertified\b/i, /\bbrand[- ]new\b/i, /\bunworn\b/i, /\b(box|papers)\b/i, /\brating|review(s|ed)?\b|★|⭐/i,
  /\b(cheapest|lowest price|best price)\b/i, /\blimited time\b|\bhurry\b|\bonly \d+ left\b/i, /\b(MSRP|RRP)\b/i,
  /وكيل معتمد|ضمان|مضمون|معتمدة? رسمي|جديدة? كلياً|تقييم|مراجعات|أرخص/,
];
const PRICE = /(AED|SAR|QAR|KWD|BHD|OMR|USD|HKD|\$|درهم|ريال|دينار)\s?\d|\d[\d,.]*\s?(AED|SAR|QAR|KWD|BHD|OMR|USD|HKD|درهم|ريال|دينار)/i;

export interface SeoFacts {
  reference: string;
  collection: string | null;
  allowedTerms: string[]; // spec labels (en/ar) that may appear
}

export function validateSeoDraft(text: string, facts: SeoFacts): { passed: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!text || text.trim().length < 40) issues.push('too short');
  if (text.length > 1200) issues.push('too long');
  if (!text.includes(facts.reference)) issues.push('reference missing');
  for (const re of BANNED) if (re.test(text)) issues.push(`unsupported claim: ${re.source.slice(0, 40)}`);
  if (PRICE.test(text)) issues.push('prices are not allowed in descriptions');
  // any other reference-like token (digits + caps) that is not the watch's own reference is suspicious
  const refs = text.match(/\b\d{3,5}(?:\s[A-Z0-9]{1,6}){1,8}\b/g) ?? [];
  for (const r of refs) if (!facts.reference.startsWith(r.trim()) && !r.trim().startsWith(facts.reference.split(' ')[0])) issues.push(`unknown reference "${r}"`);
  return { passed: issues.length === 0, issues };
}
