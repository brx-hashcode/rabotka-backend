import {
  FREE_TEXT_VAR_MAX,
  capTemplateVar,
  flattenForTemplateVariable,
} from '../utils/whatsapp-template-text.util';

/**
 * Meta's template category. Affects pricing and what Meta will approve, so it
 * is declared rather than inferred.
 *
 * These values are our INTENT. Meta stores its own category on the approved
 * template and will reclassify on submission — `welcomePlatform` below is a
 * worked example of that costing hours. Treat a mismatch as a template problem
 * to fix in Business Manager, not a value to quietly change here.
 */
export type WhatsAppTemplateCategory =
  'UTILITY' | 'AUTHENTICATION' | 'MARKETING';

export interface WhatsAppTemplate<Args extends unknown[]> {
  /**
   * The approved Twilio Content SID. Absent exactly when `cloudOnly` is set.
   */
  contentSid?: string;
  /**
   * The template exists on Meta ONLY — it was authored in
   * `scripts/whatsapp-templates/definitions.ts` and never had a Twilio Content
   * counterpart to translate from.
   *
   * The original 27 were recreated in Rabotka's WABA from the approved Twilio
   * copy, and each kept its SID so either provider could send it. That shape
   * does not extend to anything new: the account is moving to Cloud, and
   * getting a template approved twice — once per BSP — to satisfy a binding
   * nobody sends on is pure cost. So `findBindingProblemsIn` skips these on
   * Twilio, and `toContentSid` throws rather than silently sending nothing.
   *
   * Set it together with omitting `contentSid`; the binding check enforces that
   * the two agree, because a `cloudOnly` entry that kept a stale SID would be
   * sendable on Twilio under copy that no longer exists there.
   */
  cloudOnly?: true;
  category: WhatsAppTemplateCategory;
  /**
   * Meta Cloud binding: the template's NAME in the WABA, since Cloud addresses
   * templates by name + language rather than by an opaque id.
   *
   * There is no `buildComponents` here. The components are derived generically
   * in `providers/cloud/cloud.mapper.ts` from the same numbered map `variables()`
   * already returns, plus `urlSuffixVar` — writing 27 of them by hand would be
   * 27 chances to disagree with the Twilio side about what `{{4}}` means.
   */
  cloud: { name: string; defaultLanguage?: string };
  variables: (...args: Args) => Record<string, string>;
  /**
   * Which variable fills the CTA button's URL, for a template whose link needs
   * NO login — currently only the public portfolio.
   *
   * `urlSuffixVar` implies this, so only set `buttonUrlVar` on its own when the
   * button takes a variable but must not carry a login code.
   *
   * The distinction is not cosmetic. Twilio shares one `{{n}}` namespace across
   * body and button, so it needs no such marking; Meta splits them, and a
   * variable that belongs in the button but is sent in the body produces a
   * parameter-count mismatch (132000) rather than a visible error. Before this
   * field existed, `viewWorkerPortfolio` did exactly that.
   */
  buttonUrlVar?: string;
  /**
   * The template has an IMAGE header (a "card").
   *
   * Providers differ here, and the difference is invisible until a send fails.
   * Twilio bakes the media into the approved Content template and takes nothing
   * at send time. Meta stores only an EXAMPLE at creation and requires the real
   * image in a `header` component on EVERY send — omit it and the send is
   * rejected with `132012 Format mismatch, expected IMAGE, received UNKNOWN`.
   *
   * All three cards use the brand cover, so the mapper resolves the URL from
   * `coverImageUrl()` rather than storing it per entry.
   */
  hasImageHeader?: true;
  /**
   * The template has a DOCUMENT header, and THIS key of the `variables()` map
   * carries the link to fetch it from.
   *
   * A variable NAME rather than a boolean, which is the whole difference from
   * `hasImageHeader` above. The card cover is one constant URL the mapper can
   * resolve for itself; an agreement or a contract is rendered per recipient
   * and lives behind a signed URL that expires within the hour, so it can only
   * come from the send. `DOCUMENT_FILENAME_VAR` carries the name shown in the
   * chat — WhatsApp otherwise displays the object key, which is a uuid.
   *
   * Mutually exclusive with `hasImageHeader`: Meta allows exactly one header,
   * and `findBindingProblemsIn` refuses a binding that sets both.
   */
  documentHeaderVar?: typeof DOCUMENT_URL_VAR;
  /**
   * Index of the variable that fills the CTA button's URL suffix, when that
   * link opens an authenticated page. The outbound processor appends a one-time
   * login code to it so the WebView lands signed in
   * (see `WhatsAppLoginLinkService`).
   *
   * Left unset for templates whose CTA needs no session (the public portfolio —
   * those use `buttonUrlVar`) and for those with no dynamic suffix at all —
   * WhatsApp allows exactly one variable in a button URL and it must sit at the
   * end.
   */
  urlSuffixVar?: string;
  /**
   * Character joining the login code to the suffix. Every CTA URL here is of
   * the form `…/login?redirect=/applications/{{9}}`, so the variable ends the
   * URL but sits inside a query *value*: appending `?s=CODE` would make the
   * code part of `redirect` and invisible to `URLSearchParams`. Those templates
   * need `'&'`. Only a URL with no query string at all takes `'?'`.
   */
  urlSuffixSeparator?: '?' | '&';
  /**
   * How the login code reaches the CTA URL.
   *
   * `append` — the approved URL already ends in the variable (e.g.
   * `…/login?redirect=/applications/{{9}}`), so the code is appended to the
   * value the caller supplies.
   *
   * `shortlink` — the URL is the fixed `…/s/{{n}}` and the variable's value at
   * send time is the DESTINATION PATH, which the processor swaps for a code
   * minted against it. The only shape that works for a template whose landing
   * page is otherwise hardcoded, and it never needs re-approval when the
   * destination changes.
   */
  urlSuffixMode?: 'append' | 'shortlink';
  /**
   * The template's button is a FLOW button, and THIS key of the `variables()`
   * map carries its flow token.
   *
   * Deliberately not a `{{n}}` index. Meta gives the flow button its own
   * component and the token is not a body parameter, so numbering it would put
   * it in the body and produce a parameter-count mismatch (132000). The key is
   * a reserved name instead — `cloud.mapper.ts` drops non-numeric keys from the
   * body and reads this one by name.
   *
   * Mutually exclusive with `urlSuffixVar`/`buttonUrlVar`: a template here has
   * one button, and it is either a link or a Flow.
   */
  flowTokenVar?: string;
}

/**
 * The reserved `variables()` key holding a FLOW button's token.
 *
 * One constant rather than a free string per entry: the mapper matches on it,
 * the registry writes it, and a typo would silently send a template with no
 * button parameter at all.
 */
export const FLOW_TOKEN_VAR = 'flow_token';

/**
 * The reserved `variables()` keys holding a DOCUMENT header's link and filename.
 *
 * Same reasoning as `FLOW_TOKEN_VAR`, and the same failure mode if they drift:
 * the mapper reads them by name, and a typo sends a template with no header
 * component at all — which Meta rejects as
 * `132012 Format mismatch, expected DOCUMENT, received UNKNOWN`.
 */
export const DOCUMENT_URL_VAR = 'document_url';
export const DOCUMENT_FILENAME_VAR = 'document_filename';

/**
 * Reads a template SID from the environment, falling back to the currently
 * approved one.
 *
 * New wording means a NEW Twilio template and a new SID — bodies live in Twilio,
 * not here. The default is always a CURRENTLY APPROVED sid, so the code sends the
 * intended template with no env configuration at all; the variable exists only to
 * roll back to a previous template without a deploy. Defaulting to something
 * unapproved would make every send fail silently.
 */
function sid(envVar: string, approvedDefault: string): string {
  const override = process.env[envVar]?.trim();
  return override && override.length > 0 ? override : approvedDefault;
}

/** French. Every Rabotka template is authored in it; there is no other locale yet. */
export const CLOUD_DEFAULT_LANGUAGE = 'fr';

/**
 * Longest admin-typed message a broadcast template may carry.
 *
 * The same 700 as `ADMIN_MESSAGE_VAR_MAX` and for the same reason — Meta's
 * rendered body caps at 1024 characters shared across the template — but
 * declared here rather than imported, because this file is `common/` and that
 * one is `modules/`. The admin form enforces it so the writer is told before
 * they send, not after.
 */
export const BROADCAST_MESSAGE_VAR_MAX = 700;

/**
 * Where the two "bad news" templates send people.
 *
 * Exported because the CALLER mints the login code — these notifications are
 * sent straight through `WhatsAppService.sendTemplateMessage`, which talks to
 * the provider directly and never touches the outbound queue, so the
 * processor's `withLoginCode` (the only other place that fills a url-suffix
 * var) never runs for them. The caller mints against these exact paths.
 *
 * A rejected KYC is answered by sending new documents, on the same page a
 * person who signed up without them uses; a suspension is lifted by an admin
 * and by nothing the user can do, so that one just opens the app so they can
 * read their own status.
 */
