import { eventCreatedEmail } from '../event-created';
import { eventUpdatedEmail } from '../event-updated';
import { advertisementCreatedEmail } from '../advertisement-created';
import { accountSuspendedEmail } from '../account-suspended';
import { kycRejectedEmail } from '../kyc-rejected';
import { kycReviewRequestedEmail } from '../kyc-review-requested';
import { paymentRejectedEmail } from '../payment-rejected';
import { paymentReceiptEmail, paymentReceiptSubject } from '../payment-success';
import { referralRewardedEmail } from '../referral-rewarded';

describe('Mail Templates', () => {
  describe('eventCreatedEmail', () => {
    it('generates email with all fields', () => {
      const html = eventCreatedEmail({
        name: 'Alice',
        title: 'Team Meeting',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T10:00:00Z',
        description: 'Meeting description',
        location: 'Office',
        googleCalendarUrl: 'https://calendar.google.com/event',
      });
      expect(html).toContain('Alice');
      expect(html).toContain('Team Meeting');
      expect(html).toContain('Office');
      expect(html).toContain('Meeting description');
      expect(html).toContain('Google Calendar');
    });

    it('generates email without optional fields', () => {
      const html = eventCreatedEmail({
        name: 'Bob',
        title: 'Meeting',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T10:00:00Z',
      });
      expect(html).toContain('Bob');
      expect(html).not.toContain('Google Calendar');
    });

    it('says nothing about repetition for a one-off event', () => {
      const html = eventCreatedEmail({
        name: 'Bob',
        title: 'Meeting',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T10:00:00Z',
      });
      expect(html).not.toContain('Répétition');
    });

    it('spells out the repeat rule when the event is a series', () => {
      // The only place a recipient is told the event recurs — they get one
      // message for the whole series, not one per occurrence.
      const html = eventCreatedEmail({
        name: 'Alice',
        title: 'Standup',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T09:15:00Z',
        // Midday rather than end-of-day: these templates format dates in the
        // server's timezone (as every other line in them does), so a 23:59Z
        // value would render as the following day on any host east of UTC and
        // make this assertion depend on where it runs.
        recurrence: { frequency: 'WEEKLY', until: '2026-12-31T12:00:00Z' },
      });
      expect(html).toContain('Répétition');
      expect(html).toContain('Toutes les semaines');
      expect(html).toContain('31 décembre 2026');
    });

    it('states the occurrence count when the series ends by count', () => {
      const html = eventCreatedEmail({
        name: 'Alice',
        title: 'Standup',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T09:15:00Z',
        recurrence: { frequency: 'DAILY', count: 10 },
      });
      expect(html).toContain('Tous les jours, 10 fois');
    });
  });

  describe('eventUpdatedEmail', () => {
    it('generates updated event email', () => {
      const html = eventUpdatedEmail({
        name: 'Alice',
        title: 'Team Meeting',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T10:00:00Z',
      });
      expect(html).toContain('Alice');
      expect(html).toContain('Team Meeting');
    });

    it('generates updated event email with all fields', () => {
      const html = eventUpdatedEmail({
        name: 'Bob',
        title: 'Update Meeting',
        startDate: '2026-06-01T09:00:00Z',
        endDate: '2026-06-01T10:00:00Z',
        description: 'Description',
        location: 'Office',
        googleCalendarUrl: 'https://calendar.google.com',
      });
      expect(html).toContain('Bob');
      expect(html).toContain('Office');
    });
  });

  describe('advertisementCreatedEmail', () => {
    it('generates advertisement email with all fields', () => {
      const html = advertisementCreatedEmail({
        name: 'John',
        title: 'Amazing Ad',
        startDate: '2026-06-01T00:00:00Z',
        endDate: '2026-06-30T00:00:00Z',
        description: 'Great product\nNew line',
        callToAction: 'Learn More',
        ctaUrl: 'https://example.com',
        imageUrl: 'https://example.com/image.jpg',
        tags: ['tag1', 'tag2'],
      });
      expect(html).toContain('John');
      expect(html).toContain('Amazing Ad');
      expect(html).toContain('tag1');
      expect(html).toContain('Learn More');
    });

    it('generates advertisement email with minimal fields', () => {
      const html = advertisementCreatedEmail({
        name: 'John',
        title: 'Simple Ad',
        startDate: '2026-06-01T00:00:00Z',
        endDate: '2026-06-30T00:00:00Z',
      });
      expect(html).toContain('John');
      expect(html).toContain('Simple Ad');
    });
  });

  describe('kycRejectedEmail', () => {
    it('generates KYC rejected email', () => {
      const html = kycRejectedEmail('Alice', 'Documents manquants');
      expect(html).toContain('Alice');
      expect(html).toContain('Documents manquants');
    });

    it('generates KYC rejected email without reason', () => {
      const html = kycRejectedEmail('Bob');
      expect(html).toContain('Bob');
    });
  });

  describe('accountSuspendedEmail', () => {
    it('states the reason the account was suspended', () => {
      const html = accountSuspendedEmail('Alice', 'Trois pénalités impayées');
      expect(html).toContain('Alice');
      expect(html).toContain('Motif :');
      expect(html).toContain('Trois pénalités impayées');
    });

    it('omits the motive block when no reason was given', () => {
      const html = accountSuspendedEmail('Bob');
      expect(html).toContain('Bob');
      expect(html).not.toContain('Motif :');
    });

    it('escapes a reason typed by an admin', () => {
      // The reason is free text from the admin console and lands in HTML.
      const html = accountSuspendedEmail('Alice', '<script>alert(1)</script>');
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });
  });

  describe('paymentRejectedEmail', () => {
    it('generates payment rejected email with reason', () => {
      const html = paymentRejectedEmail('Fonds insuffisants');
      expect(html).toContain("n'avons pas pu valider votre paiement");
    });

    it('generates payment rejected email without reason', () => {
      const html = paymentRejectedEmail();
      expect(html).toContain("n'avons pas pu valider votre paiement");
    });
  });

  describe('paymentReceiptEmail', () => {
    const receipt = {
      description: 'Déblocage <du contact>',
      amount: 1500,
      paidAt: new Date('2026-11-26T09:42:00Z'),
      method: 'MTN Mobile Money',
      reference: 'PAY-7F3K2Q',
      invoiceAttached: true,
    };

    it('is the confirmation and the invoice in one', () => {
      const html = paymentReceiptEmail('Alice', receipt);
      expect(html).toContain('Alice');
      expect(html).toContain('Déblocage &lt;du contact&gt;');
      expect(html).toContain('1\u202f500 FCFA');
      expect(html).toContain('MTN Mobile Money');
      expect(html).toContain('PAY-7F3K2Q');
      expect(html).toContain('26 nov. 2026, 10:42');
      expect(html).toContain('Votre facture est jointe à ce message');
    });

    it('says the amount in the currency the network charged', () => {
      const html = paymentReceiptEmail('Alice', {
        ...receipt,
        amount: 2.5,
        currency: 'USD',
      });
      expect(html).toContain('2,50\u00a0$');
      expect(html).not.toContain('FCFA');
    });

    it('still confirms the payment when the PDF could not be made', () => {
      const html = paymentReceiptEmail('Alice', {
        ...receipt,
        invoiceAttached: false,
        method: null,
      });
      expect(html).not.toContain('jointe');
      expect(html).toContain(
        "Votre facture sera disponible dans l'application",
      );
      expect(html).not.toContain('>Paiement<');
    });

    it('writes a plain hyphen, not a long dash', () => {
      const html = paymentReceiptEmail('Alice', {
        ...receipt,
        description: 'Pack Rabotka Business — 4 CV à analyser',
      });
      expect(html).toContain('Pack Rabotka Business - 4 CV à analyser');
      expect(html).not.toContain('—');
      expect(paymentReceiptSubject('Déblocage — Saisie')).toBe(
        'Paiement confirmé - Déblocage - Saisie',
      );
    });
  });

  describe('kycReviewRequestedEmail', () => {
    it('names the profile and links to it', () => {
      const html = kycReviewRequestedEmail({
        reviewerFirstName: 'Alice',
        profileName: 'Awa <Mboko>',
        profileType: 'EMPLOYER',
        city: 'Pointe-Noire',
        reviewUrl: 'https://admin.rabotka.work/profiles/p1',
      });
      expect(html).toContain('Alice');
      expect(html).toContain('Awa &lt;Mboko&gt;');
      expect(html).toContain('Employeur · Pointe-Noire');
      expect(html).toContain('href="https://admin.rabotka.work/profiles/p1"');
      expect(html).toContain('Examiner le profil');
    });

    it('omits the city when the profile has none', () => {
      const html = kycReviewRequestedEmail({
        reviewerFirstName: 'Alice',
        profileName: 'Awa Mboko',
        profileType: 'WORKER',
        city: null,
        reviewUrl: 'https://admin.rabotka.work/profiles/p1',
      });
      expect(html).toContain('Travailleur');
      expect(html).not.toContain('Travailleur ·');
    });
  });

  describe('referralRewardedEmail', () => {
    it('says the credit in the parrain’s currency when given', () => {
      const html = referralRewardedEmail('Awa', {
        refereeName: 'Jo',
        creditedAmount: 500,
        creditedMoney: '0,9 $',
        appUrl: 'https://www.rabotka.work',
      });
      expect(html).toContain('<strong>0,9 $</strong>');
      expect(html).not.toContain('FCFA');
    });

    it('in FCFA otherwise', () => {
      const html = referralRewardedEmail('Awa', {
        refereeName: 'Jo',
        creditedAmount: 500,
        appUrl: 'https://www.rabotka.work',
      });
      expect(html).toContain('500 FCFA');
    });
  });
});
