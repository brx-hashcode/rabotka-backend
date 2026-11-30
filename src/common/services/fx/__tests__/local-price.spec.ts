import { decimalsOf, toLocalAmount } from '../local-price';

const rules = (decimals: number, significantDigits = 2, marginPercent = 0) => ({
  decimals,
  significantDigits,
  marginPercent,
});

describe('toLocalAmount', () => {
  it('charges a CFA price exactly as set, in either franc', () => {
    expect(toLocalAmount(1000, 'XAF', 1, rules(0))).toBe(1000);
    expect(toLocalAmount(1250, 'XOF', 1, rules(0))).toBe(1250);
  });

  it('converts and rounds to the nearest clean figure', () => {
    // 1 000 XAF at 3.9747 CDF = 3 974.7 → 4 000 CDF
    expect(toLocalAmount(1000, 'CDF', 3.974701, rules(0))).toBe(4000);
    // 1 000 XAF at 0.2217 KES = 221.7 → 220 KES
    expect(toLocalAmount(1000, 'KES', 0.221684, rules(0))).toBe(220);
    // 25 000 XAF at 6.794 UGX = 169 857 → 170 000 UGX
    expect(toLocalAmount(25000, 'UGX', 6.794274, rules(0))).toBe(170000);
  });

  describe('a currency with cents is charged in half units, rounded up', () => {
    it('cents above .50 make the next whole unit', () => {
      // 1 000 XAF at 0.001701 USD = 1.701 → $2
      expect(toLocalAmount(1000, 'USD', 0.001701, rules(2))).toBe(2);
      expect(toLocalAmount(1000, 'USD', 0.00151, rules(2))).toBe(2);
    });

    it('cents up to .50 make .50', () => {
      // 1.20 → $1.50; exactly 1.50 stays $1.50
      expect(toLocalAmount(1000, 'USD', 0.0012, rules(2))).toBe(1.5);
      expect(toLocalAmount(1000, 'USD', 0.0015, rules(2))).toBe(1.5);
      // 0.30 → $0.50
      expect(toLocalAmount(1000, 'USD', 0.0003, rules(2))).toBe(0.5);
    });

    it('keeps a whole amount whole', () => {
      expect(toLocalAmount(1000, 'USD', 0.003, rules(2))).toBe(3);
    });

    it('ignores the significant digits, whatever they are', () => {
      expect(toLocalAmount(1000, 'USD', 0.001701, rules(2, 1))).toBe(2);
      // 34.12 stays near its value: $34.50, not $34 nor $30
      expect(toLocalAmount(1000, 'USD', 0.03412, rules(2, 1))).toBe(34.5);
    });
  });

  it('adds the margin before rounding', () => {
    // 1.701 × 1.10 = 1.871 → $2
    expect(toLocalAmount(1000, 'USD', 0.001701, rules(2, 2, 10))).toBe(2);
    // 1.2 × 1.10 = 1.32 → $1.50
    expect(toLocalAmount(1000, 'USD', 0.0012, rules(2, 2, 10))).toBe(1.5);
  });

  it('never goes finer than the currency allows, nor down to nothing', () => {
    // 1 XAF in USD is 0.0017: the smallest price is half a dollar.
    expect(toLocalAmount(1, 'USD', 0.001701, rules(2))).toBe(0.5);
    // A currency without decimals keeps whole units.
    expect(toLocalAmount(5, 'GHS', 0.019942, rules(0))).toBe(1);
  });

  it('prices nothing at zero', () => {
    expect(toLocalAmount(0, 'USD', 0.0017, rules(2))).toBe(0);
  });
});

describe('decimalsOf', () => {
  it("reads pawaPay's decimalsInAmount", () => {
    expect(decimalsOf('TWO_PLACES')).toBe(2);
    expect(decimalsOf('TWO')).toBe(2);
    expect(decimalsOf('NONE')).toBe(0);
    expect(decimalsOf(undefined)).toBe(0);
  });
});
