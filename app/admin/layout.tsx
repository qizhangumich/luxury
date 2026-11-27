import type { Metadata } from 'next';
import Link from 'next/link';
import { Cormorant_Garamond, Inter } from 'next/font/google';
import '../globals.css';
import { currentAdmin, hasRole } from '@/lib/server/admin';
import { logoutAction } from './actions';

const cormorant = Cormorant_Garamond({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-cormorant' });
const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = { title: 'Back office · Gulf Watch Vault', robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const me = await currentAdmin();
  const tabs: Array<[string, string, string]> = [
    ['inventory', 'Inventory & publication', 'inventory_manager'],
    ['drops', 'Daily Drops', 'inventory_manager'],
    ['crm', 'CRM & handoffs', 'sales_rep'],
    ['privacy', 'Privacy requests', 'privacy_admin'],
    ['security', 'Security', 'security_reviewer'],
  ];
  return (
    <html lang="en" dir="ltr" className={`${cormorant.variable} ${inter.variable}`}>
      <body className="theme-light">
        <header className="header" style={{ background: '#12110f', color: '#efe9df', borderColor: '#2c2822' }}>
          <div className="wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', maxWidth: 1400, height: 'auto', minHeight: 68, flexWrap: 'wrap', rowGap: 6, padding: '10px var(--gutter)' }}>
            <Link href="/admin" className="logo"><b>GWV BACK OFFICE</b><span>Restricted · audited</span></Link>
            {me && (
              <nav className="nav" style={{ display: 'flex', flexWrap: 'wrap' }}>
                {tabs.filter(([, , r]) => hasRole(me, r) || (r === 'sales_rep' && hasRole(me, 'sales_lead'))).map(([k, label]) => (
                  <Link key={k} href={`/admin?tab=${k}`} style={{ color: '#d9d0c2' }}>{label}</Link>
                ))}
                {hasRole(me, 'seo_editor') && <Link href="/admin/seo" style={{ color: '#d9d0c2' }}>SEO</Link>}
              </nav>
            )}
            {me && (
              <form action={logoutAction} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
                <span>{me.display_name} · {me.roles.join(', ')}</span>
                <button className="btn sm light">Sign out</button>
              </form>
            )}
          </div>
        </header>
        <main className="wrap" style={{ maxWidth: 1400, padding: '28px var(--gutter) 60px' }}>{children}</main>
      </body>
    </html>
  );
}
