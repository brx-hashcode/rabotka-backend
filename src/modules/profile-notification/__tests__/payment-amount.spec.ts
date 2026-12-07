import { paymentAmount } from '../profile-notification.events';

describe('paymentAmount', () => {
  it('is what the network was charged, in its currency', () => {
    expect(
      paymentAmount({
        amount: 1000,
        charged_currency: 'USD',
        charged_amount: '1.75',
      }),
    ).toEqual({ amount: 1.75, currency: 'USD' });
  });

  it('is the XAF of the books before any charge', () => {
    expect(
      paymentAmount({
        amount: '1000',
        charged_currency: null,
        charged_amount: null,
      }),
    ).toEqual({ amount: 1000 });
    expect(paymentAmount({ amount: 1000 })).toEqual({ amount: 1000 });
  });
});
