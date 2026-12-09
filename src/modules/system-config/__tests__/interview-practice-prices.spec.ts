import {
  interviewPracticePriceFor,
  parseInterviewPracticePrices,
} from '../interview-practice-prices';

describe('interview practice prices', () => {
  it('reads a table of XAF prices per country', () => {
    expect(parseInterviewPracticePrices('{"CG": 1000, "CD": 1500}')).toEqual({
      CG: 1000,
      CD: 1500,
    });
    expect(parseInterviewPracticePrices('{}')).toEqual({});
  });

  it('refuses anything malformed, in French', () => {
    expect(() => parseInterviewPracticePrices('nope')).toThrow('JSON valide');
    expect(() => parseInterviewPracticePrices('{"cg": 1000}')).toThrow(
      'Code pays invalide',
    );
    expect(() => parseInterviewPracticePrices('{"CG": -5}')).toThrow(
      'entier positif',
    );
    expect(() => parseInterviewPracticePrices('{"CG": 10.5}')).toThrow(
      'entier positif',
    );
  });

  it('has no price for a country absent or priced 0: free there', () => {
    const table = { CG: 1000, GA: 0 };
    expect(interviewPracticePriceFor(table, 'cg')).toBe(1000);
    expect(interviewPracticePriceFor(table, 'GA')).toBeNull();
    expect(interviewPracticePriceFor(table, 'CM')).toBeNull();
    expect(interviewPracticePriceFor(table, null)).toBeNull();
  });
});
