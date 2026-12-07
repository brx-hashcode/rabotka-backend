import { formatPenaltyReminderDay } from '../penalty.messages';

describe('formatPenaltyReminderDay', () => {
  const base = {
    firstName: 'Awa',
    amount: 500,
    dayNumber: 1,
    totalUnpaid: 1500,
  };

  it('says the penalty and the total in FCFA by default', () => {
    const text = formatPenaltyReminderDay(base);
    expect(text).toContain('*500 FCFA*');
    expect(text).toContain('*Total impaye*: 1 500 FCFA');
  });

  it('in the worker’s currency when given', () => {
    const text = formatPenaltyReminderDay({
      ...base,
      money: (xaf) => `${(xaf / 560).toFixed(1).replace('.', ',')} $`,
    });
    expect(text).toContain('*0,9 $*');
    expect(text).toContain('*Total impaye*: 2,7 $');
    expect(text).not.toContain('FCFA');
  });
});
