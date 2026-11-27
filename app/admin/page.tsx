import Link from 'next/link';
import { adminCall, currentAdmin, hasRole, type Admin } from '@/lib/server/admin';
import { db } from '@/lib/server/db';
import { factualDescription, factualTitle, specLabel, SPEC_GROUPS, type Specs } from '@/lib/specs';
import {
  approvePriceAction, cancelDropAction, checksAction, claimCaseAction, closeCaseAction, confirmPaymentAction, loginAction,
  privacyExecuteAction, privacyLookupAction, publishAction, quoteAction, reauthAction, scheduleDropAction, unpublishAction,
} from './actions';
import { RevealForm } from '@/components/admin-client';

export const dynamic = 'force-dynamic';

type SP = Promise<Record<string, string | undefined>>;

export default async function AdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const me = await currentAdmin();
  if (!me) return <Login err={sp.err} />;
  const tab = sp.tab ?? defaultTab(me);
  return (
    <div style={{ display: 'grid', gap: 24 }}>
      {sp.msg && <p className={`alert ${sp.msg.startsWith('Error') || sp.msg.startsWith('Not approved') ? 'err' : 'ok'}`}>{sp.msg}</p>}
      <Reauth me={me} returnTo={`/admin?tab=${tab}${sp.item ? `&item=${sp.item}` : ''}`} />
      {tab === 'inventory' && hasRole(me, 'inventory_manager') && (sp.item ? <ItemDetail me={me} item={sp.item} /> : <Inventory q={sp.q} page={Number(sp.page ?? 0)} />)}
      {tab === 'drops' && hasRole(me, 'inventory_manager') && <Drops />}
      {tab === 'crm' && (hasRole(me, 'sales_rep') || hasRole(me, 'sales_lead')) && <Crm me={me} />}
      {tab === 'privacy' && hasRole(me, 'privacy_admin') && <Privacy />}
      {tab === 'security' && hasRole(me, 'security_reviewer') && <Security />}
    </div>
  );
}

function defaultTab(me: Admin) {
  if (hasRole(me, 'inventory_manager')) return 'inventory';
  if (hasRole(me, 'sales_rep') || hasRole(me, 'sales_lead')) return 'crm';
  if (hasRole(me, 'privacy_admin')) return 'privacy';
  return 'security';
}

function Login({ err }: { err?: string }) {
  return (
    <form action={loginAction} className="panel" style={{ maxWidth: 420, margin: '40px auto' }}>
      <h1 className="display" style={{ fontSize: 34 }}>Back office</h1>
      <p className="small muted">Password + authenticator code (MFA required). All access is audited.</p>
      {err && <p className="alert err">{err}</p>}
      <div className="field"><label>Email</label><input className="input" name="email" type="email" autoComplete="username" required /></div>
      <div className="field"><label>Password</label><input className="input" name="password" type="password" autoComplete="current-password" required /></div>
      <div className="field"><label>Authenticator code</label><input className="input num" name="code" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required /></div>
      <button className="btn">Sign in</button>
    </form>
  );
}

function Reauth({ me, returnTo }: { me: Admin; returnTo: string }) {
  const fresh = Date.now() - new Date(me.reauth_at).getTime() < 10 * 60_000;
  return (
    <details className="panel" style={{ padding: '12px 18px' }}>
      <summary className="small" style={{ cursor: 'pointer' }}>
        Sensitive actions (contact reveal, costs, payment confirmation, privacy exports) require recent re-authentication — {fresh ? <b style={{ color: 'var(--ok)' }}>fresh</b> : <b>expired</b>}
      </summary>
      <form action={reauthAction} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <input type="hidden" name="return" value={returnTo} />
        <input className="input" name="password" type="password" placeholder="Password" required style={{ maxWidth: 220 }} />
        <input className="input num" name="code" placeholder="MFA code" pattern="\d{6}" required style={{ maxWidth: 140 }} />
        <button className="btn sm">Re-authenticate</button>
      </form>
    </details>
  );
}

// ------------------------------------------------------------------ inventory
interface DraftRow { item_id: string; reference: string; collection_en: string | null; collection_confidence: string; specs: Specs;
  evidence_tier: string; image_flags: string[]; image_qa: string; check_merchandise: boolean; check_authenticity: boolean;
  check_available: boolean; has_price_approval: boolean; public_watch_id: string | null; stock_status: string; total: string }

