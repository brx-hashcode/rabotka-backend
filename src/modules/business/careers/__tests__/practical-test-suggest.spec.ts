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
});