export const KYC_DOCUMENTS_CTA_PATH = 'profile/verification';
export const KYC_REJECTED_CTA_PATH = KYC_DOCUMENTS_CTA_PATH;
/** Where the KYC-pending card's single button lands: the profile. */
export const KYC_PENDING_CTA_PATH = 'profile';
export const SUSPENDED_CTA_PATH = 'home';
/** Where unpaid penalties are settled — `/penalites/paiement` in rabotka-client. */
export const PENALTIES_PAYMENT_CTA_PATH = 'penalites/paiement';
/**
 * Where the generic door lands: `/home`, which is role-aware.
 *
 * One destination for all three walled states on purpose. The card says nothing
 * about WHY the account is walled — the assistant does that — so sending a
 * suspended user to the claim form or a refused one to their profile would be
 * the card making a guess it has no business making.
 */
export const OPEN_APP_CTA_PATH = 'home';
/**
 * The claim form — `/claims/new` in rabotka-client.
 *
 * Used by the REFUSED fallback below, and only there. The generic door stays
 * mute about why an account is walled precisely so it can be reused for all
 * three states; this one is the exception, because a refused dossier has
 * exactly one route forward and the person cannot find it on their own.
 */
export const CLAIM_FORM_CTA_PATH = 'claims/new';
/**
 * Where the unread-message nudge lands — the conversation LIST, never a
 * specific thread.
 *
 * The nudge is debounced and covers every unread message in a conversation, so
 * by the time it is sent there may be several, and in more than one thread.
 * Deep-linking to the one that happened to trigger the timer would land the
 * person on an arbitrary conversation.
 */
export const DISCUSSIONS_CTA_PATH = 'discussions';
/**
 * Where a claim notification lands when no login code could be minted.
 *
 * The list rather than the claim itself: the fallback travels in the URL as a
 * literal `/s/<path>`, and a bare uuid there is both unreadable and useless to
 * anyone who forwards the message.
 */
export const CLAIMS_LIST_CTA_PATH = 'claims';
/** Where the profile-views reminder lands: the worker's notification feed. */
export const NOTIFICATIONS_CTA_PATH = 'notifications';
/** The claim's own page — `/claims/:id` in rabotka-client. */
export function claimDetailCtaPath(claimId: string): string {
  return `claims/${claimId}`;
}

/**
 * Reads a Meta template name from the environment, falling back to the name the
 * template is actually approved under.
 *
 * These defaults are the Twilio `friendly_name` of each template, which is the
 * name it was recreated under in Rabotka's own WABA — one string finds a
 * template in either console. They were derived from the key at first, and all
 * of those guesses were wrong: the real names are versioned
 * (`rabotka_otp_auth`, `rabotka_kyc_pending_menu_v3`), 16 of 27 differed, and
 * the mismatch surfaced as `132001 Template name does not exist` on the first
 * real send. `scripts/whatsapp-templates/` regenerates them from the live API.
 *
 * The env override exists so a name can be corrected without a deploy.
 */
function cloudName(envVar: string, derivedDefault: string): string {
  const override = process.env[envVar]?.trim();
  return override && override.length > 0 ? override : derivedDefault;
}

/**
 * Prepare a variable whose value is prose somebody typed — an admin's rejection
 * reason, a worker's own profile description — rather than a name, a date or an
 * id this codebase produced.
 *
 * Three things have to happen, in this order:
 *
 * 1. FLATTEN. Meta rejects the whole send with 132018 over one newline inside a
 *    variable, and every one of these fields is fed by a `<textarea>` — the
 *    browser normalises its line breaks to CRLF on submit, so the newlines are
 *    not hypothetical. This is what a KYC rejection carrying a two-paragraph
 *    reason failed on.
 * 2. CAP. None of the upstream fields is length-bounded and Meta's rendered body
 *    caps at 1024 characters shared across the template.
 * 3. FALLBACK, last. A variable may never be empty (132000), and these fields
 *    are optional upstream — the fallback has to see the FLATTENED value, or a
 *    reason of `"\r\n "` passes a `.trim()` check and arrives blank anyway.
 *
 * The provider mappers sanitize every variable again on the way out. That guard
 * is the one that makes 132018 impossible; this one is what keeps the fallback
 * and the length budget correct, which the mappers cannot know about.
 *
 * `max` tightens step 2 for a template that spends its 1024-character body
 * budget on more than one variable — `claimCommented` carries a title AND a
 * comment, so neither may claim the whole default.
 */
function freeTextVar(
  value: string | null | undefined,
  fallback: string,
  max: number = FREE_TEXT_VAR_MAX,
): string {
  return (
    capTemplateVar(flattenForTemplateVariable(value ?? ''), max) || fallback
  );
}

