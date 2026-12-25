import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AIMessage } from '@langchain/core/messages';
import {
  InterviewPracticeStatus,
  InterviewStatus,
  PaymentRequestStatus,
  Prisma,
} from '@prisma/client';
import {
  InterviewPracticeService,
  type PracticeInterviewRow,
} from '../interview-practice.service';

const WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.alloc(64, 1),
]);

const interview = (
  over: Partial<PracticeInterviewRow> = {},
): PracticeInterviewRow => ({
  id: 'interview-1',
  status: InterviewStatus.CONFIRMED,
  starts_at: new Date(Date.now() + 2 * 24 * 3600_000),
  duration_minutes: 45,
  ended_at: null,
  job_title: 'Comptable',
  mode: 'VIDEO',
  candidate_name: 'Awa Mbemba',
  candidate_email: 'awa@example.com',
  business: { name: 'ZuaFood', profile: { country_code: 'CG' } },
  offer: { description: 'Tenue de la comptabilité.', country_code: 'CG' },
  application: null,
  ...over,
});

const QUESTIONS = ['Q1 ?', 'Q2 ?', 'Q3 ?', 'Q4 ?', 'Q5 ?'];

function setup(
  opts: {
    sessions?: {
      created_at: Date;
      status: InterviewPracticeStatus;
      questions?: { text: string }[];
    }[];
    bought?: number;
    prices?: Record<string, number>;
    practiceQuestions?: number;
    paidQuestions?: number;
  } = {},
) {
  const prisma: any = {
    interviewPractice: {
      findMany: jest.fn().mockResolvedValue(opts.sessions ?? []),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'practice-1' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    interviewPracticeAnswer: {
      create: jest.fn().mockResolvedValue({}),
      // No earlier session answered the opening question.
      findFirst: jest.fn().mockResolvedValue(null),
    },
    interviewPracticePurchase: {
      // Bought just now: after every session the tests start with.
      findMany: jest.fn().mockResolvedValue(
        Array.from({ length: opts.bought ?? 0 }, () => ({
          created_at: new Date(),
        })),
      ),
      create: jest.fn().mockResolvedValue({ id: 'purchase-1' }),
    },
    paymentRequest: { findUnique: jest.fn(), findFirst: jest.fn() },
    interview: { findUnique: jest.fn().mockResolvedValue(interview()) },
    wallet: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    walletTransaction: { create: jest.fn().mockResolvedValue({}) },
    payment: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => cb(prisma));
  const llm = {
    invoke: jest.fn().mockResolvedValue({
      output: new AIMessage(JSON.stringify({ questions: QUESTIONS })),
    }),
  };
  const transcription = {
    transcribe: jest.fn().mockResolvedValue('Je suis comptable.'),
  };
  const systemConfig = {
    getInterviewPracticePrices: jest
      .fn()
      .mockResolvedValue(opts.prices ?? { CG: 1000 }),
    getPracticeQuestions: jest
      .fn()
      .mockImplementation((paid: boolean) =>
        Promise.resolve(
          paid ? (opts.paidQuestions ?? 8) : (opts.practiceQuestions ?? 5),
        ),
      ),
  };
  const payments = {
    localPricesFor: jest.fn().mockResolvedValue({
      currency: 'XAF',
      prices: [{ xaf: 1000, amount: 1000 }],
    }),
    createPaymentUrl: jest.fn().mockResolvedValue('pay-token-1'),
  };
  const wallets = {
    getOrCreateProfileWallet: jest.fn().mockResolvedValue({ id: 'w-worker' }),
    getOrCreateSystemWallet: jest.fn().mockResolvedValue({ id: 'w-system' }),
    getProfileWalletBalance: jest.fn().mockResolvedValue(5000),
  };
  const queues = { addJob: jest.fn().mockResolvedValue('job') };
  const mail = { sendMail: jest.fn().mockResolvedValue({ jobId: 'm' }) };
  const layout = { wrap: jest.fn((html: string) => Promise.resolve(html)) };
  const speech = {
    speak: jest.fn().mockResolvedValue(Buffer.from('mp3')),
    forget: jest.fn().mockResolvedValue(undefined),
  };
  const bus = { subscribe: jest.fn() };
  const service = new InterviewPracticeService(
    prisma,
    llm as never,
    speech as never,
    transcription as never,
    systemConfig as never,
    payments as never,
    wallets as never,
    queues as never,
    mail as never,
    layout as never,
    bus as never,
  );
  return {
    service,
    prisma,
    llm,
    speech,
    transcription,
    payments,
    queues,
    mail,
  };
}

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'test',
  });

