// ─── Legal: the Privacy Policy and the Customer Data Protection Terms ─────────
// The published wording, as NexoQuasar issued it (versions dated 2026-11-17,
// revised to add "Credits, cancellation and pausing" to both). Ours, dated
// 2026-12-15 and pending NexoQuasar's sign-off: that section rewritten to the
// rules the app follows, split into the Atelier app (one-time packs: cancel
// stops buying, a pause past a month end expires the credits) and businesses
// (per-cycle plans: cancel, pause, reserve); "charged automatically" dropped,
// since nothing is. The Data Protection Terms version moved to 2026-12-15 with
// it, so every organization is asked to accept again (backend DATA_TERMS).
// Change the text only when a new version is issued, and update the dates with
// it. app/privacy.tsx and app/data-protection.tsx render these; the footer on
// every page links to them (components/LegalFooter.tsx).
//
import { SUPPORT_EMAIL } from './emailLinks'

// Text markup, read by components/LegalDocument.tsx:
//   **bold**             a lead-in or a name
//   [label](/path)       a link to another page of the app
//   name@example.com     email addresses become "write to" links by themselves

export const COMPANY = {
  legalName: 'NexoQuasar Innovates Private Limited',
  short: 'NexoQuasar',
  address: 'C-2/482, Vashishtha Path, Chitrakoot, Vaishali Nagar, Jaipur 302021, India',
  city: 'Jaipur, India',
}

/**
 * Customer support (support@atelierbyquasar.in): the same address as the app's
 * "Contact support" buttons, so the policies and the app never differ. Mail
 * to it is forwarded to the support inbox by Cloudflare Email Routing.
 */
export const SUPPORT_CONTACT = SUPPORT_EMAIL

/** Privacy requests and grievances (the DPDP Act contact). */
export const PRIVACY_CONTACT = { name: 'Kunjal Jain', email: 'Kunjal.jain@quasarinnovates.com' }

export const LEGAL_PATHS = { privacy: '/privacy', dataProtection: '/data-protection' } as const

export type LegalBlock =
  | { kind: 'p'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; columns: string[]; rows: string[][] }

export type LegalSection = { id: string; title: string; blocks: LegalBlock[] }

export type LegalDoc = {
  path: string
  title: string
  /** Its name in links and the footer. */
  linkLabel: string
  effective: string
  version?: string
  /** One line for search results and link previews (not part of the policy). */
  description: string
  /** Who the document is for, shown above the title. */
  audience: string
  intro: LegalBlock[]
  sections: LegalSection[]
}

const p = (text: string): LegalBlock => ({ kind: 'p', text })
const list = (...items: string[]): LegalBlock => ({ kind: 'list', items })
const table = (columns: string[], rows: string[][]): LegalBlock => ({ kind: 'table', columns, rows })