export const WHATSAPP_TEMPLATES = {
  otp: {
    contentSid: 'HXf66c3d91d9f56e59b72d8fad31d4a795',
    category: 'AUTHENTICATION',
    cloud: { name: cloudName('TPL_CLOUD_OTP', 'rabotka_otp_auth') },
    variables: (code: string) => ({ '1': code }),
  } satisfies WhatsAppTemplate<[code: string]>,

  /**
   * Welcome cards carrying the brand cover. The image is baked into the
   * approved template, not passed as a variable — WhatsApp rejects
   * "Media url cannot contain a full variable" — so swapping the picture means
   * re-uploading to the same R2 key.
   */
  welcomeUnregisteredCard: {
    hasImageHeader: true,
    // Rollback: point TPL_WELCOME_UNREGISTERED_V2 at the previous text-only
    // template, HX1610d675f58d8fa92d277383584cc5fb. It is deliberately not a
    // registry entry of its own — an unused entry is exactly what let two call
    // sites keep sending it long after this card was approved.
    contentSid: sid(
      'TPL_WELCOME_UNREGISTERED_V2',
      'HXcf1954a8146623c7482682a605aacd93',
    ),
    category: 'MARKETING',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_WELCOME_UNREGISTERED_CARD',
        'rabotka_welcome_unregistered_v3',
      ),
    },
    variables: () => ({}),
  } satisfies WhatsAppTemplate<[]>,

  /**
   * The single answer the bot gives a registered user for anything they type —
   * the in-chat menu is gone. {{1}} is the destination path and ends the CTA
   * URL (`…/login?redirect=/{{1}}`), so the one-tap login code can ride along.
   */
  welcomePlatform: {
    hasImageHeader: true,
    // v4 (2026-08): the copy now says what Rabotka is, and the button reads
    // "Ouvrir l'application". Rollback: point TPL_WELCOME_PLATFORM at
    // HX230bb5b440d631488889a134b6bd8388, the v2 card. Same variables and the
    // same append-mode URL, so nothing else here changes.
    //
    // v4 rather than v3 because the two are byte-identical except for the
    // category asked for at submission: v3 requested UTILITY and sat pending
    // for hours while Meta wanted to reclassify it (its approval record read
    // `category: MARKETING, allow_category_change: true`); v4 asked for
    // MARKETING — what v2 and the unregistered card already are — and was
    // approved in minutes. Worth remembering for the next brand card.
    contentSid: sid(
      'TPL_WELCOME_PLATFORM',
      'HX8c4fcf4d486e3643ce2ac55cef77b01a',
    ),
    urlSuffixVar: '1',
    urlSuffixSeparator: '&',
    category: 'MARKETING',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_WELCOME_PLATFORM',
        'rabotka_welcome_platform_v4',
      ),
    },
    variables: (path: string) => ({ '1': path }),
  } satisfies WhatsAppTemplate<[path: string]>,

  /**
   * Shown while KYC is under review. Replaces the old free-form 1/2 numbered
   * menu: both of its options only returned webview templates anyway, so the
   * typing step added nothing.
   *
   * v3 (2026-08): a card carrying the brand cover, and both of v2's mistakes
   * fixed. v2's body said "consulter et *compléter* votre profil" — but the
   * profile is already complete and submitted, only the KYC review is
   * outstanding, so it described work the user had already done; and its button
   * read "Gérer mon profil", which suggests editing for the same reason. Now:
   * "consulter votre profil" and "Voir mon profil".
   *
   * Its button also never worked. The `shortlink` mode below swaps {{1}} for a
   * one-tap login code, but `mint()` refused every profile that was not ACTIVE
   * — and this card is sent ONLY to PENDING_ACTIVATION profiles, so it minted
   * nothing 100% of the time and shipped the literal `/s/profile`: too short
   * for CODE_PATTERN, so it fell through to the login screen. Fixed in
   * `whatsapp-login-link.service.ts`, not here.
   *
   * Rollback: point TPL_KYC_PENDING_MENU at HXc5cf46e7f22fd73d52895bc42c2779c5,
   * the v2 call-to-action. Same variable and the same shortlink mode, so
   * nothing else here changes — but the button goes back to being dead.
   */
  /**
   * Shown while a KYC dossier is under review.
   *
   * v4 replaces `rabotka_kyc_pending_menu_v3`, whose body offered a numbered
   * menu — « 1- Mon profil / 2- Créer une réclamation », « répondez avec le
   * numéro ». That menu no longer exists: with no live flow the router answers
   * `unknown`, so a « 1 » returns this very card. The message asked for an
   * action that loops.
   *
   * v4 states one thing and offers one button, onto the profile — the screen
   * where the documents were submitted and where a correction is made.
   *
   * Body `{{1}}` is the first name and `{{2}}` carries the URL suffix.
   *
   * They need distinct keys because `buildComponents` takes ONE flat record and
   * routes a single key to the button, sending the rest to the body
   * positionally — the two are not separate namespaces here, whatever the Meta
   * template's own numbering suggests. `kycRejected` does the same with `{{3}}`.
   */
  kycPendingMenu: {
    // Meta only. The Twilio SID that used to sit here points at v3 — the card
    // with the numbered menu — whose button URL uses {{1}}. Keeping it would
    // leave the old copy sendable on the Twilio path under a variable layout
    // this entry no longer matches.
    cloudOnly: true,
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_KYC_PENDING_MENU', 'rabotka_kyc_pending_v4'),
    },
    variables: (firstName: string) => ({
      '1': firstName,
      '2': KYC_PENDING_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  /**
   * The door, for an account that has no menu.
   *
   * ONE card for all three walled states — suspended, KYC under review, KYC
   * refused — because the card is no longer where the explanation lives. The
   * assistant answers those people now, and it knows the account status and the
   * admin's reason; a per-state card would repeat it worse and go stale.
   *
   * So this says nothing about the state. It exists for one reason: a bare link
   * does not open WhatsApp's in-app browser, only a template's CTA button does.
   * That is what makes it a template at all — the bot replies inside the 24h
   * service window, where free-form text would otherwise do.
   *
   * v2, and the bump was about Meta's CATEGORY rather than the wording. v1 was
   * declared UTILITY and approved as MARKETING — which a user's marketing
   * opt-out can drop, and this card is the only door a walled account has.
   * Silencing it would recreate the very failure this card was added to fix.
   *
   * The cause was structural: saying nothing about the account's state is what
   * made v1 read as an invitation rather than a service reply. v2 keeps the
   * state out of the copy and anchors on the one thing always true when this
   * card is sent — the person has just written in. Meta filed it UTILITY.
   */
  openApp: {
    cloudOnly: true,
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: { name: cloudName('TPL_CLOUD_OPEN_APP', 'rabotka_open_app_v2') },
    variables: (firstName: string) => ({
      '1': firstName,
      '2': OPEN_APP_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  /**
   * "Vous avez reçu un nouveau message non lu" — the in-app messaging nudge.
   *
   * The FALLBACK half of the nudge, not the nudge itself: `NotificationDispatcher`
   * sends free-form inside the 24h service window, where this costs nothing, and
   * only reaches for this template once the window has closed. That is where the
   * money is, so the send site keeps it behind a config switch.
   *
   * Carries NO message content and NO counterparty name, deliberately. The whole
   * point of the feature is that what two profiles write to each other stays
   * where it can be moderated; copying any of it into WhatsApp would walk it
   * straight back out.
   */
  newMessageNudge: {
    cloudOnly: true,
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_NEW_MESSAGE', 'rabotka_new_message_v1'),
    },
    variables: (firstName: string) => ({
      '1': firstName,
      '2': DISCUSSIONS_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  /**
   * A field agent's invitation to a worker, after the agent called them.
   * {{4}} is the invitation path; the outbound processor swaps it for a
   * one-tap login code, so « Voir l’offre » lands on the invitation signed in.
   */
  agentInvitation: {
    cloudOnly: true,
    urlSuffixVar: '4',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_AGENT_INVITATION',
        'rabotka_agent_invitation_v2',
      ),
    },
    // A template variable may never be empty or null — Meta rejects the send —
    // so every one has a fallback, even those the schema requires.
    variables: (p: {
      workerFirstName: string | null | undefined;
      agentFirstName: string | null | undefined;
      jobTitle: string | null | undefined;
      invitePath: string;
    }) => ({
      '1': freeTextVar(p.workerFirstName, 'à vous'),
      '2': freeTextVar(p.agentFirstName, 'Votre agent'),
      // Employer-typed: never empty, never multi-line — see `freeTextVar`.
      '3': freeTextVar(p.jobTitle, 'une mission'),
      '4': p.invitePath,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        workerFirstName: string | null | undefined;
        agentFirstName: string | null | undefined;
        jobTitle: string | null | undefined;
        invitePath: string;
      },
    ]
  >,

  /**
   * A field agent placed a worker directly: the application now exists, in
   * the worker's name, credited to the agent. Sent so the worker learns it
   * from Rabotka, not only from the agent's call. {{4}} is the path of the
   * worker's application (`applications/<id>`), swapped for a one-tap login.
   */
  agentPlacement: {
    cloudOnly: true,
    urlSuffixVar: '4',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_AGENT_PLACEMENT',
        'rabotka_agent_placement_v1',
      ),
    },
    variables: (p: {
      workerFirstName: string | null | undefined;
      agentFirstName: string | null | undefined;
      jobTitle: string | null | undefined;
      applicationPath: string;
    }) => ({
      '1': freeTextVar(p.workerFirstName, 'à vous'),
      '2': freeTextVar(p.agentFirstName, 'Votre agent'),
      '3': freeTextVar(p.jobTitle, 'une mission'),
      '4': p.applicationPath,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        workerFirstName: string | null | undefined;
        agentFirstName: string | null | undefined;
        jobTitle: string | null | undefined;
        applicationPath: string;
      },
    ]
  >,

  // "Voir le portfolio" — CTA button opening a worker's PUBLIC portfolio
  // (/p/<slug>) inside WhatsApp's in-app browser. Unlike the other webview
  // templates that page needs no login, so the employer lands straight on the
  // realizations. Template rabotka_view_worker_portfolio
  // (twilio/call-to-action, UTILITY): {{1}} = worker name (body),
  // {{2}} = portfolio slug (URL suffix — WhatsApp only allows a variable there).
  viewWorkerPortfolio: {
    contentSid: 'HXd46839e8028869e15469add1b73000fd',
    // {{2}} fills the button URL but takes NO login code — the portfolio is
    // public. Without this the Cloud mapper puts the slug in the body and sends
    // no button parameter at all.
    buttonUrlVar: '2',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_VIEW_WORKER_PORTFOLIO',
        'rabotka_view_worker_portfolio',
      ),
    },
    variables: (p: { workerName: string; slug: string }) => ({
      '1': p.workerName,
      '2': p.slug,
    }),
  } satisfies WhatsAppTemplate<[params: { workerName: string; slug: string }]>,

  /**
   * Sent right after web onboarding. Split by role: `/home` is already
   * role-aware, so both point there and only the closing sentence differs
   * (offers that match you vs profiles that match you).
   */
  profileCreatedWorker: {
    contentSid: sid(
      'TPL_PROFILE_CREATED_KYC_WORKER',
      'HX3b4cca9d6cfbf5bf0683545198e0db1f',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_PROFILE_CREATED_WORKER',
        'rabotka_profile_created_kyc_worker_v2',
      ),
    },
    // '2' feeds the "Se connecter" button. See the note on `kyc`.
    variables: (firstName: string) => ({ '1': firstName, '2': 'home' }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  profileCreatedEmployer: {
    contentSid: sid(
      'TPL_PROFILE_CREATED_KYC_EMPLOYER',
      'HX5540f14049e1796d4eefd179521e87b4',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_PROFILE_CREATED_EMPLOYER',
        'rabotka_profile_created_kyc_employer_v2',
      ),
    },
    // '2' feeds the "Se connecter" button. See the note on `kyc`.
    variables: (firstName: string) => ({ '1': firstName, '2': 'home' }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  kyc: {
    contentSid: sid(
      'TPL_KYC_APPROVED_CTA',
      'HXab1c58ea985695fc3eb473aef762b137',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: { name: cloudName('TPL_CLOUD_KYC', 'rabotka_kyc_approved_cta_v2') },
    // '2' is NOT a body variable — it is the destination behind the "Accéder à
    // Rabotka" button, which `withLoginCode` swaps for a one-tap login code.
    // Omitting it sent no button parameter at all and Meta rejected every one
    // of these with 131008, silently, for as long as the template existed.
    // `/home` is role-aware. If the code cannot be minted (a BANNED profile,
    // or no profileId in scope) the literal survives and `/s/home` still
    // resolves — login-link.tsx treats a non-code segment as the destination.
    variables: (name: string) => ({ '1': name, '2': 'home' }),
  } satisfies WhatsAppTemplate<[name: string]>,

  /**
   * The agreement PDF, sent right after `kyc` above.
   *
   * A second message rather than a header on `kyc` itself: that template is
   * live on both providers and carries the login CTA, so adding a header would
   * mean re-approving it and diverging Twilio, which has no per-send document
   * shape at all.
   *
   * UTILITY, and it must be submitted as UTILITY. This is triggered by a
   * verification the user applied for and carries the record of it — the
   * textbook case. As MARKETING it would open a new billable conversation on
   * every approval, and be subject to per-user marketing limits that can drop a
   * document someone actually needs.
   */
  kycAgreementDocument: {
    cloudOnly: true,
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_KYC_AGREEMENT_DOC',
        'rabotka_kyc_agreement_document_v2',
      ),
    },
    documentHeaderVar: DOCUMENT_URL_VAR,
    // No body variables at all. v1 opened with « Bonjour {{1}} », but this
    // arrives seconds after the `kyc` card, which has already greeted them by
    // name — so the greeting was the same information twice and pushed the one
    // sentence that matters below the fold. An attachment only has to say what
    // it is and that it is worth keeping.
    variables: (p: { documentUrl: string; documentFilename: string }) => ({
      [DOCUMENT_URL_VAR]: p.documentUrl,
      [DOCUMENT_FILENAME_VAR]: p.documentFilename,
    }),
  } satisfies WhatsAppTemplate<
    [params: { documentUrl: string; documentFilename: string }]
  >,

  /**
   * The other half of `kyc` above: the rejection. It reached the user by email
   * alone, on a platform where WhatsApp is the channel people actually read —
   * so a rejected dossier could sit unnoticed while the account stayed stuck.
   *
   * No CTA button, deliberately. A rejected profile is not ACTIVE, and a login
   * code is only minted for a profile that is — the same dead-button failure
   * `kycPendingMenu` above documents at length. Nothing to link to anyway: the
   * user must send new documents, which happens in the chat.
   */
  kycRejected: {
    cloudOnly: true,
    // {{3}} fills the CTA URL. v1 had no button, on the reasoning that a
    // rejected profile can never hold a session — no longer true, see
    // `MINTABLE_STATUSES`.
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      // The default is v2 — the version this code is written against. While v2
      // is still in review, deployments pin the approved v1 through
      // TPL_CLOUD_KYC_REJECTED; drop that override once `status.ts` reports v2
      // approved and the switch needs no deploy. That override is exactly what
      // `cloudName` exists for.
      name: cloudName('TPL_CLOUD_KYC_REJECTED', 'rabotka_kyc_rejected_v2'),
    },
    variables: (p: {
      firstName: string;
      reason: string | null;
      loginCode?: string | null;
    }) => ({
      '1': p.firstName,
      // Admin-typed prose. Never empty, never multi-line — see `freeTextVar`.
      '2': freeTextVar(p.reason, 'Non précisé'),
      // A minted login code when the caller has one, else the bare
      // destination — which lands on the login screen rather than the claim
      // form, but is still a live link rather than a dead `/s/<path>`.
      '3': p.loginCode?.trim() || KYC_REJECTED_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        reason: string | null;
        loginCode?: string | null;
      },
    ]
  >,

  /**
   * Account suspended, with the admin's reason.
   *
   * Same shape and the same reasoning as `kycRejected`: no button, because a
   * suspended profile is refused a session outright (`auth.service.ts`), so
   * every link would land on the login screen.
   */
  accountSuspended: {
    cloudOnly: true,
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_ACCOUNT_SUSPENDED',
        // v2 by default, pinned to v1 via the override while in review — see
        // the note on kycRejected above.
        'rabotka_account_suspended_v2',
      ),
    },
    variables: (p: {
      firstName: string;
      reason: string | null;
      loginCode?: string | null;
    }) => ({
      '1': p.firstName,
      '2': freeTextVar(p.reason, 'Non précisé'),
      '3': p.loginCode?.trim() || SUSPENDED_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        reason: string | null;
        loginCode?: string | null;
      },
    ]
  >,

  /**
   * Sent when an admin activates a profile. The v1 templates ended with
   * "Tapez *Menu* pour voir toutes les options disponibles" — there is no menu
   * any more, so these replace them with a button into the app. {{2}} is the
   * destination path and ends the CTA URL, so the login code can ride along.
   *
   * The full bulleted body renders without a "Read more": WhatsApp only
   * attached a link preview (which does force one) when two messages carrying
   * the same URL arrived back to back, and a profile is activated once.
   */
  accountActivatedWorker: {
    contentSid: sid(
      'TPL_ACCOUNT_ACTIVATED_WORKER',
      'HX25c7ed5a471136b533d824a41387d758',
    ),
    urlSuffixVar: '2',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_ACCOUNT_ACTIVATED_WORKER',
        'rabotka_account_activated_worker_v4',
      ),
    },
    variables: (p: { firstName: string; path: string }) => ({
      '1': p.firstName,
      '2': p.path,
    }),
  } satisfies WhatsAppTemplate<[params: { firstName: string; path: string }]>,

  accountActivatedEmployer: {
    contentSid: sid(
      'TPL_ACCOUNT_ACTIVATED_EMPLOYER',
      'HX395ee26cefd5ac3ea94986ee36671563',
    ),
    urlSuffixVar: '2',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_ACCOUNT_ACTIVATED_EMPLOYER',
        'rabotka_account_activated_employer_v4',
      ),
    },
    variables: (p: { firstName: string; path: string }) => ({
      '1': p.firstName,
      '2': p.path,
    }),
  } satisfies WhatsAppTemplate<[params: { firstName: string; path: string }]>,

  /**
   * « Installez Rabotka sur votre téléphone », minutes after sign-up.
   *
   * No button: a button opens WhatsApp's own browser, where nothing can be
   * installed. The bare link in the body opens the phone's real one.
   */
  installApp: {
    cloudOnly: true,
    category: 'MARKETING',
    cloud: {
      name: cloudName('TPL_CLOUD_INSTALL_APP', 'rabotka_install_app_v1'),
    },
    variables: (firstName: string) => ({ '1': firstName }),
  } satisfies WhatsAppTemplate<[firstName: string]>,

  reminder24h: {
    contentSid: sid(
      'TPL_REMINDER_24H_CTA',
      'HX518e3f6bac5a1f337456cda963692474',
    ),
    urlSuffixVar: '9',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_REMINDER_2_4H', 'rabotka_reminder_24h_cta'),
    },
    variables: (p: {
      offerTitle: string;
      date: string;
      address: string;
      amount: string;
      employerName: string;
      employerPhone: string;
      cancellationThresholdHours: string;
      penaltyFcfa: string;
      applicationId: string;
    }) => ({
      '1': p.offerTitle,
      '2': p.date,
      '3': p.address,
      '4': p.amount,
      '5': p.employerName,
      '6': p.employerPhone,
      '7': p.cancellationThresholdHours,
      '8': p.penaltyFcfa,
      // URL suffix for the CTA button (/applications/{{9}}).
      '9': p.applicationId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        offerTitle: string;
        date: string;
        address: string;
        amount: string;
        employerName: string;
        employerPhone: string;
        cancellationThresholdHours: string;
        penaltyFcfa: string;
        applicationId: string;
      },
    ]
  >,

  jobRecommendation: {
    contentSid: sid(
      'TPL_JOB_RECOMMENDATION_CTA',
      'HXabc07b58525ee5d9c68c0049e31d9001',
    ),
    urlSuffixVar: '6',
    urlSuffixSeparator: '&',
    category: 'MARKETING',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_JOB_RECOMMENDATION',
        'rabotka_job_recommendation_cta',
      ),
    },
    variables: (p: {
      firstName: string;
      title: string;
      amount: string;
      address: string;
      date: string;
      jobOfferId: string;
    }) => ({
      '1': p.firstName,
      '2': p.title,
      '3': p.amount,
      '4': p.address,
      '5': p.date,
      '6': p.jobOfferId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        title: string;
        amount: string;
        address: string;
        date: string;
        jobOfferId: string;
      },
    ]
  >,

  /**
   * `{{8}}` is the applicationId, used as the CTA button's URL suffix
   * (`/candidatures/{{8}}`). Harmless on the old template, which ignores it —
   * so this works either side of approval.
   */
  newApplication: {
    contentSid: sid(
      'TPL_NEW_APPLICATION_CTA',
      'HXe51191f9e1cbd68ad0ecacc419893634',
    ),
    urlSuffixVar: '8',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_NEW_APPLICATION',
        'rabotka_new_application_cta',
      ),
    },
    variables: (p: {
      offerTitle: string;
      workerName: string;
      reliabilityScore: number;
      completedMissions: number;
      workerDescription: string;
      scheduledAt: string;
      address: string;
      applicationId: string;
    }) => ({
      '1': p.offerTitle,
      '2': p.workerName,
      '3': String(p.reliabilityScore),
      '4': String(p.completedMissions),
      // The worker's own bio, typed into a textarea in the mobile app — the same
      // 132018 exposure as an admin's reason, and the one nobody was watching.
      '5': freeTextVar(p.workerDescription, 'Non renseignée'),
      '6': p.scheduledAt,
      '7': p.address,
      '8': p.applicationId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        offerTitle: string;
        workerName: string;
        reliabilityScore: number;
        completedMissions: number;
        workerDescription: string;
        scheduledAt: string;
        address: string;
        applicationId: string;
      },
    ]
  >,

  applicationAccepted: {
    contentSid: sid(
      'TPL_APPLICATION_ACCEPTED_CTA',
      'HX6ad9840c74ea5d052ef0257f99f33644',
    ),
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_APPLICATION_ACCEPTED',
        'rabotka_application_accepted_cta_v2',
      ),
    },
    variables: (p: { employerName: string; offerTitle: string }) => ({
      '3': 'mes-candidatures',
      '1': p.employerName,
      '2': p.offerTitle,
    }),
  } satisfies WhatsAppTemplate<
    [params: { employerName: string; offerTitle: string }]
  >,

  applicationAcceptedUnlock: {
    // This SID is rabotka_application_accepted_unlock_cta_v2, whose URL ends in
    // the variable (`…/login?redirect=/applications/{{3}}`) — so it can carry a
    // login code. (The v1 template, HXfbc9a0…, put it mid-URL and could not.)
    contentSid: sid(
      'TPL_APPLICATION_ACCEPTED_UNLOCK_CTA',
      'HX3cedb9f4daad01310c52630094caaa2c',
    ),
    urlSuffixVar: '3',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_APPLICATION_ACCEPTED_UNLOCK',
        'rabotka_application_accepted_unlock_cta_v2',
      ),
    },
    variables: (p: {
      employerName: string;
      offerTitle: string;
      applicationId: string;
    }) => ({
      '1': p.employerName,
      '2': p.offerTitle,
      '3': p.applicationId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        employerName: string;
        offerTitle: string;
        applicationId: string;
      },
    ]
  >,

  applicationRejected: {
    contentSid: sid(
      'TPL_APPLICATION_REJECTED_CTA',
      'HX06b679564eca26a2bd88e48c5361357a',
    ),
    urlSuffixVar: '1',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_APPLICATION_REJECTED',
        'rabotka_application_rejected_cta_v2',
      ),
    },
    variables: () => ({ '1': 'recherche-offres' }),
  } satisfies WhatsAppTemplate<[]>,

  cancellation: {
    contentSid: sid(
      'TPL_CANCELLATION_CTA',
      'HX6c6f426c62bbe0c173f7f02376b47586',
    ),
    urlSuffixVar: '6',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_CANCELLATION', 'rabotka_cancellation_cta'),
    },
    variables: (p: {
      workerName: string;
      offerTitle: string;
      date: string;
      reason: string;
      penaltyStatus: string;
      jobOfferId: string;
    }) => ({
      '1': p.workerName,
      '2': p.offerTitle,
      '3': p.date,
      '4': freeTextVar(p.reason, 'Aucune raison donnée'),
      '5': p.penaltyStatus,
      // URL suffix for the CTA button (/job-offers/{{6}}).
      '6': p.jobOfferId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        workerName: string;
        offerTitle: string;
        date: string;
        reason: string;
        penaltyStatus: string;
        jobOfferId: string;
      },
    ]
  >,

  /**
   * Both parties paid; here is who to call.
   *
   * v6 replaces v5's « Laisser un avis » URL button — which opened the
   * `/leave-note` web form in the in-app browser — with a FLOW button carrying
   * the feedback Flow itself, and drops the emoji from the body.
   *
   * The button is not a nicety here. `WhatsAppFeedbackService.requestFeedback`
   * sends the Flow as a free-form interactive message, which WhatsApp rejects
   * outside the 24h service window (131047) — and the people this template
   * reaches are exactly the ones who paid on the web without ever messaging the
   * bot. On an approved template the same Flow has no such limit, so this is
   * the only shape that reaches everyone who was just served.
   */
  contactUnlocked: {
    // Points at the v5 Content template, which still has the URL button. Kept
    // only to satisfy the Twilio binding until that provider is removed; the
    // v6 body exists on Meta alone and was authored in
    // `scripts/whatsapp-templates/definitions.ts`, not derived from Twilio.
    contentSid: sid(
      'TPL_CONTACT_UNLOCKED_MUTUAL',
      'HX4537d7f09c1bd7a2f1e900418b97ee9d',
    ),
    flowTokenVar: FLOW_TOKEN_VAR,
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_CONTACT_UNLOCKED',
        'rabotka_contact_unlocked_mutual_v6',
      ),
    },
    variables: (p: {
      name: string;
      phone: string | null;
      email: string | null;
      flowToken: string;
    }) => ({
      '1': p.name,
      '2': p.phone?.trim() || 'Non renseigné',
      '3': p.email?.trim() || 'Non renseigné',
      [FLOW_TOKEN_VAR]: p.flowToken,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        name: string;
        phone: string | null;
        email: string | null;
        flowToken: string;
      },
    ]
  >,

  /**
   * The mission contract PDF, sent to BOTH parties after `contactUnlocked`.
   *
   * Its own template rather than a header on `contactUnlocked` for the same
   * reason as `kycAgreementDocument`: that one is live on both providers and
   * carries the feedback Flow button.
   *
   * UTILITY, and submitted as UTILITY: it follows a contact unlock both parties
   * just paid for and carries the contract for it. See the note on
   * `kycAgreementDocument` for why the category is not a formality.
   */
  missionContractDocument: {
    cloudOnly: true,
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_MISSION_CONTRACT_DOC',
        'rabotka_mission_contract_document_v2',
      ),
    },
    documentHeaderVar: DOCUMENT_URL_VAR,
    // The mission title only. The greeting went for the same reason as the
    // agreement's — `contactUnlocked` lands first and already names them — but
    // the title stays: it is what tells someone WHICH contract this is, and an
    // employer running three missions has three of these.
    variables: (p: {
      offerTitle: string;
      documentUrl: string;
      documentFilename: string;
    }) => ({
      '1': p.offerTitle,
      [DOCUMENT_URL_VAR]: p.documentUrl,
      [DOCUMENT_FILENAME_VAR]: p.documentFilename,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        offerTitle: string;
        documentUrl: string;
        documentFilename: string;
      },
    ]
  >,

  /**
   * A payment receipt (invoice PDF), sent when the payer asks for it from the
   * payment confirmation screen — never on its own, since the payer has just
   * seen the confirmation in the app.
   *
   * UTILITY, and submitted as UTILITY: requested by the user, about a payment
   * they made. See the note on `kycAgreementDocument` for why the category is
   * not a formality.
   */
  paymentReceiptDocument: {
    cloudOnly: true,
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_PAYMENT_RECEIPT_DOC',
        'rabotka_payment_receipt_document_v1',
      ),
    },
    documentHeaderVar: DOCUMENT_URL_VAR,
    // Amount and purpose: what tells someone WHICH payment this receipt is
    // for, once they have several.
    variables: (p: {
      amount: string;
      purpose: string;
      documentUrl: string;
      documentFilename: string;
    }) => ({
      '1': p.amount,
      '2': p.purpose,
      [DOCUMENT_URL_VAR]: p.documentUrl,
      [DOCUMENT_FILENAME_VAR]: p.documentFilename,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        amount: string;
        purpose: string;
        documentUrl: string;
        documentFilename: string;
      },
    ]
  >,

  /**
   * One-sided reveal: an employer paid to reach a worker from the recommendation
   * feed. This path used to send FREE-FORM text with `.catch(() => undefined)`,
   * so an employer who paid on the web outside the 24h window silently received
   * nothing at all despite having paid.
   *
   * v5 carries the feedback Flow on its button and no emoji, for the same
   * reasons as `contactUnlocked` above.
   */
  contactUnlockedRecommendation: {
    // As above: the v4 Content template, kept only for the Twilio binding.
    contentSid: sid(
      'TPL_CONTACT_UNLOCKED_RECO',
      'HX6e2644db5dd013c2e0abbf0226b464cc',
    ),
    flowTokenVar: FLOW_TOKEN_VAR,
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_CONTACT_UNLOCKED_RECOMMENDATION',
        'rabotka_contact_unlocked_reco_v5',
      ),
    },
    variables: (p: {
      name: string;
      phone: string | null;
      email: string | null;
      flowToken: string;
    }) => ({
      '1': p.name,
      '2': p.phone?.trim() || 'Non renseigné',
      '3': p.email?.trim() || 'Non renseigné',
      [FLOW_TOKEN_VAR]: p.flowToken,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        name: string;
        phone: string | null;
        email: string | null;
        flowToken: string;
      },
    ]
  >,

  unlockExpiredConversion: {
    contentSid: sid(
      'TPL_UNLOCK_EXPIRED_CONVERSION_CTA',
      'HX6bf4ad0386162858db883156b5ea07a3',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_UNLOCK_EXPIRED_CONVERSION',
        'rabotka_unlock_expired_conversion_cta_v2',
      ),
    },
    // '2' feeds the "Voir mon portefeuille" button. See the note on `kyc`.
    variables: (p: { amount: number }) => ({
      '1': String(p.amount),
      '2': 'portefeuille',
    }),
  } satisfies WhatsAppTemplate<[params: { amount: number }]>,

  autoStarted: {
    contentSid: sid(
      'TPL_AUTO_STARTED_CTA',
      'HXf41bcce791ad5ac3351c0c6c9dc3e611',
    ),
    urlSuffixVar: '2',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_AUTO_STARTED', 'rabotka_auto_started_cta'),
    },
    variables: (p: { offerTitle: string; jobOfferId: string }) => ({
      '1': p.offerTitle,
      // URL suffix for the CTA button.
      '2': p.jobOfferId,
    }),
  } satisfies WhatsAppTemplate<
    [params: { offerTitle: string; jobOfferId: string }]
  >,

  statusCheck: {
    contentSid: sid(
      'TPL_STATUS_CHECK_CTA',
      'HX53ac4969d31ecc682d3b3e1fd030563f',
    ),
    urlSuffixVar: '2',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_STATUS_CHECK', 'rabotka_status_check_cta'),
    },
    variables: (p: { jobTitle: string; jobOfferId: string }) => ({
      '1': p.jobTitle,
      // URL suffix (/missions/{{2}}). Replaces the snooze label: the employer
      // updates status on the web, so there is no in-chat "remind me later".
      '2': p.jobOfferId,
    }),
  } satisfies WhatsAppTemplate<
    [params: { jobTitle: string; jobOfferId: string }]
  >,

  offerExpiredApplicant: {
    contentSid: sid(
      'TPL_OFFER_EXPIRED_APPLICANT_CTA',
      'HX0647a60e08307a0ffda4d446fb2cb711',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_OFFER_EXPIRED_APPLICANT',
        'rabotka_offer_expired_applicant_cta_v2',
      ),
    },
    // '2' feeds the "Voir les offres" button. See the note on `kyc`.
    variables: (p: { offerTitle: string }) => ({
      '1': p.offerTitle,
      '2': 'recherche-offres',
    }),
  } satisfies WhatsAppTemplate<[params: { offerTitle: string }]>,

  offerExpiredEmployer: {
    contentSid: sid(
      'TPL_OFFER_EXPIRED_EMPLOYER_CTA',
      'HXa721971676e29a4fc129e785384f83d1',
    ),
    urlSuffixVar: '2',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_OFFER_EXPIRED_EMPLOYER',
        'rabotka_offer_expired_employer_cta',
      ),
    },
    variables: (p: { offerTitle: string; jobOfferId: string }) => ({
      '1': p.offerTitle,
      // URL suffix for the CTA button.
      '2': p.jobOfferId,
    }),
  } satisfies WhatsAppTemplate<
    [params: { offerTitle: string; jobOfferId: string }]
  >,

  offerUnavailableWorker: {
    contentSid: sid(
      'TPL_OFFER_UNAVAILABLE_WORKER_CTA',
      'HX8603fcae7dfdbcdd3570216395ede043',
    ),
    urlSuffixVar: '2',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_OFFER_UNAVAILABLE_WORKER',
        'rabotka_offer_unavailable_worker_cta_v2',
      ),
    },
    // '2' feeds the "Voir les offres" button. See the note on `kyc`.
    variables: (p: { offerTitle: string }) => ({
      '1': p.offerTitle,
      '2': 'recherche-offres',
    }),
  } satisfies WhatsAppTemplate<[params: { offerTitle: string }]>,

  reminderStart: {
    contentSid: sid(
      'TPL_REMINDER_START_CTA',
      'HX2a2e2633f45b1fceb8164d08b0963ec8',
    ),
    urlSuffixVar: '6',
    urlSuffixSeparator: '&',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_REMINDER_START', 'rabotka_reminder_start_cta'),
    },
    variables: (p: {
      offerTitle: string;
      time: string;
      address: string;
      employerName: string;
      employerPhone: string;
      applicationId: string;
    }) => ({
      '1': p.offerTitle,
      '2': p.time,
      '3': p.address,
      '4': p.employerName,
      '5': p.employerPhone,
      // URL suffix for the CTA button (/applications/{{6}}).
      '6': p.applicationId,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        offerTitle: string;
        time: string;
        address: string;
        employerName: string;
        employerPhone: string;
        applicationId: string;
      },
    ]
  >,

  /**
   * Generic passthrough for admin-authored messages from the back office.
   *
   * The only template here that carries arbitrary text rather than a fixed
   * notification. Used when the profile's 24h customer-service window has closed
   * (see `WhatsAppService.isServiceWindowOpen`); inside the window the admin's
   * text goes out as free-form, WITHOUT this template's heading and signature —
   * those exist because a template body may not begin or end with a variable.
   *
   * `'1'` arrives ALREADY FLATTENED, from `WhatsAppService.sendAdminMessage`
   * rather than through `freeTextVar` like the other free-text bindings here.
   * That path has to flatten before it can enforce `ADMIN_MESSAGE_VAR_MAX` and
   * tell the admin their message is too long, and it picks between this template
   * and a free-form send off the same value. `flattenForTemplateVariable` lives
   * in common/utils/whatsapp-template-text.util.ts; `formatAdminMessage` in
   * modules/whatsapp/templates/admin-message.ts renders the body this template
   * must match.
   *
   * No `urlSuffixVar`: the template has no CTA button.
   */
  adminMessage: {
    // v2. The v1 body (HXad7c4b31e5a934ffbe4da891c9c6b161) was rejected by Meta
    // with subCode 2388293 — it wrapped its two variables in only ~27 characters
    // of static text. Do not point the env override at it; it was never
    // approved and every send through it would fail.
    //
    // Twilio still points at the two-variable v2 body. It is the inactive
    // provider (WHATSAPP_PROVIDER=cloud) and this template now sends one
    // variable, so flipping back to Twilio needs a matching Content update
    // first — otherwise `{{2}}` renders empty and Meta rejects the send.
    contentSid: sid('TPL_ADMIN_MESSAGE', 'HX19ecc295fd0ad9070740b2db85154c95'),
    // MARKETING, and not by choice — Meta assigns the category and reclassified
    // both attempts at a nameless body. Declared truthfully because it is what
    // the delivery log stores as `template_category`: claiming UTILITY here
    // would mislabel every admin message on the WhatsApp page and skew the
    // per-template consumption grouping.
    //
    // The cost of the change, accepted deliberately: out-of-window admin
    // messages now bill at the marketing rate and honour marketing opt-out, so
    // an opted-out profile may never receive one. In-window sends are free-form
    // and carry no category, which is the common case.
    category: 'MARKETING',
    cloud: {
      // v4 drops the sender's name: v2 signed every message with the individual
      // admin's, and Rabotka answers as one team. Authored in
      // scripts/whatsapp-templates/definitions.ts.
      //
      // Three submissions pinned the cause. v2 (with the name) is UTILITY to
      // this day; v3 (name removed) and v4 (name removed, plus a line naming
      // the sender and subject) both came back MARKETING. Wording does not
      // recover it — the individual's name is what made Meta read this as 1:1
      // correspondence rather than a broadcast. Do not spend another
      // submission on rephrasing.
      name: cloudName('TPL_CLOUD_ADMIN_MESSAGE', 'rabotka_admin_message_v4'),
    },
    variables: (p: { message: string }) => ({
      '1': p.message,
    }),
  } satisfies WhatsAppTemplate<[params: { message: string }]>,

  /**
   * An admin answered a claim.
   *
   * The only signal the complainant gets: the `CLAIM_COMMENTED` event is
   * admin-facing, and the `/claim-comments` socket only reaches someone already
   * looking at the page. Everything else about a claim reaches them by e-mail;
   * this one is on WhatsApp because a reply is what they are waiting for.
   *
   * Sent for admin comments ONLY (`ClaimService.addComment`) — the profile's own
   * comments are the user talking to us.
   */
  claimCommented: {
    // Authored in scripts/whatsapp-templates/definitions.ts; it never had a
    // Twilio Content counterpart to translate from.
    cloudOnly: true,
    urlSuffixVar: '4',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_CLAIM_COMMENTED', 'rabotka_claim_comment_v1'),
    },
    variables: (p: {
      firstName: string;
      claimTitle: string;
      excerpt: string | null;
      loginCode?: string | null;
    }) => ({
      '1': p.firstName,
      // User-typed at creation, so prose like any other — and capped short,
      // because {{3}} below needs the rest of the 1024-character body budget.
      '2': freeTextVar(p.claimTitle, 'votre réclamation', 80),
      // The admin's comment. Never empty, never multi-line — see `freeTextVar`.
      '3': freeTextVar(
        p.excerpt,
        'Consultez le détail dans l’application',
        300,
      ),
      // A minted login code when the caller has one, else the bare claims list
      // — a live link into the login screen rather than a dead `/s/<uuid>`.
      '4': p.loginCode?.trim() || CLAIMS_LIST_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        claimTitle: string;
        excerpt: string | null;
        loginCode?: string | null;
      },
    ]
  >,

  /**
   * A worker has let profile views pile up unread.
   *
   * The in-app bell is the channel for each view; this is the nudge for the
   * worker who never opens the app to see it. Sent once the unread count passes
   * `notifications.profile_views_whatsapp_threshold`, and at most once per
   * cooldown — see `ProfileNotificationService.maybeRemindOnWhatsApp`.
   *
   * Carries a count and nothing about who looked: the feed is anonymised, and
   * a WhatsApp message is easier to forward than an in-app one.
   */
  profileViewsDigest: {
    // Authored in scripts/whatsapp-templates/definitions.ts; Meta only.
    cloudOnly: true,
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_PROFILE_VIEWS_DIGEST',
        'rabotka_profile_views_digest_v1',
      ),
    },
    variables: (p: {
      firstName: string;
      count: number;
      loginCode?: string | null;
    }) => ({
      '1': p.firstName,
      '2': String(p.count),
      // Same fallback shape as `claimCommented`: the bare path when no code
      // could be minted, so the button still lands on the login screen.
      '3': p.loginCode?.trim() || NOTIFICATIONS_CTA_PATH,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        count: number;
        loginCode?: string | null;
      },
    ]
  >,

  /**
   * A partner asks to confirm the person's identity. Body `{{1}}` is the first
   * name, `{{2}}` the partner's registered name, and `{{3}}` carries the URL
   * suffix onto the consent page.
   *
   * Sent through `sendTemplateMessage`, so the CALLER mints the login code —
   * see `IdentityCheckService.sendConsent`. The partner name is admin-entered
   * but still flattened: a stray newline in it would be rejected by Meta.
   */
  identityCheckConsent: {
    cloudOnly: true,
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_IDENTITY_CHECK_CONSENT',
        'rabotka_identity_check_consent_v2',
      ),
    },
    variables: (p: {
      firstName: string;
      partnerName: string;
      path: string;
      loginCode?: string | null;
    }) => ({
      '1': p.firstName,
      '2': freeTextVar(p.partnerName, 'Un partenaire', 80),
      '3': p.loginCode?.trim() || p.path,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        partnerName: string;
        path: string;
        loginCode?: string | null;
      },
    ]
  >,
  /**
   * A broadcast, outside the 24h window: a short invitation naming the
   * message, with « Lire le message » and « Stop ». Tapping the first opens
   * the window, and the bot sends the message whole, as the admin wrote it
   * (`broadcastWhatsAppMessage`): a template variable cannot carry a line
   * break, and Meta wants fixed words around one, which turned the message
   * itself into a card. MARKETING, like any announcement. Quick replies only,
   * so no login code: the full message's button carries it.
   */
  broadcastInvite: {
    cloudOnly: true,
    category: 'MARKETING',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_BROADCAST_INVITE',
        'rabotka_broadcast_invite_v1',
      ),
    },
    variables: (p: { firstName: string; title: string }) => ({
      '1': freeTextVar(p.firstName, 'à vous', 60),
      '2': freeTextVar(p.title, 'Information Rabotka', 100),
    }),
  } satisfies WhatsAppTemplate<[params: { firstName: string; title: string }]>,

  /**
   * « Test pratique »: a business sends a Rabotka applicant a test. Authored
   * in scripts/whatsapp-templates/definitions.ts, submitted with its
   * create.ts; until Meta approves it, only the free-form path delivers.
   *
   * The free-form twin is `practicalTestWhatsApp` (practical-test.service.ts):
   * keep both word for word. {{5}} is the app path; the outbound processor
   * swaps it for a one-tap login code. Business and job names are typed by
   * the business: flattened like every free-text binding.
   */
  practicalTest: {
    cloudOnly: true,
    urlSuffixVar: '5',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName('TPL_CLOUD_PRACTICAL_TEST', 'rabotka_practical_test_v1'),
    },
    variables: (p: {
      firstName: string;
      businessName: string;
      jobTitle: string;
      until: string;
      path: string;
    }) => ({
      '1': freeTextVar(p.firstName, 'à vous', 60),
      '2': freeTextVar(p.businessName, 'Une entreprise', 80),
      '3': freeTextVar(p.jobTitle, 'votre candidature', 120),
      '4': p.until,
      '5': p.path,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        businessName: string;
        jobTitle: string;
        until: string;
        path: string;
      },
    ]
  >,

  /**
   * « Demander des références »: a business asks a Rabotka applicant for
   * referees. Authored in scripts/whatsapp-templates/definitions.ts; until
   * Meta approves it, only the free-form path delivers. Its free-form twin is
   * `referencesAskedWhatsApp` (references.service.ts): keep both word for
   * word. {{3}} is « 1 référence » / « 2 références »; {{5}} the app path.
   */
  referencesAsked: {
    cloudOnly: true,
    urlSuffixVar: '5',
    urlSuffixMode: 'shortlink',
    category: 'UTILITY',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_REFERENCES_ASKED',
        'rabotka_references_asked_v1',
      ),
    },
    variables: (p: {
      firstName: string;
      businessName: string;
      jobTitle: string;
      count: string;
      path: string;
    }) => ({
      '1': freeTextVar(p.firstName, 'à vous', 60),
      '2': freeTextVar(p.businessName, 'Une entreprise', 80),
      '3': p.count,
      '4': freeTextVar(p.jobTitle, 'votre candidature', 120),
      '5': p.path,
    }),
  } satisfies WhatsAppTemplate<
    [
      params: {
        firstName: string;
        businessName: string;
        jobTitle: string;
        count: string;
        path: string;
      },
    ]
  >,

  /**
   * An admin's announcement to a SEGMENT — the broadcast feature's template.
   *
   * MARKETING, and there is no point submitting it as anything else: the body
   * is essentially one free variable, which is exactly what made `adminMessage`
   * come back MARKETING three times (see the note there). It genuinely is a
   * broadcast, so the category is honest.
   *
   * What that costs, accepted deliberately: billed per recipient, and subject
   * to Meta's marketing opt-out — so a profile that opted out at Meta may never
   * receive one, on top of the opt-out Rabotka keeps in
   * `Profile.marketing_opt_out_at`.
   *
   * Only ever sent when the 24h window is CLOSED. Inside it the broadcast
   * processor sends the same words free-form through `NotificationDispatcher`,
   * at no template cost — which is the split the admin is shown as an estimate
   * before confirming.
   */
  broadcastAnnouncement: {
    cloudOnly: true,
    urlSuffixVar: '3',
    urlSuffixMode: 'shortlink',
    category: 'MARKETING',
    cloud: {
      name: cloudName(
        'TPL_CLOUD_BROADCAST_ANNOUNCEMENT',
        'rabotka_broadcast_announcement_v1',
      ),
    },
    variables: (p: { firstName: string; message: string; path: string }) => ({
      '1': p.firstName,
      // Admin-typed prose: flattened and capped like every other free-text
      // binding here, or one newline fails the whole send with 132018.
      '2': freeTextVar(
        p.message,
        'Information Rabotka',
        BROADCAST_MESSAGE_VAR_MAX,
      ),
      '3': p.path,
    }),
  } satisfies WhatsAppTemplate<
    [params: { firstName: string; message: string; path: string }]
  >,
} as const;

