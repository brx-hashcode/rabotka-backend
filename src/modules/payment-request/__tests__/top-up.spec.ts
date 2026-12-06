import {
  cfaTopUpOptions,
  chargeRate,
  localTopUpOptions,
  niceUp,
  topUpAmountError,
  xafForLocal,
} from '../top-up';
import { toLocalAmount } from '../../../common/services/fx/local-price';

describe('wallet top-up amounts', () => {
  it.each([
    [1.701, 2],
    [4.25, 5],
    [8.505, 10],
    [17.01, 20],
    [230, 250],
    [575, 1000],
    [2, 2],
    [0.86, 1],
  ])('rounds %p up to the round amount %p', (x, nice) => {
    expect(niceUp(x)).toBe(nice);
  });

  it('adds the margin prices are converted with', () => {
    expect(chargeRate(0.002, 10)).toBeCloseTo(0.0022);
    expect(chargeRate(0.002, -5)).toBe(0.002);
  });

  it('gives a currency without cents whole bounds and round presets', () => {
    expect(localTopUpOptions('KES', 0.23, 0)).toEqual({
      currency: 'KES',
      decimals: 0,
      min: 115,
      max: 115_000,
      presets: [250, 1000, 2000, 2500],
    });
  });

  it('keeps the francs as set', () => {
    expect(cfaTopUpOptions('XOF')).toMatchObject({
      currency: 'XOF',
      min: 500,
      max: 500_000,
    });
  });

  it('credits XAF worth what was paid, as prices are converted', () => {
    const rate = 0.001701;
    const xaf = xafForLocal(5, rate);
    expect(xaf).toBe(2939);
    // The balance then reads back as the 5 $ paid.
    expect(
      toLocalAmount(xaf, 'USD', rate, {
        decimals: 2,
        significantDigits: 2,
        marginPercent: 0,
      }),
    ).toBe(5);
  });

  it('never credits outside the XAF bounds at the converted bounds', () => {
    const rate = 0.001701;
    const { min, max } = localTopUpOptions('USD', rate, 2);
    expect(xafForLocal(min, rate)).toBeGreaterThanOrEqual(500);
    expect(xafForLocal(max, rate)).toBeLessThanOrEqual(500_000);
  });

  it('says why an amount is refused', () => {
    const options = localTopUpOptions('USD', 0.001701, 2);
    const money = (n: number) => `${n} $`;
    expect(topUpAmountError(5, options, money)).toBeNull();
    expect(topUpAmountError(0, options, money)).toBe('Montant invalide.');
    expect(topUpAmountError(0.5, options, money)).toBe(
      'Le minimum est de 0.86 $.',
    );
    expect(topUpAmountError(1.005, options, money)).toBe(
      'Au plus 2 chiffres après la virgule.',
    );
    expect(topUpAmountError(1500.5, cfaTopUpOptions(), money)).toBe(
      'Saisissez un montant sans centimes.',
    );
  });
});
