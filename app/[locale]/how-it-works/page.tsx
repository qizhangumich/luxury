import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale, type Locale } from '@/lib/i18n';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return { title: dictionaries[locale].nav.how, alternates: { canonical: `/${locale}/how-it-works`, languages: { en: '/en/how-it-works', ar: '/ar/how-it-works' } } };
}

const CONTENT: Record<Locale, Array<[string, string[]]>> = {
  en: [
    ['The 2.8 Daily Drop', [
      'At most one Drop runs per day. It features a single physical watch, opens at 20:00 Gulf Standard Time and runs for up to 24 hours or until sold.',
      'The Drop price is 28% of a reference retail price that we have verified and linked to evidence on the page. If we cannot evidence a reference price, or the offer does not pass our internal approval, we skip that day rather than show a misleading comparison.',
      'Countdowns use the real scheduled opening and closing times. We never display invented visitor counts, fake stock levels or timers that reset.',
    ]],
    ['Eligibility and allocation', [
      'You must register for the specific Drop and verify your WhatsApp number before it opens.',
      'When the Drop opens, the first eligible member to claim it receives a time-limited hold (normally 30 minutes) on the single watch. The database lock guarantees that only one member can hold the watch at any moment.',
      'Members who claim after that join a wait-list in the order they claimed. If a hold expires or is released, the next member on the wait-list is offered the hold and notified on WhatsApp.',
      'A hold is not a sale. A representative contacts you to confirm the commercial terms, the exact condition and accessories of the piece, and payment arrangements.',
    ]],
    ['Payment and confirmation', [
      'Payment details are never collected in chat or by our AI assistant. A representative provides a secure payment method; the sale is complete only when payment is confirmed by a person.',
      'Import duties, VAT and any local charges for your country are disclosed before you pay.',
    ]],
    ['Shipping from Hong Kong', [
      'Watches ship insured from Hong Kong. Delivery to the GCC typically takes about seven days but depends on the courier, customs clearance and public holidays; we do not guarantee a date.',
      'You receive status updates in My reservations and on WhatsApp.',
    ]],
    ['Authenticity and descriptions', [
      'Gulf Watch Vault is an independent reseller and is not an authorised Franck Muller dealer. Each listing shows the level of evidence behind its reference and collection attribution.',
      'Specifications are interpreted from the brand’s published reference-code key and confirmed for the individual piece before sale. Photographs are real; presentation edits never alter the watch.',
    ]],
    ['Returns and questions', [
      'If a delivered watch does not match its confirmed description, contact us within 7 days of delivery and a representative will handle the return under the terms confirmed in your quotation and applicable consumer law.',
      'Our WhatsApp assistant is an AI. It can answer questions about published watches and your own reservations, and it hands over to a person for anything involving payment, discounts, authenticity, complaints or privacy.',
    ]],
  ],
  ar: [
    ['عرض اليوم 2.8', [
      'يُقام عرض واحد كحد أقصى يومياً، لساعة فعلية واحدة، يفتح الساعة 20:00 بتوقيت الخليج ويستمر حتى 24 ساعة أو حتى البيع.',
      'سعر العرض يعادل 28% من سعر تجزئة مرجعي تحققنا منه وربطناه بدليل ظاهر في الصفحة. إذا لم نتمكن من إثبات السعر المرجعي أو لم يجتز العرض اعتمادنا الداخلي، نتخطى ذلك اليوم بدلاً من عرض مقارنة مضللة.',
      'تعتمد العدّادات على أوقات الفتح والإغلاق الفعلية. لا نعرض أعداد زوار مختلقة أو مخزوناً وهمياً أو عدّادات تُعاد.',
    ]],
    ['الأهلية والتخصيص', [
      'يجب التسجيل في العرض المحدد وتوثيق رقم واتساب قبل فتحه.',
      'عند فتح العرض، يحصل أول عضو مؤهل يطلبه على حجز مؤقت (30 دقيقة عادةً) للساعة الوحيدة. يضمن قفل قاعدة البيانات ألا يحجز الساعة أكثر من عضو واحد في أي لحظة.',
      'ينضم من يطلب بعد ذلك إلى قائمة انتظار حسب ترتيب الطلب. إذا انتهى الحجز أو أُلغي، يُعرض الحجز على العضو التالي ويُبلَّغ عبر واتساب.',
      'الحجز ليس بيعاً. يتواصل معك ممثلنا لتأكيد الشروط التجارية وحالة القطعة وملحقاتها وترتيبات الدفع.',
    ]],
    ['الدفع والتأكيد', [
      'لا نجمع بيانات الدفع في المحادثة ولا عبر المساعد الذكي. يوفّر ممثلنا وسيلة دفع آمنة، ولا يكتمل البيع إلا بعد تأكيد الدفع من قِبل شخص.',
      'نوضح الرسوم الجمركية وضريبة القيمة المضافة وأي رسوم محلية في بلدك قبل الدفع.',
    ]],
    ['الشحن من هونغ كونغ', [
      'تُشحن الساعات مؤمَّناً عليها من هونغ كونغ. يستغرق التوصيل إلى دول الخليج نحو سبعة أيام عادةً، ويعتمد على شركة الشحن والتخليص الجمركي والعطلات؛ لا نضمن تاريخاً محدداً.',
      'تصلك تحديثات الحالة في صفحة حجوزاتي وعبر واتساب.',
    ]],
    ['الأصالة والأوصاف', [
      'Gulf Watch Vault بائع مستقل وليس وكيلاً معتمداً لفرانك مولر. تعرض كل قطعة مستوى الأدلة الداعمة لمرجعها ونسبتها إلى المجموعة.',
      'تُفسَّر المواصفات وفق دليل رموز المراجع المنشور من العلامة التجارية وتُؤكَّد للقطعة بعينها قبل البيع. الصور حقيقية، وتعديلات العرض لا تغيّر الساعة.',
    ]],
    ['الإرجاع والاستفسارات', [
      'إذا لم تطابق الساعة المستلمة وصفها المؤكَّد، تواصل معنا خلال 7 أيام من التسليم وسيتولى ممثلنا الإرجاع وفق الشروط المؤكدة في عرض السعر وقوانين حماية المستهلك المعمول بها.',
      'مساعد واتساب لدينا ذكاء اصطناعي، يجيب عن أسئلة الساعات المنشورة وحجوزاتك الخاصة، ويحيل إلى شخص في كل ما يتعلق بالدفع أو الخصومات أو الأصالة أو الشكاوى أو الخصوصية.',
    ]],
  ],
};

export default async function HowItWorks({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  return (
    <section className="section">
      <div className="wrap prose">
        <span className="kicker">{d.brand}</span>
        <h1 className="display">{d.nav.how}</h1>
        {CONTENT[locale].map(([h, ps]) => (
          <div key={h}>
            <h2>{h}</h2>
            {ps.map((p) => <p key={p}>{p}</p>)}
          </div>
        ))}
        <p style={{ marginTop: 32 }}><Link href={`/${locale}/daily-drop`} className="btn">{d.home.join}</Link></p>
      </div>
    </section>
  );
}
