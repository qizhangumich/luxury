import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import { Amiri, Cormorant_Garamond, IBM_Plex_Sans_Arabic, Inter, Jost } from 'next/font/google';
import '../globals.css';
import { dictionaries, dir, isLocale, LOCALES } from '@/lib/i18n';
import { Footer, Header } from '@/components/site';
import { currentCustomer } from '@/lib/server/customer';
import { env } from '@/lib/server/env';

const cormorant = Cormorant_Garamond({ subsets: ['latin'], weight: ['300', '400', '500'], variable: '--font-cormorant', display: 'swap' });
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const jost = Jost({ subsets: ['latin'], weight: ['300', '400', '500'], variable: '--font-jost', display: 'swap' });
const amiri = Amiri({ subsets: ['arabic'], weight: ['400', '700'], variable: '--font-amiri', display: 'swap' });
const plexAr = IBM_Plex_Sans_Arabic({ subsets: ['arabic'], weight: ['400', '500', '600'], variable: '--font-plex-ar', display: 'swap' });

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const d = dictionaries[locale];
  return {
    metadataBase: new URL(env.siteUrl),
    title: { default: `${d.brand} — ${d.tagline}`, template: `%s · ${d.brand}` },
    description: d.home.heroBody,
    alternates: { canonical: `/${locale}`, languages: { en: '/en', ar: '/ar', 'x-default': '/en' } },
    robots: env.isProduction ? undefined : { index: false, follow: false },
  };
}

export const viewport: Viewport = { themeColor: '#0b0a09', width: 'device-width', initialScale: 1 };

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const me = await currentCustomer();
  return (
    <html lang={locale} dir={dir(locale)} className={`${cormorant.variable} ${inter.variable} ${jost.variable} ${amiri.variable} ${plexAr.variable}`}>
      <body>
        <a href="#main" className="chip" style={{ position: 'absolute', insetInlineStart: -9999 }}>Skip to content</a>
        {!env.isProduction && <div className="demo-banner" role="note">{dictionaries[locale].demoBanner}</div>}
        <div className="announce">{dictionaries[locale].announce}</div>
        <Header locale={locale} signedIn={Boolean(me)} />
        <main id="main">{children}</main>
        <Footer locale={locale} />
      </body>
    </html>
  );
}
