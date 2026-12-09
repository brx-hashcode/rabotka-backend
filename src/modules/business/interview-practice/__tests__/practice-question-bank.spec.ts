import {
  PRACTICE_QUESTIONS_MAX,
  PRACTICE_QUESTIONS_MIN,
} from '../../../system-config/practice-questions';
import { sessionPlan, slotInstruction } from '../practice-question-bank';

const families = (n: number, seed = 0, introduced = false) =>
  sessionPlan(n, seed, introduced).map((s) => s.family);

describe('practice question bank', () => {
  it('opens, closes, and fills the middle in the order a recruiter would', () => {
    expect(families(3)).toEqual(['OPENING', 'TRADE', 'CLOSING']);
    expect(families(5)).toEqual([
      'OPENING',
      'TRADE',
      'BEHAVIORAL',
      'SITUATIONAL',
      'CLOSING',
    ]);
    expect(families(10)).toEqual([
      'OPENING',
      'TRADE',
      'BEHAVIORAL',
      'SITUATIONAL',
      'TRADE',
      'CLASSIC',
      'MOTIVATION',
      'BEHAVIORAL',
      'SITUATIONAL',
      'CLOSING',
    ]);
  });

  it('has a plan for every count the setting allows, and bounds the rest', () => {
    for (let n = PRACTICE_QUESTIONS_MIN; n <= PRACTICE_QUESTIONS_MAX; n++) {
      expect(sessionPlan(n, 1)).toHaveLength(n);
    }
    expect(sessionPlan(1, 1)).toHaveLength(PRACTICE_QUESTIONS_MIN);
    expect(sessionPlan(40, 1)).toHaveLength(PRACTICE_QUESTIONS_MAX);
  });

  it('never asks again for an introduction or a motivation once given', () => {
    const plan = families(10, 0, true);
    expect(plan[0]).toBe('TRADE_OPENING');
    expect(plan).not.toContain('OPENING');
    expect(plan).not.toContain('MOTIVATION');
    expect(plan).toHaveLength(10);
  });

  it('turns the themes with the seed, never twice the same in a session', () => {
    const themes = (seed: number) =>
      sessionPlan(10, seed)
        .filter((s) => s.family === 'BEHAVIORAL')
        .map((s) => s.variant);
    expect(new Set(themes(0)).size).toBe(2);
    expect(themes(0)).not.toEqual(themes(1));
    const classics = sessionPlan(10, 0, true).filter(
      (s) => s.family === 'CLASSIC',
    );
    expect(new Set(classics.map((s) => s.variant)).size).toBe(2);
  });

  it('words every slot in both languages', () => {
    for (const seed of [0, 1, 2, 3, 4, 5, 6]) {
      for (const slot of [
        ...sessionPlan(10, seed),
        ...sessionPlan(10, seed, true),
      ]) {
        expect(slotInstruction(slot, 'fr')).toMatch(/\S{3}/);
        expect(slotInstruction(slot, 'en')).toMatch(/\S{3}/);
      }
    }
    const star = slotInstruction(
      { family: 'BEHAVIORAL', variant: 'conflict' },
      'fr',
    );
    expect(star).toContain('Parlez-moi d’une fois où');
    expect(star).toContain('STAR');
  });
});