// ─── Atelier privacy policy ───────────────────────────────────────────────────
export const PRIVACY_POLICY: LegalDoc = {
  path: LEGAL_PATHS.privacy,
  title: 'Atelier privacy policy',
  linkLabel: 'Privacy Policy',
  effective: 'Dec 15, 2026',
  description: 'How NexoQuasar Innovates Private Limited collects, uses, keeps and deletes personal data in Atelier, how to exercise your privacy rights, and how credits, cancellation and pausing work.',
  audience: 'For everyone who uses Atelier',
  intro: [
    p(`${COMPANY.legalName} ("NexoQuasar", "we") operates Atelier from ${COMPANY.address}. Atelier provides try-on, size guidance and style suggestions in two ways:`),
    list(
      '**The Atelier app (D2C).** Individuals download the Atelier app from Google Play and use it directly with us. For this use, NexoQuasar decides how your personal data is processed and is responsible for it as the Data Fiduciary.',
      '**Atelier for businesses (B2B).** We provide Atelier to businesses, which use it to offer these features to their own customers. When you use Atelier through a business, that business decides how your data is used and is responsible for it, and we process the data on its behalf. The business handles its own orders, returns and customer accounts.',
    ),
  ],
  sections: [
    {
      id: 'information-we-use',
      title: 'Information we use',
      blocks: [
        p('For try-on, we use the photo you choose and the selected product details. Upload only photos you have permission to share. Atelier asks you to confirm that you are 18 or older. Size and style tools use the measurements and preferences you enter and the related product information.'),
        p('**App accounts.** If you use the Atelier app, we use your name, email address or phone number and login details to create and secure your account, and app activity and device information to run, support and secure the app.'),
        p('**Business accounts.** For businesses using Atelier, we use the names, work email addresses, roles and permissions of their team members, along with account references, product configuration, billing references and activity records.'),
        p('**Payments.** Payments are processed by Cashfree Payments.'),
        p('**Order measurement.** If a business enables order measurement and you permit analytics, Atelier can link fitting-room activity to that business’s orders or returns through a private session reference. These measurement records are kept for up to 90 days.'),
        p('**Consent.** In the Atelier app, we ask for your consent before processing your photos and measurements. You can withdraw it at any time by deleting your photos or contacting us. Withdrawing consent does not affect processing that took place before.'),
        p('We do not sell your personal data, and we do not use your photos or measurements to train our own AI models.'),
      ],
    },
    {
      id: 'service-providers',
      title: 'Service providers',
      blocks: [
        p('Atelier uses:'),
        list(
          '**Google Play** to distribute the Atelier app',
          '**Cloudflare** for frontend hosting, content delivery and network security',
          '**DigitalOcean** for backend hosting',
          '**Supabase** for database and private file storage (we plan to move this to **Amazon Web Services** and will update this policy when we do)',
          '**Google Gemini** for AI processing',
          '**Cashfree Payments** for payment processing',
        ),
        p('Try-on sends your selected photo and relevant product details to Google Gemini. Provider processing may take place outside India. Service providers have their own processing and retention practices. The public demo uses fictional assets and fixed examples.'),
      ],
    },
    {
      id: 'retention-and-deletion',
      title: 'Retention and deletion',
      blocks: [
        p('Photos and previews are kept in private storage.'),
        p('**Uploaded photos and generated try-on previews are kept for 15 days from upload and are then automatically deleted from Atelier’s storage.** Reusing a photo does not extend its 15-day period.'),
        p('To remove them sooner, open Privacy and choose Delete my photos. This revokes access straight away and queues the photos and previews for deletion. Copies you download or share are under your control.'),
        p('App account information is kept while your account is active. System logs are kept for a rolling window of up to 180 days. Routine database recovery backups expire after 30 days and exclude photos and previews. NexoQuasar retains required accounting and billing records for eight years from creation, or longer where legally required.'),
      ],
    },
    {
      id: 'your-rights',
      title: 'Your privacy rights and requests',
      blocks: [
        p('Under the Digital Personal Data Protection Act, 2023, you can ask for a summary of the personal data processed about you, ask for it to be corrected, completed or erased, withdraw consent you have given, raise a grievance, and nominate someone to exercise these rights for you.'),
        list(
          '**If you use the Atelier app**, contact NexoQuasar.',
          '**If you use Atelier through a business**, contact that business, or contact us and we will help pass on your request.',
        ),
        p('We may verify your identity and account details before disclosing or changing personal information. If you are not satisfied with how a grievance is handled, you may complain to the Data Protection Board of India.'),
      ],
    },
    {
      id: 'credits-cancellation-pausing',
      title: 'Credits, cancellation and pausing',
      blocks: [
        p('The rules depend on how you use Atelier.'),
        p('**If you use the Atelier app (D2C).** You buy credits in one-time packs. Packs never renew and you are never charged automatically.'),
        list(
          '**Cancelling.** You can cancel at any time on the Premium page. Once you cancel, you cannot buy more credits until you undo it, and nothing more is charged. The credits already on your account stay usable and do not expire.',
          '**Pausing.** You can pause your account on the Premium page. While it is paused, Atelier’s features (try-on, size guidance and style suggestions) are off for your account and your remaining credits are put on hold. You can resume at any time. Paused credits do not carry over: if your account is still paused at the end of a calendar month (India time), any credits left unused expire. Resuming before the month ends keeps them.',
          '**Deleting your account.** If you delete your account, any remaining credits are lost and cannot be restored or transferred. Your personal data is then handled as described under Retention and deletion.',
        ),
        p('**If you use Atelier through a business (B2B).** The business pays for each store’s plan one billing cycle at a time and may also buy top-up credits. Plan credits expire at the end of each billing cycle; top-up credits never expire and stay on the store’s account until they are used. The business can do the following for its stores; the full rules are in the Customer Data Protection Terms.'),
        list(
          '**Cancelling.** The business can cancel a store’s plan at any time. Once cancelled, the plan will not renew and the business will not be charged for the next billing cycle. The store can keep using the credits left on its account until the end of the current billing cycle. After that, unused plan credits expire and Atelier’s features stop until a plan is paid for again. Top-up credits are not lost: they stay on the account and can be used again once a plan is active.',
          '**Pausing.** The business can pause a store. While it is paused, no one at the store can use Atelier’s features and its remaining credits are put on hold. Pausing does not stop the billing cycle: plan credits left unused expire at the end of the billing cycle. Top-up credits are kept.',
          '**Reserving credits.** To keep credits for use in the last days of a billing cycle, the business can reserve them instead of pausing the store. Reserved credits become usable again by themselves in the last days of the cycle (currently the last 3 days), or sooner if the business releases them.',
          '**Deleting the account.** Only if a store’s account is deleted are all its remaining credits, including top-up credits, lost. They cannot be restored or transferred.',
        ),
      ],
    },
    {
      id: 'contact',
      title: 'Contact',
      blocks: [
        p(`Atelier is provided by ${COMPANY.legalName}.`),
        list(
          `Support: ${SUPPORT_CONTACT}`,
          `Privacy requests and grievances: ${PRIVACY_CONTACT.name}, ${PRIVACY_CONTACT.email}`,
        ),
      ],
    },
  ],
}

