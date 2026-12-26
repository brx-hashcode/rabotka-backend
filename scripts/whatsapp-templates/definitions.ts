/**
 * Templates authored HERE rather than translated from Twilio.
 *
 * `twilio-source.ts` + `translate.ts` recreated the original 27 in Rabotka's
 * own WABA, and that was the right shape while Twilio held the copy. It is not
 * the shape for anything new: the account is moving to Cloud, and a template
 * that never existed in Twilio has nothing to translate from. Worse, two of
 * these carry a FLOW button — Twilio Content has no such action, so the
 * translation path could not express them even if the SIDs existed.
 *
 * So the payload is the source of truth. `author.ts` writes these into
 * `out/payloads/` alongside the generated ones, and `create.ts` submits either
 * kind without caring which produced it.
 *
 * Keep `name` in step with the registry's `cloud.name`: that string is what a
 * send resolves to, and a mismatch surfaces as `132001 Template name does not
 * exist` on the first real send rather than at build time.
 */
import type { MetaTemplatePayload } from './translate';
import { installAppText } from '../../src/modules/bot/messages/install-app.message';
import type { WhatsAppTemplateName } from '../../src/common/constants/whatsapp-templates';

/**
 * Which registry keys this file owns.
 *
 * Separate from `authoredTemplates()` and free of any environment lookup, so a
 * caller can ask "is this one still translated from Twilio?" without needing a
 * Flow id — the Twilio-fixture tests do exactly that.
 */
export const AUTHORED_KEYS: ReadonlySet<WhatsAppTemplateName> = new Set([
  'contactUnlocked',
  'contactUnlockedRecommendation',
  'kycRejected',
  'accountSuspended',
  'adminMessage',
  // v4 is authored here and lives on Meta only; its Twilio fixture is the v3
  // card with the numbered menu, which the app no longer sends.
  'kycPendingMenu',
  'openApp',
  'claimCommented',
  'profileViewsDigest',
  'identityCheckConsent',
  // Cloud-only, with a DOCUMENT header supplied per send. Twilio has no shape
  // for that at all, so these have no Content fixture to capture.
  'kycAgreementDocument',
  'missionContractDocument',
  'paymentReceiptDocument',
  // The broadcast template. Authored straight for Meta: it is new, the account
  // is on Cloud, and getting one template approved twice to satisfy a binding
  // nobody sends on is pure cost.
  'broadcastAnnouncement',
  // The in-app messaging nudge. Same reasoning as the broadcast one: new,
  // Cloud-only, nothing to translate from.
  'newMessageNudge',
  // A field agent's invitation to a worker. New, Cloud-only.
  'agentInvitation',
  // A field agent placed a worker directly. New, Cloud-only.
  'agentPlacement',
  // « Test pratique » sent to a Rabotka applicant. New, Cloud-only.
  'practicalTest',
  // References asked of a Rabotka applicant. New, Cloud-only.
  'referencesAsked',
  // A broadcast's invitation to read it in full. New, Cloud-only.
  'broadcastInvite',
  // Install Rabotka, after sign-up. New, Cloud-only.
  'installApp',
]);

/**
 * The published feedback Flow, by id.
 *
 * A FLOW button binds its flow at CREATION time, not at send time — the send
 * carries only the token. The Flow must already be PUBLISHED; Meta rejects a
 * template pointing at a draft.
 */
function feedbackFlowId(): string {
  const id = process.env.WHATSAPP_FEEDBACK_FLOW_ID?.trim();
  if (!id) {
    throw new Error(
      'WHATSAPP_FEEDBACK_FLOW_ID is not set — the unlock templates bind the ' +
        'feedback Flow to their button at creation time, so it cannot be ' +
        'submitted without one.',
    );
  }
  return id;
}

/**
 * « Laisser un avis », opening the feedback Flow in-chat.
 *
 * On a template rather than as a free-form interactive message, which is the
 * entire reason it exists: `sendFeedbackFlow` is rejected outside WhatsApp's
 * 24h service window (131047), and the people these two templates reach are
 * the ones who paid on the web without ever messaging the bot.
 */