async function Inventory({ q, page }: { q?: string; page: number }) {
  const rows = await adminCall<DraftRow>('gw_inventory', 'select * from api_inventory.list_drafts($1,$2,$3,$4)', [q || null, 50, page * 50]);
  const total = Number(rows[0]?.total ?? 0);
  const yes = (b: boolean) => (b ? '✓' : '·');
  return (
    <section style={{ display: 'grid', gap: 16 }}>
      <div className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="display" style={{ fontSize: 34 }}>Inventory & publication gate</h1>
          <p className="small muted">A watch is published only when merchandise, authenticity evidence, availability, image QA and an approved, evidenced price (passing the internal floor) are all complete. Serials, costs and supplier data are not shown here.</p>
        </div>
        <form style={{ display: 'flex', gap: 8 }}>
          <input type="hidden" name="tab" value="inventory" />
          <input className="input" name="q" defaultValue={q} placeholder="Search reference / collection" />
          <button className="btn sm">Search</button>
        </form>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Reference</th><th>Collection</th><th>Evidence</th><th>Image</th><th>Merch</th><th>Auth</th><th>Avail</th><th>Price</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.item_id}>
                <td><Link href={`/admin?tab=inventory&item=${r.item_id}`} style={{ textDecoration: 'underline' }} className="num">{r.reference}</Link></td>
                <td>{r.collection_en ?? '—'} <span className="small muted">({r.collection_confidence})</span></td>
                <td>{r.evidence_tier}</td>
                <td><span className={`tag ${r.image_qa === 'approved' ? 'gold' : 'muted'}`}>{r.image_qa}</span>
                  {r.image_flags.length > 0 && <div className="small muted">{r.image_flags.filter((f) => f !== 'needs_real_world_photography').join(', ')}</div>}</td>
                <td>{yes(r.check_merchandise)}</td><td>{yes(r.check_authenticity)}</td><td>{yes(r.check_available)}</td>
                <td>{yes(r.has_price_approval)}</td>
                <td>{r.public_watch_id ? <span className="tag gold">published</span> : <span className="tag muted">draft</span>} <span className="small muted">{r.stock_status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }} className="small">
        {page > 0 && <Link className="btn sm ghost" href={`/admin?tab=inventory&page=${page - 1}${q ? `&q=${encodeURIComponent(q)}` : ''}`}>Previous</Link>}
        <span className="muted">{page * 50 + 1}–{Math.min(total, page * 50 + 50)} of {total}</span>
        {(page + 1) * 50 < total && <Link className="btn sm ghost" href={`/admin?tab=inventory&page=${page + 1}${q ? `&q=${encodeURIComponent(q)}` : ''}`}>Next</Link>}
      </div>
    </section>
  );
}

interface Detail extends DraftRow { evidence_summary_en: string; evidence_urls: string[]; reviewer_notes: string | null; approval_status: string | null;
  offer_price_aed: string | null; reference_price_aed: string | null; evidence_label: string | null }