export type WhatsAppTemplateName = keyof typeof WHATSAPP_TEMPLATES;

/**
 * Every entry carries a binding for BOTH providers.
 *
 * The per-entry `satisfies WhatsAppTemplate<[…]>` above already types each
 * one's params; this asserts the registry is exhaustive over its own keys, so
 * an entry added without a `cloud` binding or a `category` fails the build
 * rather than the first send after a provider flip.
 */
export type TemplateBinding = Pick<
  WhatsAppTemplate<never[]>,
  | 'contentSid'
  | 'cloudOnly'
  | 'category'
  | 'cloud'
  | 'buttonUrlVar'
  | 'urlSuffixVar'
  | 'hasImageHeader'
  | 'documentHeaderVar'
  | 'flowTokenVar'
>;

/**
 * The registry widened to the declared interface.
 *
 * Doubles as the exhaustiveness check and as the way the helpers below read
 * optional fields: the object literal's inferred type omits `defaultLanguage`
 * entirely (no entry sets it), so reading it off `WHATSAPP_TEMPLATES` directly
 * would not compile.
 */
const TEMPLATE_BINDINGS: Record<WhatsAppTemplateName, TemplateBinding> =
  WHATSAPP_TEMPLATES;

export interface TemplateBindingProblem {
  key: WhatsAppTemplateName;
  problem: string;
}

