// ─── Legal: the Privacy Policy and the Customer Data Protection Terms ─────────
// The published wording: the privacy policy effective Dec 24, 2026 (paying
// on the website and payment details added; Dec 23 added Google sign-in) and the
// Customer Data Protection Terms version 2026-12-22. That version names Amazon
// Web Services (database, file storage, backups and sign-in) in place of
// Supabase. The Dec 18 version before it added every AI feature that uses
// Gemini, Resend for emails, and the app's cancel and pause controls. A new Data Protection Terms version means a new
// DATA_TERMS version in backend/lib/ownerAuth.mjs, so every organization is
// shown it in the owner portal and asked to accept it.
// Change the text only when a new version is issued, and update the dates with
// it. app/privacy.tsx and app/data-protection.tsx render these; the footer on
// every page links to them (components/LegalFooter.tsx).
//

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

/** Support, as both documents publish it. */
export const SUPPORT_CONTACT = 'hello@quasarinnovates.com'

/** Privacy requests and grievances (the DPDP Act contact), as both documents publish it. */
export const PRIVACY_CONTACT = { email: 'Kunjal.jain@quasarinnovates.com' }

export const LEGAL_PATHS = { privacy: '/privacy', dataProtection: '/data-protection' } as const

export type LegalBlock =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string }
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
/** A sub-heading inside a section. */
const h = (text: string): LegalBlock => ({ kind: 'h', text })
const list = (...items: string[]): LegalBlock => ({ kind: 'list', items })
const table = (columns: string[], rows: string[][]): LegalBlock => ({ kind: 'table', columns, rows })

