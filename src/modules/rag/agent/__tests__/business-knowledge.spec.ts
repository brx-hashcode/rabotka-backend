import { AccountStatus, ProfileType, VerificationStatus } from '@prisma/client';
import { BUSINESS_ADDRESS, pointsToBusiness } from '../business';
import { buildAnonymousSystemPrompt, buildSystemPrompt } from '../prompts';

/**
 * 2026-12-07 : « Rabotka est un ATS ? » a reçu « Non, Rabotka n'est pas un ATS…
 * il n'y a ni CV ». Rabotka Business est l'ATS de Rabotka, et les travailleurs
 * peuvent ajouter leur CV. Le corpus n'en disait rien, et le prompt affirmait
 * l'inverse.
 */
const grounding = [
  {
    title: 'Titre',
    section: 'Section',
    text: 'Un extrait de la documentation.',
  },
];

const registered = (profileType: ProfileType) =>
  buildSystemPrompt({
    firstName: 'Marie',
    profileType,
    accountStatus: AccountStatus.ACTIVE,
    verificationStatus: VerificationStatus.VERIFIED,
    categorySlugs: [],
    grounding,
    requiredTools: [],
    language: 'fr',
  });

const anonymous = buildAnonymousSystemPrompt({ grounding, language: 'fr' });

describe('ce que VoVa sait de Rabotka Business', () => {
  it.each([
    ['travailleur', registered(ProfileType.WORKER)],
    ['recruteur', registered(ProfileType.EMPLOYER)],
    ['sans compte', anonymous],
  ])('le prompt %s présente Rabotka Business et son adresse', (_, prompt) => {
    expect(prompt).toContain('Rabotka Business');
    expect(prompt).toContain(BUSINESS_ADDRESS);
    // Le partage décidé avec le produit : par besoin, pas par taille.
    expect(prompt).toContain('Une mission ponctuelle');
  });

  it.each([
    ['travailleur', registered(ProfileType.WORKER)],
    ['sans compte', anonymous],
  ])("le prompt %s n'affirme plus que Rabotka n'a pas de CV", (_, prompt) => {
    expect(prompt).not.toMatch(/ni CV|ni abonnement/);
    // L'intention d'origine reste : pas de diplômes inventés.
    expect(prompt).toContain('ne délivre ni diplômes ni certifications');
  });

  it("autorise l'adresse Business, et elle seule, à qui n'a pas de compte", () => {
    expect(anonymous).toContain("N'écris JAMAIS un lien");
    expect(anonymous).toContain(
      "Seule exception : l'adresse de Rabotka Business",
    );
  });

  // La carte d'inscription ouvre un compte travailleur ou employeur : la
  // mauvaise porte pour une entreprise.
  it('ne fait pas dire « pas encore de compte » quand on envoie vers Business', () => {
    expect(anonymous).toContain(
      "Quand tu envoies quelqu'un vers Rabotka Business, ne dis PAS que son numéro n'a pas encore de compte Rabotka",
    );
  });
});

describe('pointsToBusiness', () => {
  it.each([
    'Rendez-vous sur business.rabotka.work.',
    'C’est sur *business.rabotka.work*',
    'BUSINESS.RABOTKA.WORK',
  ])('reconnaît %s', (reply) => {
    expect(pointsToBusiness(reply)).toBe(true);
  });

  it.each([
    'Rabotka Business existe, demandez-moi.',
    'Allez sur www.rabotka.work',
    'Votre numéro n’a pas encore de compte Rabotka.',
  ])('ignore %s', (reply) => {
    expect(pointsToBusiness(reply)).toBe(false);
  });
});
