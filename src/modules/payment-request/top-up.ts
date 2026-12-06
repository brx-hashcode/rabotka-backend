/**
 * Wallet top-ups in the payer's own currency. The wallet keeps XAF (the
 * books); a payer outside the CFA zone chooses and pays a round amount in
 * their currency (« 5 $ »), and is credited its XAF value at the rate their
 * prices are converted at. Pure functions: the service supplies the rate.
 */

/** The XAF bounds, as the WhatsApp credit-wallet flow has them. */
export const TOP_UP_MIN_XAF = 500;
export const TOP_UP_MAX_XAF = 500_000;
/** The amounts offered in the CFA zone; elsewhere, their round equivalents. */
export const TOP_UP_PRESETS_XAF = [1000, 2500, 5000, 10_000] as const;

export type TopUpOptions = {
  /** What the payer types and is charged in (XAF / XOF in the CFA zone). */
  currency: string;
  /** Digits allowed after the decimal point. */
  decimals: number;
  min: number;
  max: number;
  presets: number[];
};

/** The CFA zone, and anywhere a rate is missing: francs as set. */
export function cfaTopUpOptions(currency = 'XAF'): TopUpOptions {
  return {
    currency,
    decimals: 0,
    min: TOP_UP_MIN_XAF,
    max: TOP_UP_MAX_XAF,
    presets: [...TOP_UP_PRESETS_XAF],
  };
}

/**
 * Units of `currency` one XAF buys at checkout: the day's rate plus the
 * admin's margin, as `toLocalAmount` prices with — so 5 $ topped up is worth
 * 5 $ of Rabotka prices.
 */
export function chargeRate(perXaf: number, marginPercent: number): number {
  return perXaf * (1 + Math.max(0, marginPercent) / 100);
}

/** The next round amount at or above `x`: 1, 2, 2.5, 5 × a power of ten. */
export function niceUp(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) {
    const candidate = Number((m * magnitude).toPrecision(12));
    if (candidate >= x - 1e-9) return candidate;
  }
  return 10 * magnitude;
}

/**
 * The options for a currency outside the CFA zone. The bounds are the XAF
 * ones converted, rounded inwards (a typed minimum never credits under 500
 * XAF, a maximum never over 500 000); the presets are round amounts.
 */
export function localTopUpOptions(
  currency: string,
  rate: number,
  decimals: number,
): TopUpOptions {
  const unit = 10 ** -Math.max(0, decimals);
  const min = roundTo(
    Math.ceil((TOP_UP_MIN_XAF * rate) / unit - 1e-9) * unit,
    decimals,
  );
  const max = roundTo(
    Math.floor((TOP_UP_MAX_XAF * rate) / unit + 1e-9) * unit,
    decimals,
  );
  const presets = [
    ...new Set(TOP_UP_PRESETS_XAF.map((xaf) => niceUp(xaf * rate))),
  ].filter((p) => p >= min && p <= max);
  return { currency, decimals: Math.max(0, decimals), min, max, presets };
}

/**
 * The XAF a local amount credits: rounded down, so the wallet never holds
 * more than was paid for.
 */
export function xafForLocal(amount: number, rate: number): number {
  return Math.floor(amount / rate + 1e-9);
}

/** Why `amount` cannot be topped up under `options`, or null. */
export function topUpAmountError(
  amount: number,
  options: TopUpOptions,
  money: (n: number) => string,
): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return 'Montant invalide.';
  if (roundTo(amount, options.decimals) !== amount) {
    return options.decimals === 0
      ? 'Saisissez un montant sans centimes.'
      : `Au plus ${options.decimals} chiffres après la virgule.`;
  }
  if (amount < options.min) return `Le minimum est de ${money(options.min)}.`;
  if (amount > options.max) return `Le maximum est de ${money(options.max)}.`;
  return null;
}

function roundTo(n: number, decimals: number): number {
  return Number(n.toFixed(Math.max(0, decimals)));
}
