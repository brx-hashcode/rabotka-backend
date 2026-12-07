import { BadRequestException } from '@nestjs/common';
import {
  normaliseLinkedinUrl,
  ProfileLinkedinService,
} from '../profile-linkedin.service';

describe('normaliseLinkedinUrl', () => {
  it.each([
    ['https://www.linkedin.com/in/marie-paule', 'marie-paule'],
    ['linkedin.com/in/marie-paule/', 'marie-paule'],
    ['http://fr.linkedin.com/in/marie-paule?trk=x', 'marie-paule'],
    ['  www.linkedin.com/in/Jean_Mabiala-12  ', 'Jean_Mabiala-12'],
    ['https://www.linkedin.com/in/j%C3%A9r%C3%B4me', 'j%C3%A9r%C3%B4me'],
  ])('accepts %s', (raw, slug) => {
    expect(normaliseLinkedinUrl(raw)).toBe(
      `https://www.linkedin.com/in/${slug}`,
    );
  });

  it.each([
    '',
    'marie-paule',
    'https://www.linkedin.com/company/rabotka',
    'https://www.linkedin.com/in/',
    'https://www.linkedin.com/in/a/b',
    'https://linkedin.com.evil.cg/in/marie',
    'https://evil.com/in/marie',
    'javascript:alert(1)//linkedin.com/in/x',
  ])('refuses %s', (raw) => {
    expect(normaliseLinkedinUrl(raw)).toBeNull();
  });
});

describe('ProfileLinkedinService', () => {
  const prisma = {
    profile: { findUnique: jest.fn(), update: jest.fn() },
  };
  const service = new ProfileLinkedinService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('reads the link on the profile', async () => {
    prisma.profile.findUnique.mockResolvedValue({
      linkedin_url: 'https://www.linkedin.com/in/marie',
    });
    await expect(service.get('p1')).resolves.toEqual({
      url: 'https://www.linkedin.com/in/marie',
    });
    prisma.profile.findUnique.mockResolvedValue({ linkedin_url: null });
    await expect(service.get('p1')).resolves.toEqual({ url: null });
  });

  it('saves a valid profile link, normalised', async () => {
    await expect(
      service.set('p1', 'fr.linkedin.com/in/marie/?trk=x'),
    ).resolves.toEqual({ url: 'https://www.linkedin.com/in/marie' });
    expect(prisma.profile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { linkedin_url: 'https://www.linkedin.com/in/marie' },
    });
  });

  it('refuses a link that is not a LinkedIn profile, saving nothing', async () => {
    await expect(
      service.set('p1', 'https://evil.com/in/marie'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.profile.update).not.toHaveBeenCalled();
  });

  it('removes the link', async () => {
    await expect(service.remove('p1')).resolves.toEqual({ url: null });
    expect(prisma.profile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { linkedin_url: null },
    });
  });
});
