import { fetchWithTimeout } from '../../../common/utils/fetch-with-timeout.util';

/**
 * The few Graph calls the WhatsApp CV import makes, each with the token it is
 * given: the business's own (from Embedded Signup), never Rabotka's system
 * user token. The candidate bot's `CloudClient` is bound to Rabotka's number
 * and cannot be used here.
 *
 * Nothing here sends a message or a read receipt: on a business's number,
 * Rabotka only reads the files it receives.
 */

const REQUEST_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Meta refused the call. `code` is Graph's (`190`: the token is no longer valid). */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | null,
  ) {
    super(message);
    this.name = 'GraphError';
  }

  /** The token was revoked or expired: the business must connect again. */
  get tokenRefused(): boolean {
    return this.code === 190 || this.status === 401;
  }
}

/** A number of the business's WhatsApp Business Account. */
export type WabaPhoneNumber = {
  id: string;
  displayPhone: string;
  verifiedName: string | null;
};

export type MediaInfo = {
  url: string;
  mime: string | null;
  size: number | null;
};

/** Where Meta serves media from: the URL `getMedia` returns must be one of these. */
const MEDIA_HOSTS = ['fbsbx.com', 'facebook.com', 'fbcdn.net', 'whatsapp.net'];

export function isMetaMediaUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return MEDIA_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

export class MetaGraphClient {
  constructor(
    private readonly apiVersion: string,
    private readonly appId: string,
    private readonly appSecret: string,
  ) {}

  private url(path: string): string {
    return `https://graph.facebook.com/${this.apiVersion}/${path}`;
  }

  /**
   * The code Embedded Signup gave the page, exchanged for the business's
   * token. The code is good once, for a few minutes.
   */
  async exchangeCode(code: string): Promise<string> {
    const params = new URLSearchParams({
      client_id: this.appId,
      client_secret: this.appSecret,
      code,
    });
    const body = await this.call(`oauth/access_token?${params.toString()}`, {
      method: 'GET',
    });
    const token = (body as { access_token?: unknown }).access_token;
    if (typeof token !== 'string' || !token) {
      throw new GraphError('No access token in the answer', 502, null);
    }
    return token;
  }

  /** The numbers of a WhatsApp Business Account, to check the one connected is there. */
  async phoneNumbers(
    wabaId: string,
    token: string,
  ): Promise<WabaPhoneNumber[]> {
    const body = await this.call(
      `${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name`,
      { method: 'GET' },
      token,
    );
    const data = (body as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];
    return data.flatMap((n: Record<string, unknown>) =>
      typeof n.id === 'string'
        ? [
            {
              id: n.id,
              displayPhone:
                typeof n.display_phone_number === 'string'
                  ? n.display_phone_number
                  : n.id,
              verifiedName:
                typeof n.verified_name === 'string' ? n.verified_name : null,
            },
          ]
        : [],
    );
  }

  /**
   * Has Meta send this account's webhooks (its incoming messages) to Rabotka.
   * With `callback`, to that address instead of the app's: Meta checks it
   * first with the same handshake as the app's (GET, `verifyToken`).
   */
  async subscribeApp(
    wabaId: string,
    token: string,
    callback?: { url: string; verifyToken: string },
  ): Promise<void> {
    await this.call(
      `${encodeURIComponent(wabaId)}/subscribed_apps`,
      {
        method: 'POST',
        body: callback
          ? new URLSearchParams({
              override_callback_uri: callback.url,
              verify_token: callback.verifyToken,
            })
          : undefined,
      },
      token,
    );
  }

  async unsubscribeApp(wabaId: string, token: string): Promise<void> {
    await this.call(
      `${encodeURIComponent(wabaId)}/subscribed_apps`,
      { method: 'DELETE' },
      token,
    );
  }

  /** Where a received file is, for a few minutes. */
  async getMedia(
    mediaId: string,
    phoneNumberId: string,
    token: string,
  ): Promise<MediaInfo> {
    const params = new URLSearchParams({ phone_number_id: phoneNumberId });
    const body = (await this.call(
      `${encodeURIComponent(mediaId)}?${params.toString()}`,
      { method: 'GET' },
      token,
    )) as { url?: unknown; mime_type?: unknown; file_size?: unknown };
    if (typeof body.url !== 'string' || !isMetaMediaUrl(body.url)) {
      throw new GraphError('Unexpected media URL', 502, null);
    }
    return {
      url: body.url,
      mime: typeof body.mime_type === 'string' ? body.mime_type : null,
      size: typeof body.file_size === 'number' ? body.file_size : null,
    };
  }

  /**
   * The file's bytes, read up to `maxBytes` (a larger file returns
   * `maxBytes` + 1 bytes or more, for the caller to refuse).
   */
  async download(
    url: string,
    token: string,
    maxBytes: number,
  ): Promise<Buffer> {
    if (!isMetaMediaUrl(url)) {
      throw new GraphError('Unexpected media URL', 502, null);
    }
    const response = await fetchWithTimeout(
      url,
      // Meta's media URLs want the token too, and refuse requests without a
      // user agent.
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'Rabotka',
        },
        redirect: 'error',
      },
      DOWNLOAD_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw new GraphError(
        `Media download answered ${response.status}`,
        response.status,
        null,
      );
    }
    const declared = Number(response.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return Buffer.alloc(maxBytes + 1);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(Buffer.from(value));
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    return Buffer.concat(chunks);
  }

  private async call(
    path: string,
    init: RequestInit,
    token?: string,
  ): Promise<unknown> {
    const response = await fetchWithTimeout(
      this.url(path),
      {
        ...init,
        // Never logged: a business token reads its WhatsApp account.
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      },
      REQUEST_TIMEOUT_MS,
    );
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = (raw as { error?: { message?: unknown; code?: unknown } })
        ?.error;
      throw new GraphError(
        typeof error?.message === 'string'
          ? error.message
          : `Graph answered ${response.status}`,
        response.status,
        typeof error?.code === 'number' ? error.code : null,
      );
    }
    return raw ?? {};
  }
}