async function ItemDetail({ me, item }: { me: Admin; item: string }) {
  const [d] = await adminCall<Detail>('gw_inventory', 'select * from api_inventory.draft_detail($1,$2)', [item]);
  if (!d) return <p>Not found.</p>;
  return (
    <section style={{ display: 'grid', gap: 20 }}>
      <Link href="/admin?tab=inventory" className="small">← Inventory</Link>
      <h1 className="display num" style={{ fontSize: 34 }}>{d.reference}</h1>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 20 }}>
        <div className="panel">
          <span className="kicker">Visual QA — original vs derivative</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
            <figure style={{ margin: 0 }}><img src={`/admin/media/${d.item_id}/source`} alt="Original from FM+336.pdf" style={{ width: '100%', background: '#fff', border: '1px solid var(--line)' }} /><figcaption className="small muted">Original (FM+336.pdf)</figcaption></figure>
            <figure style={{ margin: 0 }}><img src={`/admin/media/${d.item_id}/tile`} alt="Studio derivative" style={{ width: '100%', background: 'var(--tile)', border: '1px solid var(--line)' }} /><figcaption className="small muted">Studio derivative as published (background removed, framed). Check: dial, hands, numerals, case, gold tone, diamonds, logo, strap unchanged; no label or price visible.</figcaption></figure>
          </div>
          {d.image_flags.length > 0 && <p className="small">Flags: {d.image_flags.join(', ')}</p>}
          <p className="small muted">Approve only if the dial, hands, numerals, case, gems, logo and strap are identical. Ambiguous, shared or low-resolution images need real-world photography.</p>
        </div>
        <div className="panel">
          <span className="kicker">Decoded specification (code key)</span>
          <dl className="specs" style={{ marginTop: 10 }}>
            {SPEC_GROUPS.map((g) => (d.specs[g]?.length ? [<dt key={g}>{g}</dt>, <dd key={`${g}v`}>{d.specs[g]!.map((v) => specLabel(g, v, 'en')).join(', ')}</dd>] : null))}
            <dt>undecoded</dt><dd className="num">{(d.specs.undecoded ?? []).join(' ') || '—'}</dd>
            <dt>evidence</dt><dd>{d.evidence_tier}: {d.evidence_summary_en}<br />{d.evidence_urls.map((u) => <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="small" style={{ textDecoration: 'underline', display: 'block', wordBreak: 'break-all' }}>{u}</a>)}</dd>
          </dl>
        </div>
      </div>

      <form action={checksAction} className="panel" style={{ display: 'grid', gap: 10 }}>
        <span className="kicker">Publication checks</span>
        <input type="hidden" name="item" value={d.item_id} />
        <label className="check"><input type="checkbox" name="merch" defaultChecked={d.check_merchandise} /> Merchandise: condition, completeness and accessories verified on the physical piece</label>
        <label className="check"><input type="checkbox" name="auth" defaultChecked={d.check_authenticity} /> Authenticity evidence sufficient to sell (case back / papers / service centre)</label>
        <label className="check"><input type="checkbox" name="available" defaultChecked={d.check_available} /> Physically available to sell and ship from Hong Kong</label>
        <div className="field"><label>Image QA</label>
          <select className="input" name="image_qa" defaultValue={d.image_qa}>
            {['pending', 'approved', 'rejected', 'needs_photography'].map((v) => <option key={v}>{v}</option>)}
          </select></div>
        <div className="field"><label>Reviewer notes (no personal data)</label><textarea className="input" name="notes" defaultValue={d.reviewer_notes ?? ''} rows={2} /></div>
        <button className="btn sm" style={{ justifySelf: 'start' }}>Save checks</button>
      </form>

      {hasRole(me, 'finance_manager') && (
        <form action={approvePriceAction} className="panel" style={{ display: 'grid', gap: 10 }}>
          <span className="kicker">Reference price approval (finance)</span>
          <p className="small muted" style={{ margin: 0 }}>Enter a <b>verified</b> reference retail price with public evidence (brand price list, authorised retailer listing). The supplier list price in the source PDF is not evidence of MSRP. Drop price = 28% of the reference; approvals that would breach the internal floor are rejected automatically.</p>
          {d.approval_status && <p className="alert ok">Current approval: reference AED {Number(d.reference_price_aed).toLocaleString('en')} → Drop AED {Number(d.offer_price_aed).toLocaleString('en')} ({d.evidence_label})</p>}
          <input type="hidden" name="item" value={d.item_id} />
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
            <div className="field"><label>Reference retail price</label><input className="input num" name="reference_price" type="number" min="1" step="1" required /></div>
            <div className="field"><label>Currency</label><select className="input" name="currency"><option>AED</option><option>USD</option><option>HKD</option></select></div>
          </div>
          <div className="field"><label>Evidence URL (https)</label><input className="input" name="evidence_url" type="url" pattern="https://.*" required /></div>
          <div className="field"><label>Evidence label (shown to customers)</label><input className="input" name="evidence_label" required minLength={5} placeholder="e.g. Brand boutique price list, Dubai, 2026" /></div>
          <div className="field"><label>Internal note</label><input className="input" name="note" /></div>
          <button className="btn sm" style={{ justifySelf: 'start' }}>Approve price</button>
        </form>
      )}

      {d.public_watch_id ? (
        <form action={unpublishAction} className="panel">
          <input type="hidden" name="item" value={d.item_id} /><input type="hidden" name="public_watch_id" value={d.public_watch_id} />
          <p>Published as <b>{d.public_watch_id}</b>.</p>
          <button className="btn sm ghost">Unpublish</button>
        </form>
      ) : (
        <form action={publishAction} className="panel" style={{ display: 'grid', gap: 10 }}>
          <span className="kicker">Publish (all gates enforced in the database)</span>
          <input type="hidden" name="item" value={d.item_id} />
          <div className="field"><label>Title (EN)</label><input className="input" name="title_en" defaultValue={factualTitle(d.collection_en, d.reference, 'en')} /></div>
          <div className="field"><label>Title (AR)</label><input className="input" name="title_ar" dir="rtl" defaultValue={factualTitle(d.collection_en, d.reference, 'ar')} /></div>
          <div className="field"><label>Description (EN)</label><textarea className="input" name="description_en" rows={3} defaultValue={factualDescription(d.collection_en, d.reference, d.specs, 'en')} /></div>
          <div className="field"><label>Description (AR)</label><textarea className="input" name="description_ar" rows={3} dir="rtl" defaultValue={factualDescription(d.collection_en, d.reference, d.specs, 'ar')} /></div>
          <button className="btn sm" style={{ justifySelf: 'start' }}>Publish</button>
        </form>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ drops
async function Drops() {
  const drops = await adminCall<{ drop_id: string; drop_date: string; public_watch_id: string; reference: string; opens_at: string; state: string; entries: string; waitlisted: string }>(
    'gw_inventory', 'select * from api_inventory.list_drops($1)');
  const published = await (await db()).as('gw_web', (q) => q.query<{ public_watch_id: string; reference: string }>(
    'select public_watch_id, reference from public_catalog.watches_public where is_available order by reference'));
  return (
    <section style={{ display: 'grid', gap: 18 }}>
      <h1 className="display" style={{ fontSize: 34 }}>Daily Drops</h1>
      <form action={scheduleDropAction} className="panel" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
        <div className="field" style={{ margin: 0 }}><label>Published watch</label>
          <select className="input" name="public_watch_id" required>{published.map((p) => <option key={p.public_watch_id} value={p.public_watch_id}>{p.reference} ({p.public_watch_id})</option>)}</select></div>
        <div className="field" style={{ margin: 0 }}><label>Date (opens 20:00 GST)</label><input className="input" type="date" name="date" required /></div>
        <div className="field" style={{ margin: 0 }}><label>Hold minutes</label><input className="input num" type="number" name="hold" defaultValue={30} min={5} max={240} /></div>
        <button className="btn sm">Schedule</button>
      </form>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Date</th><th>Watch</th><th>State</th><th>Registered</th><th>Wait-list</th><th></th></tr></thead>
        <tbody>{drops.map((d) => (
          <tr key={d.drop_id}><td className="num">{d.drop_date}</td><td className="num">{d.reference}</td><td>{d.state}</td><td>{d.entries}</td><td>{d.waitlisted}</td>
            <td>{d.state === 'scheduled' && <form action={cancelDropAction}><input type="hidden" name="drop_id" value={d.drop_id} /><button className="btn sm ghost">Cancel</button></form>}</td></tr>
        ))}</tbody>
      </table></div>
      <p className="small muted">Counts are real database rows; nothing on the public site shows fabricated registrations or urgency.</p>
    </section>
  );
}

// ------------------------------------------------------------------ CRM
async function Crm({ me }: { me: Admin }) {
  const cases = await adminCall<{ case_id: string; kind: string; reason_code: string; summary_redacted: string | null; public_watch_id: string | null;
    reservation_id: string | null; reservation_status: string | null; status: string; assigned_to_me: boolean; phone_masked: string; language: string; region: string; created_at: string }>(
    'gw_crm', 'select * from api_crm.my_cases($1)');
  const lead = hasRole(me, 'sales_lead') || hasRole(me, 'finance_manager');
  return (
    <section style={{ display: 'grid', gap: 18 }}>
      <h1 className="display" style={{ fontSize: 34 }}>CRM & human handoffs</h1>
      <p className="small muted">You see your assigned cases and the unassigned queue. Contacts are masked; a full reveal requires assignment, a stated purpose and re-authentication, and is audited. AI handoffs carry only a redacted summary.</p>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Created</th><th>Case</th><th>Summary (redacted)</th><th>Customer</th><th>Reservation</th><th>Actions</th></tr></thead>
        <tbody>{cases.map((c) => (
          <tr key={c.case_id}>
            <td className="num small">{new Date(c.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Dubai' })}</td>
            <td>{c.kind}<div className="small muted">{c.reason_code}</div>{c.public_watch_id && <div className="small num">{c.public_watch_id}</div>}</td>
            <td style={{ maxWidth: 320 }}>{c.summary_redacted ?? '—'}</td>
            <td className="num">{c.phone_masked}<div className="small muted">{c.region} · {c.language}</div></td>
            <td>{c.reservation_status ?? '—'}</td>
            <td style={{ display: 'grid', gap: 8 }}>
              {!c.assigned_to_me && <form action={claimCaseAction}><input type="hidden" name="case_id" value={c.case_id} /><button className="btn sm">Assign to me</button></form>}
              {c.assigned_to_me && <RevealForm caseId={c.case_id} />}
              {c.assigned_to_me && c.reservation_id && (c.reservation_status === 'held' || c.reservation_status === 'quoted') && (
                <form action={quoteAction} style={{ display: 'flex', gap: 6 }}>
                  <input type="hidden" name="reservation_id" value={c.reservation_id} />
                  <input className="input num" name="price" type="number" placeholder="AED (approved price)" required style={{ minHeight: 36, maxWidth: 150 }} />
                  <input className="input num" name="hours" type="number" defaultValue={24} min={1} max={72} style={{ minHeight: 36, maxWidth: 70 }} />
                  <button className="btn sm ghost">Quote</button>
                </form>
              )}
              {lead && c.reservation_id && c.reservation_status === 'quoted' && (
                <form action={confirmPaymentAction} style={{ display: 'flex', gap: 6 }}>
                  <input type="hidden" name="reservation_id" value={c.reservation_id} />
                  <input className="input" name="payment_reference" placeholder="Payment reference" required style={{ minHeight: 36 }} />
                  <button className="btn sm gold">Confirm payment</button>
                </form>
              )}
              {c.assigned_to_me && <form action={closeCaseAction}><input type="hidden" name="case_id" value={c.case_id} /><button className="btn sm ghost">Close</button></form>}
            </td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

// ------------------------------------------------------------------ privacy
function Privacy() {
  return (
    <section style={{ display: 'grid', gap: 18, maxWidth: 760 }}>
      <h1 className="display" style={{ fontSize: 34 }}>Privacy requests</h1>
      <form action={privacyLookupAction} className="panel" style={{ display: 'grid', gap: 10 }}>
        <span className="kicker">1 · Verify identity, then open a request</span>
        <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 10 }}>
          <select className="input" name="region">{['AE', 'SA', 'QA', 'KW', 'BH', 'OM'].map((r) => <option key={r}>{r}</option>)}</select>
          <input className="input num" name="phone" placeholder="WhatsApp number" required />
        </div>
        <select className="input" name="kind">{['access', 'correction', 'deletion', 'marketing_withdrawal', 'objection'].map((k) => <option key={k}>{k}</option>)}</select>
        <input className="input" name="purpose" placeholder="Purpose / ticket reference" required minLength={5} />
        <button className="btn sm" style={{ justifySelf: 'start' }}>Look up & open request</button>
      </form>
      <form action={privacyExecuteAction} className="panel" style={{ display: 'grid', gap: 10 }}>
        <span className="kicker">2 · Fulfil (requires re-authentication)</span>
        <input className="input num" name="customer_id" placeholder="Customer id" required />
        <input className="input num" name="request_id" placeholder="Request id" required />
        <select className="input" name="op"><option value="export">Access export</option><option value="erase">Erase (crypto-shred)</option></select>
        <button className="btn sm" style={{ justifySelf: 'start' }}>Execute</button>
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ security
async function Security() {
  const events = await adminCall<{ kind: string; severity: string; last_24h: string; last_at: string }>('gw_admin_auth', 'select * from api_admin.security_overview($1)');
  const audit = await adminCall<{ at: string; actor_type: string; actor_id: string | null; action: string; target_type: string | null; outcome: string }>(
    'gw_admin_auth', 'select * from api_admin.audit_tail($1,$2)', [60]);
  const [chain] = await (await db()).as('gw_auditor', (q) => q.query<{ ok: boolean; first_bad_id: string | null }>('select * from security.verify_audit_chain()'));
  return (
    <section style={{ display: 'grid', gap: 18 }}>
      <h1 className="display" style={{ fontSize: 34 }}>Security</h1>
      <p className={`alert ${chain.ok ? 'ok' : 'err'}`}>Audit hash chain: {chain.ok ? 'intact' : `BROKEN at #${chain.first_bad_id}`}</p>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Event (7 days)</th><th>Severity</th><th>Count</th><th>Last</th></tr></thead>
        <tbody>{events.map((e) => <tr key={e.kind + e.severity}><td>{e.kind}</td><td>{e.severity}</td><td>{e.last_24h}</td><td className="num small">{new Date(e.last_at).toISOString()}</td></tr>)}</tbody>
      </table></div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>At</th><th>Actor</th><th>Action</th><th>Target</th><th>Outcome</th></tr></thead>
        <tbody>{audit.map((a, i) => <tr key={i}><td className="num small">{new Date(a.at).toISOString()}</td><td className="small">{a.actor_type}:{a.actor_id?.slice(0, 8) ?? '—'}</td><td>{a.action}</td><td>{a.target_type ?? '—'}</td><td>{a.outcome}</td></tr>)}</tbody>
      </table></div>
    </section>
  );
}
