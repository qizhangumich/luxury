import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { db } from './db';
import { env } from './env';
import { log } from './log';
import { SPEC_GROUPS, SPEC_LABELS, factualDescription, type Specs } from '../specs';
import { validateSeoDraft } from '../seo-validate';

/**
 * SEO Agent (spec §11). Runs as gw_seo: it can read the published catalog and
 * aggregated metrics, and propose drafts. It has no path to customer or
 * commercial data, and cannot publish — an seo_editor approves each draft.
 */
interface Row { public_watch_id: string; reference: string; collection: string | null; description_en: string; description_ar: string; specs: Specs }

function factsFor(w: Row) {
  const allowed: string[] = [];
  for (const g of SPEC_GROUPS) for (const v of w.specs[g] ?? []) {
    const l = SPEC_LABELS[g]?.[v];
    if (l) allowed.push(l.en, l.ar);
  }
  return { reference: w.reference, collection: w.collection, allowedTerms: allowed };
}

async function draftWithClaude(w: Row, lang: 'en' | 'ar'): Promise<string | null> {
  if (!env.anthropicConfigured) return null;
  const facts = factsFor(w);
  const res = await new Anthropic().beta.messages.create({
    model: env.aiModel,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    max_tokens: 2000,
    output_config: { effort: 'low' },
    system: 'You write factual product descriptions for a luxury watch reseller. Use ONLY the facts provided. No prices, no ratings or reviews, no claims about authorised dealership, warranty, box/papers, condition, year or rarity. 60-110 words. Output the description text only.',
    messages: [{
      role: 'user',
      content: `Language: ${lang === 'ar' ? 'Modern Standard Arabic suitable for GCC readers' : 'British English'}\nBrand: Franck Muller\nCollection (provisional): ${w.collection ?? 'unknown'}\nReference: ${w.reference}\nSpecifications from the reference-code key: ${facts.allowedTerms.filter((_, i) => i % 2 === (lang === 'ar' ? 1 : 0)).join('; ') || 'none decoded'}\nRequired: mention the reference exactly as written and that specifications are confirmed for the individual piece before sale.`,
    }],
  });
  if (res.stop_reason === 'refusal') return null;
  return res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('').trim() || null;
}

export async function runSeoAgent(limit = 10): Promise<number> {
  const d = await db();
  const rows = await d.as('gw_seo', (q) => q.query<Row>(
    'select public_watch_id, reference, collection, description_en, description_ar, specs from api_seo.published_catalog() limit $1', [limit]));
  let n = 0;
  for (const w of rows) {
    for (const lang of ['en', 'ar'] as const) {
      let proposed: string | null = null;
      try { proposed = await draftWithClaude(w, lang); } catch (e) { log.error('seo_draft_failed', e); }
      const rationale = proposed ? 'AI draft from catalog facts' : 'Deterministic factual template';
      proposed ??= factualDescription(w.collection, w.reference, w.specs, lang);
      const current = lang === 'ar' ? w.description_ar : w.description_en;
      if (proposed === current) continue;
      const validation = validateSeoDraft(proposed, factsFor(w));
      await d.as('gw_seo', (q) => q.query('select api_seo.propose_draft($1,$2,$3,$4,$5)',
        [w.public_watch_id, `description_${lang}`, proposed, rationale, JSON.stringify(validation)]));
      n++;
    }
  }
  return n;
}