function feedbackFlowButton() {
  return {
    type: 'FLOW' as const,
    text: 'Laisser un avis',
    flow_id: feedbackFlowId(),
    navigate_screen: 'FEEDBACK',
    flow_action: 'navigate' as const,
  };
}

/**
 * The templates this repo owns outright.
 *
 * Bodies are deliberately emoji-free. The previous versions opened on 🎉 and
 * bulleted the contact with 📞 / ✉️; Rabotka's other surfaces do not decorate,
 * and a paid reveal reads as more credible undecorated — the message is a
 * receipt, not a celebration.
 *
 * A function, not a const: module bodies are evaluated before the importer's
 * own statements, so a top-level object would read `WHATSAPP_FEEDBACK_FLOW_ID`
 * before `author.ts` had loaded the .env files, and throw on every run.
 */
export function authoredTemplates(): Partial<
  Record<WhatsAppTemplateName, MetaTemplatePayload>
> {
  return {
    contactUnlocked: {
      name: 'rabotka_contact_unlocked_mutual_v6',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            '*Contact débloqué*',
            '',
            'Les deux parties ont réglé leur part. Voici les coordonnées de *{{1}}* :',
            '',
            'Téléphone : {{2}}',
            'Email : {{3}}',
            '',
            'Un premier message pour vous présenter et confirmer votre présence, et tout est prêt.',
            '',
            'Toute l’équipe Rabotka vous souhaite une excellente collaboration.',
          ].join('\n'),
          example: {
            body_text: [
              ['Marie Lore', '+242 06 000 0000', 'marie.lore@example.com'],
            ],
          },
        },
        { type: 'BUTTONS', buttons: [feedbackFlowButton()] },
      ],
    },

    contactUnlockedRecommendation: {
      name: 'rabotka_contact_unlocked_reco_v5',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            '*Contact débloqué*',
            '',
            'Votre paiement est confirmé. Voici comment joindre *{{1}}* :',
            '',
            'Téléphone : {{2}}',
            'Email : {{3}}',
            '',
            'Présentez-lui votre mission dès maintenant — les profils les plus demandés répondent vite.',
            '',
            'Toute l’équipe Rabotka vous souhaite une excellente collaboration.',
          ].join('\n'),
          example: {
            body_text: [
              ['Sara Electricienne', '+242 06 000 0103', 'sara@example.com'],
            ],
          },
        },
        { type: 'BUTTONS', buttons: [feedbackFlowButton()] },
      ],
    },

    /**
     * The two negative outcomes, which until now reached the user by email
     * alone — on a platform where WhatsApp is the channel people actually read.
     *
     * Both carry the admin's reason as {{2}}. That is the whole point of them:
     * "your account was suspended" with no motive tells someone nothing they
     * can act on, and support then fields the question by hand.
     *
     * Neither has a button. A rejected profile is not ACTIVE and a suspended
     * one is refused a session outright, so no link here can be followed —
     * see `kycPendingMenu` in the registry for what a dead CTA costs.
     */
    /**
     * v2 of both. v1 was approved, sent once, and was wrong on two counts.
     *
     * The KYC body invited people to "renvoyer des documents dans cette
     * conversation" — the bot has no document-intake flow, so it promised an
     * action that goes nowhere. A rejected decision is contested through a
     * CLAIM (`/claims/new`), which is what it now says.
     *
     * The suspension body said "vous ne pouvez plus accéder à la plateforme",
     * which stopped being true the moment we chose a read-only session: a
     * suspended user CAN sign in and read, they simply cannot act. Telling
     * them otherwise turns a recoverable state into a dead end.
     *
     * Both now carry a CTA into the app. v1 had none, on the reasoning that a
     * login code is never minted for these profiles — true then, no longer:
     * `MINTABLE_STATUSES` accepts SUSPENDED and the consume side agrees, so
     * the button lands them signed in on the page that helps.
     *
     * New names rather than an edit. Meta re-reviews an edited body and this
     * repo's tooling only creates, so a version is both the honest record and
     * the cheaper path.
     */
    kycRejected: {
      name: 'rabotka_kyc_rejected_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Après examen de votre dossier, votre vérification d’identité (KYC) n’a pas pu être validée.',
            '',
            'Motif : {{2}}',
            '',
            'Si vous estimez que cette décision est incorrecte, vous pouvez ouvrir une réclamation depuis l’application — notre équipe réexaminera votre dossier.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: {
            body_text: [
              ['Jean', 'La photo de la pièce d’identité est illisible'],
            ],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Ouvrir une réclamation',
              // The variable ends the URL, which is what WhatsApp requires, and
              // the outbound processor swaps it for a one-tap login code.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/claims-new'],
            },
          ],
        },
      ],
    },

    /**
     * v4 of the KYC-pending card, replacing `rabotka_kyc_pending_menu_v3`.
     *
     * v3 is not merely dated, it is wrong: its body offers « 1- Mon profil /
     * 2- Créer une réclamation » and asks the reader to « répondre avec le
     * numéro de votre choix ». The numbered menu was removed from the bot —
     * `BotRouterService` answers `unknown` for everything when no flow is live
     * — so a « 1 » comes back to the same card. The message invites an action
     * that loops.
     *
     * v4 says one thing and offers one button. Nothing to type, nothing to
     * choose, and the button lands on the profile — the only screen that is
     * useful while a dossier is under review, since that is where the
     * documents were submitted and where a correction is made.
     *
     * A new name rather than an edit: Meta re-reviews an edited body anyway,
     * and this repo's tooling only creates. `kyc_pending_menu_v3` should be
     * deleted from the WABA only AFTER this one is approved and deployed — a
     * deleted template cannot be sent, and until the new build ships, v3 is
     * what these users receive.
     */
    kycPendingMenu: {
      name: 'rabotka_kyc_pending_v4',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Votre vérification d’identité est en cours d’examen par notre équipe.',
            '',
            'Vous recevrez un message dès qu’elle est terminée. En attendant, vous pouvez consulter votre profil et compléter vos informations.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: { body_text: [['Jean']] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir mon profil',
              // The variable ends the URL, as WhatsApp requires; the outbound
              // processor swaps it for a one-tap login code.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/profile'],
            },
          ],
        },
      ],
    },

    /**
     * The door for an account with no menu, and nothing more.
     *
     * Says nothing about WHY the account is walled — not the suspension, not
     * the review, not the refusal. That is the assistant's job now, and it has
     * the status and the admin's own words; a card repeating them would say it
     * worse and drift the day the wording changes.
     *
     * It exists because a bare link does not open WhatsApp's in-app browser —
     * only a template's CTA button does. Without that constraint this would be
     * free-form text: the bot answers inside the 24h service window.
     */
    /**
     * v2, and the version bump is about Meta's CATEGORY, not the wording.
     *
     * v1 was declared UTILITY and Meta approved it as MARKETING. That is not
     * cosmetic: a MARKETING template can be dropped by a user's marketing
     * opt-out, and this card is the ONLY door an account behind a wall has.
     * Silencing it recreates the exact failure this whole change set exists to
     * fix.
     *
     * The cause was structural rather than accidental. What made v1 generic —
     * saying nothing about the account's state — is what made it read as an
     * invitation. Meta calls a message UTILITY when it follows up on a request
     * the customer made or reports on their account; a standalone « open the
     * app » is a promotion.
     *
     * So v2 keeps the state out of the copy and anchors it on the one thing
     * that is always true when this card is sent: the person has just written
     * in. That makes it a service reply, which is what it actually is — the
     * bot only sends it in response to an inbound message, inside the 24h
     * window.
     */
    openApp: {
      name: 'rabotka_open_app_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Suite à votre message, voici l’accès à votre espace Rabotka. Vous pouvez y consulter l’état de votre compte et vos informations.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: { body_text: [['Jean']] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              // « Voir mon compte » rather than « Ouvrir l'application »: it
              // names what the button reports on, which is the half that reads
              // as utility. An app-opening invitation is what got v1 filed as
              // marketing.
              text: 'Voir mon compte',
              // The variable ends the URL, as WhatsApp requires; the outbound
              // processor swaps it for a one-tap login code.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/home'],
            },
          ],
        },
      ],
    },

    /**
     * Somebody wrote to you in the in-app messaging.
     *
     * The FALLBACK half of the nudge: inside the 24h window the dispatcher
     * sends free-form and this costs nothing, so this body is only ever what a
     * closed window sees.
     *
     * UTILITY is asked for, and the body earns it by LEADING WITH THE STATE —
     * "vous avez reçu un nouveau message non lu" is a fact about the account,
     * not an invitation to come back. That distinction is not academic: v1 of
     * `rabotka_open_app_v2` was filed MARKETING precisely because it said
     * nothing about the account's state, and a MARKETING filing here would let
     * `Profile.marketing_opt_out_at` silence it.
     *
     * NO message content and NO sender name. Both were considered; both walk
     * the thing the feature exists to contain back out of the app. The name in
     * particular would identify a counterparty whose contact details have not
     * been paid for.
     */
    newMessageNudge: {
      name: 'rabotka_new_message_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Vous avez reçu un nouveau message non lu.',
            '',
            'Consultez votre espace pour en prendre connaissance.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: { body_text: [['Jean']] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              // Names the destination, like « Voir mon compte » above, for the
              // same reason recorded there.
              text: 'Voir mes messages',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/discussions'],
            },
          ],
        },
      ],
    },

    /**
     * « Test pratique »: a business sends a Rabotka applicant a test. Word for
     * word `practicalTestWhatsApp` (practical-test.service.ts), its free-form
     * twin inside the 24 h window. The button opens the test signed in.
     */
    practicalTest: {
      name: 'rabotka_practical_test_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            '{{2}} vous envoie un test pratique pour votre candidature « {{3}} ». Passez-le avant le {{4}}.',
            '',
            'Restez sur la page pendant le test : si vous la quittez deux fois, le test se termine.',
          ].join('\n'),
          example: {
            body_text: [
              ['Jean', 'Hôtel Exemple', 'Réceptionniste', '17 décembre'],
            ],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Passer le test',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/practical-test'],
            },
          ],
        },
      ],
    },

    /**
     * Same words as `installAppText`. The link is in the body, not on a
     * button: a button opens WhatsApp's browser, which cannot install.
     */
    installApp: {
      name: 'rabotka_install_app_v1',
      language: 'fr',
      category: 'MARKETING',
      components: [
        {
          type: 'BODY',
          text: installAppText('{{1}}'),
          example: { body_text: [['Awa']] },
        },
      ],
    },

    /**
     * A broadcast outside the 24h window: who writes, the message's title, and
     * « Lire le message », which opens the window for the bot to send it whole.
     * MARKETING; « Stop » for the same reason as the announcement's.
     */
    broadcastInvite: {
      name: 'rabotka_broadcast_invite_v1',
      language: 'fr',
      category: 'MARKETING',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'L’équipe Rabotka vous a envoyé un message : *{{2}}*',
            '',
            'Touchez « Lire le message » pour le recevoir ici en entier.',
            '',
            'Répondez Stop pour ne plus recevoir nos annonces.',
          ].join('\n'),
          example: {
            body_text: [['Jean', 'Maintenance dimanche matin']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Lire le message' },
            { type: 'QUICK_REPLY', text: 'Stop' },
          ],
        },
      ],
    },

    /**
     * « Demander des références »: a business asks a Rabotka applicant for
     * referees. Word for word `referencesAskedWhatsApp` (references.service.ts).
     */
    referencesAsked: {
      name: 'rabotka_references_asked_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            '{{2}} vous demande {{3}} pour votre candidature « {{4}} ».',
            '',
            'Indiquez les personnes qui peuvent parler de votre travail : chacune recevra un court questionnaire par e-mail.',
          ].join('\n'),
          example: {
            body_text: [
              ['Jean', 'Hôtel Exemple', '2 références', 'Réceptionniste'],
            ],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Indiquer mes références',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/references'],
            },
          ],
        },
      ],
    },

    /**
     * A field agent's invitation, sent to the worker after the agent called
     * them. Copy as written by the business; the button opens the worker's
     * invitation page signed in (one-tap login code).
     *
     * v2, laid out like the new-application card (title, labelled line), and
     * framed as the follow-up of the call the worker agreed to — what makes it
     * UTILITY rather than an unsolicited offer. v1
     * (« Je vous propose une nouvelle opportunité… ») was approved but filed
     * MARKETING, which also made WhatsApp show it differently. Only fields that
     * always exist: no address or pay, both optional on an offer.
     */
    agentInvitation: {
      name: 'rabotka_agent_invitation_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            '*Offre dont vous avez parlé*',
            '',
            'Bonjour {{1}},',
            '',
            'Suite à votre échange avec {{2}}, agent Rabotka, voici l’offre dont vous avez parlé :',
            '',
            '*Offre* : {{3}}',
            '',
            'Appuyez ci-dessous pour voir les détails et postuler.',
          ].join('\n'),
          example: {
            body_text: [['Sophie', 'Jean', 'Agent de sécurité événementiel']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir l’offre',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/invitations-example'],
            },
          ],
        },
      ],
    },

    /**
     * A field agent placed the worker on an offer after their call: the
     * application already exists. UTILITY for the same reason as
     * `agentInvitation` — the static text anchors it to the call the worker
     * agreed to and to their own application. No pay or address (optional on
     * an offer). The button opens the worker's application, signed in.
     */
    agentPlacement: {
      name: 'rabotka_agent_placement_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            '*Candidature enregistrée*',
            '',
            'Bonjour {{1}},',
            '',
            'Suite à votre appel avec {{2}}, agent Rabotka, votre candidature a été enregistrée :',
            '',
            '*Offre* : {{3}}',
            '',
            'Appuyez ci-dessous pour suivre votre candidature.',
          ].join('\n'),
          example: {
            body_text: [['Sophie', 'Jean', 'Agent de sécurité événementiel']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir ma candidature',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/applications-example'],
            },
          ],
        },
      ],
    },

    /**
     * An admin answered a claim.
     *
     * UTILITY, and it held on the first submission. What earns that is the
     * STATIC text: Meta's classifier cannot see what a variable will hold at
     * send time, so it judges the frame, and this frame names both the event
     * and the specific claim it belongs to — a follow-up to something the user
     * filed themselves.
     *
     * Contrast `adminMessage`, whose body is essentially just {{1}}. With no
     * transactional anchor left in the static text once the sender's name went
     * away, it reads as a broadcast and Meta reclassified it MARKETING twice.
     * The lesson is not "sign it" — it is "anchor it in the static text".
     *
     * So this one signs as the team, per Rabotka answering as one team, and
     * pays no category cost for it.
     */
    claimCommented: {
      name: 'rabotka_claim_comment_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Notre équipe a répondu à votre réclamation « {{2}} ».',
            '',
            'Réponse : {{3}}',
            '',
            'Vous pouvez consulter la réclamation.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: {
            body_text: [
              [
                'Jean',
                'Paiement non reçu',
                'Nous avons vérifié la transaction et lancé le remboursement.',
              ],
            ],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir ma réclamation',
              // The variable ends the URL, as WhatsApp requires. The CALLER
              // mints the code here — `sendTemplateMessage` bypasses the
              // outbound queue, so `withLoginCode` never runs for this one.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/claims'],
            },
          ],
        },
      ],
    },

    /**
     * The profile-views reminder. A count and a link, nothing more — the feed it
     * opens is anonymised, and so is this.
     */
    /**
     * The broadcast template: one admin message to a segment.
     *
     * MARKETING, asked for as MARKETING. The body is essentially one free
     * variable, which is what Meta reclassified `adminMessage` for three times
     * — and here the classification is simply true. Do not spend a submission
     * trying to word it into UTILITY.
     *
     * It is only ever sent OUTSIDE the 24h window: inside it, the broadcast
     * processor sends the same words free-form, at no template cost.
     *
     * The « Stop » quick reply is not decoration. A marketing message people
     * cannot leave gets blocked and reported instead, and blocks are what move
     * the quality rating that throttles every other notification we send.
     */
    broadcastAnnouncement: {
      name: 'rabotka_broadcast_announcement_v1',
      language: 'fr',
      category: 'MARKETING',
      components: [
        {
          type: 'BODY',
          // Meta rejected the first attempt with 2388293 — the
          // parameter-to-word ratio. Two variables wrapped in one greeting and
          // a sign-off is not enough static text to carry them, which is the
          // very lesson `rabotka_admin_message_v4` already records. This body
          // states who is writing and why BEFORE the variable, which is both
          // what Meta measures and what makes the message readable when the
          // admin's line is terse.
          text: [
            '*Information Rabotka*',
            '',
            'Bonjour {{1}}, voici une information importante de la part de notre équipe concernant la plateforme Rabotka :',
            '',
            '{{2}}',
            '',
            'Merci de votre confiance et à très bientôt,',
            '_L’équipe Rabotka_',
          ].join('\n'),
          example: {
            body_text: [
              [
                'Jean',
                'Rabotka sera en maintenance dimanche de 8h à 10h. Les paiements reprendront automatiquement ensuite.',
              ],
            ],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Ouvrir Rabotka',
              // {{1}} of the BUTTON namespace; the processor swaps it for a
              // one-tap login code minted against the broadcast's link.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/home'],
            },
            {
              type: 'QUICK_REPLY',
              text: 'Stop',
            },
          ],
        },
      ],
    },

    profileViewsDigest: {
      name: 'rabotka_profile_views_digest_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Votre profil Rabotka a reçu {{2}} nouvelles visites d’employeurs.',
            '',
            'Ouvrez vos notifications pour voir le détail.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: {
            body_text: [['Jean', '6']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir mes notifications',
              // The CALLER mints the code — `sendTemplateMessage` bypasses the
              // outbound queue, so `withLoginCode` never runs for this one.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/notifications'],
            },
          ],
        },
      ],
    },

    /**
     * A partner asks Rabotka to confirm who the person is. The body says what
     * is and is not shared, because "a company wants your identity" with no
     * detail reads like a phishing message.
     */
    // v2 (2026-09): bolder, warmer copy. v1 is approved and stays sendable
    // through TPL_CLOUD_IDENTITY_CHECK_CONSENT until v2 is approved.
    identityCheckConsent: {
      name: 'rabotka_identity_check_consent_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour *{{1}}*,',
            '',
            '*{{2}}* vous demande l’autorisation de confirmer votre identité auprès de Rabotka.',
            '',
            'Si vous acceptez, *Rabotka indiquera uniquement si les informations transmises correspondent à votre profil vérifié.*',
            '*Aucun document ni aucune donnée de votre profil ne sera partagé.*',
            '',
            '*Cette demande expire dans 24 heures* si nous ne recevons pas de réponse de votre part.',
            '',
            '*L’équipe Rabotka*',
          ].join('\n'),
          example: {
            body_text: [['Jean', 'Banque Exemple']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Voir la demande',
              // The CALLER mints the code — `sendTemplateMessage` bypasses the
              // outbound queue, so `withLoginCode` never runs for this one.
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/identity-checks'],
            },
          ],
        },
      ],
    },

    accountSuspended: {
      name: 'rabotka_account_suspended_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: [
            'Bonjour {{1}},',
            '',
            'Votre compte Rabotka a été suspendu.',
            '',
            'Motif : {{2}}',
            '',
            'Vous pouvez toujours consulter votre compte, mais vous ne pouvez ni postuler, ni publier d’offre, ni contacter un profil tant qu’il n’est pas rétabli.',
            '',
            'Tapez */support* pour joindre notre équipe.',
            '',
            'L’équipe Rabotka',
          ].join('\n'),
          example: {
            body_text: [['Jean', 'Trois pénalités impayées']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Ouvrir Rabotka',
              url: 'https://rabotka.work/s/{{1}}',
              example: ['https://rabotka.work/s/home'],
            },
          ],
        },
      ],
    },

    /**
     * v4: no sender name, and anchored as account support.
     *
     * v2's closing line was `_{{2}} — L’équipe Rabotka_`, so every message an
     * admin sent was signed with that admin's own name. Rabotka answers as one
     * team, and a variable may never be empty — there was no value of `{{2}}`
     * that rendered as the team alone, which is why this needed a new version
     * rather than a code change.
     *
     * Submitted as MARKETING because that is what Meta assigns it, not because
     * it is one. Asking for UTILITY only earns a silent reclassification —
     * `welcomePlatform` v3 sat pending for hours over exactly that, and v4 was
     * approved in minutes once it asked for the category Meta wanted.
     *
     * Three submissions pinned the cause, so do not spend a fourth on
     * rephrasing: v2 (signed with the admin's own name) is UTILITY to this day;
     * v3 (name removed) came back MARKETING; v4 (name removed, plus this
     * opening line naming the sender and the subject) came back MARKETING too.
     * The individual's name is what made Meta read this as 1:1 correspondence
     * rather than a broadcast, and the team decided a nameless message is worth
     * the marketing rate and the opt-out exposure.
     *
     * The opening line stays regardless: it says who is writing and about what,
     * and its static text widens the variable-density margin v1 was rejected on
     * (subCode 2388293). It is deliberately not "réponse à votre demande":
     * plenty of these are proactive — a KYC chaser, a penalty notice — and the
     * template must not claim the user asked first.
     *
     * Must stay byte-identical to `formatAdminMessage`, which renders the same
     * shape on the free-form path — the two modes are meant to be
     * indistinguishable to the reader.
     */
    adminMessage: {
      name: 'rabotka_admin_message_v4',
      language: 'fr',
      category: 'MARKETING',
      components: [
        {
          type: 'BODY',
          text: [
            '*Rabotka*',
            '',
            'Message de notre équipe support concernant votre compte :',
            '',
            '{{1}}',
            '',
            'Merci et à bientôt,',
            '_L’équipe Rabotka_',
          ].join('\n'),
          example: {
            body_text: [['Votre compte est actif.']],
          },
        },
      ],
    },

    /**
     * The agreement PDF, sent right after `kyc`.
     *
     * The DOCUMENT header takes a `header_handle` from the Resumable Upload
     * API, not a URL — the same two-step dance the image cards need, so run
     * `upload-media.ts` against a sample PDF and pass the handle through.
     *
     * UTILITY, not MARKETING: it follows a verification the user applied for
     * and carries the record of it. See the registry entry for why that
     * distinction is load-bearing rather than a formality.
     */
    kycAgreementDocument: {
      name: 'rabotka_kyc_agreement_document_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'HEADER',
          format: 'DOCUMENT',
          example: { header_handle: ['MISSING_MEDIA_HANDLE'] },
        },
        {
          // No variables and no greeting. v1 opened with « Bonjour {{1}} »,
          // which repeated what the `kyc` card said seconds earlier and pushed
          // the only sentence that matters below the fold.
          type: 'BODY',
          text: [
            'Votre accord d\u2019utilisation Rabotka.',
            '',
            'Conservez-le : il récapitule vos droits et vos engagements sur la plateforme.',
          ].join('\n'),
        },
      ],
    },

    /**
     * The mission contract, sent to BOTH parties right after `contactUnlocked`.
     *
     * Same DOCUMENT-header requirement as `kycAgreementDocument` above.
     */
    missionContractDocument: {
      name: 'rabotka_mission_contract_document_v2',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'HEADER',
          format: 'DOCUMENT',
          example: { header_handle: ['MISSING_MEDIA_HANDLE'] },
        },
        {
          // The mission title is the only variable left: it says WHICH contract
          // this is, and an employer running three missions receives three.
          type: 'BODY',
          text: [
            'Le contrat de la mission *{{1}}*.',
            '',
            'Il reprend les informations convenues entre les deux parties. Conservez-le pour vos dossiers.',
          ].join('\n'),
          example: { body_text: [['Peinture appartement 2 pièces']] },
        },
      ],
    },

    /**
     * A payment receipt, sent only when the payer asks for it from the
     * payment confirmation screen. Same DOCUMENT-header requirement as
     * `kycAgreementDocument` above.
     */
    paymentReceiptDocument: {
      name: 'rabotka_payment_receipt_document_v1',
      language: 'fr',
      category: 'UTILITY',
      components: [
        {
          type: 'HEADER',
          format: 'DOCUMENT',
          example: { header_handle: ['MISSING_MEDIA_HANDLE'] },
        },
        {
          type: 'BODY',
          text: [
            'Votre reçu pour le paiement de *{{1}} FCFA* — {{2}}.',
            '',
            'Conservez-le pour vos dossiers.',
          ].join('\n'),
          example: { body_text: [['5 000', 'Contact recommandé']] },
        },
      ],
    },
  };
}
