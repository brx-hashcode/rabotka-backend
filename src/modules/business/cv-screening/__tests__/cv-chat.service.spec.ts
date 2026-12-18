import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CvChatService, OffTopicError } from '../cv-chat.service';

const resume = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  status: 'SCORED',
  storage_key: 'k/r1.pdf',
  storage_bucket: 'kyc',
  mime_type: 'application/pdf',
  score: 74,
  summary: 'Bon profil.',
  strengths: ['Caisse'],
  gaps: ['Pas de permis'],
  screening: { id: 's1', job_title: 'Caissier', job_text: 'Tenir la caisse.' },
  ...over,
});

const msg = (role: 'USER' | 'ASSISTANT', content: string) => ({
  id: `${role}-${content}`,
  role,
  content,
  created_at: new Date('2026-10-27T10:00:00Z'),
});

function make(
  opts: {
    limit?: number;
    found?: unknown;
    past?: unknown[];
    gone?: string;
  } = {},
) {
  const prisma: any = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ country_code: 'CI' }),
    },
    cvScreeningResume: {
      findFirst: jest
        .fn()
        .mockResolvedValue('found' in opts ? opts.found : resume()),
      update: jest.fn().mockResolvedValue({}),
      // The same CV with its dossier (candidate-dossier.ts): nothing beyond the CV here.
      findUniqueOrThrow: jest.fn().mockImplementation(() => ({
        ...((('found' in opts ? opts.found : resume()) as object) ?? {}),
        interviews: [],
        application: null,
        external_application: null,
      })),
    },
    cvResumeMessage: {
      findMany: jest.fn().mockResolvedValue(opts.past ?? []),
      // The question saved, by its id: the one taken back.
      create: jest.fn().mockResolvedValue({ id: 'q1' }),
      count: jest
        .fn()
        .mockResolvedValue(
          (opts.past ?? []).filter((m: any) => m.role === 'USER').length,
        ),
      findFirst: jest.fn(),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  // The lock and the count run in a transaction: here, on the same mock.
  prisma.$transaction = (fn: (tx: unknown) => unknown) => fn(prisma);
  const subscriptions: any = {
    businessOf: jest.fn().mockResolvedValue('b1'),
    entitlements: jest.fn().mockResolvedValue({
      cvChatQuestions: opts.limit ?? 20,
      trialLocked: [],
    }),
  };
  const screenings: any = {
    transcribe: jest.fn((source: { kind: string; text?: string }) =>
      Promise.resolve(source.kind === 'text' ? source.text : null),
    ),
    sourceOf: jest
      .fn()
      .mockResolvedValue({ kind: 'text', text: 'CV de Grâce, caissière.' }),
  };
  // A turn of the model as streamTurn gives it: the text `stream` is set to
  // yield, then the whole message; `toolTurns` are turns that ask for charts.
  const llm: any = { stream: jest.fn(), toolTurns: [] as unknown[] };
  llm.streamTurn = jest.fn((...args: unknown[]) =>
    (async function* () {
      const calls = llm.toolTurns.shift();
      if (calls) {
        yield { type: 'end', message: { tool_calls: calls, content: '' } };
        return;
      }
      for await (const text of llm.stream(...args))
        yield { type: 'text', text };
      yield { type: 'end', message: { tool_calls: [], content: '' } };
    })(),
  );
  // Ready while its file or text is there; else what the test says.
  const restores: any = {
    restore: jest.fn().mockResolvedValue(null),
    availability: jest.fn((rows: any[]) =>
      Promise.resolve(
        new Map(
          rows.map((r) => [
            r.id,
            r.storage_key || r.cv_text ? 'ready' : (opts.gone ?? 'expired'),
          ]),
        ),
      ),
    ),
  };
  const service = new CvChatService(
    prisma,
    llm,
    subscriptions,
    screenings,
    restores,
    { getTestSettings: jest.fn().mockResolvedValue({ cvWeight: 30 }) } as any,
  );
  return { service, prisma, llm, screenings, restores };
}

async function drain(gen: AsyncGenerator<string>) {
  const out: string[] = [];
  for await (const t of gen) out.push(t);
  return out;
}

