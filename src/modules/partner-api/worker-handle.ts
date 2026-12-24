import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
} from 'node:crypto';

/**
 * The id a partner app sees for a worker: never the profile id.
 *
 * Deterministic per (app, worker), so a partner recognises the same person
 * from one list to the next; different for every app, so two partners cannot
 * join their lists; and reversible by Rabotka alone, so `POST
 * /partner/workers/:id/contact` needs no lookup table.
 *
 * AES-256-GCM with a synthetic IV (the SIV construction): the IV is an HMAC of
 * the app and the profile, the app id is the additional data. An id one app
 * received does not decrypt under another app, and a forged or altered id
 * fails the tag.
 */

const PREFIX = 'wk_';
const IV_BYTES = 12;
const UUID_BYTES = 16;
const TAG_BYTES = 16;

type Keys = { enc: Buffer; mac: Buffer };

/** Two keys from one secret, each for one job. */
export function workerHandleKeys(secret: string): Keys {
  const derive = (info: string) =>
    Buffer.from(hkdfSync('sha256', secret, 'rabotka-partner-worker', info, 32));
  return { enc: derive('enc'), mac: derive('mac') };
}

export function encodeWorkerHandle(
  keys: Keys,
  appId: string,
  profileId: string,
): string {
  const plain = uuidToBytes(profileId);
  const iv = createHmac('sha256', keys.mac)
    .update(`${appId}:${profileId}`)
    .digest()
    .subarray(0, IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keys.enc, iv);
  cipher.setAAD(Buffer.from(appId));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return (
    PREFIX +
    Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url')
  );
}

/** The profile id behind `handle` for this app, or null for anything else. */
const HANDLE_MAX_LENGTH = 80;

export function decodeWorkerHandle(
  keys: Keys,
  appId: string,
  handle: string,
): string | null {
  // A real handle is 3 + 59 characters of base64url. Anything else is refused
  // before it is decoded, so an oversized or malformed id costs nothing.
  if (!handle.startsWith(PREFIX) || handle.length > HANDLE_MAX_LENGTH) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(handle.slice(PREFIX.length))) return null;
  const raw = Buffer.from(handle.slice(PREFIX.length), 'base64url');
  if (raw.length !== IV_BYTES + UUID_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      keys.enc,
      raw.subarray(0, IV_BYTES),
    );
    decipher.setAAD(Buffer.from(appId));
    decipher.setAuthTag(raw.subarray(IV_BYTES + UUID_BYTES));
    const plain = Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES, IV_BYTES + UUID_BYTES)),
      decipher.final(),
    ]);
    return bytesToUuid(plain);
  } catch {
    return null;
  }
}

function uuidToBytes(id: string): Buffer {
  const hex = id.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error('not a uuid');
  return Buffer.from(hex, 'hex');
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
