import { notFound } from 'next/navigation';
import { Inter } from 'next/font/google';
import '../globals.css';
import { env } from '@/lib/server/env';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata = { title: 'Dev tools · Gulf Watch Vault', robots: { index: false, follow: false } };

/** Local development tools. Hard 404 in production. */
export default function DevLayout({ children }: { children: React.ReactNode }) {
  if (env.isProduction) notFound();
  return (
    <html lang="en" className={inter.variable}>
      <body className="theme-light">
        <div className="demo-banner">DEV TOOLS — local only, synthetic data only. This route returns 404 in production.</div>
        <main className="wrap" style={{ padding: '28px var(--gutter) 60px', maxWidth: 1100 }}>{children}</main>
      </body>
    </html>
  );
}
