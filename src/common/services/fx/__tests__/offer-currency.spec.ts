import { formatOfferMoney, offerCurrencyFor } from '../offer-currency';

describe('offerCurrencyFor', () => {
  it('pays the DRC in dollars and the CFA zone in its franc', () => {
    expect(offerCurrencyFor('CD')).toBe('USD');
    expect(offerCurrencyFor('cg')).toBe('XAF');
    expect(offerCurrencyFor('SN')).toBe('XOF');
    expect(offerCurrencyFor('KE')).toBe('KES');
  });

  it('keeps FCFA for an unknown or missing country', () => {
    expect(offerCurrencyFor(null)).toBe('XAF');
    expect(offerCurrencyFor('FR')).toBe('XAF');
  });
});

describe('formatOfferMoney', () => {
  it('says FCFA for both francs, the symbol elsewhere', () => {
    expect(formatOfferMoney(15000, 'XAF').replace(/\s/g, ' ')).toBe(
      '15 000 FCFA',
    );
    expect(formatOfferMoney(15000, 'XOF')).toContain('FCFA');
    expect(formatOfferMoney(50, 'USD').replace(/\s/g, ' ')).toBe('50 $');
    expect(formatOfferMoney(1.5, 'USD').replace(/\s/g, ' ')).toBe('1,50 $');
  });
});