/**
 * Validate a set of bindings against one provider.
 *
 * Note what this can and cannot catch. A BLANK env override cannot produce an
 * empty binding — `sid()` and `cloudName()` both fall back to their default —
 * so the empty case only arises from a registry entry added by hand without a
 * value. What an env override CAN do is set a syntactically wrong value, and
 * with two providers in play the easy mistake is pasting a Meta template name
 * into a Twilio SID override, or the reverse.
 *
 * Pure, and takes the bindings as an argument, so the failure modes can be
 * tested directly instead of by reloading the module under a mutated
 * environment.
 */
export function findBindingProblemsIn(
  bindings: Record<string, TemplateBinding>,
  provider: 'twilio' | 'cloud',
): TemplateBindingProblem[] {
  const problems: TemplateBindingProblem[] = [];
  for (const [name, template] of Object.entries(bindings)) {
    const key = name as WhatsAppTemplateName;
    const found = [
      ...headerProblems(template),
      ...(provider === 'twilio'
        ? twilioBindingProblem(template)
        : cloudBindingProblem(template)),
    ];
    for (const problem of found) problems.push({ key, problem });
  }
  return problems;
}

/**
 * The `cloudOnly` marker and the SID must agree, and this is the one check that
 * runs on BOTH providers: an entry marked Cloud-only that kept its SID stays
 * sendable on Twilio under copy that no longer exists there, which no
 * provider-specific check would catch.
 *
 * The reverse — a missing SID with no marker — is a Twilio binding problem and
 * belongs to `twilioBindingProblem` alone. Reporting it on the Cloud path would
 * make a broken Twilio binding refuse a Cloud boot, which is exactly what this
 * split-by-provider design exists to avoid.
 */
