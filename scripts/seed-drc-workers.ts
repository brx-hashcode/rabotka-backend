/**
 * Local test data: worker profiles in the DRC, so an employer or business in
 * Kinshasa has someone to be recommended (suggestions are scoped to the
 * viewer's country). Plus two unverified DRC workers (never suggested today)
 * and one in Congo-Brazzaville (must never appear in a DRC feed).
 *
 * Safe to run twice: every profile is keyed by its `seed-cd-*@rabotka.test`
 * e-mail (a reserved TLD, no mail can leave), and phones are +243 80…, a
 * prefix no DRC mobile network uses, so no WhatsApp reaches a real person.
 * `whatsapp_connected` is false on all of them.
 *
 * Usage (local database only):
 *   node_modules/.bin/tsx scripts/seed-drc-workers.ts            # create
 *   node_modules/.bin/tsx scripts/seed-drc-workers.ts --remove   # delete them
 *
 * Each gets the app's illustrated avatar (illustrated-avatar.ts) as an
 * inline SVG (`data:` URL): nothing is uploaded, the local storage being the
 * real public bucket.
 *
 * The ranked tier needs them embedded: the indexer picks up profiles with
 * `vector_indexed_at` null. Until then the feed serves them from its SQL
 * tiers (in-domain, then any eligible worker).
 */

import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  AVATAR_BACKGROUNDS,
  AVATAR_SKINS,
  illustratedAvatarSvg,
  type AvatarHair,
} from '../src/modules/profile/illustrated-avatar';

