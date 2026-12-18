import { Prisma } from '@prisma/client';
import {
  effectiveStatus,
  offerLetterBadge,
  offerLetterHtml,
  offerLetterView,
  payLabel,
  type OfferLetterRow,
} from '../offer-letter';

const row = (over: Partial<OfferLetterRow> = {}): OfferLetterRow => ({
  id: 'l1',
  created_at: new Date('2026-12-08T10:00:00Z'),
  position: 'Comptable',
  contract_type: 'CDI',
  start_date: new Date('2027-01-05T00:00:00Z'),
  amount: new Prisma.Decimal(250000),
  currency: 'XAF',
  payment_flow: 'MONTHLY',
  conditions: null,
  hours: null,
  probation: null,
  paid_leave: null,
  benefits: null,
  signer_name: null,
  language: 'fr',
  status: 'SENT',
  expires_at: new Date(Date.now() + 86_400_000),
  answered_at: null,
  answer_message: null,
  ...over,
});

/** `toLocaleString('fr-FR')` groups with a narrow no-break space. */
const plain = (s: string | null) => s?.replace(/\s/g, ' ') ?? null;

describe('offer letter helpers', () => {
  it('words the pay in the letter’s language, or leaves it to agree', () => {
    expect(plain(payLabel(250000, 'XAF', 'MONTHLY', 'fr'))).toBe(
      '250 000 FCFA par mois',
    );
    expect(plain(payLabel(250000, 'XAF', 'MONTHLY', 'en'))).toBe(
      '250 000 FCFA per month',
    );
    expect(plain(payLabel(80000, 'XAF', 'TASK', 'fr'))).toBe(
      '80 000 FCFA (forfait)',
    );
    expect(payLabel(null, 'XAF', 'MONTHLY', 'fr')).toBeNull();
  });

  it('reads a waiting letter past its date as expired, before the sweep', () => {
    expect(effectiveStatus(row())).toBe('SENT');
    expect(effectiveStatus(row({ expires_at: new Date(Date.now() - 1) }))).toBe(
      'EXPIRED',
    );
    expect(
      effectiveStatus(
        row({ status: 'ACCEPTED', expires_at: new Date(Date.now() - 1) }),
      ),
    ).toBe('ACCEPTED');
  });

  it('shows a waiting letter as cancelled once its application ended', () => {
    expect(offerLetterBadge(row(), 'PENDING')).toBe('SENT');
    expect(offerLetterBadge(row(), 'RETAINED')).toBe('SENT');
    expect(offerLetterBadge(row(), 'WITHDRAWN')).toBe('CANCELLED');
    expect(offerLetterBadge(row({ status: 'DECLINED' }), 'REFUSED')).toBe(
      'DECLINED',
    );
    expect(offerLetterBadge(undefined, 'PENDING')).toBeNull();
  });

  it('gives both sides the same terms, with a plain date', () => {
    const view = offerLetterView(row());
    expect(plain(view.pay)).toBe('250 000 FCFA par mois');
    expect(view).toMatchObject({
      status: 'SENT',
      startDate: '2027-01-05',
      amount: 250000,
      contractType: 'CDI',
    });
  });

  it('escapes everything typed in the PDF page', () => {
    const html = offerLetterHtml({
      letter: row({
        position: '<script>x</script>',
        conditions: 'Période d’essai <b>3 mois</b>',
      }),
      businessName: 'Kamoa & Fils',
      logoUrl: null,
      candidateName: 'Ada <Lovelace>',
      location: null,
      statusUrl: 'https://business.rabotka.work/careers/status/t',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>3 mois</b>');
    expect(html).toContain('Kamoa &amp; Fils');
    expect(html).toContain('Ada &lt;Lovelace&gt;');
    expect(html).toContain('5 janvier 2027');
    expect(html).toContain('En ligne');
    expect(html).toContain('ne constitue pas un contrat de travail');
  });

  it('prints the answer instead of the deadline once accepted', () => {
    const html = offerLetterHtml({
      letter: row({
        status: 'ACCEPTED',
        answered_at: new Date('2026-12-09T09:00:00Z'),
      }),
      businessName: 'Kamoa',
      logoUrl: null,
      candidateName: 'Ada',
      location: 'Pointe-Noire',
      statusUrl: null,
    });
    expect(html).toContain('Acceptée en ligne le 9 décembre 2026');
    expect(html).not.toContain('valable jusqu’au');
  });

  it('is laid out as an offer letter: confidential, its subject, its terms in order, signed', () => {
    const html = offerLetterHtml({
      letter: row({
        hours: 'Du lundi au vendredi, 8h-17h',
        benefits: 'Transport pris en charge',
        paid_leave: '2,5 jours par mois travaillé',
        probation: '3 mois, renouvelable une fois',
        signer_name: 'Awa Mbemba',
      }),
      businessName: 'Kamoa',
      logoUrl: null,
      candidateName: 'Ada',
      location: 'Pointe-Noire',
      statusUrl: null,
    });
    expect(html).toContain('Confidentiel');
    expect(html).toContain(
      '<strong>Objet :</strong> proposition d’emploi, Comptable',
    );
    const at = [
      'Poste',
      'Type de contrat',
      'Lieu',
      'Date de début',
      'Horaires',
      'Rémunération',
      'Avantages',
      'Congés payés',
      'Période d’essai',
    ].map((k) => html.indexOf(`<th>${k}</th>`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain('Pour Kamoa,<br /><strong>Awa Mbemba</strong>');
  });

  it('leaves out a term not stated, and is in English for an English offer', () => {
    const html = offerLetterHtml({
      letter: row({ language: 'en' }),
      businessName: 'Kamoa',
      logoUrl: null,
      candidateName: 'Ada',
      location: 'Accra',
      statusUrl: null,
    });
    expect(html).not.toMatch(/Working hours|Probation|Paid leave|Benefits/);
    expect(html).toContain('<strong>Subject:</strong> job offer, Comptable');
    expect(html).toContain('For Kamoa,</p>');
  });
});
