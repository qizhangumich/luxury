import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { adminCall, currentAdmin, hasRole } from '@/lib/server/admin';
import { db, staffErrorMessage } from '@/lib/server/db';
import { runSeoAgent } from '@/lib/server/seo-agent';

export const dynamic = 'force-dynamic';

async function review(f: FormData) {
  'use server';
  let msg = 'Saved.';
  try {
    await adminCall('gw_admin_auth', 'select api_seo.review_draft($1,$2,$3)', [String(f.get('draft_id')), f.get('decision') === 'approve']);
  } catch (e) { msg = `Error: ${staffErrorMessage(e)}`; }
  revalidatePath('/admin/seo');
  redirect(`/admin/seo?msg=${encodeURIComponent(msg)}`);
}

async function runAgent() {
  'use server';
  const me = await currentAdmin();
  if (!hasRole(me, 'seo_editor')) redirect('/admin');
  const n = await runSeoAgent();
  redirect(`/admin/seo?msg=${encodeURIComponent(`SEO agent proposed ${n} draft(s) for review.`)}`);
}

/** SEO workspace (spec §11): published catalog + aggregated metrics only; every AI draft needs human approval. */
export default async function SeoPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const me = await currentAdmin();
  if (!me) redirect('/admin');
  if (!hasRole(me, 'seo_editor')) return <p>Forbidden.</p>;
  const { msg } = await searchParams;
  const d = await db();
  const metrics = await d.as('gw_seo', (q) => q.query<{ day: string; path: string; event: string; count: string }>('select * from api_seo.metrics($1)', [30]));
  const drafts = await adminCall<{ draft_id: string; public_watch_id: string; field: string; current_value: string | null; proposed_value: string;
    rationale: string | null; validation: { passed?: boolean; issues?: string[] }; status: string }>('gw_admin_auth', 'select * from api_seo.list_drafts($1)');
  const totals = new Map<string, number>();
  for (const m of metrics) totals.set(`${m.path} · ${m.event}`, (totals.get(`${m.path} · ${m.event}`) ?? 0) + Number(m.count));

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      {msg && <p className={`alert ${msg.startsWith('Error') ? 'err' : 'ok'}`}>{msg}</p>}
      <div className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="display" style={{ fontSize: 34 }}>SEO</h1>
          <p className="small muted">The SEO agent reads only the published catalog and aggregated, identifier-free counters. It cannot query customer or commercial data. Drafts are validated against catalog facts and require approval.</p>
        </div>
        <form action={runAgent}><button className="btn sm">Run SEO agent</button></form>
      </div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Path · event (30 days)</th><th>Count</th></tr></thead>
        <tbody>{[...totals].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{v}</td></tr>)}</tbody>
      </table></div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Watch / field</th><th>Current</th><th>Proposed</th><th>Validation</th><th></th></tr></thead>
        <tbody>{drafts.map((x) => (
          <tr key={x.draft_id}>
            <td className="num">{x.public_watch_id}<div className="small muted">{x.field}</div></td>
            <td className="small" style={{ maxWidth: 280 }} dir={x.field.endsWith('_ar') ? 'rtl' : 'ltr'}>{x.current_value}</td>
            <td className="small" style={{ maxWidth: 320 }} dir={x.field.endsWith('_ar') ? 'rtl' : 'ltr'}>{x.proposed_value}<div className="muted">{x.rationale}</div></td>
            <td className="small">{x.validation.passed ? '✓ facts match catalog' : `✗ ${(x.validation.issues ?? []).join('; ')}`}</td>
            <td>{x.status === 'pending' ? (
              <form action={review} style={{ display: 'flex', gap: 6 }}>
                <input type="hidden" name="draft_id" value={x.draft_id} />
                <button name="decision" value="approve" className="btn sm" disabled={!x.validation.passed}>Approve</button>
                <button name="decision" value="reject" className="btn sm ghost">Reject</button>
              </form>
            ) : x.status}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}
