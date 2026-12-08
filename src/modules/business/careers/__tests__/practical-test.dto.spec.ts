import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { SaveOfferTestDto, SendTestDto } from '../dto/practical-test.dto';
import { cleanTest } from '../practical-test';

/** The app's own pipe (main.ts): the questions must reach cleanTest whole. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});

const QUESTIONS = [
  {
    kind: 'CHOICE',
    label: 'Dans quel ordre nettoyer les sanitaires ?',
    options: ['Le sol d’abord', 'Les lavabos d’abord'],
    correct: [1],
    points: 6,
  },
  {
    kind: 'YES_NO',
    label: 'Mélanger avec la Javel ?',
    correct: 'no',
    points: 10,
  },
  { kind: 'NUMBER', label: 'Combien de minutes ?', min: 5, max: 10, points: 4 },
];

describe('practical test DTOs', () => {
  it('keeps the questions as sent when saving the offer’s test', async () => {
    const dto = (await pipe.transform(
      { questions: QUESTIONS, timeLimitMinutes: 20 },
      { type: 'body', metatype: SaveOfferTestDto },
    )) as SaveOfferTestDto;
    expect(dto.questions).toEqual(QUESTIONS);
    expect(cleanTest(dto).questions).toHaveLength(3);
  });

  it('keeps them when sending, and lets a send go without any', async () => {
    const dto = (await pipe.transform(
      { questions: QUESTIONS, timeLimitMinutes: null },
      { type: 'body', metatype: SendTestDto },
    )) as SendTestDto;
    expect(dto.questions).toEqual(QUESTIONS);
    const bare = (await pipe.transform(
      {},
      { type: 'body', metatype: SendTestDto },
    )) as SendTestDto;
    expect(bare.questions).toBeUndefined();
  });

  it('still refuses what is not a list of questions', async () => {
    for (const questions of ['nope', ['a', 'b']]) {
      await expect(
        pipe.transform(
          { questions },
          { type: 'body', metatype: SaveOfferTestDto },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});