describe('InterviewPracticeService', () => {
  describe('starting a session', () => {
    it('never asks a candidate already introduced to introduce themselves again', async () => {
      const { service, prisma, llm } = setup();
      prisma.interviewPractice.findFirst.mockResolvedValue({
        id: 'practice-1',
        status: InterviewPracticeStatus.IN_PROGRESS,
        language: 'fr',
        created_at: new Date(),
        finished_at: null,
        questions: QUESTIONS.map((text) => ({ text })),
        answers: [],
        debrief: null,
        debrief_attempts: 0,
      });
      const ask = async () => {
        llm.invoke.mockClear();
        await service.start(interview());
        return String(
          (llm.invoke.mock.calls[0][0] as { content: unknown }[])[0].content,
        );
      };
      expect(await ask()).toContain('« Présentez-vous »');

      prisma.interviewPracticeAnswer.findFirst.mockResolvedValue({ id: 'a-0' });
      const again = await ask();
      expect(again).toContain('déjà présenté');
      expect(again).not.toContain('« Présentez-vous »');
      expect(prisma.interviewPracticeAnswer.findFirst).toHaveBeenCalledWith({
        where: {
          index: 0,
          transcript: { not: '' },
          practice: { interview_id: 'interview-1' },
        },
        select: { id: true },
      });
    });

    it('writes five fresh questions and starts the free session', async () => {
      const { service, prisma, llm } = setup();
      prisma.interviewPractice.findFirst.mockResolvedValue({
        id: 'practice-1',
        status: InterviewPracticeStatus.IN_PROGRESS,
        language: 'fr',
        created_at: new Date(),
        finished_at: null,
        questions: QUESTIONS.map((text) => ({ text })),
        answers: [],
        debrief: null,
        debrief_attempts: 0,
      });

      const view = await service.start(interview());

      expect(llm.invoke).toHaveBeenCalledTimes(1);
      expect(prisma.interviewPractice.create).toHaveBeenCalledWith({
        data: {
          interview_id: 'interview-1',
          language: 'fr',
          questions: QUESTIONS.map((text) => ({ text })),
        },
        select: { id: true },
      });
      expect(prisma.$executeRaw).toHaveBeenCalled(); // the lock
      expect(view.questions).toHaveLength(5);
    });

    it('asks as many questions as the setting says, read at start', async () => {
      const seven = Array.from({ length: 8 }, (_, i) => `Q${i + 1} ?`);
      const { service, prisma, llm } = setup({ practiceQuestions: 7 });
      llm.invoke.mockResolvedValue({
        output: new AIMessage(JSON.stringify({ questions: seven })),
      });
      prisma.interviewPractice.findFirst.mockResolvedValue({
        id: 'practice-1',
        status: InterviewPracticeStatus.IN_PROGRESS,
        language: 'fr',
        created_at: new Date(),
        finished_at: null,
        questions: seven.slice(0, 7).map((text) => ({ text })),
        answers: [],
        debrief: null,
        debrief_attempts: 0,
      });

      await service.start(interview());

      const asked = llm.invoke.mock.calls[0][0][0].content as string;
      expect(asked).toContain('exactement 7 questions');
      expect(
        prisma.interviewPractice.create.mock.calls[0][0].data.questions,
      ).toHaveLength(7);
    });

    it('gives a paid session its own count, and none of the earlier questions', async () => {
      const eight = Array.from({ length: 8 }, (_, i) => `N${i + 1} ?`);
      const { service, prisma, llm } = setup({
        bought: 1,
        sessions: [
          {
            created_at: new Date(Date.now() - 30 * 3600_000),
            status: InterviewPracticeStatus.DONE,
            questions: [{ text: 'Comment tenez-vous une caisse ?' }],
          },
        ],
      });
      llm.invoke.mockResolvedValue({
        output: new AIMessage(JSON.stringify({ questions: eight })),
      });
      prisma.interviewPractice.findFirst.mockResolvedValue({
        id: 'practice-1',
        status: InterviewPracticeStatus.IN_PROGRESS,
        language: 'fr',
        created_at: new Date(),
        finished_at: null,
        questions: eight.map((text) => ({ text })),
        answers: [],
        debrief: null,
        debrief_attempts: 0,
      });

      await service.start(interview());

      const [system, human] = llm.invoke.mock.calls[0][0] as {
        content: string;
      }[];
      expect(system.content).toContain('exactement 8 questions');
      expect(system.content).toContain('n’en repose aucune');
      expect(human.content).toContain('- Comment tenez-vous une caisse ?');
      expect(
        prisma.interviewPractice.create.mock.calls[0][0].data.questions,
      ).toHaveLength(8);
    });

    it('asks to pay once the free session is used', async () => {
      const { service, llm } = setup({
        sessions: [
          {
            created_at: new Date(Date.now() - 30 * 3600_000),
            status: InterviewPracticeStatus.DONE,
          },
        ],
      });
      await expect(service.start(interview())).rejects.toThrow(
        ConflictException,
      );
      expect(llm.invoke).not.toHaveBeenCalled();
    });

    it('is free again where the country has no price', async () => {
      const { service, prisma } = setup({
        prices: {},
        sessions: [
          {
            created_at: new Date(Date.now() - 30 * 3600_000),
            status: InterviewPracticeStatus.DONE,
          },
        ],
      });
      prisma.interviewPractice.findFirst.mockResolvedValue({
        id: 'practice-2',
        status: InterviewPracticeStatus.IN_PROGRESS,
        language: 'fr',
        created_at: new Date(),
        finished_at: null,
        questions: [],
        answers: [],
        debrief: null,
        debrief_attempts: 0,
      });
      await service.start(interview());
      expect(prisma.interviewPractice.create).toHaveBeenCalled();
    });

    it('refuses after the interview', async () => {
      const { service } = setup();
      await expect(
        service.start(interview({ status: InterviewStatus.CANCELLED })),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('answering', () => {
    const inProgress = (answers = 0) => ({
      id: 'practice-1',
      status: InterviewPracticeStatus.IN_PROGRESS,
      language: 'fr',
      questions: QUESTIONS.map((text) => ({ text })),
      _count: { answers },
    });
    const viewRow = {
      id: 'practice-1',
      status: InterviewPracticeStatus.IN_PROGRESS,
      language: 'fr',
      created_at: new Date(),
      finished_at: null,
      questions: QUESTIONS.map((text) => ({ text })),
      answers: [],
      debrief: null,
      debrief_attempts: 0,
    };

    it('reacts to the answer aloud before the next question', async () => {
      const { service, prisma, llm, speech, transcription } = setup();
      transcription.transcribe.mockResolvedValue(
        'J’ai tenu la comptabilité de trois PME pendant cinq ans.',
      );
      llm.invoke.mockResolvedValue({
        output: new AIMessage(
          '« Très bien, trois PME, c’est une belle expérience. »',
        ),
      });
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce(inProgress(1))
        .mockResolvedValue(viewRow);
      const view = await service.answer(interview(), 'practice-1', 1, file, 40);
      expect(view.reaction).toBe(
        'Très bien, trois PME, c’est une belle expérience.',
      );
      expect(llm.invoke).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ tier: 'cheap' }),
      );
      expect(speech.speak).toHaveBeenCalledWith(
        'practice-1:r1',
        view.reaction,
        600,
      );
    });

    it('says a plain reaction when the AI fails, or to an answer of a word', async () => {
      const { service, prisma, llm, transcription } = setup();
      llm.invoke.mockRejectedValue(new Error('timed out'));
      transcription.transcribe.mockResolvedValue(
        'J’ai tenu la comptabilité de trois PME pendant cinq ans.',
      );
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce(inProgress(1))
        .mockResolvedValue(viewRow);
      const failed = await service.answer(
        interview(),
        'practice-1',
        1,
        file,
        40,
      );
      expect(failed.reaction).toBe('Très bien, merci.');

      llm.invoke.mockClear();
      transcription.transcribe.mockResolvedValue('Oui.');
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce(inProgress(2))
        .mockResolvedValue(viewRow);
      const short = await service.answer(interview(), 'practice-1', 2, file, 3);
      expect(short.reaction).toBe('Pas de souci, passons à la suite.');
      expect(llm.invoke).not.toHaveBeenCalled();
    });
    const file = { buffer: WEBM, size: WEBM.length } as Express.Multer.File;

    it('transcribes, keeps the words, and drops the recording', async () => {
      const { service, prisma, transcription } = setup();
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce(inProgress(0))
        .mockResolvedValue({
          id: 'practice-1',
          status: InterviewPracticeStatus.IN_PROGRESS,
          language: 'fr',
          created_at: new Date(),
          finished_at: null,
          questions: QUESTIONS.map((text) => ({ text })),
          answers: [],
          debrief: null,
          debrief_attempts: 0,
        });
      await service.answer(interview(), 'practice-1', 0, file, 42.4);
      expect(transcription.transcribe).toHaveBeenCalledWith(WEBM, 'audio/webm');
      expect(prisma.interviewPracticeAnswer.create).toHaveBeenCalledWith({
        data: {
          practice_id: 'practice-1',
          index: 0,
          transcript: 'Je suis comptable.',
          seconds: 42,
        },
      });
    });

    it('finishes the session on the fifth answer and queues its debrief', async () => {
      const { service, prisma, queues } = setup();
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce(inProgress(4))
        .mockResolvedValue({
          id: 'practice-1',
          status: InterviewPracticeStatus.DONE,
          language: 'fr',
          created_at: new Date(),
          finished_at: new Date(),
          questions: [],
          answers: [],
          debrief: null,
          debrief_attempts: 0,
        });
      const view = await service.answer(interview(), 'practice-1', 4, file, 30);
      expect(prisma.interviewPractice.update).toHaveBeenCalledWith({
        where: { id: 'practice-1' },
        data: expect.objectContaining({ status: InterviewPracticeStatus.DONE }),
      });
      expect(queues.addJob).toHaveBeenCalledWith(
        'interview-practice-queue',
        { practiceId: 'practice-1' },
        { jobId: 'debrief-practice-1' },
      );
      expect(view.debriefStatus).toBe('WRITING');
    });

    it('finishes a shorter session on its own last question', async () => {
      const { service, prisma, speech } = setup({ practiceQuestions: 7 });
      prisma.interviewPractice.findFirst
        .mockResolvedValueOnce({
          ...inProgress(2),
          questions: QUESTIONS.slice(0, 3).map((text) => ({ text })),
        })
        .mockResolvedValue({
          ...viewRow,
          status: InterviewPracticeStatus.DONE,
        });
      await service.answer(interview(), 'practice-1', 2, file, 30);
      expect(prisma.interviewPractice.update).toHaveBeenCalledWith({
        where: { id: 'practice-1' },
        data: expect.objectContaining({ status: InterviewPracticeStatus.DONE }),
      });
      expect(speech.forget).toHaveBeenCalledWith('practice-1', 3);
    });

    it('takes the questions in order', async () => {
      const { service, prisma } = setup();
      prisma.interviewPractice.findFirst.mockResolvedValue(inProgress(1));
      await expect(
        service.answer(interview(), 'practice-1', 3, file, 10),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses what is not a recording', async () => {
      const { service, prisma } = setup();
      prisma.interviewPractice.findFirst.mockResolvedValue(inProgress(0));
      const pdf = Buffer.from('%PDF-1.7 nope');
      await expect(
        service.answer(
          interview(),
          'practice-1',
          0,
          { buffer: pdf, size: pdf.length } as Express.Multer.File,
          10,
        ),
      ).rejects.toThrow('pas un enregistrement audio');
    });

    it('asks to try again when the transcription fails, keeping nothing', async () => {
      const { service, prisma, transcription } = setup();
      prisma.interviewPractice.findFirst.mockResolvedValue(inProgress(0));
      transcription.transcribe.mockRejectedValue(new Error('openai 500'));
      await expect(
        service.answer(interview(), 'practice-1', 0, file, 10),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(prisma.interviewPracticeAnswer.create).not.toHaveBeenCalled();
    });
  });

  describe('buying a session', () => {
    const used = [
      {
        created_at: new Date(Date.now() - 30 * 3600_000),
        status: InterviewPracticeStatus.DONE,
      },
    ];

    it('makes a link without an account, its receipt to the invitation address', async () => {
      const { service, prisma, payments } = setup({ sessions: used });
      prisma.paymentRequest.findFirst.mockResolvedValue(null);
      await expect(service.buy(interview(), { kind: 'link' })).resolves.toEqual(
        { payToken: 'pay-token-1' },
      );
      expect(payments.createPaymentUrl).toHaveBeenCalledWith(
        null,
        1000,
        'Entraînement à l’entretien — Comptable',
        'INTERVIEW_PRACTICE',
        expect.objectContaining({
          interviewId: 'interview-1',
          payerEmail: 'awa@example.com',
        }),
      );
    });

    it('reuses a recent unpaid link rather than making one per tap', async () => {
      const { service, prisma, payments } = setup({ sessions: used });
      prisma.paymentRequest.findFirst.mockResolvedValue({ token: 'old-token' });
      await expect(service.buy(interview(), { kind: 'link' })).resolves.toEqual(
        { payToken: 'old-token' },
      );
      expect(payments.createPaymentUrl).not.toHaveBeenCalled();
    });

    it('sells nothing while a session is left', async () => {
      const { service } = setup();
      await expect(service.buy(interview(), { kind: 'link' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('takes a worker’s wallet, booked as revenue', async () => {
      const { service, prisma } = setup({ sessions: used });
      await service.buyWithWallet(interview(), 'worker-1');
      expect(prisma.wallet.updateMany).toHaveBeenCalledWith({
        where: { id: 'w-worker', balance: { gte: 1000 } },
        data: { balance: { decrement: 1000 } },
      });
      expect(prisma.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'INTERVIEW_PRACTICE',
          profile_id: 'worker-1',
          payment_method: 'WALLET',
          amount: 1000,
        }),
      });
      expect(prisma.interviewPracticePurchase.create).toHaveBeenCalled();
    });

    it('refuses a wallet that cannot pay', async () => {
      const { service, prisma } = setup({ sessions: used });
      prisma.wallet.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.buyWithWallet(interview(), 'worker-1'),
      ).rejects.toThrow('Solde insuffisant');
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });
  });

  describe('a paid link', () => {
    const event = {
      id: '1',
      type: 'payment.approved' as const,
      version: 1,
      aggregateType: 'payment_request',
      aggregateId: 'req-1',
      payload: {
        paymentRequestId: 'req-1',
        requestType: 'INTERVIEW_PRACTICE' as const,
        profileId: null,
      },
      occurredAt: new Date().toISOString(),
    };
    const paid = (over: Record<string, unknown> = {}) => ({
      id: 'req-1',
      status: PaymentRequestStatus.APPROVED,
      amount: new Prisma.Decimal(1000),
      interview_id: 'interview-1',
      profile_id: null,
      payer_email: 'awa@example.com',
      charged_amount: null,
      charged_currency: null,
      payment_reference: 'RBK-1',
      updated_at: new Date(),
      ...over,
    });

    it('grants one session and e-mails the receipt', async () => {
      const { service, prisma, mail } = setup();
      prisma.paymentRequest.findUnique.mockResolvedValue(paid());
      await service.onPaymentApproved(event);
      expect(prisma.interviewPracticePurchase.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          interview_id: 'interview-1',
          payment_request_id: 'req-1',
          method: 'MOBILE_MONEY',
        }),
      });
      expect(mail.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'awa@example.com' }),
      );
    });

    it('grants it once when the event comes twice', async () => {
      const { service, prisma, mail } = setup();
      prisma.paymentRequest.findUnique.mockResolvedValue(paid());
      prisma.interviewPracticePurchase.create.mockRejectedValue(p2002());
      await expect(
        service.onPaymentApproved(event as never),
      ).resolves.toBeUndefined();
      expect(mail.sendMail).not.toHaveBeenCalled();
    });

    it('sends no receipt of its own to a worker: theirs is the usual one', async () => {
      const { service, prisma, mail } = setup();
      prisma.paymentRequest.findUnique.mockResolvedValue(
        paid({ profile_id: 'worker-1', payer_email: null }),
      );
      await service.onPaymentApproved(event);
      expect(prisma.interviewPracticePurchase.create).toHaveBeenCalled();
      expect(mail.sendMail).not.toHaveBeenCalled();
    });

    it('ignores other payments', async () => {
      const { service, prisma } = setup();
      await service.onPaymentApproved({
        ...event,
        payload: { ...event.payload, requestType: 'WALLET_TOP_UP' },
      } as never);
      expect(prisma.paymentRequest.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('the debrief', () => {
    it('is written once, with its score', async () => {
      const { service, prisma, llm } = setup();
      const answers = Array.from({ length: 5 }, (_, index) => ({
        index,
        transcript: 'Réponse.',
        seconds: 20,
      }));
      prisma.interviewPractice.findUnique.mockResolvedValue({
        id: 'practice-1',
        language: 'fr',
        questions: QUESTIONS.map((text) => ({ text })),
        answers,
        interview: interview(),
      });
      const debrief = {
        score: 64,
        answers: answers.map(() => ({
          good: 'Clair.',
          improve: 'Un exemple.',
        })),
        tips: ['a', 'b', 'c'],
      };
      llm.invoke.mockResolvedValue({
        output: new AIMessage(JSON.stringify(debrief)),
      });
      await expect(service.writeDebrief('practice-1')).resolves.toBe(true);
      expect(prisma.interviewPractice.update).toHaveBeenCalledWith({
        where: { id: 'practice-1' },
        data: { debrief, score: 64 },
      });
    });

    it('does nothing for a session already debriefed or given up', async () => {
      const { service, prisma, llm } = setup();
      prisma.interviewPractice.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.writeDebrief('practice-1')).resolves.toBe(false);
      expect(llm.invoke).not.toHaveBeenCalled();
    });
  });
});