function sidMarkerProblems(template: TemplateBinding): string[] {
  return template.cloudOnly && template.contentSid !== undefined
    ? ['cloudOnly is set but a contentSid is still declared']
    : [];
}

/**
 * Meta allows a template exactly ONE header component.
 *
 * Declaring both an image and a document header would build two, which Meta
 * rejects at send time with a 132012 that names neither field. Checked at boot
 * instead, on both providers, for the same reason `sidMarkerProblems` is: the
 * mistake is in the binding, not in either provider's mapping of it.
 */
function headerProblems(template: TemplateBinding): string[] {
  return template.hasImageHeader && template.documentHeaderVar
    ? [
        'hasImageHeader and documentHeaderVar are both set (Meta allows one header)',
      ]
    : [];
}

function twilioBindingProblem(template: TemplateBinding): string[] {
  // Cloud-only templates are not expected to be sendable here. Reporting them
  // would refuse a boot on Twilio over a template that deployment never sends.
  if (template.cloudOnly) return sidMarkerProblems(template);

  const sid = template.contentSid?.trim();
  if (!sid) return ['contentSid is empty'];
  if (!sid.startsWith('HX')) {
    return [`contentSid "${sid}" is not a Twilio Content SID`];
  }
  return [];
}

function cloudBindingProblem(template: TemplateBinding): string[] {
  const problems = sidMarkerProblems(template);

  const name = template.cloud.name.trim();
  if (!name) {
    problems.push('cloud.name is empty');
  } else if (!/^[a-z0-9_]+$/.test(name)) {
    // Meta rejects uppercase, hyphens and dots in a template name outright.
    problems.push(
      `cloud.name "${template.cloud.name}" is not a valid Meta template name`,
    );
  }
  return problems;
}

