import { seatsFull, seatsLeft, statusForSeats } from '../utils/offer-seats';

describe('offer seats', () => {
  it('fills an offer at its number of posts', () => {
    expect(seatsFull(1, 2)).toBe(false);
    expect(seatsFull(2, 2)).toBe(true);
    expect(seatsLeft(3, 1)).toBe(2);
    expect(seatsLeft(1, 3)).toBe(0);
    expect(statusForSeats(0, 2)).toBe('ACTIVE');
    expect(statusForSeats(1, 2)).toBe('PARTIALLY_FILLED');
    expect(statusForSeats(2, 2)).toBe('FILLED');
  });

  it('never fills an offer without a number of posts', () => {
    expect(seatsFull(50, null)).toBe(false);
    expect(seatsLeft(null, 4)).toBeNull();
    expect(statusForSeats(0, null)).toBe('ACTIVE');
    expect(statusForSeats(12, null)).toBe('PARTIALLY_FILLED');
  });
});