describe('CvChatService', () => {
  describe('history', () => {
    it('gives the conversation and the questions left', async () => {
      const { service } = make({
        limit: 3,
        past: [msg('USER', 'a'), msg('ASSISTANT', 'b'), msg('USER', 'c')],
      });
      const h = await service.history('p1', 's1', 'r1');
      expect(h.messages.map((m) => m.role)).toEqual([
        'user',
        'assistant',
        'user',
      ]);
      expect(h).toMatchObject({ limit: 3, remaining: 1, available: true });
    });

    it('is only for the business that owns the CV', async () => {
      const { service, prisma } = make({ found: null });
      await expect(service.history('p1', 's1', 'r1')).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.cvScreeningResume.findFirst.mock.calls[0][0].where).toEqual(
        { id: 'r1', screening: { id: 's1', business_id: 'b1' } },
      );
    });
  });

  describe('prepare', () => {
    it('saves the question and builds job, analysis, CV, history, question', async () => {
      const { service, prisma } = make({
        past: [msg('USER', 'Avant ?'), msg('ASSISTANT', 'Oui.')],
      });
      const turn = await service.prepare('p1', 's1', 'r1', '  Ses langues ?  ');

      expect(prisma.cvResumeMessage.create).toHaveBeenCalledWith({
        data: { resume_id: 'r1', role: 'USER', content: 'Ses langues ?' },
      });
      expect(turn.remaining).toBe(18);
      const contents = turn.messages.map((m) => m.content);
      const context = contents[1] as string;
      expect(context).toContain("Pays de l’organisation : Côte d'Ivoire");
      expect(context).toContain('Offre : Caissier');
      expect(context).toContain('Score : 74/100');
      expect(context).toContain('CV de Grâce, caissière.');
      expect(contents.slice(-3)).toEqual(['Avant ?', 'Oui.', 'Ses langues ?']);
    });

    it('gives the candidate’s dossier and the offer’s overall score, and says it is known', async () => {
      const { service, prisma } = make();
      prisma.cvScreeningResume.findUniqueOrThrow.mockResolvedValue({
        ...resume(),
        interviews: [],
        application: null,
        external_application: {
          status: 'PENDING',
          created_at: new Date('2026-11-28T10:00:00Z'),
          shortlisted_at: null,
          retained_at: null,
          refused_at: null,
          refusal_message: null,
          refused_automatically: false,
          withdrawn_at: null,
          knocked_out: false,
          answers_score: null,
          source: null,
          origin: 'CAREERS',
          referrer: null,
          test_attempt: {
            status: 'SUBMITTED',
            questions: [
              {
                kind: 'YES_NO',
                label: 'Rendre la monnaie ?',
                correct: 'yes',
                points: 1,
              },
            ],
            answers: ['yes'],
            time_limit_minutes: null,
            sent_at: new Date('2026-12-01T08:00:00Z'),
            expires_at: new Date('2026-12-08T08:00:00Z'),
            started_at: new Date('2026-12-02T09:00:00Z'),
            submitted_at: new Date('2026-12-02T09:10:00Z'),
            score: 100,
            points: 1,
            max_points: 1,
          },
          reference_request: null,
          interviews: [],
          team_notes: [],
          team_opinions: [],
        },
      });
      const turn = await service.prepare(
        'p1',
        's1',
        'r1',
        'A-t-il réussi le test ?',
      );
      const [system, context] = turn.messages.map((m) => m.content as string);
      // 74 × 70 % + 100 × 30 % = 81.8
      expect(context).toContain('Score global : 82/100');
      expect(context).toContain('Score de l’analyse du CV : 74/100');
      expect(context).toContain('Rendre la monnaie ? — réponse : oui — juste');
      expect(system).toContain(
        'Ne dis jamais que tu n’as pas accès à ces informations.',
      );
    });

    it('reads the CV once: the kept text, else the file (then kept)', async () => {
      const kept = make({ found: resume({ cv_text: 'Texte gardé du CV.' }) });
      const turn = await kept.service.prepare('p1', 's1', 'r1', 'Q ?');
      expect(kept.screenings.sourceOf).not.toHaveBeenCalled();
      expect(turn.messages[1].content as string).toContain(
        'Texte gardé du CV.',
      );

      const fresh = make();
      await fresh.service.prepare('p1', 's1', 'r1', 'Q ?');
      expect(fresh.screenings.sourceOf).toHaveBeenCalledTimes(1);
      expect(fresh.prisma.cvScreeningResume.update).toHaveBeenCalledWith({
        where: { id: 'r1' },
        data: { cv_text: 'CV de Grâce, caissière.' },
      });
    });

    it('stops at the plan’s questions per CV', async () => {
      const { service, prisma } = make({
        limit: 2,
        past: [msg('USER', 'a'), msg('ASSISTANT', 'b'), msg('USER', 'c')],
      });
      await expect(
        service.prepare('p1', 's1', 'r1', 'Encore ?'),
      ).rejects.toThrow('Vous avez posé les 2 questions prévues pour ce CV.');
      expect(prisma.cvResumeMessage.create).not.toHaveBeenCalled();
    });

    it('rebuilds a CV purged before they were kept, and asks about it', async () => {
      const { service, restores } = make({
        found: resume({ storage_key: null, cv_text: null }),
        gone: 'restorable',
      });
      restores.restore.mockResolvedValue('CV rebâti.');
      const turn = await service.prepare('p1', 's1', 'r1', 'Ses forces ?');
      expect(turn.messages[1].content).toContain('CV rebâti.');
    });

    it('says who deleted a CV, and when nothing is left of one', async () => {
      const ask = (gone: string) =>
        make({
          found: resume({ storage_key: null, cv_text: null }),
          gone,
        }).service.prepare('p1', 's1', 'r1', 'Q ?');
      await expect(ask('removed')).rejects.toThrow('par votre équipe');
      await expect(ask('expired')).rejects.toThrow('conservation');
    });

    it('refuses a purged CV, one never read, and a plan without chat', async () => {
      await expect(
        make({ found: resume({ storage_key: null }) }).service.prepare(
          'p1',
          's1',
          'r1',
          'Q ?',
        ),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        make({ found: resume({ status: 'UNREADABLE' }) }).service.prepare(
          'p1',
          's1',
          'r1',
          'Q ?',
        ),
      ).rejects.toThrow('n’a pas pu être lu');
      await expect(
        make({ limit: 0 }).service.prepare('p1', 's1', 'r1', 'Q ?'),
      ).rejects.toThrow('pas incluse dans votre formule');
    });

    it('writes a scan out once, then keeps the text', async () => {
      const { service, screenings, prisma } = make();
      screenings.sourceOf.mockResolvedValue({ kind: 'pdf', base64: 'AAA' });
      screenings.transcribe = jest
        .fn()
        .mockResolvedValue(
          'Texte transcrit du scan, assez long pour être gardé.',
        );
      const turn = await service.prepare('p1', 's1', 'r1', 'Q ?');

      expect(screenings.transcribe).toHaveBeenCalledWith(
        { kind: 'pdf', base64: 'AAA' },
        'r1',
      );
      expect(prisma.cvScreeningResume.update).toHaveBeenCalledWith({
        where: { id: 'r1' },
        data: {
          cv_text: 'Texte transcrit du scan, assez long pour être gardé.',
        },
      });
      expect(turn.messages[1].content as string).toContain('Texte transcrit');
    });

    it('says so when the file can no longer be read', async () => {
      const { service, screenings, prisma } = make();
      screenings.sourceOf.mockResolvedValue({ kind: 'pdf', base64: 'AAA' });
      screenings.transcribe = jest.fn().mockResolvedValue(null);
      await expect(service.prepare('p1', 's1', 'r1', 'Q ?')).rejects.toThrow(
        'Ce CV ne peut plus être lu.',
      );
      expect(prisma.cvResumeMessage.create).not.toHaveBeenCalled();
    });
  });

  describe('an unreadable scan', () => {
    it('is remembered, and refused at once the next time', async () => {
      const { service, prisma, screenings } = make();
      screenings.sourceOf.mockResolvedValue({ kind: 'image' });
      await expect(service.cvTextOf(resume() as any)).rejects.toThrow(
        'ne peut plus être lu',
      );
      expect(prisma.cvScreeningResume.update).toHaveBeenCalledWith({
        where: { id: 'r1' },
        data: { cv_text: '' },
      });

      screenings.transcribe.mockClear();
      await expect(
        service.cvTextOf(resume({ cv_text: '' }) as any),
      ).rejects.toThrow('ne peut plus être lu');
      expect(screenings.transcribe).not.toHaveBeenCalled();
    });
  });

  describe('answer', () => {
    it('streams and saves the whole answer', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Q ?');
      prisma.cvResumeMessage.create.mockClear();
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'Elle parle ';
        yield 'lingala. ';
      });

      await expect(
        drain(service.answer(turn, new AbortController().signal)),
      ).resolves.toEqual(['Elle parle ', 'lingala. ']);
      expect(prisma.cvResumeMessage.create).toHaveBeenCalledWith({
        data: {
          resume_id: 'r1',
          role: 'ASSISTANT',
          content: 'Elle parle lingala.',
        },
      });
    });

    it('takes the question back when no answer came', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Q ?');
      prisma.cvResumeMessage.findFirst.mockResolvedValue(msg('USER', 'Q ?'));
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield* [];
        throw new Error('chain exhausted');
      });

      await expect(
        drain(service.answer(turn, new AbortController().signal)),
      ).rejects.toThrow('chain exhausted');
      expect(prisma.cvResumeMessage.deleteMany).toHaveBeenCalledWith({
        where: { id: 'q1', role: 'USER' },
      });
    });

    it('refuses an off-topic question without showing the marker or counting it', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Centrer une div ?');
      prisma.cvResumeMessage.create.mockClear();
      prisma.cvResumeMessage.findFirst.mockResolvedValue(
        msg('USER', 'Centrer une div ?'),
      );
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield ' HORS';
        yield '_SUJET';
      });

      const shown: string[] = [];
      await expect(
        (async () => {
          for await (const t of service.answer(
            turn,
            new AbortController().signal,
          ))
            shown.push(t);
        })(),
      ).rejects.toBeInstanceOf(OffTopicError);
      expect(shown).toEqual([]);
      expect(prisma.cvResumeMessage.create).not.toHaveBeenCalled();
      expect(prisma.cvResumeMessage.deleteMany).toHaveBeenCalledWith({
        where: { id: 'q1', role: 'USER' },
      });
    });

    it('streams an answer that only starts like the marker', async () => {
      const { service, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Q ?');
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'HO';
        yield 'nnête et ponctuelle.';
      });

      await expect(
        drain(service.answer(turn, new AbortController().signal)),
      ).resolves.toEqual(['HOnnête et ponctuelle.']);
    });

    it('keeps what was written when the reader left mid-answer', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Q ?');
      prisma.cvResumeMessage.create.mockClear();
      const reader = new AbortController();
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'Début de réponse';
        reader.abort();
      });

      await drain(service.answer(turn, reader.signal));
      expect(prisma.cvResumeMessage.create).toHaveBeenCalledWith({
        data: {
          resume_id: 'r1',
          role: 'ASSISTANT',
          content: 'Début de réponse',
        },
      });
      expect(prisma.cvResumeMessage.deleteMany).not.toHaveBeenCalled();
    });

    it('draws the chart the model asks for into the answer, then lets it comment', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Ses scores ?');
      turn.resume = {
        ...turn.resume,
        criteria: { skills: 80, experience: 60, training: null },
      };
      prisma.cvResumeMessage.create.mockClear();
      llm.toolTurns.push([
        { id: 't1', name: 'afficher_graphique', args: { type: 'criteres' } },
      ]);
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'Les compétences tirent le score.';
      });

      const shown = await drain(
        service.answer(turn, new AbortController().signal),
      );
      expect(shown[0]).toContain('```rabotka-chart');
      expect(shown[0]).toContain('"Compétences","Expérience"');
      expect(shown[0]).not.toContain('Formation');
      expect(shown[1]).toBe('Les compétences tirent le score.');
      // The second turn hears the tool's reply.
      const second = llm.streamTurn.mock.calls[1][0];
      expect(second.at(-1).constructor.name).toBe('ToolMessage');
      const saved = prisma.cvResumeMessage.create.mock.calls[0][0].data.content;
      expect(saved).toContain('```rabotka-chart');
      expect(saved).toContain('Les compétences tirent le score.');
    });

    it('makes the first turn call the chart tool when the question asks for a chart', async () => {
      const { service, llm } = make();
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'Réponse.';
      });

      const asked = await service.prepare(
        'p1',
        's1',
        'r1',
        'Fais un graphique de ses scores',
      );
      await drain(service.answer(asked, new AbortController().signal));
      expect(llm.streamTurn.mock.calls[0][1].toolChoice).toBe('any');
      // Asked in words too, for the models that cannot be forced.
      const sent = llm.streamTurn.mock.calls[0][0] as { content: unknown }[];
      expect(String(sent.at(-1)?.content)).toContain('afficher_graphique');

      llm.streamTurn.mockClear();
      const plain = await service.prepare(
        'p1',
        's1',
        'r1',
        'Parle-t-elle anglais ?',
      );
      await drain(service.answer(plain, new AbortController().signal));
      expect(llm.streamTurn.mock.calls[0][1].toolChoice).toBeUndefined();
      const plainSent = llm.streamTurn.mock.calls[0][0] as {
        content: unknown;
      }[];
      expect(String(plainSent.at(-1)?.content)).toBe('Parle-t-elle anglais ?');
    });

    it('stops asking after a few rounds of charts', async () => {
      const { service, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'Graphiques ?');
      turn.resume = { ...turn.resume, criteria: { skills: 80 } };
      const ask = () => [
        { id: 'x', name: 'afficher_graphique', args: { type: 'criteres' } },
      ];
      llm.toolTurns.push(ask(), ask(), ask(), ask());

      const shown = await drain(
        service.answer(turn, new AbortController().signal),
      );
      expect(llm.streamTurn).toHaveBeenCalledTimes(3);
      expect(shown.filter((t) => t.includes('rabotka-chart'))).toHaveLength(3);
    });

    it('still refuses an off-topic question when charts are on offer', async () => {
      const { service, prisma, llm } = make();
      const turn = await service.prepare('p1', 's1', 'r1', 'La météo ?');
      prisma.cvResumeMessage.create.mockClear();
      llm.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield 'HORS_SUJET';
      });

      await expect(
        drain(service.answer(turn, new AbortController().signal)),
      ).rejects.toBeInstanceOf(OffTopicError);
      expect(prisma.cvResumeMessage.create).not.toHaveBeenCalled();
    });
  });
});
