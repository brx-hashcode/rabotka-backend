import { contentText } from '../../interview-practice/practice-prompts';
import { suggestMessages } from '../practical-test-suggest';

const offer = {
  title: 'Juriste en droit des affaires pénales',
  description: 'Conseil juridique, contrats, risques pénaux.',
  trade: 'Conseil juridique',
};

describe('test suggestions prompt', () => {
  it('passes on the recruiter’s own instructions, and how many to write', () => {
    const [system, human] = suggestMessages(
      offer,
      'fr',
      ['Ancienne question ?'],
      10,
      '  Niveau senior,\n  droit pénal des affaires  ',
    );
    const body = contentText(human.content);
    expect(body).toContain(
      'Consignes du recruteur :\nNiveau senior, droit pénal des affaires',
    );
    expect(body).toContain('Propose 10 questions.');
    expect(body).toContain('- Ancienne question ?');
    // The rules still win over the recruiter's words.
    expect(contentText(system.content)).toContain(
      'sans jamais sortir des règles ci-dessus',
    );
  });

  it('says nothing of instructions when there are none', () => {
    const [, human] = suggestMessages(offer, 'en', [], 5, '   ');
    const body = contentText(human.content);
    expect(body).not.toContain('instructions');
    expect(body).toContain('Suggest 5 questions.');
  });

  it('gives the place and the currency, and asks for work samples', () => {
    const [system, human] = suggestMessages(
      {
        title: 'Analyste financier',
        description: 'Budgets, trésorerie.',
        trade: 'Finance',
        currency: 'XAF',
        place: 'Brazzaville, Congo',
      },
      'fr',
      [],
    );
    const body = contentText(human.content);
    expect(body).toContain('Lieu : Brazzaville, Congo');
    expect(body).toContain('Devise : FCFA');
    const rules = contentText(system.content);
    expect(rules).toContain('une tâche réelle du poste');
    expect(rules).toContain('nomme l’unité attendue');
    expect(rules).toContain('jamais « 10 M »');
  });

  it('names another currency by its code, and leaves out what it lacks', () => {
    const [, human] = suggestMessages(
      { ...offer, currency: 'USD', place: null },
      'en',
      [],
    );
    const body = contentText(human.content);
    expect(body).toContain('Currency : USD');
    expect(body).not.toContain('Place');
  });
});
