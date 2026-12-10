import { PracticeSpeechService } from '../practice-speech.service';

function setup(env: Record<string, string | undefined>) {
  const config = { get: jest.fn((k: string) => env[k]) };
  const redis = {
    getBuffer: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
  };
  const service = new PracticeSpeechService(config as never, redis as never);
  return { service, redis };
}

const mp3 = (bytes: string) =>
  new Response(Buffer.from(bytes), { status: 200 });

describe('PracticeSpeechService', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as never;
  });

  it('speaks with ElevenLabs when its key and voice are set', async () => {
    const { service, redis } = setup({
      ELEVENLABS_API_KEY: 'xi',
      ELEVENLABS_VOICE_ID: 'voice-1',
      OPENAI_API_KEY: 'sk',
    });
    fetchMock.mockResolvedValueOnce(mp3('eleven'));

    const audio = await service.speak('p:0', 'Bonjour');

    expect(audio?.toString()).toBe('eleven');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('api.elevenlabs.io/v1/text-to-speech/voice-1');
    expect(init.headers['xi-api-key']).toBe('xi');
    expect(JSON.parse(init.body).model_id).toBe('eleven_multilingual_v2');
    expect(redis.set).toHaveBeenCalledWith(
      'practice:tts:p:0',
      audio,
      'EX',
      expect.any(Number),
    );
  });

  it('falls back to OpenAI when ElevenLabs fails', async () => {
    const { service } = setup({
      ELEVENLABS_API_KEY: 'xi',
      ELEVENLABS_VOICE_ID: 'voice-1',
      OPENAI_API_KEY: 'sk',
    });
    fetchMock
      .mockResolvedValueOnce(new Response('quota', { status: 401 }))
      .mockResolvedValueOnce(mp3('openai'));

    const audio = await service.speak('p:0', 'Bonjour');

    expect(audio?.toString()).toBe('openai');
    expect(fetchMock.mock.calls[1][0]).toContain('api.openai.com');
  });

  it('uses OpenAI alone when no ElevenLabs voice is set', async () => {
    const { service } = setup({
      ELEVENLABS_API_KEY: 'xi',
      OPENAI_API_KEY: 'sk',
    });
    fetchMock.mockResolvedValueOnce(mp3('openai'));

    await service.speak('p:0', 'Bonjour');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('api.openai.com');
  });

  it('returns null, uncached, when every voice fails', async () => {
    const { service, redis } = setup({ OPENAI_API_KEY: 'sk' });
    fetchMock.mockRejectedValueOnce(new Error('down'));

    expect(await service.speak('p:0', 'Bonjour')).toBeNull();
    expect(redis.set).not.toHaveBeenCalled();
  });
});