config({ path: '.env.local' });
config({ path: '.env' });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required');
const host = new URL(connectionString).hostname;
if (!['localhost', '127.0.0.1', 'postgres', 'db'].includes(host)) {
  throw new Error(`Refusing to seed a non-local database (${host}).`);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

const EMAIL = (n: number) =>
  `seed-cd-${String(n).padStart(2, '0')}@rabotka.test`;
const PHONE = (n: number) => `+24380000${String(n).padStart(4, '0')}`;
const DRC = 'République démocratique du Congo';

type Seed = {
  first: string;
  last: string;
  categories: string[];
  city: string;
  address: string;
  description: string;
  reliability: number;
  rating?: [avg: number, count: number];
  /** Not verified: documents sent and waiting, or none sent yet. */
  unverified?: 'PENDING' | 'NOT_SUBMITTED';
  country?: { code: string; name: string };
};

const WORKERS: Seed[] = [
  {
    first: 'Patrick',
    last: 'Mukendi',
    categories: ['Plomberie'],
    city: 'Kinshasa',
    address: 'Avenue Kasa-Vubu, Kalamu, Kinshasa',
    description:
      'Plombier depuis 9 ans : fuites, installation de chauffe-eau, débouchage, raccordements neufs. Disponible en semaine et le samedi.',
    reliability: 98,
    rating: [4.8, 23],
  },
  {
    first: 'Grâce',
    last: 'Mbuyi',
    categories: ['Soins à domicile', 'Aide à domicile'],
    city: 'Kinshasa',
    address: 'Quartier Righini, Lemba, Kinshasa',
    description:
      'Infirmière auxiliaire, soins à domicile pour personnes âgées : pansements, prise de tension, aide à la toilette et aux repas.',
    reliability: 100,
    rating: [4.9, 31],
  },
  {
    first: 'Jonathan',
    last: 'Kabila Ilunga',
    categories: ['Livraison & Courses', 'Transport & Conduite'],
    city: 'Kinshasa',
    address: 'Boulevard du 30 Juin, Gombe, Kinshasa',
    description:
      'Livreur à moto, je connais toute la ville. Courses, colis, documents, livraisons de restaurants. Permis A et B.',
    reliability: 92,
    rating: [4.5, 18],
  },
  {
    first: 'Didier',
    last: 'Tshibangu',
    categories: ['Mécanique automobile'],
    city: 'Kinshasa',
    address: 'Rond-point Victoire, Kalamu, Kinshasa',
    description:
      'Mécanicien auto (essence et diesel) : vidange, freins, embrayage, diagnostic électronique. Je me déplace avec mes outils.',
    reliability: 95,
    rating: [4.6, 27],
  },
  {
    first: 'Fiston',
    last: 'Kalonji',
    categories: ['Manutention', 'Déménagement'],
    city: 'Kinshasa',
    address: 'Marché Gambela, Kasa-Vubu, Kinshasa',
    description:
      'Manutentionnaire, chargement et déchargement de camions, déménagements, travail en entrepôt. Équipe de 3 personnes possible.',
    reliability: 88,
    rating: [4.3, 12],
  },
  {
    first: 'Esther',
    last: 'Ngalula',
    categories: ['Aide à domicile', 'Femme de ménage'],
    city: 'Kinshasa',
    address: 'Avenue de la Justice, Gombe, Kinshasa',
    description:
      'Aide ménagère sérieuse : ménage, repassage, cuisine simple, garde de la maison. Références disponibles.',
    reliability: 97,
    rating: [4.7, 22],
  },
  {
    first: 'Christian',
    last: 'Lukusa',
    categories: ['Électricité'],
    city: 'Kinshasa',
    address: 'Quartier Binza Pigeon, Ngaliema, Kinshasa',
    description:
      'Électricien bâtiment : installation, tableau électrique, dépannage, groupes électrogènes et panneaux solaires.',
    reliability: 94,
    rating: [4.6, 15],
  },
  {
    first: 'Blaise',
    last: 'Mutombo',
    categories: ['Transport & Conduite'],
    city: 'Kinshasa',
    address: 'Avenue Kianza, Ngiri-Ngiri, Kinshasa',
    description:
      'Chauffeur professionnel, 12 ans d’expérience. Conduite de véhicules de société, navettes aéroport, transport de personnel.',
    reliability: 99,
    rating: [4.9, 40],
  },
  {
    first: 'Rachel',
    last: 'Kabongo',
    categories: ['Livraison & Courses'],
    city: 'Kinshasa',
    address: 'Avenue Kimwenza, Lingwala, Kinshasa',
    description:
      'Courses au marché, achats pour particuliers et petites entreprises, livraison le jour même dans Kinshasa.',
    reliability: 85,
    rating: [4.2, 9],
  },
  {
    first: 'Héritier',
    last: 'Nzuzi',
    categories: ['Plomberie', 'Maçonnerie'],
    city: 'Kinshasa',
    address: 'Quartier Kingabwa, Limete, Kinshasa',
    description:
      'Plombier et maçon : salles de bain complètes, carrelage, réservoirs d’eau, réparations après inondation.',
    reliability: 90,
    rating: [4.4, 14],
  },
  {
    first: 'Josué',
    last: 'Mbala',
    categories: ['Mécanique automobile', 'Réparation de motos'],
    city: 'Kinshasa',
    address: 'Avenue Bongolo, Bandalungwa, Kinshasa',
    description:
      'Mécanicien moto et voiture, spécialisé dans l’entretien des flottes de motos de livraison.',
    reliability: 83,
    rating: [4.1, 8],
  },
  {
    first: 'Nathalie',
    last: 'Kasongo',
    categories: ['Couture & Retouche'],
    city: 'Kinshasa',
    address: 'Marché central, Gombe, Kinshasa',
    description:
      'Couturière : tenues en pagne, retouches, uniformes pour écoles et entreprises.',
    reliability: 96,
    rating: [4.8, 19],
  },
  {
    first: 'Serge',
    last: 'Banza',
    categories: ['Manutention', 'Gardiennage & Sécurité'],
    city: 'Lubumbashi',
    address: 'Avenue Mama Yemo, Lubumbashi',
    description:
      'Agent de sécurité et manutentionnaire, expérience en entrepôts miniers. Disponible de jour comme de nuit.',
    reliability: 91,
    rating: [4.5, 11],
  },
  {
    first: 'Mireille',
    last: 'Kapinga',
    categories: ['Soins à domicile'],
    city: 'Lubumbashi',
    address: 'Quartier Golf, Lubumbashi',
    description:
      'Aide-soignante, accompagnement de malades à domicile et à l’hôpital, garde de nuit.',
    reliability: 93,
    rating: [4.6, 13],
  },
  // Not verified: never suggested today (the next chantier will show them
  // with an « unverified » badge, after the verified ones).
  {
    first: 'Trésor',
    last: 'Mwamba',
    categories: ['Plomberie'],
    city: 'Kinshasa',
    address: 'Avenue Luambo Makiadi, Barumbu, Kinshasa',
    description:
      'Jeune plombier, 2 ans d’expérience, motivé et ponctuel. Pièce d’identité pas encore envoyée.',
    reliability: 100,
    unverified: 'NOT_SUBMITTED',
  },
  {
    first: 'Prisca',
    last: 'Ilunga',
    categories: ['Livraison & Courses'],
    city: 'Kinshasa',
    address: 'Quartier Yolo, Kalamu, Kinshasa',
    description:
      'Livraisons à pied et en taxi-bus, courses rapides dans le centre.',
    reliability: 100,
    unverified: 'PENDING',
  },
  // Congo-Brazzaville: must never show in a DRC feed without the filter.
  {
    first: 'Arnaud',
    last: 'Moukala',
    categories: ['Plomberie'],
    city: 'Brazzaville',
    address: 'Avenue de la Paix, Poto-Poto, Brazzaville',
    description:
      'Plombier à Brazzaville. Sert de contrôle : ne doit pas apparaître pour un employeur en RDC.',
    reliability: 99,
    rating: [4.9, 30],
    country: { code: 'CG', name: 'Congo' },
  },
];

const FEMALE = new Set([
  'Grâce',
  'Esther',
  'Rachel',
  'Nathalie',
  'Mireille',
  'Prisca',
]);

/** The app's own illustrated avatar, varied by index, as an inline SVG. */
function avatar(i: number, first: string): string {
  const hairs: AvatarHair[] = FEMALE.has(first)
    ? ['long', 'wrap', 'afro']
    : ['short', 'shaved', 'afro'];
  const svg = illustratedAvatarSvg({
    hair: hairs[i % hairs.length],
    skin: (i * 5) % AVATAR_SKINS.length,
    background: i % AVATAR_BACKGROUNDS.length,
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

async function remove() {
  const emails = WORKERS.map((_, i) => EMAIL(i + 1));
  const profiles = await prisma.profile.findMany({
    where: { email: { in: emails } },
    select: { id: true, person_id: true },
  });
  await prisma.profile.deleteMany({
    where: { id: { in: profiles.map((p) => p.id) } },
  });
  // Their people too, when no other profile uses the number.
  await prisma.person.deleteMany({
    where: {
      id: { in: profiles.map((p) => p.person_id) },
      profiles: { none: {} },
    },
  });
  console.log(`Removed ${profiles.length} seeded profiles.`);
}

async function seed() {
  const categories = new Map(
    (
      await prisma.jobCategory.findMany({ select: { id: true, name: true } })
    ).map((c) => [c.name, c.id]),
  );
  let created = 0;
  for (const [i, w] of WORKERS.entries()) {
    const email = EMAIL(i + 1);
    const existing = await prisma.profile.findFirst({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      // Test data: the avatar is the script's, refreshed on every run.
      await prisma.profile.update({
        where: { id: existing.id },
        data: { avatar_url: avatar(i, w.first) },
      });
      continue;
    }
    const phone = PHONE(i + 1);
    const person = await prisma.person.upsert({
      where: { phone },
      update: {},
      create: { phone },
      select: { id: true },
    });
    const categoryIds = w.categories
      .map((name) => categories.get(name))
      .filter((id): id is string => Boolean(id));
    const data: Prisma.ProfileUncheckedCreateInput = {
      person_id: person.id,
      email,
      phone,
      first_name: w.first,
      last_name: w.last,
      avatar_url: avatar(i, w.first),
      profile_type: 'WORKER',
      status: 'ACTIVE',
      billing_status: 'CLEAR',
      verification_status: w.unverified ?? 'VERIFIED',
      reliability_score: w.reliability,
      rating_avg: w.rating?.[0] ?? null,
      rating_count: w.rating?.[1] ?? 0,
      whatsapp_connected: false,
      description: w.description,
      address: w.address,
      city: w.city,
      country_code: w.country?.code ?? 'CD',
      country_name: w.country?.name ?? DRC,
      categories: {
        create: categoryIds.map((category_id) => ({ category_id })),
      },
    };
    await prisma.profile.create({ data });
    created++;
  }
  console.log(
    `Created ${created} profiles (${WORKERS.length - created} already there).`,
  );
}

(process.argv.includes('--remove') ? remove() : seed())
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
