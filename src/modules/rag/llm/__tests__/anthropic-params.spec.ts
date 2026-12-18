import { anthropicParams, forcesToolChoice } from '../model-factory.service';

describe('anthropicParams', () => {
  it('leaves claude-haiku-4-5 as it was', () => {
    expect(anthropicParams('claude-haiku-4-5', 0.2)).toEqual({
      temperature: 0.2,
    });
  });

  it('sends claude-haiku-5-5 no temperature, and no thinking', () => {
    expect(anthropicParams('claude-haiku-5-5', 0.2)).toEqual({
      temperature: undefined,
      thinking: { type: 'disabled' },
      maxTokens: 16_384,
    });
  });

  it.each(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-4-8'])(
    'sends %s no temperature, and leaves its thinking alone',
    (model) => {
      const params = anthropicParams(model, 0.2);
      expect(params.temperature).toBeUndefined();
      expect(params).not.toHaveProperty('thinking');
    },
  );
});

describe('forcesToolChoice', () => {
  it.each([
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-fable-5-1',
    'claude-fable-5-2',
    'claude-mythos-5-2',
  ])('lets %s choose: it refuses a forced tool call', (model) => {
    expect(forcesToolChoice({ provider: 'anthropic', model })).toBe(false);
  });

  it.each([
    'claude-haiku-5-5',
    'claude-sonnet-5',
    'claude-opus-5',
    'claude-fable-5',
  ])('forces %s', (model) => {
    expect(forcesToolChoice({ provider: 'anthropic', model })).toBe(true);
  });

  it('forces the other providers', () => {
    expect(forcesToolChoice({ provider: 'openai', model: 'gpt-6-luna' })).toBe(
      true,
    );
  });
});
