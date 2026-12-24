import { describeUserAgent, qrRequesterFrom } from '../qr-requester';

describe('describeUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
      'Chrome',
      'macOS',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0',
      'Edge',
      'Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1',
      'Safari',
      'iPhone',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
      'Firefox',
      'Linux',
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; SM-A556B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
      'Samsung Internet',
      'Android',
    ],
  ])('%s', (ua, browser, os) => {
    expect(describeUserAgent(ua)).toEqual({ browser, os });
  });

  it('says nothing about an unknown or missing agent', () => {
    expect(describeUserAgent('curl/8.7.1')).toEqual({
      browser: null,
      os: null,
    });
    expect(describeUserAgent(undefined)).toEqual({ browser: null, os: null });
  });
});

describe('qrRequesterFrom', () => {
  const req = (headers: Record<string, string>) =>
    ({ headers, ip: '10.0.0.1' }) as any;

  it('keeps a real country and drops Cloudflare placeholders', () => {
    expect(qrRequesterFrom(req({ 'cf-ipcountry': 'CG' })).country).toBe('CG');
    expect(qrRequesterFrom(req({ 'cf-ipcountry': 'XX' })).country).toBe(
      undefined,
    );
    expect(qrRequesterFrom(req({ 'cf-ipcountry': 'T1' })).country).toBe(
      undefined,
    );
  });

  it('bounds the stored user agent', () => {
    const ua = qrRequesterFrom(
      req({ 'user-agent': 'x'.repeat(5000) }),
    ).userAgent!;
    expect(ua.length).toBe(300);
  });
});
