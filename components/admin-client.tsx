'use client';

import { useActionState } from 'react';
import { revealAction } from '@/app/admin/actions';

/** Purpose-bound, audited contact reveal. Values exist only in this response's client state. */
export function RevealForm({ caseId }: { caseId: string }) {
  const [state, action, pending] = useActionState(revealAction, {});
  return (
    <form action={action} style={{ display: 'grid', gap: 6, minWidth: 220 }}>
      <input type="hidden" name="case_id" value={caseId} />
      <input className="input" name="purpose" placeholder="Purpose (e.g. confirm payment call)" required minLength={5} style={{ minHeight: 36 }} />
      <button className="btn sm ghost" disabled={pending}>Reveal contact (audited)</button>
      {state.error && <span className="small" style={{ color: 'var(--danger)' }}>{state.error === 'reauthentication required' ? 'Re-authenticate first (top of page).' : state.error}</span>}
      {state.phone && <span className="small"><b>{state.name}</b> · <span className="num">{state.phone}</span></span>}
    </form>
  );
}