// ─── Atelier privacy policy ───────────────────────────────────────────────────
export const PRIVACY_POLICY: LegalDoc = {
  path: LEGAL_PATHS.privacy,
  title: 'Atelier privacy policy',
  linkLabel: 'Privacy Policy',
  effective: 'Dec 24, 2026',
  description: 'How NexoQuasar Innovates Private Limited uses, protects, keeps and deletes personal data in Atelier, how plans, credits and payments work, and how to exercise your privacy rights.',
  audience: 'For everyone who uses Atelier',
  intro: [
    p(`${COMPANY.legalName} (“NexoQuasar”, “we”) operates Atelier from ${COMPANY.address}. Atelier provides try-on, size guidance and style suggestions in two ways:`),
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
        p('**App accounts.** If you use the Atelier app, we use your name, email address or phone number and login details to create and secure your account, and app activity and device information to run, support and secure the app. If you choose to sign in with Google, Google shares your name and email address with us, and we use them only to create and sign you in to your Atelier account. We don’t receive your Google password.'),
        p('**Business accounts.** For businesses using Atelier, we use the names, work email addresses, roles and permissions of their team members, along with account references, product configuration, billing references and activity records.'),
        p('**Payments.** When you buy a credit package, plan or top-up, we share your email address, mobile number, an order reference and the amount with Cashfree Payments so that it can take the payment. For businesses, we use the contact number on the business’s account, and share the business’s name when automatic renewal is set up. You enter your card, UPI or bank details in Cashfree’s payment window. We do not store your full card number, card security code or UPI PIN. We keep a record of each purchase: what was bought, the amount, the date and whether it was paid. For businesses, we also keep the type of payment method and, for cards, the last four digits.'),
        p('**Order measurement.** If a business enables order measurement and you permit analytics, Atelier can link fitting-room activity to that business’s orders or returns through a private session reference. These measurement records are kept for up to 90 days.'),
        p('**Consent.** In the Atelier app, we ask for your consent before processing your photos and measurements. You can withdraw it at any time by deleting your photos or contacting us. Withdrawing consent does not affect processing that took place before.'),
      ],
    },
    {
      id: 'how-your-photos-are-protected',
      title: 'How your photos are protected',
      blocks: [
        p('Your photos and try-on previews are stored by NexoQuasar in private storage, protected by encryption and access controls. We use them only to provide the features you ask for, to keep them stored for you, and to check for misuse or violations of our terms.'),
        p('Atelier’s AI features use Google’s Gemini API: try-on previews, style and colour suggestions, size guidance, the “Should I buy it?” fit and style check, and an automatic check that uploaded garment images are suitable. For each request we send only what that feature needs, such as your photo, your measurements and preferences, and the product’s image and details. We use the Gemini API on terms under which Google does not use what we send, or what it returns, to train or improve its AI models. Google may keep them for a limited period only to detect abuse and policy violations.'),
        p('Our hosting and storage providers store and process your photos only on our instructions, to run Atelier. They may not read, analyse or use your photos for any purpose of their own, including training AI models.'),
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
          '**Amazon Web Services** (in India, Mumbai region) for the database, private file storage, backups and account sign-in',
          '**Supabase**, our previous database provider, only until we delete the copy of data it still holds from before Dec 22, 2026',
          '**Google Gemini** for try-on previews and Atelier’s other AI features (style, colour, size and fit guidance)',
          '**Cashfree Payments** for payment processing',
          '**Resend** to send account and service emails, such as verification codes, invitations and notices',
        ),
        p('Provider processing may take place outside India. The public demo uses fictional assets and fixed examples.'),
      ],
    },
    {
      id: 'retention-and-deletion',
      title: 'Retention and deletion',
      blocks: [
        p('Photos and try-on previews are kept in private storage.'),
        list(
          '**In the Atelier app (D2C):** your photos and previews are kept until you delete them. You can delete them at any time, and they are also deleted when you delete your account.',
          '**Through a business (B2B):** photos and previews are kept for 15 days from upload and are then deleted automatically. You can delete them sooner as well. Reusing a photo does not extend its 15-day period.',
        ),
        p('Deleting photos revokes access straight away and queues them for removal from storage. Copies you download or share are under your control.'),
        p('App account information is kept while your account is active. System logs are kept for a rolling window of up to 180 days. Routine database recovery backups expire after 30 days and exclude photos and previews. NexoQuasar retains required accounting and billing records for eight years from creation, or longer where legally required.'),
      ],
    },
    {
      id: 'plans-credits-payments',
      title: 'Plans, credits and payments',
      blocks: [
        p('Payments are made on the Atelier website and processed by Cashfree Payments. When you buy from the Android app, it opens the website, already linked to your account, so you can choose a credit package, plan or top-up and pay there. That link works for one hour and can be used only for payments. Once your payment is confirmed, you return to the app and your credits are updated.'),
        p('Dates and times in this section are India Standard Time.'),
        h('Atelier app (D2C): credit packages'),
        list(
          'The Atelier app uses one-time credit packages, not subscriptions. A package does not renew and nothing is charged automatically.',
          'Unused credits expire 90 days after the package is bought and are then removed from your account.',
          'When your credits run out, you can buy the same package again.',
          '**Cancelling.** You can cancel buying credits from the Premium page in the app. Credits you have already bought stay on your account and can still be used until they expire. You can undo this at any time.',
          '**Pausing.** You can pause your account from the Premium page. While it is paused, Atelier’s AI features are off for your account. If your account is still paused when a calendar month ends, all credits left on it expire, including free starter credits. Resume before the month ends to keep them. Pausing does not extend the 90 days after which credits expire.',
          'If you delete your account, any remaining credits are lost and cannot be restored or transferred.',
        ),
        h('Atelier for businesses (B2B): monthly subscriptions and top-ups'),
        list(
          '**Subscription.** Businesses subscribe to a monthly plan that renews automatically each month until it is cancelled. Plan credits expire at the end of each monthly billing cycle and do not carry forward.',
          '**Top-ups.** Top-ups can be bought only while a monthly subscription is active, and only once the plan credits for the month have dropped to 20% or less. A business can buy up to two top-ups in a billing month, and can buy a new top-up only once the credits from its previous top-up are fully used. Top-up credits join the same credit balance as plan credits. Plan credits are always used first, and top-up credits only after the plan credits run out. Plan credits left over when a top-up is bought still expire at the end of the month. Only unused top-up credits carry forward when the subscription renews, and they never expire.',
          '**Cancelling.** Cancelling stops the automatic renewal of the plan. The business can keep using its credits until the end of the current billing cycle. There is no grace period after that: unused plan credits expire and Atelier’s features stop until the business subscribes again. Unused top-up credits stay on the account and can be used once a subscription is active again. No new top-ups can be bought until then.',
          '**Pausing.** A business can pause its plan credits during a billing cycle, for example to save them for the last days of the month when more customers are shopping. Paused credits cannot be used until they are resumed. Pausing does not carry credits forward: paused plan credits still expire at the end of the same billing cycle.',
          '**Who can make changes.** Each store can cancel, pause or resume from Plan & Credits in the store app. The business owner can do the same from the owner portal, including pausing or resuming every store at once.',
          '**Deleting the account.** If a business deletes its account, all remaining credits, including top-up credits, are lost and cannot be restored or transferred.',
        ),
        h('Refunds'),
        p('Payments for subscriptions, top-ups and credit packages are non-refundable, except where the law requires a refund. Instead, a subscription can be cancelled or its credits paused, buying credits in the app can be cancelled or the account paused, and any account can be deleted.'),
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
      id: 'contact',
      title: 'Contact',
      blocks: [
        p(`Atelier is provided by ${COMPANY.legalName}.`),
        list(
          `Support: ${SUPPORT_CONTACT}`,
          `Privacy requests and grievances: ${PRIVACY_CONTACT.email}`,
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
  effective: 'Dec 22, 2026',
  version: '2026-12-22',
  description: 'The data protection terms between NexoQuasar Innovates Private Limited and businesses that use Atelier: roles, purposes, photo protection, providers, safeguards, retention, subscriptions and credits, and incidents.',
  audience: 'For businesses using Atelier',
  intro: [],
  sections: [
    {
      id: 'parties-and-scope',
      title: 'Parties and scope',
      blocks: [
        p(`These terms apply between **${COMPANY.legalName}** (“NexoQuasar”) and a business that accepts them for its Atelier account (the “Customer”). They cover Atelier for businesses (B2B), where NexoQuasar provides Atelier to the Customer and the Customer uses it to offer try-on, size and style features to its own customers.`),
        p('These terms do not cover individuals who download the Atelier app from Google Play and use it directly (D2C). For that use, NexoQuasar is responsible for personal data as the Data Fiduciary, as described in [Atelier’s privacy policy](/privacy).'),
        p('For personal data of end users processed through Atelier’s features (the Customer’s own customers, and its staff and other users), the Customer decides why and how that data is processed and acts as the Data Fiduciary under the Digital Personal Data Protection Act, 2023 and any other law that applies to it. NexoQuasar processes that data as the Customer’s Data Processor, only on the Customer’s documented instructions, to provide Atelier. NexoQuasar separately uses Customer account, login, billing and contract records to administer the service and meet its own legal obligations.'),
        p('NexoQuasar may update these terms. It will show each new version in the owner portal, and the Customer’s continued use of Atelier after a new version’s effective date means it accepts that version.'),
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
        p('NexoQuasar will use end-user data only for the enabled features, storage, security, support, deletion and legal obligations. NexoQuasar will not sell end-user data or use it to train its own AI models.'),
        p('The Customer will give end users the required notices, obtain any required consent and send NexoQuasar lawful instructions. Where a feature would process a child’s data (for example, a try-on photo of a person under 18), the Customer is responsible for obtaining verifiable consent from a parent or lawful guardian before that data is submitted. NexoQuasar will tell the Customer if it cannot carry out an instruction as written.'),
      ],
    },
    {
      id: 'how-end-user-photos-are-protected',
      title: 'How end-user photos are protected',
      blocks: [
        p('End users’ photos and try-on previews are stored by NexoQuasar in private storage and used only to provide the features requested, to keep them stored, and to check for misuse or violations of Atelier’s terms.'),
        p('Atelier’s AI features use Google’s Gemini API: try-on previews, style and colour suggestions, size guidance, the “Should I buy it?” fit and style check, and an automatic check that uploaded garment images are suitable. For each request NexoQuasar sends only what that feature needs, such as the end user’s photo, measurements and preferences, and the product’s image and details. NexoQuasar uses the Gemini API on terms under which Google does not use what is sent, or what it returns, to train or improve its AI models. Google may keep them for a limited period only to detect abuse and policy violations.'),
        p('NexoQuasar’s hosting and storage providers store and process photos only on NexoQuasar’s instructions, to run Atelier. They may not read, analyse or use the photos for any purpose of their own, including training AI models.'),
      ],
    },
    {
      id: 'service-providers-and-hosting',
      title: 'Service providers and hosting',
      blocks: [
        table(['Provider', 'Role', 'Data involved'], [
          ['Cloudflare', 'Frontend hosting, content delivery, DNS and network security', 'IP addresses, device and request metadata, and content passing through the frontend'],
          ['DigitalOcean', 'Backend application hosting and processing', 'Data handled by Atelier’s backend while it is processed'],
          ['Google (Gemini API)', 'Try-on previews, and style, colour, size and fit guidance, including an automatic check that uploaded garment images are suitable', 'For each request, what that feature needs: the selected photo, measurements and preferences, and relevant product images and details'],
          ['Amazon Web Services', 'Database, file storage, backups and account sign-in (Amazon Cognito), in India (Mumbai region)', 'Account records and sign-in details, end-user data, and photos and previews'],
          ['Supabase (previous provider)', 'Holds a copy of data from before Dec 22, 2026, only until NexoQuasar deletes it', 'Account records, end-user data, and photos and previews stored before Dec 22, 2026'],
          ['Cashfree Payments', 'Subscription and top-up payments', 'Billing contact and payment details'],
          ['Resend', 'Sending service emails', 'Email addresses of the Customer’s authorised users, and the content of service emails such as verification codes, invitations and notices'],
        ]),
        p('**Move to AWS.** On Dec 22, 2026 NexoQuasar moved data storage and sign-in from Supabase to Amazon Web Services. Supabase keeps its copy only until NexoQuasar deletes it once the move is complete.'),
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
          'Uploaded photos and generated try-on previews are kept for 15 days from upload and are then deleted automatically. End users can delete them sooner from Privacy > Delete my photos.',
          'Optional measurement records are kept for up to 90 days.',
          'Routine database backups expire after 30 days and exclude end-user photos and previews.',
          'System logs follow a rolling window of up to 180 days.',
          'Required billing and accounting records follow the retention period described in [Atelier’s privacy policy](/privacy).',
        ),
      ],
    },
    {
      id: 'subscriptions-credits-payments',
      title: 'Subscriptions, credits and payments',
      blocks: [
        p('Payments are processed by Cashfree Payments. Dates and times in this section are India Standard Time. Individual users of the Atelier app (D2C) buy one-time credit packages under separate rules set out in [Atelier’s privacy policy](/privacy).'),
        p('**Monthly subscription.** The Customer subscribes to a monthly plan that renews automatically each month until it is cancelled. Plan credits expire at the end of each monthly billing cycle and do not carry forward.'),
        p('**Top-ups.** Top-ups can be bought only while a monthly subscription is active, and only once the plan credits for the month have dropped to 20% or less. The Customer can buy up to two top-ups in a billing month, and can buy a new top-up only once the credits from its previous top-up are fully used. Top-up credits join the same credit balance as plan credits. Plan credits are always used first, and top-up credits only after the plan credits run out. Plan credits left over when a top-up is bought still expire at the end of the month. Only unused top-up credits carry forward when the subscription renews, and they never expire.'),
        p('**Cancelling.** Cancelling stops the automatic renewal of the plan. The Customer can keep using its credits until the end of the current billing cycle. There is no grace period after that: unused plan credits expire and Atelier’s features stop until the Customer subscribes again. Unused top-up credits stay on the account and can be used once a subscription is active again. No new top-ups can be bought until then.'),
        p('**Pausing.** The Customer can pause its plan credits during a billing cycle, for example to save them for the last days of the month when more of its customers are shopping. Paused credits cannot be used until they are resumed. Pausing does not carry credits forward: paused plan credits still expire at the end of the same billing cycle.'),
        p('**Who can make changes.** Each store can cancel, pause or resume from Plan & Credits in the store app. The business owner can do the same from the owner portal, including pausing or resuming every store at once.'),
        p('**Deleting the account.** If the Customer deletes its account, all remaining credits, including top-up credits, are lost and cannot be restored or transferred. End-user data is then deleted or returned as described under Requests, incidents and termination.'),
        p('**Refunds.** Subscription and top-up payments are non-refundable, except where the law requires a refund. Instead, the Customer can cancel its subscription, pause its credits or delete its account.'),
      ],
    },
    {
      id: 'requests-incidents-termination',
      title: 'Requests, incidents and termination',
      blocks: [
        p('NexoQuasar will assist the Customer with verified access, correction, erasure and grievance requests for data processed through Atelier. The parties will use their verified support or privacy contacts to exchange information securely.'),
        p('NexoQuasar will notify affected Customers without undue delay after confirming a personal data breach involving their data and will provide the available facts and mitigation steps. The Customer will coordinate the notifications it is responsible for, including to the Data Protection Board of India and affected end users.'),
        p('On termination, NexoQuasar will delete or return Customer-directed end-user data under the agreed process, subject to required legal retention and the backup expiry schedule. NexoQuasar will provide information reasonably needed to verify the processing and safeguards described in these terms.'),
        list(
          `Support: ${SUPPORT_CONTACT}`,
          `Privacy requests and grievances: ${PRIVACY_CONTACT.email}`,
        ),
      ],
    },
  ],
}
