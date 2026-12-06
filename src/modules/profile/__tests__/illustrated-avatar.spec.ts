import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  AVATAR_BACKGROUNDS,
  AVATAR_HAIRS,
  AVATAR_SKINS,
  illustratedAvatarOptions,
  illustratedAvatarSvg,
  isIllustratedAvatar,
} from '../illustrated-avatar';
import { IllustratedAvatarController } from '../illustrated-avatar.controller';
import { IllustratedAvatarDto } from '../dto/illustrated-avatar.dto';

describe('illustrated avatars', () => {
  it('offers every hair style, skin tone and background, labelled', () => {
    const options = illustratedAvatarOptions();
    expect(options.hairs.map((h) => h.key)).toEqual([...AVATAR_HAIRS]);
    expect(options.hairs.every((h) => h.label.length > 0)).toBe(true);
    expect(options.skins).toHaveLength(AVATAR_SKINS.length);
    expect(options.backgrounds).toHaveLength(AVATAR_BACKGROUNDS.length);
  });

  it.each(AVATAR_HAIRS)('draws the %s style as one SVG', (hair) => {
    const svg = illustratedAvatarSvg({ hair, skin: 3, background: 1 });
    expect(svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    expect(svg).toContain(AVATAR_SKINS[3]);
    expect(svg).toContain(AVATAR_BACKGROUNDS[1]);
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('draws each style differently', () => {
    const drawings = new Set(
      AVATAR_HAIRS.map((hair) =>
        illustratedAvatarSvg({ hair, skin: 0, background: 0 }),
      ),
    );
    expect(drawings.size).toBe(AVATAR_HAIRS.length);
  });

  it.each([
    [{ hair: 'afro', skin: 0, background: 7 }, true],
    [{ hair: 'mohawk', skin: 0, background: 0 }, false],
    [{ hair: 'short', skin: 6, background: 0 }, false],
    [{ hair: 'short', skin: 0, background: 8 }, false],
    [{ hair: 'short', skin: 1.5, background: 0 }, false],
    [{ hair: 'short', skin: Number.NaN, background: 0 }, false],
  ])('knows a drawable choice: %p → %p', (choice, ok) => {
    expect(isIllustratedAvatar(choice)).toBe(ok);
  });

  describe('public routes', () => {
    const controller = new IllustratedAvatarController();

    it('serves the drawing for a choice', () => {
      expect(controller.preview('wrap', '2', '4')).toBe(
        illustratedAvatarSvg({ hair: 'wrap', skin: 2, background: 4 }),
      );
    });

    it('refuses anything off the list', () => {
      expect(() => controller.preview('wrap', '9', '4')).toThrow(
        BadRequestException,
      );
      expect(() => controller.preview(undefined, '1', '1')).toThrow(
        BadRequestException,
      );
    });
  });

  describe('the body of POST profile/avatar/illustrated', () => {
    const errorsOf = async (body: object) =>
      (await validate(plainToInstance(IllustratedAvatarDto, body))).map(
        (e) => e.property,
      );

    it('takes a choice on offer', async () => {
      expect(await errorsOf({ hair: 'long', skin: 5, background: 7 })).toEqual(
        [],
      );
    });

    it('names what is off', async () => {
      expect(
        await errorsOf({ hair: 'mohawk', skin: -1, background: 8 }),
      ).toEqual(['hair', 'skin', 'background']);
    });
  });
});
