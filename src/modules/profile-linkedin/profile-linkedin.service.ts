import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/services/prisma/prisma.service';

/**
 * A public LinkedIn profile link, normalised to
 * `https://www.linkedin.com/in/<slug>`; null when it is not one. Country
 * subdomains (`fr.linkedin.com`), a missing scheme, a trailing slash or query
 * are accepted; a company page, a post or another site are not.
 */
export function normaliseLinkedinUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  // linkedin.com, www. and the country ones (fr., cg.…); nothing else.
  if (!/^([a-z]{2,3}\.)?linkedin\.com$/.test(url.hostname.toLowerCase())) {
    return null;
  }
  const match = /^\/in\/([^/?#]+)\/?$/i.exec(url.pathname);
  if (!match) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  if (!/^[\p{L}\p{N}_-]{2,100}$/u.test(slug)) return null;
  return `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
}

export type ProfileLinkedinView = { url: string | null };

/**
 * A worker's public LinkedIn profile, sent with every application.
 *
 * Pasted, not signed in: a LinkedIn sign-in would take the person out of
 * Rabotka (WhatsApp's browser opens no popup, LinkedIn cannot be framed), so
 * nothing proves the profile is theirs (decided 2026-12-07). Only a
 * linkedin.com/in/<slug> link is kept, normalised.
 */
@Injectable()
export class ProfileLinkedinService {
  constructor(private readonly prisma: PrismaService) {}

  async get(profileId: string): Promise<ProfileLinkedinView> {
    const row = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { linkedin_url: true },
    });
    return { url: row?.linkedin_url ?? null };
  }

  async set(profileId: string, raw: string): Promise<ProfileLinkedinView> {
    const url = normaliseLinkedinUrl(raw);
    if (!url) {
      throw new BadRequestException(
        'Collez le lien de votre profil LinkedIn, par exemple linkedin.com/in/votre-nom.',
      );
    }
    await this.prisma.profile.update({
      where: { id: profileId },
      data: { linkedin_url: url },
    });
    return { url };
  }

  async remove(profileId: string): Promise<ProfileLinkedinView> {
    await this.prisma.profile.update({
      where: { id: profileId },
      data: { linkedin_url: null },
    });
    return { url: null };
  }
}