/**
 * Check every template resolves to something sendable on the ACTIVE provider.
 *
 * Only the active provider is checked: a blank Cloud name must not refuse a
 * boot that is still running on Twilio, and demanding both would make the Cloud
 * rollout gate every deploy long before anyone flips the switch.
 */
export function findTemplateBindingProblems(
  provider: 'twilio' | 'cloud',
): TemplateBindingProblem[] {
  return findBindingProblemsIn(TEMPLATE_BINDINGS, provider);
}

/** The language a template is sent in, unless a call overrides it. */
export function templateLanguage(key: WhatsAppTemplateName): string {
  return TEMPLATE_BINDINGS[key].cloud.defaultLanguage ?? CLOUD_DEFAULT_LANGUAGE;
}

/**
 * Which variable fills the CTA button's URL, for the Cloud component mapper.
 *
 * `urlSuffixVar` implies it: every template that receives a login code puts the
 * code in the button. `buttonUrlVar` covers the case of a button variable with
 * no login code.
 */
/** Whether a template carries an IMAGE header that must be sent every time. */
export function hasImageHeader(key: WhatsAppTemplateName): boolean {
  return TEMPLATE_BINDINGS[key].hasImageHeader === true;
}

/**
 * Which `variables()` key holds this template's per-send DOCUMENT header link,
 * or `undefined` when it has no document header.
 *
 * A name rather than a boolean, unlike `hasImageHeader` above — see the field's
 * doc comment for why the link cannot be resolved by the mapper itself.
 */
