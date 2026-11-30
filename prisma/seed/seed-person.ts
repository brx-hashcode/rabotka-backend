import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * The person behind a seeded number (people), made on first use: a profile
 * cannot exist without one since migration 20261129100000_people.
 */
export async function seedPerson(
  prisma: PrismaClient,
  phone: string,
  isBusiness = false,
): Promise<string> {
  const person = await prisma.person.upsert({
    where: { phone },
    update: {},
    create: { phone, is_business: isBusiness },
    select: { id: true },
  });
  return person.id;
}

/** `prisma.profile.create` for seeds: the person first, from the number. */
export async function createSeedProfile(
  prisma: PrismaClient,
  args: { data: Omit<Prisma.ProfileUncheckedCreateInput, 'person_id'> },
) {
  const { data } = args;
  return prisma.profile.create({
    data: {
      ...data,
      person_id: await seedPerson(
        prisma,
        data.phone,
        data.is_business ?? false,
      ),
    },
  });
}
