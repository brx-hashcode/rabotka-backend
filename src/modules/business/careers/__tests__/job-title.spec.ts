import { titleWithGender } from '../job-title';

describe('titleWithGender', () => {
  it('adds « (H/F) » to a French title', () => {
    expect(titleWithGender('Spécialiste en détection de la fraude', 'fr')).toBe(
      'Spécialiste en détection de la fraude (H/F)',
    );
    expect(titleWithGender('  Comptable ', 'fr')).toBe('Comptable (H/F)');
  });

  it('leaves a title that already says it', () => {
    for (const t of [
      'Comptable H/F',
      'Comptable (F/H)',
      'Caissier ou caissière',
      'Serveur/Serveuse',
      'Assistant(e) de direction',
      'Homme ou femme de ménage',
    ]) {
      expect(titleWithGender(t, 'fr')).toBe(t);
    }
  });

  it('adds nothing in English, nor to an empty title', () => {
    expect(titleWithGender('Accountant', 'en')).toBe('Accountant');
    expect(titleWithGender(' ', 'fr')).toBe('');
  });
});
