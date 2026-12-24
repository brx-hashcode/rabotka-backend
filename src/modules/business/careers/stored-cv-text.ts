import type { StorageService } from '../../../common/services/storage/storage.service';
import { type CvFileType, extractCvText } from '../cv-screening/cv-files';

/** The text of a careers-page CV; empty for a photo or a scan. */
export async function storedCvText(
  storage: Pick<StorageService, 'download'>,
  cv: {
    cv_storage_key: string | null;
    cv_storage_bucket: string | null;
    cv_mime_type: string | null;
  },
): Promise<string> {
  const { body } = await storage.download(cv.cv_storage_key as string, {
    bucket: cv.cv_storage_bucket ?? undefined,
  });
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.from(chunk));
  }
  return extractCvText(Buffer.concat(chunks), cv.cv_mime_type as CvFileType);
}
