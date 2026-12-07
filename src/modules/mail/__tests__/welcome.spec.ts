import { sendWelcomeEmail } from '../templates/welcome';

const OPTS = { appUrl: 'https://rabotka.work', creditedBalance: 0 };

describe('sendWelcomeEmail', () => {
  describe('the copy that was wrong', () => {
    // This email is sent the moment the profile is created, when the KYC
    // documents have just been submitted and the account is PENDING_ACTIVATION.
    // It used to read as a task list for work the user had already done.
    it('does not ask the user to complete a profile they just submitted', () => {
      const html = sendWelcomeEmail('Jean', OPTS);

      expect(html).not.toContain('Pour activer votre compte');
      expect(html).not.toContain('compléter votre profil');
    });

    it('promises no phone call, because no code path makes one', () => {
      expect(sendWelcomeEmail('Jean', OPTS)).not.toContain('appeler');
    });

    it('frames activation as following verification', () => {
      expect(sendWelcomeEmail('Jean', OPTS)).toContain(
        'Une fois vos informations vérifiées, votre compte sera activé',
      );
    });

    it('closes on the same sentence as the onboarding success screen', () => {
      // Both land on the user at the same moment; they must not disagree.
      // Mirror of `statusPagesContent.success.whatsappMessage` in the client.
      expect(sendWelcomeEmail('Jean', OPTS)).toContain(
        'Vous recevrez un message sur WhatsApp dès que votre compte sera activé.',
      );
    });
  });

  describe('welcome credit', () => {
    it('announces the credit, formatted as the success screen formats it', () => {
      const html = sendWelcomeEmail('Jean', { ...OPTS, creditedBalance: 1000 });

      expect(html).toContain('crédit de bienvenue');
      expect(html).toContain((1000).toLocaleString('fr-FR'));
      expect(html).toContain('FCFA');
    });

    it('hides the block entirely when the grant failed', () => {
      // `grantWelcomeCredit` returns 0 on failure. An empty gift box reads
      // worse than no gift box, and the success screen hides it the same way.
      const html = sendWelcomeEmail('Jean', { ...OPTS, creditedBalance: 0 });

      expect(html).not.toContain('crédit de bienvenue');
      expect(html).not.toContain('FCFA');
      expect(html).not.toContain('🎁');
    });
  });

  describe('no call to action', () => {
    // The candidate app opens inside WhatsApp: a web link from an email only
    // leads out of it. The email says where to go instead.
    it('carries no button, with or without documents', () => {
      expect(sendWelcomeEmail('Jean', OPTS)).not.toContain('href=');
      expect(
        sendWelcomeEmail('Jean', { ...OPTS, documentsSent: false }),
      ).not.toContain('href=');
    });

    it('says where to send the documents when they were skipped', () => {
      const html = sendWelcomeEmail('Jean', { ...OPTS, documentsSent: false });
      expect(html).toContain("Vérification d'identité");
      expect(html).not.toContain('examine actuellement les documents');
    });
  });

  // Phase 3: while unverified profiles may work, the account opens at once
  // and the review only adds the badge.
  describe('an account open at once', () => {
    it.each([true, false])(
      'says it is active and promises no activation (documents sent: %s)',
      (documentsSent) => {
        const html = sendWelcomeEmail('Jean', {
          ...OPTS,
          documentsSent,
          active: true,
        });

        expect(html).toContain('Votre compte est déjà actif');
        expect(html).toContain('« vérifié »');
        expect(html).not.toContain('sera activé');
      },
    );
  });

  it('escapes the name', () => {
    const html = sendWelcomeEmail('<script>alert(1)</script>', OPTS);

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