export function getDocumentHeaderVar(
  key: WhatsAppTemplateName,
): string | undefined {
  return TEMPLATE_BINDINGS[key].documentHeaderVar;
}

export function getButtonUrlVar(key: WhatsAppTemplateName): string | undefined {
  const t = TEMPLATE_BINDINGS[key];
  return t.urlSuffixVar ?? t.buttonUrlVar;
}

/**
 * Which `variables()` key holds the FLOW button's token, if the template has
 * one. Undefined for every template whose button is a link.
 */
export function getFlowTokenVar(key: WhatsAppTemplateName): string | undefined {
  return TEMPLATE_BINDINGS[key].flowTokenVar;
}

/** Narrow an arbitrary string to a registry key. */
export function isTemplateKey(value: string): value is WhatsAppTemplateName {
  return Object.prototype.hasOwnProperty.call(WHATSAPP_TEMPLATES, value);
}

/** The Meta template name a key resolves to, after any env override. */
export function templateCloudName(key: WhatsAppTemplateName): string {
  return TEMPLATE_BINDINGS[key].cloud.name;
}

/**
 * The Twilio Content SID a key resolves to, or undefined for a Cloud-only
 * template.
 *
 * Read through here rather than off `WHATSAPP_TEMPLATES[key]` directly: the
 * literal's inferred union now contains entries with no `contentSid` at all, so
 * a direct property access does not compile. `TEMPLATE_BINDINGS` widens them to
 * the declared interface, where the field is optional.
 */
export function templateContentSid(
  key: WhatsAppTemplateName,
): string | undefined {
  return TEMPLATE_BINDINGS[key].contentSid;
}

/** Whether a template exists on Meta only, with no Twilio counterpart. */
export function isCloudOnlyTemplate(key: WhatsAppTemplateName): boolean {
  return TEMPLATE_BINDINGS[key].cloudOnly === true;
}

/**
 * Which variable of a template fills its CTA button URL suffix, looked up by
 * the SID actually being sent — content SIDs are env-overridable through
 * `sid()`, so the map has to be built from the resolved values.
 */
export type UrlSuffixTarget = {
  variable: string;
  separator: '?' | '&';
  mode: 'append' | 'shortlink';
};

const URL_SUFFIX_BY_SID: ReadonlyMap<string, UrlSuffixTarget> = new Map(
  Object.values(WHATSAPP_TEMPLATES)
    .filter(
      (
        template,
      ): template is typeof template & {
        urlSuffixVar: string;
        contentSid: string;
      } =>
        'urlSuffixVar' in template &&
        typeof template.urlSuffixVar === 'string' &&
        // This map is for the legacy SID path only. Cloud-only templates are
        // resolved by key instead — see URL_SUFFIX_BY_KEY, and note that the
        // old claim here ("none has a CTA button either") stopped being true
        // when `kycRejected` and `kycPendingMenu` moved to Meta with one.
        'contentSid' in template &&
        typeof template.contentSid === 'string',
    )
    .map((template) => [
      template.contentSid,
      {
        variable: template.urlSuffixVar,
        separator:
          'urlSuffixSeparator' in template &&
          typeof template.urlSuffixSeparator === 'string'
            ? template.urlSuffixSeparator
            : '?',
        mode:
          'urlSuffixMode' in template && template.urlSuffixMode === 'shortlink'
            ? 'shortlink'
            : 'append',
      },
    ]),
);

export function getUrlSuffixTarget(
  contentSid: string,
): UrlSuffixTarget | undefined {
  return URL_SUFFIX_BY_SID.get(contentSid);
}

/**
 * Content SID -> logical key, built from the RESOLVED sids so the `sid()` env
 * overrides are covered.
 *
 * Only needed to drain jobs enqueued before template sends started carrying a
 * key: those payloads are already in Redis and cannot be rewritten. Removable
 * one release after the deploy that introduced the key-shaped job.
 */
const KEY_BY_SID: ReadonlyMap<string, WhatsAppTemplateName> = new Map(
  (
    Object.entries(WHATSAPP_TEMPLATES) as [
      WhatsAppTemplateName,
      { contentSid?: string },
    ][]
  )
    // A Cloud-only template has no SID to look up by, and no legacy job in
    // Redis can name it — those predate it existing.
    .filter((entry): entry is [WhatsAppTemplateName, { contentSid: string }] =>
      Boolean(entry[1].contentSid),
    )
    .map(([key, template]) => [template.contentSid, key]),
);

export function getTemplateKeyBySid(
  contentSid: string,
): WhatsAppTemplateName | undefined {
  return KEY_BY_SID.get(contentSid);
}

/**
 * Every template that declares a URL suffix, keyed by NAME.
 *
 * Separate from the SID map because a Cloud-only template has no SID to key on
 * — and resolving through one silently returned `undefined`, which the outbound
 * processor reads as "no login code to inject". The button then carries the
 * bare path, and the user lands on the login screen instead of the page the
 * card promised.
 */
const URL_SUFFIX_BY_KEY: ReadonlyMap<WhatsAppTemplateName, UrlSuffixTarget> =
  new Map(
    (
      Object.entries(WHATSAPP_TEMPLATES) as [
        WhatsAppTemplateName,
        (typeof WHATSAPP_TEMPLATES)[WhatsAppTemplateName],
      ][]
    )
      .filter(
        (
          entry,
        ): entry is [
          WhatsAppTemplateName,
          (typeof WHATSAPP_TEMPLATES)[WhatsAppTemplateName] & {
            urlSuffixVar: string;
          },
        ] =>
          'urlSuffixVar' in entry[1] &&
          typeof entry[1].urlSuffixVar === 'string',
      )
      .map(([key, template]) => [
        key,
        {
          variable: template.urlSuffixVar,
          separator:
            'urlSuffixSeparator' in template &&
            template.urlSuffixSeparator === '&'
              ? ('&' as const)
              : ('?' as const),
          mode:
            'urlSuffixMode' in template &&
            template.urlSuffixMode === 'shortlink'
              ? ('shortlink' as const)
              : ('append' as const),
        },
      ]),
  );

export function getUrlSuffixTargetByKey(
  key: WhatsAppTemplateName,
): UrlSuffixTarget | undefined {
  return URL_SUFFIX_BY_KEY.get(key);
}