// ─── Atelier Customer Data Protection Terms (B2B) ─────────────────────────────
export const DATA_PROTECTION_TERMS: LegalDoc = {
  path: LEGAL_PATHS.dataProtection,
  title: 'Atelier Customer Data Protection Terms',
  linkLabel: 'Data Protection Terms',
  effective: 'Dec 15, 2026',
  version: '2026-12-15',
  description: 'The data protection terms between NexoQuasar Innovates Private Limited and businesses that use Atelier: roles, purposes, providers, safeguards, retention, credits and cancellation, and incidents.',
  audience: 'For businesses using Atelier',
  intro: [],
  sections: [
    {
      id: 'parties-and-scope',
      title: 'Parties and scope',
      blocks: [
        p(`These terms apply between **${COMPANY.legalName}** ("NexoQuasar") and a business that accepts them for its Atelier account (the "Customer"). They cover Atelier for businesses (B2B), where NexoQuasar provides Atelier to the Customer and the Customer uses it to offer try-on, size and style features to its own customers.`),
        p('These terms do not cover individuals who download the Atelier app from Google Play and use it directly (D2C). For that use, NexoQuasar is responsible for personal data as the Data Fiduciary, as described in [Atelier’s privacy policy](/privacy).'),
        p('For personal data of end users processed through Atelier’s features (the Customer’s own customers, and its staff and other users), the Customer decides why and how that data is processed and acts as the Data Fiduciary under the Digital Personal Data Protection Act, 2023 and any other law that applies to it. NexoQuasar processes that data as the Customer’s Data Processor, only on the Customer’s documented instructions, to provide Atelier. NexoQuasar separately uses Customer account, login, billing and contract records to administer the service and meet its own legal obligations.'),
      ],
    },
    {
      id: 'data-and-purposes',
      title: 'Data and purposes',
      blocks: [
        table(['Feature', 'Data and purpose'], [
          ['Try-on', 'The end user’s selected photo and relevant product details create the requested preview.'],
          ['Size and style', 'Measurements, preferences and Customer product information support the requested guidance.'],
          ['Optional analytics', 'With the applicable consent, pseudonymous session references link fitting-room activity to the order and return events the Customer shares with Atelier.'],
          ['Business accounts and team access', 'Names, work email addresses, roles and permissions of the Customer’s authorised users and of anyone else the Customer invites support login, access control and audit records.'],
          ['Requests and administration', 'Account, user, request and event references support access controls, support, billing, security and privacy requests.'],
        ]),
        p('NexoQuasar will use end-user data only for the enabled features, security, support, deletion and legal obligations. NexoQuasar will not sell end-user data or use it to train its own AI models.'),
        p('The Customer will give end users the required notices, obtain any required consent and send NexoQuasar lawful instructions. Where a feature would process a child’s data (for example, a try-on photo of a person under 18), the Customer is responsible for obtaining verifiable consent from a parent or lawful guardian before that data is submitted. NexoQuasar will tell the Customer if it cannot carry out an instruction as written.'),
      ],
    },
    {
      id: 'service-providers-and-hosting',
      title: 'Service providers and hosting',
      blocks: [
        table(['Provider', 'Role', 'Data involved'], [
          ['Cloudflare', 'Frontend hosting, content delivery, DNS and network security', 'IP addresses, device and request metadata, and content passing through the frontend'],
          ['DigitalOcean', 'Backend application hosting and processing', 'Data handled by Atelier’s backend while it is processed'],
          ['Google (Gemini API)', 'AI try-on processing', 'The selected photo and relevant product details for each try-on request'],
          ['Supabase (current)', 'Database, file storage and backups', 'Account records, end-user data, and temporary photos and previews'],
          ['Amazon Web Services (planned)', 'Replacement for Supabase for data storage', 'The same data as Supabase, once migration is complete'],
          ['Cashfree Payments', 'Subscription and invoice payments', 'Billing contact and payment details. Payments are processed by Cashfree.'],
        ]),
        p('**Planned move to AWS.** NexoQuasar intends to move data storage from Supabase to Amazon Web Services and will notify Customers before the move.'),
        p('**Changes to providers.** NexoQuasar may add or replace providers and will update this list when it does.'),
        p('**Transfers.** Provider processing may take place outside India. NexoQuasar will comply with any restrictions on transferring personal data outside India that the Central Government notifies under the Digital Personal Data Protection Act, 2023.'),
      ],
    },
    {
      id: 'safeguards-and-retention',
      title: 'Safeguards and retention',
      blocks: [
        p('NexoQuasar will restrict access to authorised staff and services, encrypt protected data at rest and in transit, keep access records and use encrypted database backups.'),
        list(
          'Uploaded photos and generated try-on previews are kept for 15 days from upload and are then automatically deleted from Atelier’s storage. End users can delete them sooner from the Privacy option.',
          'Optional measurement records are kept for up to 90 days.',
          'Routine database backups expire after 30 days and exclude temporary end-user image files.',
          'System logs follow a rolling window of up to 180 days.',
          'Required billing and accounting records follow the retention period described in [Atelier’s privacy notice](/privacy).',
        ),
      ],
    },
    {
      id: 'credits-cancellation-pausing',
      title: 'Credits, cancellation and pausing',
      blocks: [
        p('These rules apply to the Customer’s stores. Each store’s plan is paid one billing cycle at a time; plan credits expire at the end of each cycle and top-up credits do not. They match the rules for businesses in [Atelier’s privacy policy](/privacy) and in the B2B Terms & Conditions of Payment. Individual users of the Atelier app (D2C) have their own rules, set out in the privacy policy.'),
        p('**Cancelling.** The Customer can cancel a store’s plan at any time. Once cancelled, the plan will not renew and the Customer will not be charged for the next billing cycle. The store and its users can keep using the credits left on its account until the end of the current billing cycle, with no grace period after it. Unused plan credits then expire; top-up credits stay on the account and can be used again once a plan is paid for. The Customer can undo a cancellation until then.'),
        p('**Pausing.** The Customer can pause a store, or all of its stores at once. While a store is paused, no one at it can use Atelier’s features and its remaining credits are put on hold. Pausing does not stop or extend the billing cycle: plan credits left unused expire at the end of the billing cycle. Top-up credits are kept. A paused store can be resumed at any time.'),
        p('**Reserving credits.** To keep credits for use in the last days of a billing cycle, the Customer can reserve them instead of pausing the store. Reserved credits cannot be used until the last days of the cycle (currently the last 3 days), when they become available again by themselves; the Customer can also release them sooner. Reserved plan credits still expire at the end of the cycle.'),
        p('**Deleting the account.** Only if the Customer deletes a store’s account are all its remaining credits, including top-up credits, lost. They cannot be restored or transferred. End-user data is then deleted or returned as described under Requests, incidents and termination.'),
      ],
    },
    {
      id: 'requests-incidents-termination',
      title: 'Requests, incidents and termination',
      blocks: [
        p('NexoQuasar will assist the Customer with verified access, correction, erasure and grievance requests for data processed through Atelier. The parties will use their verified support or privacy contacts to exchange information securely.'),
        p('NexoQuasar will notify affected Customers without undue delay after confirming a personal data breach involving their data and will provide the available facts and mitigation steps. The Customer will coordinate the notifications it is responsible for, including to the Data Protection Board of India and affected end users.'),
        p('On termination, NexoQuasar will delete or return Customer-directed end-user data under the agreed process, subject to required legal retention and the backup expiry schedule. NexoQuasar will provide information reasonably needed to verify the processing and safeguards described in these terms.'),
        p(`Privacy contact for NexoQuasar: ${PRIVACY_CONTACT.email}`),
      ],
    },
  ],
}
