import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OfferQuestionKind } from '@prisma/client';
import { Readable } from 'node:stream';
import { AnswerFilesService, transcriptState } from '../answer-files.service';
import { AnswerTranscriptionService } from '../answer-transcription.service';
import { audioFileType, MAX_VOICE_BYTES } from '../audio-files';
import {
  answerFileId,
  answerText,
  checkAnswers,
} from '../../job-offer/offer-questions';

const webm = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.alloc(60, 1),
]);
const recording = {
  originalname: 'reponse.webm',
  mimetype: 'audio/webm',
  size: webm.length,
  buffer: webm,
};
const ID = '3f2b8a1e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

describe('audioFileType', () => {
  const at4 = (s: string) =>
    Buffer.concat([Buffer.alloc(4), Buffer.from(s), Buffer.alloc(20)]);
  it('knows what browsers and phones record, by their bytes', () => {
    expect(audioFileType(webm)).toBe('audio/webm');
    expect(audioFileType(at4('ftypM4A '))).toBe('audio/mp4');
    expect(
      audioFileType(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(20)])),
    ).toBe('audio/ogg');
    expect(
      audioFileType(
        Buffer.concat([
          Buffer.from('RIFF'),
          Buffer.alloc(4),
          Buffer.from('WAVE'),
          Buffer.alloc(8),
        ]),
      ),
    ).toBe('audio/wav');
    expect(
      audioFileType(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)])),
    ).toBe('audio/mpeg');
    expect(
      audioFileType(
        Buffer.concat([Buffer.from([0xff, 0xf1]), Buffer.alloc(20)]),
      ),
    ).toBe('audio/aac');
  });

  it('refuses a document, whatever it says it is', () => {
    expect(
      audioFileType(Buffer.from('%PDF-1.7 a real enough start')),
    ).toBeNull();
  });
});

