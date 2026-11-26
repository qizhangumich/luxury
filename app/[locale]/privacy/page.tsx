import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { dictionaries, isLocale, type Locale } from '@/lib/i18n';
import { env } from '@/lib/server/env';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return { title: dictionaries[locale].nav.privacy, alternates: { canonical: `/${locale}/privacy`, languages: { en: '/en/privacy', ar: '/ar/privacy' } } };
}

const S: Record<Locale, Array<[string, string[]]>> = {
  en: [
    ['What we collect', [
      'To join a Daily Drop: your name, WhatsApp number, country and preferred language. We verify that you control the WhatsApp number with a one-time code.',
      'If you buy: delivery details and a payment reference, collected through a secure form or by a representative — never by our AI assistant.',
      'Messages you send us on WhatsApp, where retention is needed to provide service or resolve disputes.',
      'Your choices: whether you agree to Drop reminders (marketing), recorded with a timestamp, separately from the participation terms.',
    ]],
    ['How we protect it', [
      'Customer details are stored in an isolated, encrypted customer vault. Our website, analytics, SEO tools and AI assistant work with random identifiers and cannot read your name or number.',
      'Staff see masked contact details by default. Revealing full details requires an assigned case, a recent re-authentication and a recorded purpose, and every reveal is audited.',
      'Before a WhatsApp message reaches our AI model, we remove phone numbers, emails, card and bank numbers, ID numbers and address fragments where we can detect them. Please do not send payment or identity details in chat.',
    ]],
    ['Why we use it', [
      'To run the Drop you joined, verify eligibility, allocate holds fairly, prepare quotations and deliver your order (performance of our agreement with you).',
      'To send Drop reminders, only if you opted in. Reply STOP at any time; promotional messages stop immediately. Service messages about your reservations continue.',
      'To prevent fraud and meet legal obligations, such as tax and customs records.',
    ]],
    ['Who receives it', [
      'Service providers acting for us: hosting and database, WhatsApp Business Platform (Meta), our AI model provider (receives redacted message text only), courier and customs brokers (for shipping from Hong Kong), and payment providers. Some are located outside your country; we use contractual safeguards for these transfers.',
      'We do not sell your data and do not share it with the watch brand.',
    ]],
    ['How long we keep it', [
      'Unverified sign-ups are removed after a short period. Conversation records and customer records are kept only as long as needed for the purposes above and any legal retention period that applies in your country.',
    ]],
    ['Your rights', [
      'You can ask to access, correct or delete your data, object to processing, or withdraw consent. Ask our WhatsApp assistant for a "privacy request" and a privacy administrator will verify your identity and respond. You can also turn reminders off in My reservations.',
      'Some records (for example, completed sales) may need to be retained to meet legal obligations; in that case we restrict their use.',
    ]],
  ],
  ar: [
    ['ما الذي نجمعه', [
      'للانضمام إلى عرض اليوم: اسمك ورقم واتساب والدولة واللغة المفضلة. نتحقق من ملكيتك لرقم واتساب برمز لمرة واحدة.',
      'عند الشراء: بيانات التوصيل ومرجع الدفع، تُجمع عبر نموذج آمن أو بواسطة ممثلنا — وليس عبر المساعد الذكي أبداً.',
      'الرسائل التي ترسلها إلينا عبر واتساب، عندما يلزم الاحتفاظ بها لتقديم الخدمة أو حل النزاعات.',
      'اختياراتك: موافقتك على تذكيرات العروض (التسويق)، تُسجَّل مع الوقت وبشكل منفصل عن شروط المشاركة.',
    ]],
    ['كيف نحميها', [
      'تُحفظ بيانات العملاء في خزنة معزولة ومشفّرة. يعمل موقعنا وأدوات التحليل وتحسين محركات البحث والمساعد الذكي بمعرّفات عشوائية ولا يمكنها قراءة اسمك أو رقمك.',
      'يرى الموظفون بيانات الاتصال مقنّعة افتراضياً. يتطلب كشف التفاصيل الكاملة حالة مسندة وإعادة مصادقة حديثة وغرضاً مسجلاً، ويُدقَّق كل كشف.',
      'قبل وصول رسالة واتساب إلى نموذج الذكاء الاصطناعي، نحذف أرقام الهواتف والبريد الإلكتروني وأرقام البطاقات والحسابات والهوية وأجزاء العناوين متى أمكن اكتشافها. يرجى عدم إرسال بيانات الدفع أو الهوية في المحادثة.',
    ]],
    ['لماذا نستخدمها', [
      'لإدارة العرض الذي انضممت إليه، والتحقق من الأهلية، وتخصيص الحجوزات بعدالة، وإعداد عروض الأسعار وتوصيل طلبك (تنفيذ اتفاقنا معك).',
      'لإرسال تذكيرات العروض فقط إذا وافقت. أرسل STOP في أي وقت لتتوقف الرسائل الترويجية فوراً، وتستمر رسائل الخدمة المتعلقة بحجوزاتك.',
      'لمنع الاحتيال والوفاء بالالتزامات القانونية مثل السجلات الضريبية والجمركية.',
    ]],
    ['من يتلقاها', [
      'مزودو خدمات يعملون لصالحنا: الاستضافة وقاعدة البيانات، ومنصة واتساب للأعمال (Meta)، ومزود نموذج الذكاء الاصطناعي (يتلقى نص الرسائل بعد الحجب فقط)، وشركات الشحن والتخليص الجمركي (للشحن من هونغ كونغ)، ومزودو الدفع. يقع بعضهم خارج بلدك، ونستخدم ضمانات تعاقدية لهذه النقلات.',
      'لا نبيع بياناتك ولا نشاركها مع العلامة التجارية للساعات.',
    ]],
    ['مدة الاحتفاظ', [
      'تُحذف التسجيلات غير الموثّقة بعد فترة قصيرة. نحتفظ بسجلات المحادثات والعملاء فقط للمدة اللازمة للأغراض أعلاه وأي مدة احتفاظ قانونية سارية في بلدك.',
    ]],
    ['حقوقك', [
      'يمكنك طلب الاطلاع على بياناتك أو تصحيحها أو حذفها، أو الاعتراض على المعالجة، أو سحب الموافقة. اطلب من مساعد واتساب "طلب خصوصية" وسيتحقق مسؤول الخصوصية من هويتك ويرد عليك. ويمكنك إيقاف التذكيرات من صفحة حجوزاتي.',
      'قد يلزم الاحتفاظ ببعض السجلات (مثل المبيعات المكتملة) للوفاء بالتزامات قانونية، وفي هذه الحالة نقيّد استخدامها.',
    ]],
  ],
};

export default async function Privacy({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const d = dictionaries[locale];
  return (
    <section className="section">
      <div className="wrap prose">
        <span className="kicker">{d.brand}</span>
        <h1 className="display">{d.nav.privacy}</h1>
        {!env.isProduction && (
          <p className="alert dev">
            {locale === 'ar'
              ? 'مسودة: يجب مراجعة هذا الإشعار من مستشار قانوني مؤهل في كل سوق (الإمارات، السعودية وغيرها) قبل الإطلاق، بما في ذلك هوية المسؤول عن البيانات ومدد الاحتفاظ ونقل البيانات عبر الحدود.'
              : 'Draft: this notice must be reviewed by qualified counsel in each market (UAE, KSA and others) before launch, including controller identity, retention periods and cross-border transfer terms.'}
          </p>
        )}
        {S[locale].map(([h, ps]) => (
          <div key={h}><h2>{h}</h2>{ps.map((p) => <p key={p}>{p}</p>)}</div>
        ))}
      </div>
    </section>
  );
}
