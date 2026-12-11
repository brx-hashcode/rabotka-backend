import type {
  CloudChangeValue,
  CloudInboundMessage,
} from '../../whatsapp/providers/cloud/cloud.types';
import { DOCX_MIME } from '../cv-screening/cv-files';
import { cvKind } from '../mailbox/cv-attachments';

/** Meta keeps the media a number receives this long; the reference goes with it. */
export const WHATSAPP_MEDIA_DAYS = 30;

/** At most this many files in one analysis come from WhatsApp. */
export const MAX_WHATSAPP_FILES = 5;

/**
 * At most this many CVs in one request come from a mailbox and WhatsApp
 * together: each is downloaded while the request waits.
 */
export const MAX_PICKED_CVS = 5;

/** Larger than any plan accepts: the plan's own limit is checked by the analysis. */
export const MAX_WHATSAPP_FILE_BYTES = 10 * 1024 * 1024;

const DOCUMENT_MIMES = new Set(['application/pdf', DOCX_MIME]);
const IMAGE_MIMES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

/** A file a number received that can be a CV, as the webhook describes it. */
export type ReceivedCvFile = {
  wamid: string;
  mediaId: string;
  kind: 'document' | 'image';
  mime: string | null;
  filename: string | null;
  caption: string | null;
  senderName: string | null;
  receivedAt: Date;
};

/** Meta sends Unix seconds, as a string. */
function toDate(timestamp: string | undefined): Date {
  const seconds = Number(timestamp);
  if (!timestamp || Number.isNaN(seconds)) return new Date();
  return new Date(seconds * 1000);
}

const clean = (s: string | undefined, max: number): string | null => {
  const t = s?.trim();
  return t ? t.slice(0, max) : null;
};

/**
 * The CVs among a webhook's messages: PDF and Word documents, and photos
 * (many candidates send a picture of their CV). Text, voice notes, stickers,
 * videos and other documents are not kept.
 */
export function receivedCvFiles(value: CloudChangeValue): ReceivedCvFile[] {
  const names = new Map(
    (value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]),
  );
  const files: ReceivedCvFile[] = [];
  for (const message of value.messages ?? []) {
    const file = cvFileOf(message);
    if (!file) continue;
    files.push({
      ...file,
      wamid: message.id,
      senderName: clean(names.get(message.from), 120),
      receivedAt: toDate(message.timestamp),
    });
  }
  return files;
}

function cvFileOf(
  message: CloudInboundMessage,
): Pick<
  ReceivedCvFile,
  'mediaId' | 'kind' | 'mime' | 'filename' | 'caption'
> | null {
  if (!message.id) return null;
  if (message.type === 'document' && message.document?.id) {
    const d = message.document;
    const mime = d.mime_type?.split(';')[0]?.trim().toLowerCase() ?? null;
    const byName = d.filename ? cvKind(d.filename) : null;
    const isCv =
      (mime !== null && DOCUMENT_MIMES.has(mime)) ||
      byName === 'pdf' ||
      byName === 'word';
    if (!isCv) return null;
    return {
      mediaId: d.id,
      kind: 'document',
      mime,
      filename: clean(d.filename, 200),
      caption: clean(d.caption, 1000),
    };
  }
  if (message.type === 'image' && message.image?.id) {
    const i = message.image;
    const mime = i.mime_type?.split(';')[0]?.trim().toLowerCase() ?? null;
    if (mime !== null && !IMAGE_MIMES.has(mime)) return null;
    return {
      mediaId: i.id,
      kind: 'image',
      mime,
      filename: null,
      caption: clean(i.caption, 1000),
    };
  }
  return null;
}

/**
 * The name a received file goes by in an analysis: its own for a document, a
 * made-up one for a photo (WhatsApp sends none).
 */
export function fileNameOf(file: {
  kind: string;
  filename: string | null;
  mime: string | null;
  sender_name: string | null;
  received_at: Date;
}): string {
  if (file.filename) {
    // Only the last path segment, without control characters.
    const base = file.filename.split(/[\\/]/).pop() ?? file.filename;
    const safe = base.replace(/\p{Cc}/gu, '').trim();
    if (safe) return safe.slice(0, 200);
  }
  const day = file.received_at.toISOString().slice(0, 10);
  const who = file.sender_name?.replace(/[\\/\p{Cc}]/gu, '').trim();
  const ext =
    (file.mime && IMAGE_MIMES.get(file.mime)) ??
    (file.mime === 'application/pdf'
      ? 'pdf'
      : file.mime === DOCX_MIME
        ? 'docx'
        : 'jpg');
  return `${who ? `${who} – ` : ''}WhatsApp ${day}.${ext}`;
}
