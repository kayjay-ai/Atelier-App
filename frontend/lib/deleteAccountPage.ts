import { COMPANY, PRIVACY_CONTACT, type LegalBlock, type LegalDoc } from './legal'

// ─── /delete-account ──────────────────────────────────────────────────────────
// How to delete an Atelier account and its data, in the app or without it.
// Google Play's Data safety form asks for this page's link (it must work without
// signing in or installing the app). It is a help page, not a policy: it says
// what the app does today and repeats the retention periods published in the
// privacy policy (lib/legal.ts, "Retention and deletion"). If either changes,
// change this page with it.

const p = (text: string): LegalBlock => ({ kind: 'p', text })
const list = (...items: string[]): LegalBlock => ({ kind: 'list', items })

export const DELETE_ACCOUNT_PAGE: LegalDoc = {
  path: '/delete-account',
  title: 'Delete your Atelier account',
  linkLabel: 'Delete your account',
  effective: 'Dec 23, 2026',
  description: `How to delete your Atelier account and data, in the app or by email, and what ${COMPANY.short} deletes and keeps.`,
  audience: 'Atelier app users',
  intro: [
    p(`Atelier is run by ${COMPANY.legalName}. You can delete your Atelier account and its data at any time, from the app or by writing to us.`),
  ],
  sections: [
    {
      id: 'in-the-app',
      title: 'Delete your account in the app',
      blocks: [
        list(
          'Open the Atelier app, or atelierbyquasar.in in a web browser, and sign in.',
          'Go to the **Profile** tab.',
          'At the bottom of your account details, tap **Delete account**, then confirm.',
        ),
        p('Your account is deleted straight away and you are signed out.'),
      ],
    },
    {
      id: 'without-the-app',
      title: 'Ask us to delete it',
      blocks: [
        p(`If you can’t use the app, email ${PRIVACY_CONTACT.email} from the email address of your Atelier account, with the subject “Delete my Atelier account”. We may ask you to confirm that the account is yours before we delete it, and we email you when it is done.`),
      ],
    },
    {
      id: 'what-is-deleted',
      title: 'What is deleted',
      blocks: [
        list(
          'Your account: name, email address, date of birth and sign-in details',
          'Your photos and every try-on preview',
          'Your measurements, usual size, fit preferences and style report',
          'Your fitting history: garments, try-ons, sizes and verdicts',
          'Support tickets you raised in the app, and your consent records',
          'Your credits, including free starter credits. Remaining credits are lost and can’t be restored or transferred.',
        ),
      ],
    },
    {
      id: 'what-is-kept',
      title: 'What is kept, and for how long',
      blocks: [
        list(
          '**Payment and billing records** for credit packs you bought, which we must keep for eight years from creation, or longer where the law requires. They are no longer linked to an account.',
          '**System logs**, kept for a rolling window of up to 180 days.',
          '**Database recovery backups**, which expire after 30 days and never contain photos or previews.',
        ),
      ],
    },
    {
      id: 'only-photos',
      title: 'Delete only your photos',
      blocks: [
        p('To keep your account but remove your photos and try-on previews, go to **Profile → Privacy → Delete my photos**. Your account, credits, size and style report stay. This also withdraws your consent to processing your photos and measurements; we ask for it again before you next use Atelier.'),
      ],
    },
    {
      id: 'stores',
      title: 'If a store took your photo',
      blocks: [
        p('When a store uses Atelier for you, your photos and previews are kept for 15 days and are then deleted automatically. You can ask the store to delete them sooner: in the store app, your folder has **Delete photos** and **Delete customer**. You can also write to us at ' + PRIVACY_CONTACT.email + '.'),
        p('Store logins are managed by the business. A business’s owner can delete the whole company account from the owner portal, under **Profile → Delete company account**.'),
      ],
    },
  ],
}
