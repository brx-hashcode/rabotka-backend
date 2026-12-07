/**
 * Illustrated avatars: a simple portrait a person builds from a few choices
 * (hair, skin tone, background) instead of uploading a photo. The one drawing
 * used everywhere: the live preview in the apps (served as SVG), the PNG
 * stored as the avatar, and the local test seeds.
 *
 * Not an identity proof: verification relies on the KYC selfie, never on the
 * profile photo.
 */

export const AVATAR_HAIRS = [
  'short',
  'shaved',
  'afro',
  'long',
  'wrap',
] as const;
export type AvatarHair = (typeof AVATAR_HAIRS)[number];

const HAIR_LABELS: Record<AvatarHair, string> = {
  short: 'Court',
  shaved: 'Rasé',
  afro: 'Afro',
  long: 'Longs',
  wrap: 'Foulard',
};

export const AVATAR_SKINS = [
  '#f1c27d',
  '#c68642',
  '#a0662f',
  '#8d5524',
  '#6b3e1f',
  '#4a2511',
] as const;

export const AVATAR_BACKGROUNDS = [
  '#d9f99d',
  '#bae6fd',
  '#fed7aa',
  '#ddd6fe',
  '#a7f3d0',
  '#fde68a',
  '#fecdd3',
  '#c7d2fe',
] as const;

/** The clothes (and head wrap) go with the background, a darker shade. */
const ACCENTS = [
  '#166534',
  '#1e3a8a',
  '#9a3412',
  '#4c1d95',
  '#0f766e',
  '#a16207',
  '#be123c',
  '#3730a3',
] as const;

const HAIR_COLOR = '#1c1917';

export type IllustratedAvatar = {
  hair: AvatarHair;
  /** Index in AVATAR_SKINS. */
  skin: number;
  /** Index in AVATAR_BACKGROUNDS. */
  background: number;
};

/** The choices, for the apps' builder. */
export function illustratedAvatarOptions() {
  return {
    hairs: AVATAR_HAIRS.map((key) => ({ key, label: HAIR_LABELS[key] })),
    skins: AVATAR_SKINS.map((color, index) => ({ index, color })),
    backgrounds: AVATAR_BACKGROUNDS.map((color, index) => ({ index, color })),
  };
}

/** Whether a request names a drawable avatar. */
export function isIllustratedAvatar(value: {
  hair?: unknown;
  skin?: unknown;
  background?: unknown;
}): value is IllustratedAvatar {
  return (
    AVATAR_HAIRS.includes(value.hair as AvatarHair) &&
    Number.isInteger(value.skin) &&
    (value.skin as number) >= 0 &&
    (value.skin as number) < AVATAR_SKINS.length &&
    Number.isInteger(value.background) &&
    (value.background as number) >= 0 &&
    (value.background as number) < AVATAR_BACKGROUNDS.length
  );
}

/** The portrait as SVG, framed on the head and shoulders. */
export function illustratedAvatarSvg({
  hair,
  skin,
  background,
}: IllustratedAvatar): string {
  const bg = AVATAR_BACKGROUNDS[background];
  const accent = ACCENTS[background];
  const face = AVATAR_SKINS[skin];

  // Behind the head.
  const back =
    hair === 'afro'
      ? `<circle cx="128" cy="98" r="58" fill="${HAIR_COLOR}"/>`
      : hair === 'long'
        ? `<path d="M78 118c0-42 22-66 50-66s50 24 50 66v40c-8 10-20 14-30 14h-40c-10 0-22-4-30-14z" fill="${HAIR_COLOR}"/>`
        : '';
  // Over the head.
  const top =
    hair === 'short'
      ? `<path d="M90 100c2-24 18-38 38-38s36 14 38 38c-10-10-24-14-38-14s-28 4-38 14z" fill="${HAIR_COLOR}"/>`
      : hair === 'long'
        ? `<path d="M86 104c4-30 22-44 42-44s38 14 42 44c-14-14-30-20-42-20s-28 6-42 20z" fill="${HAIR_COLOR}"/>`
        : hair === 'wrap'
          ? `<path d="M84 108c0-34 20-54 44-54s44 20 44 54c-12-8-28-12-44-12s-32 4-44 12z" fill="${accent}"/><path d="M110 58c6-14 30-14 36 0c-6 6-30 6-36 0z" fill="${accent}"/><path d="M92 92c20-10 52-10 72 0" stroke="#ffffff" stroke-opacity="0.35" stroke-width="4" fill="none"/>`
          : hair === 'shaved'
            ? `<path d="M90 100c2-24 18-38 38-38s36 14 38 38c-10-10-24-14-38-14s-28 4-38 14z" fill="${HAIR_COLOR}" fill-opacity="0.25"/>`
            : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="32 36 192 192" width="512" height="512"><rect x="0" y="0" width="256" height="256" fill="${bg}"/>${back}<path d="M40 256c0-52 40-82 88-82s88 30 88 82z" fill="${accent}"/><rect x="112" y="150" width="32" height="34" rx="12" fill="${face}"/><ellipse cx="128" cy="116" rx="40" ry="46" fill="${face}"/>${top}</svg>`;
}
