import { ProfileChatProcessor } from '../profile-chat.processor';
import { NUDGE_RECHECK_MAX_MS, nudgeJobId } from '../profile-chat.nudge';
import { MESSAGING_NUDGE_QUEUE } from '../../../common/services/queue/queue.module';

describe('ProfileChatProcessor', () => {
  const NOW = 1_800_000_000_000;
  const job = { conversationId: 'c-1', recipientId: 'p-1' };

  let prisma: {
    profileMessage: { count: jest.Mock };
    profile: { findUnique: jest.Mock };
  };
  let config: { get: jest.Mock };
  let dispatcher: { send: jest.Mock };
  let whatsApp: { isServiceWindowOpen: jest.Mock };
  let presence: { isOnScreen: jest.Mock };
  let idempotency: { claim: jest.Mock; release: jest.Mock };
  let queue: { addJob: jest.Mock; createWorker: jest.Mock };
  let processor: ProfileChatProcessor;

  beforeEach(() => {
    prisma = {
      profileMessage: { count: jest.fn().mockResolvedValue(2) },
      profile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'p-1',
          first_name: 'Grâce',
          phone: '+242060000000',
        }),
      },
    };
    config = {
      get: jest.fn((key: string, fallback: string) =>
        Promise.resolve(
          key === 'messaging.nudge_delay_seconds' ? '300' : fallback,
        ),
      ),
    };
    dispatcher = { send: jest.fn().mockResolvedValue({ sent: true }) };
    whatsApp = {
      isServiceWindowOpen: jest.fn().mockResolvedValue({ open: true }),
    };
    presence = { isOnScreen: jest.fn().mockResolvedValue(false) };
    idempotency = {
      claim: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
    };
    queue = {
      addJob: jest.fn().mockResolvedValue('j'),
      createWorker: jest.fn(),
    };
    processor = new ProfileChatProcessor(
      queue as never,
      prisma as never,
      config as never,
      dispatcher as never,
      whatsApp as never,
      presence as never,
      idempotency as never,
    );
  });

  it('sends nothing when the messages were read', async () => {
    prisma.profileMessage.count.mockResolvedValue(0);
    await processor.handle(job, NOW);
    expect(presence.isOnScreen).not.toHaveBeenCalled();
    expect(dispatcher.send).not.toHaveBeenCalled();
  });

  it('sends the reminder when Rabotka is not on screen', async () => {
    await processor.handle(job, NOW);
    expect(idempotency.claim).toHaveBeenCalledWith(
      expect.stringContaining('notif:msg-wa:c-1:p-1'),
      300,
    );
    expect(dispatcher.send).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: 'p-1',
        windowOpen: true,
        template: { key: 'newMessageNudge', params: 'Grâce' },
        body: 'Vous avez reçu 2 nouveaux messages non lus.',
      }),
    );
    expect(queue.addJob).not.toHaveBeenCalled();
  });

  describe('when Rabotka is on screen', () => {
    beforeEach(() => presence.isOnScreen.mockResolvedValue(true));

    it('holds the WhatsApp back and looks again one delay later', async () => {
      await processor.handle(job, NOW);

      expect(dispatcher.send).not.toHaveBeenCalled();
      expect(idempotency.claim).not.toHaveBeenCalled();
      expect(queue.addJob).toHaveBeenCalledWith(
        MESSAGING_NUDGE_QUEUE,
        { conversationId: 'c-1', recipientId: 'p-1', firstDueAt: NOW },
        {
          delay: 300_000,
          // The ordinary id of the window it fires in: a newer message's own
          // job and this recheck collapse into one.
          jobId: nudgeJobId('c-1', 'p-1', 300, NOW + 300_000),
        },
      );
    });

    it('keeps the first due time across rechecks', async () => {
      const firstDueAt = NOW - 60 * 60 * 1000;
      await processor.handle({ ...job, firstDueAt }, NOW);
      expect(queue.addJob).toHaveBeenCalledWith(
        MESSAGING_NUDGE_QUEUE,
        expect.objectContaining({ firstDueAt }),
        expect.anything(),
      );
    });

    it('gives up after hours on screen, without sending', async () => {
      await processor.handle(
        { ...job, firstDueAt: NOW - NUDGE_RECHECK_MAX_MS },
        NOW,
      );
      expect(queue.addJob).not.toHaveBeenCalled();
      expect(dispatcher.send).not.toHaveBeenCalled();
    });

    it('does not fail the job when the recheck cannot be queued', async () => {
      queue.addJob.mockRejectedValue(new Error('queue down'));
      await expect(processor.handle(job, NOW)).resolves.toBeUndefined();
    });
  });

  it('sends once they have left, on a recheck', async () => {
    await processor.handle({ ...job, firstDueAt: NOW - 600_000 }, NOW);
    expect(dispatcher.send).toHaveBeenCalledTimes(1);
  });

  it('sends only one reminder when two jobs come due together', async () => {
    idempotency.claim.mockResolvedValue(false);
    await processor.handle(job, NOW);
    expect(dispatcher.send).not.toHaveBeenCalled();
  });

  it('still sends when the claim cannot be read (Redis down)', async () => {
    idempotency.claim.mockRejectedValue(new Error('connection refused'));
    await processor.handle(job, NOW);
    expect(dispatcher.send).toHaveBeenCalledTimes(1);
  });

  it('frees the claim when nothing went out', async () => {
    dispatcher.send.mockResolvedValue({ sent: false });
    await processor.handle(job, NOW);
    expect(idempotency.release).toHaveBeenCalledWith(
      expect.stringContaining('notif:msg-wa:c-1:p-1'),
    );
  });

  it('frees the claim when the window is closed and the template is off', async () => {
    whatsApp.isServiceWindowOpen.mockResolvedValue({ open: false });
    await processor.handle(job, NOW);
    expect(dispatcher.send).not.toHaveBeenCalled();
    expect(idempotency.release).toHaveBeenCalled();
  });

  it('keeps the claim after a send that went out', async () => {
    await processor.handle(job, NOW);
    expect(idempotency.release).not.toHaveBeenCalled();
  });

  it('does not fail the job when the send throws', async () => {
    dispatcher.send.mockRejectedValue(new Error('meta down'));
    await expect(processor.handle(job, NOW)).resolves.toBeUndefined();
  });
});