describe('VOICE answers', () => {
  const setup = (offer: unknown = { id: 'o1' }) => {
    const prisma = {
      jobOffer: { findFirst: jest.fn().mockResolvedValue(offer) },
      answerFile: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
      },
    };
    const storage = {
      upload: jest.fn().mockResolvedValue({ key: 'k' }),
      delete: jest.fn(),
    };
    const service = new AnswerFilesService(
      prisma as never,
      storage as never,
      { get: jest.fn().mockResolvedValue('kyc-bucket') } as never,
      { get: jest.fn() } as never,
    );
    return { prisma, storage, service };
  };

  it('stores a recording for an offer that asks for one, as audio', async () => {
    const { prisma, storage, service } = setup();
    await service.upload(
      'o1',
      recording,
      { attached: true },
      OfferQuestionKind.VOICE,
    );
    expect(prisma.jobOffer.findFirst.mock.calls[0][0].where.questions).toEqual({
      some: { kind: OfferQuestionKind.VOICE },
    });
    expect(storage.upload.mock.calls[0][1]).toMatch(/\.webm$/);
    expect(prisma.answerFile.create.mock.calls[0][0].data).toMatchObject({
      mime_type: 'audio/webm',
      text: null,
    });
  });

  it('takes no document as a recording, and no recording as a document', async () => {
    const { service } = setup();
    await expect(
      service.upload(
        'o1',
        { ...recording, buffer: Buffer.from('%PDF-1.7 a real enough start') },
        { attached: true },
        OfferQuestionKind.VOICE,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.upload('o1', recording, { attached: true }),
    ).rejects.toThrow(BadRequestException);
  });

  it('refuses one too long, and an offer with no voice question', async () => {
    await expect(
      setup().service.upload(
        'o1',
        { ...recording, size: MAX_VOICE_BYTES + 1 },
        { attached: true },
        OfferQuestionKind.VOICE,
      ),
    ).rejects.toThrow(/2 minutes/);
    await expect(
      setup(null).service.upload(
        'o1',
        recording,
        { attached: true },
        OfferQuestionKind.VOICE,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('gives the CV analysis the transcript, or says it is not there yet', async () => {
    const { prisma, service } = setup();
    prisma.answerFile.findMany.mockResolvedValue([
      { id: ID, text: 'Je travaille comme comptable depuis cinq ans.' },
    ]);
    const [said, later] = await service.notes([
      { label: 'Présentez-vous', kind: 'VOICE', value: `${ID}:reponse.webm` },
      {
        label: 'Et vos disponibilités ?',
        kind: 'VOICE',
        value: '9f2b8a1e-1c2d-4e5f-8a9b-0c1d2e3f4a5b:reponse.webm',
      },
    ]);
    expect(said.answer).toBe(
      'Réponse vocale (transcription) :\nJe travaille comme comptable depuis cinq ans.',
    );
    expect(later.answer).toBe('Réponse vocale (pas encore transcrite)');
  });

  it('is answered with a recording, opened like a file, never scored', () => {
    const q = {
      id: 'q1',
      label: 'Présentez-vous',
      kind: OfferQuestionKind.VOICE,
      options: [],
      required: true,
      knockout: false,
      accepted: [],
      scoring: null,
    };
    expect(() =>
      checkAnswers([q] as never, [{ questionId: 'q1', value: 'bonjour' }]),
    ).toThrow(/enregistrez votre réponse/);
    const { rows } = checkAnswers([q] as never, [
      { questionId: 'q1', value: `${ID}:reponse.webm` },
    ]);
    expect(rows[0]).toMatchObject({ points: null, passed: null });
    expect(answerFileId(rows[0])).toBe(ID);
    expect(answerText(rows[0])).toBe('Réponse vocale');
  });
});

describe('transcriptState', () => {
  const f = {
    mime_type: 'audio/webm',
    text: null,
    transcribed_at: null,
    transcribe_attempts: 0,
    removed_at: null,
    storage_key: 'k',
  };
  it('says where a transcript stands', () => {
    expect(transcriptState(f).status).toBe('PENDING');
    expect(
      transcriptState({ ...f, transcribed_at: new Date(), text: 'Bonjour' }),
    ).toEqual({ status: 'DONE', text: 'Bonjour' });
    expect(transcriptState({ ...f, transcribe_attempts: 3 }).status).toBe(
      'FAILED',
    );
    expect(transcriptState({ ...f, mime_type: 'application/pdf' }).status).toBe(
      'NONE',
    );
    // Purged with the CV: the transcript went too.
    expect(
      transcriptState({
        ...f,
        storage_key: null,
        transcribed_at: new Date(),
        text: null,
      }).status,
    ).toBe('NONE');
  });
});

describe('AnswerTranscriptionService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  const setup = (keys: Record<string, string>) => {
    const prisma = {
      answerFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'f1',
            mime_type: 'audio/webm',
            storage_key: 'k',
            storage_bucket: 'b',
          },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const storage = {
      download: jest.fn().mockResolvedValue({ body: Readable.from([webm]) }),
    };
    const service = new AnswerTranscriptionService(
      prisma as never,
      storage as never,
      { get: (k: string) => keys[k] } as never,
    );
    return { prisma, service };
  };

  it('writes out recordings applications used, counting each try first', async () => {
    const { prisma, service } = setup({ OPENAI_API_KEY: 'sk' });
    const fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ text: '  Bonjour,\n je suis  comptable. ' }),
    });
    global.fetch = fetch as never;
    expect(await service.sweep()).toBe(1);
    expect(prisma.answerFile.findMany.mock.calls[0][0].where).toMatchObject({
      attached_at: { not: null },
      transcribed_at: null,
      transcribe_attempts: { lt: 3 },
    });
    expect(prisma.answerFile.update.mock.calls[0][0].data).toEqual({
      transcribe_attempts: { increment: 1 },
    });
    expect(prisma.answerFile.update.mock.calls[1][0].data).toMatchObject({
      text: 'Bonjour, je suis comptable.',
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((init.body as FormData).get('model')).toBe('gpt-4o-mini-transcribe');
  });

  it('falls back to Groq when OpenAI fails, and keeps the try when both do', async () => {
    const { prisma, service } = setup({
      OPENAI_API_KEY: 'sk',
      GROQ_API_KEY: 'gsk',
      TRANSCRIBE_MODEL_OPENAI: 'gpt-4o-transcribe',
    });
    const fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve('down'),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ text: 'Oui' }),
      });
    global.fetch = fetch as never;
    expect(await service.sweep()).toBe(1);
    expect((fetch.mock.calls[0][1].body as FormData).get('model')).toBe(
      'gpt-4o-transcribe',
    );
    expect(fetch.mock.calls[1][0]).toMatch(/groq/);

    const failing = setup({ OPENAI_API_KEY: 'sk' });
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('down'),
    }) as never;
    expect(await failing.service.sweep()).toBe(0);
    expect(failing.prisma.answerFile.update).toHaveBeenCalledTimes(1);
    expect(prisma.answerFile.update).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a provider', async () => {
    const { prisma, service } = setup({});
    expect(await service.sweep()).toBe(0);
    expect(prisma.answerFile.findMany).not.toHaveBeenCalled();
  });
});
