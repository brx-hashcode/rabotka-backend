import { applicantPhone } from '../applicant-phone';

describe('a careers-page applicant’s phone', () => {
  it('is kept as E.164 when valid in one of the countries Business is open in', () => {
    expect(applicantPhone('+242 06 123 45 67')).toBe('+242061234567');
    expect(applicantPhone('+243 81 234 5678')).toBe('+243812345678');
    expect(applicantPhone('+254712345678')).toBe('+254712345678');
    expect(applicantPhone('00221 77 123 45 67')).toBe('+221771234567');
  });

  it('is refused when too short for its country, or from elsewhere', () => {
    expect(applicantPhone('+242 06 123 45')).toBeNull();
    expect(applicantPhone('+33 6 12 34 56 78')).toBeNull();
    expect(applicantPhone('+234 803 123 4567')).toBeNull();
    expect(applicantPhone('abc')).toBeNull();
  });
});
