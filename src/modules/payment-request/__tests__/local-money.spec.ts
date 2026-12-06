import { LOCAL_MONEY, localMoney } from '../local-money.token';

describe('localMoney', () => {
  it('asks PaymentRequestService for the profile’s formatter', async () => {
    const format = (xaf: number) => `${xaf / 1000} $`;
    const payments = {
      moneyFormatterForProfile: jest.fn().mockResolvedValue(format),
    };
    const moduleRef = { get: jest.fn().mockReturnValue(payments) };

    const money = await localMoney(moduleRef, 'p-1', [500]);

    expect(moduleRef.get).toHaveBeenCalledWith(LOCAL_MONEY, { strict: false });
    expect(payments.moneyFormatterForProfile).toHaveBeenCalledWith(
      'p-1',
      [500],
    );
    expect(money?.(500)).toBe('0.5 $');
  });

  it('is undefined (FCFA) without a resolver or a registered service', async () => {
    expect(await localMoney(undefined, 'p-1', [500])).toBeUndefined();
    const moduleRef = {
      get: jest.fn(() => {
        throw new Error('not registered');
      }),
    };
    expect(await localMoney(moduleRef, 'p-1', [500])).toBeUndefined();
  });
});
