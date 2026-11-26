'use server';

import { redirect } from 'next/navigation';
import { adminCall, login, logout, reauthenticate } from '@/lib/server/admin';
import { staffErrorMessage } from '@/lib/server/db';
import { decrypt, encrypt, phoneLookup } from '@/lib/server/crypto';
import { toE164 } from '@/lib/server/redact';
import { factualDescription, factualTitle, EVIDENCE_TIER_LABEL, type Specs } from '@/lib/specs';
import { log } from '@/lib/server/log';

/** Back-office server actions. Every DB call re-validates the MFA session + role in SQL. */

const s = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const back = (tab: string, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams({ tab, ...extra });
  return `/admin?${p.toString()}`;
};

async function guarded(tab: string, extra: Record<string, string>, fn: () => Promise<string | void>) {
  let msg: string;
  try {
    msg = (await fn()) || 'Saved.';
  } catch (e) {
    log.error('admin_action_failed', e, { tab });
    msg = `Error: ${staffErrorMessage(e)}`;
  }
  redirect(back(tab, { ...extra, msg }));
}

// ------------------------------------------------------------------ auth
export async function loginAction(f: FormData) {
  const r = await login(s(f, 'email'), s(f, 'password'), s(f, 'code'));
  redirect(r.ok ? '/admin' : `/admin?err=${encodeURIComponent(r.error ?? 'Login failed')}`);
}
export async function logoutAction() {
  await logout();
  redirect('/admin');
}
export async function reauthAction(f: FormData) {
  const ok = await reauthenticate(s(f, 'password'), s(f, 'code'));
  const ret = s(f, 'return') || '/admin';
  const sep = ret.includes('?') ? '&' : '?';
  redirect(ret.startsWith('/admin') ? `${ret}${sep}msg=${encodeURIComponent(ok ? 'Re-authenticated for 10 minutes.' : 'Re-authentication failed.')}` : '/admin');
}

// ------------------------------------------------------------------ inventory
export async function checksAction(f: FormData) {
  const item = s(f, 'item');
  await guarded('inventory', { item }, async () => {
    await adminCall('gw_inventory', 'select api_inventory.update_checks($1,$2,$3,$4,$5,$6,$7)', [
      item, f.get('merch') === 'on', f.get('auth') === 'on', f.get('available') === 'on', s(f, 'image_qa') || null, s(f, 'notes') || null,
    ]);
  });
}

export async function approvePriceAction(f: FormData) {
  const item = s(f, 'item');
  await guarded('inventory', { item }, async () => {
    const [r] = await adminCall<{ status: string; offer_price_aed: string | null }>('gw_pricing',
      'select * from api_pricing.approve_reference_price($1,$2,$3,$4,$5,$6,$7)',
      [item, Number(s(f, 'reference_price')), s(f, 'currency'), s(f, 'evidence_url'), s(f, 'evidence_label'), s(f, 'note') || null]);
    return r.status === 'approved'
      ? `Approved. Drop price AED ${Number(r.offer_price_aed).toLocaleString('en')}.`
      : 'Not approved: the 2.8 price would fall below the internal floor. This watch is not eligible for a Drop at this reference.';
  });
}

export async function publishAction(f: FormData) {
  const item = s(f, 'item');
  await guarded('inventory', { item }, async () => {
    const [d] = await adminCall<{ reference: string; collection_en: string | null; specs: Specs; evidence_tier: string }>('gw_inventory',
      'select * from api_inventory.draft_detail($1, $2)', [item]);
    const tier = EVIDENCE_TIER_LABEL[d.evidence_tier] ?? EVIDENCE_TIER_LABEL.D;
    const [r] = await adminCall<{ id: string }>('gw_inventory', 'select api_inventory.publish($1,$2,$3,$4,$5,$6,$7) as id', [
      item,
      s(f, 'title_en') || factualTitle(d.collection_en, d.reference, 'en'),
      s(f, 'title_ar') || factualTitle(d.collection_en, d.reference, 'ar'),
      s(f, 'description_en') || factualDescription(d.collection_en, d.reference, d.specs, 'en'),
      s(f, 'description_ar') || factualDescription(d.collection_en, d.reference, d.specs, 'ar'),
      `${tier.ar}. لم يُعتمد المرجع الكامل لهذه القطعة من العلامة التجارية بعد.`,
    ]);
    return `Published as ${r.id}.`;
  });
}

export async function unpublishAction(f: FormData) {
  const item = s(f, 'item');
  await guarded('inventory', { item }, async () => {
    await adminCall('gw_inventory', 'select api_inventory.unpublish($1,$2)', [s(f, 'public_watch_id')]);
    return 'Unpublished.';
  });
}

