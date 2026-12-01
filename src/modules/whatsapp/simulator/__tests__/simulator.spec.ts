import { NotFoundException } from '@nestjs/common';
import { whatsappSimulatorEnabled } from '../simulator-flag';
import { SimulatorProvider } from '../../providers/simulator/simulator.provider';
import { WhatsappSimulatorController } from '../../../whatsapp-admin/whatsapp-simulator.controller';

describe('whatsappSimulatorEnabled', () => {
  it('is on only with WHATSAPP_SIMULATOR=true', () => {
    expect(whatsappSimulatorEnabled({ WHATSAPP_SIMULATOR: 'true' })).toBe(true);
    expect(whatsappSimulatorEnabled({})).toBe(false);
    expect(whatsappSimulatorEnabled({ WHATSAPP_SIMULATOR: '1' })).toBe(false);
  });

  it('is never on in production, whatever the variable says', () => {
    expect(
      whatsappSimulatorEnabled({ WHATSAPP_SIMULATOR: 'true', IS_PROD: 'true' }),
    ).toBe(false);
  });
});

describe('SimulatorProvider — captures instead of sending', () => {
  const store = () => ({
    record: jest.fn((_phone: string, entry: object) =>
      Promise.resolve({ ...entry, id: 'e1', at: 'now' }),
    ),
  });

  it('captures text, and answers like a provider that sent it', async () => {
    const s = store();
    const result = await new SimulatorProvider(s as never).sendText(
      '+242069917686',
      'Bonjour',
    );
    expect(s.record).toHaveBeenCalledWith('+242069917686', {
      kind: 'text',
      text: 'Bonjour',
      direction: 'out',
    });
    expect(result).toEqual({ providerMessageId: 'sim-e1', provider: 'sim' });
  });

  it('shows a sign-in code as such: it is what a tester comes for', async () => {
    const s = store();
    await new SimulatorProvider(s as never).sendTemplate(
      '+242069917686',
      'otp',
      '482913',
    );
    expect(s.record).toHaveBeenCalledWith(
      '+242069917686',
      expect.objectContaining({
        kind: 'template',
        template: { key: 'otp', variables: { '1': '482913' } },
        otpCode: '482913',
      }),
    );
  });

  it('keeps a CTA card readable: body, button and link', async () => {
    const s = store();
    await new SimulatorProvider(s as never).sendInteractiveCta(
      '+242069917686',
      {
        body: '*Rabotka*',
        buttonText: 'Ouvrir',
        url: 'https://x/s/abc',
      },
    );
    expect(s.record).toHaveBeenCalledWith(
      '+242069917686',
      expect.objectContaining({
        kind: 'cta',
        cta: { body: '*Rabotka*', button: 'Ouvrir', url: 'https://x/s/abc' },
      }),
    );
  });
});

describe('WhatsappSimulatorController', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  function make() {
    const store = {
      record: jest.fn().mockResolvedValue({}),
      numbers: jest.fn().mockResolvedValue([
        {
          phone: '+242069917686',
          lastActivityAt: '2026-11-30T10:00:00.000Z',
        },
      ]),
      messages: jest.fn().mockResolvedValue([]),
      clear: jest.fn(),
    };
    const ingest = { ingest: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      person: {
        findMany: jest.fn().mockResolvedValue([
          {
            phone: '+242069917686',
            active_profile_id: 'worker-1',
            profiles: [
              {
                id: 'employer-1',
                first_name: 'Fariol',
                last_name: 'N',
                profile_type: 'EMPLOYER',
                is_business: false,
              },
              {
                id: 'worker-1',
                first_name: 'Fariol',
                last_name: 'N',
                profile_type: 'WORKER',
                is_business: false,
              },
            ],
          },
        ]),
      },
    };
    const controller = new WhatsappSimulatorController(
      store as never,
      ingest as never,
      prisma as never,
    );
    return { controller, store, ingest };
  }

  it('is a 404 when the simulator is off — except its status', async () => {
    process.env.WHATSAPP_SIMULATOR = 'false';
    const { controller } = make();
    expect(controller.status()).toEqual({ enabled: false });
    await expect(controller.numbers()).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      controller.send({ phone: '+242069917686', text: 'menu' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sends a typed message through the real pipeline, as the number', async () => {
    process.env.WHATSAPP_SIMULATOR = 'true';
    delete process.env.IS_PROD;
    const { controller, store, ingest } = make();

    await controller.send({ phone: '242069917686', text: 'Changer de compte' });

    expect(store.record).toHaveBeenCalledWith('+242069917686', {
      direction: 'in',
      kind: 'text',
      text: 'Changer de compte',
    });
    expect(ingest.ingest).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'message',
        from: '+242069917686',
        provider: 'sim',
        content: { type: 'text', text: 'Changer de compte' },
      }),
    ]);
  });

  it('lists each number with its accounts, the one the bot speaks for marked', async () => {
    process.env.WHATSAPP_SIMULATOR = 'true';
    delete process.env.IS_PROD;
    const { controller } = make();

    const { items } = await controller.numbers();

    expect(items[0].accounts).toEqual([
      expect.objectContaining({
        id: 'employer-1',
        profileType: 'EMPLOYER',
        active: false,
      }),
      expect.objectContaining({
        id: 'worker-1',
        profileType: 'WORKER',
        active: true,
      }),
    ]);
  });
});
