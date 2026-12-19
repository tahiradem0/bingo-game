// Receipt QR codes.
//
// A screenshot can be edited (and AI can now draw a perfect fake receipt), so
// the printed text alone is not proof of payment. The bank apps print a signed
// QR code on the receipt: CBE, for example, puts a
// https://mbreciept.cbe.com.et/v2-<token> link there. Reading that code and
// asking the provider about the token gives the same answer as fetching the
// receipt page, and a forger cannot invent a token the bank will accept.
//
// Only links on the provider's own domains are used.

import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsQR from 'jsqr';
import type { ManualMethod } from '../../paymentAccounts';
import { referenceFromUrl } from './reference';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// A phone screenshot is a few megapixels. Anything much larger is not a
// receipt and could exhaust memory while it is decoded.
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_SCAN_PIXELS = 24_000_000;

const QR_HOSTS: Record<ManualMethod, RegExp> = {
  CBE: /(^|\.)cbe\.com\.et$/i,
  BOA: /(^|\.)bankofabyssinia\.com$/i,
  TELEBIRR: /(^|\.)ethiotelecom\.et$/i
};

// Turn a decoded QR payload into the reference the provider parser accepts.
// Returns null for a QR code that is not an official receipt link.
export function receiptQrReference(method: ManualMethod, payload: unknown): string | null {
  const raw = String(payload ?? '').trim();
  if (!raw) return null;

  const link = raw.match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[),.;]+$/, '') ?? raw;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!QR_HOSTS[method].test(url.hostname)) return null;

  return referenceFromUrl(method, link);
}

function scan(
  canvas: { width: number; height: number; getContext: (id: '2d') => any },
  found: Set<string>
): void {
  const context = canvas.getContext('2d');
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const result = jsQR(image.data, canvas.width, canvas.height, {
    inversionAttempts: 'attemptBoth'
  });
  if (result?.data) found.add(result.data);
}

// Returns every QR payload found in the image. Usually there is one.
export async function decodeQrCodes(buffer: Buffer): Promise<string[]> {
  if (!buffer?.length || buffer.length > MAX_IMAGE_BYTES) return [];

  let image: Awaited<ReturnType<typeof loadImage>>;
  try {
    image = await loadImage(buffer);
  } catch {
    return [];
  }

  const width = Number(image.width);
  const height = Number(image.height);
  if (!width || !height || width * height > MAX_IMAGE_PIXELS) return [];

  const found = new Set<string>();
  const base = createCanvas(width, height);
  base.getContext('2d').drawImage(image, 0, 0);
  scan(base, found);
  if (found.size > 0) return [...found];

  // The code can be small inside a long phone screenshot. Retry the bottom
  // part (where the bank apps print it) and the whole image at a larger size.
  const attempts: Array<{ scale: number; bottomOnly: boolean }> = [
    { scale: 2, bottomOnly: true },
    { scale: 2, bottomOnly: false },
    { scale: 3, bottomOnly: true }
  ];
  for (const attempt of attempts) {
    const scaledWidth = width * attempt.scale;
    const scaledHeight = height * attempt.scale;
    if (scaledWidth * scaledHeight > MAX_SCAN_PIXELS) continue;

    const sourceY = attempt.bottomOnly ? Math.floor(height * 0.6) : 0;
    const sourceHeight = height - sourceY;
    const canvas = createCanvas(scaledWidth, sourceHeight * attempt.scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = false;
    context.drawImage(
      base,
      0,
      sourceY,
      width,
      sourceHeight,
      0,
      0,
      canvas.width,
      canvas.height
    );
    scan(canvas, found);
    if (found.size > 0) break;
  }

  return [...found];
}