// ------------------------------------------------------------------ drops
export async function scheduleDropAction(f: FormData) {
  await guarded('drops', {}, async () => {
    await adminCall('gw_inventory', 'select api_inventory.schedule_drop($1,$2,$3,$4)', [s(f, 'public_watch_id'), s(f, 'date'), Number(s(f, 'hold') || 30)]);
    return 'Drop scheduled for 20:00 GST.';
  });
}
export async function cancelDropAction(f: FormData) {
  await guarded('drops', {}, async () => {
    await adminCall('gw_inventory', 'select api_inventory.cancel_drop($1,$2)', [s(f, 'drop_id')]);
    return 'Drop cancelled.';
  });
}

// ------------------------------------------------------------------ CRM
export async function claimCaseAction(f: FormData) {
  await guarded('crm', {}, async () => { await adminCall('gw_crm', 'select api_crm.claim_case($1,$2)', [s(f, 'case_id')]); return 'Case assigned to you.'; });
}
export async function closeCaseAction(f: FormData) {
  await guarded('crm', {}, async () => { await adminCall('gw_crm', 'select api_crm.close_case($1,$2)', [s(f, 'case_id')]); return 'Case closed.'; });
}
export async function quoteAction(f: FormData) {
  await guarded('crm', {}, async () => {
    await adminCall('gw_crm', 'select api_crm.issue_quote($1,$2,$3,$4)', [s(f, 'reservation_id'), Number(s(f, 'price')), Number(s(f, 'hours') || 24)]);
    return 'Quotation issued; hold extended to the quotation expiry.';
  });
}
export async function confirmPaymentAction(f: FormData) {
  await guarded('crm', {}, async () => {
    const [r] = await adminCall<{ id: string }>('gw_crm', 'select api_crm.confirm_payment($1,$2,$3) as id',
      [s(f, 'reservation_id'), encrypt(s(f, 'payment_reference'))]);
    return `Payment confirmed. Order ${r.id.slice(0, 8)} created; watch marked SOLD.`;
  });
}

/** Contact reveal: returns decrypted values ONCE in the redirect-free response of this request. */
export async function revealAction(_prev: unknown, f: FormData): Promise<{ name?: string; phone?: string; error?: string }> {
  try {
    const [r] = await adminCall<{ name_ct: Uint8Array; phone_ct: Uint8Array }>('gw_crm', 'select * from api_crm.reveal_contact($1,$2,$3)',
      [s(f, 'case_id'), s(f, 'purpose')]);
    if (!r) return { error: 'Forbidden: case not assigned to you (attempt audited).' };
    return { name: decrypt(r.name_ct) ?? '—', phone: decrypt(r.phone_ct) ?? '—' };
  } catch (e) {
    return { error: staffErrorMessage(e) };
  }
}

// ------------------------------------------------------------------ privacy
export async function privacyLookupAction(f: FormData) {
  let customer = '';
  await guarded('privacy', {}, async () => {
    const e164 = toE164(s(f, 'phone'), (s(f, 'region') || 'AE') as never);
    if (!e164) throw Object.assign(new Error('Invalid number'), { code: '22023' });
    const [r] = await adminCall<{ id: string | null }>('gw_privacy', 'select api_privacy.find_customer($1,$2,$3) as id',
      [phoneLookup(e164), s(f, 'purpose')]);
    if (!r.id) return 'No customer found for that number.';
    customer = r.id;
    const [req] = await adminCall<{ id: string }>('gw_privacy', 'select api_privacy.open_request($1,$2,$3,$4) as id',
      [r.id, s(f, 'kind'), s(f, 'via') || 'whatsapp']);
    return `Request ${req.id} opened for customer ${customer.slice(0, 8)}… (${s(f, 'kind')}).`;
  });
}

export async function privacyExecuteAction(f: FormData) {
  await guarded('privacy', {}, async () => {
    const op = s(f, 'op');
    if (op === 'erase') {
      await adminCall('gw_privacy', 'select api_privacy.erase_customer($1,$2,$3)', [s(f, 'customer_id'), s(f, 'request_id')]);
      return 'Customer data crypto-shredded; pseudonymous order records retained where legally required.';
    }
    const [r] = await adminCall<{ j: Record<string, unknown> }>('gw_privacy', 'select api_privacy.export_customer($1,$2,$3) as j',
      [s(f, 'customer_id'), s(f, 'request_id')]);
    const j = r.j as { identity?: { name_ct?: string }; contact?: { phone_ct?: string } };
    const name = j.identity?.name_ct ? decrypt(Buffer.from(j.identity.name_ct, 'base64')) : null;
    const phone = j.contact?.phone_ct ? decrypt(Buffer.from(j.contact.phone_ct, 'base64')) : null;
    // Export is prepared for secure delivery to the data subject; here we only confirm it was generated.
    return `Access export generated (${name ? 'name' : 'no name'}, ${phone ? 'phone' : 'no phone'}, ${Array.isArray((r.j as { consents?: unknown[] }).consents) ? (r.j as { consents: unknown[] }).consents.length : 0} consent records). Deliver via the secure channel.`;
  });
}
