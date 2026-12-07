/**
 * PaymentRequestService under a string token, for the services its own file
 * imports (WhatsAppService): they resolve it through ModuleRef with a
 * type-only import, which keeps the two files out of an import cycle.
 */
export const LOCAL_MONEY = 'LOCAL_MONEY';

/** What `localMoney` needs of PaymentRequestService (type-only, see above). */
type LocalMoneySource = {
  moneyFormatterForProfile(
    profileId: string,
    xafs: number[],
  ): Promise<(xaf: number) => string>;
};

/** What `localMoney` needs of ModuleRef. */
type Resolver = {
  get<T>(token: string, options: { strict: false }): T;
};

/**
 * Says XAF amounts in a profile's currency (« 0,2 $ », « 100 FCFA »), or
 * undefined — the caller then says FCFA — when it cannot: no resolver, or
 * PaymentRequestService not registered in this process (`get` throws).
 */
export async function localMoney(
  moduleRef: Resolver | undefined,
  profileId: string,
  xafs: number[],
): Promise<((xaf: number) => string) | undefined> {
  try {
    const payments = moduleRef?.get<LocalMoneySource | undefined>(LOCAL_MONEY, {
      strict: false,
    });
    return await payments?.moneyFormatterForProfile(profileId, xafs);
  } catch {
    return undefined;
  }
}
