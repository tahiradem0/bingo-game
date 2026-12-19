// Generates the Amharic number clips (1-75) played by the caller in the game
// room. Run manually when the clips need to change:
//   node scripts/generate-amharic-numbers.mjs
// The generated MP3 files are committed under frontend/public/audio/am so the
// deployed Mini App never depends on a TTS service at runtime.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ONES = ['', 'አንድ', 'ሁለት', 'ሶስት', 'አራት', 'አምስት', 'ስድስት', 'ሰባት', 'ስምንት', 'ዘጠኝ'];
const TENS = ['', 'አስር', 'ሃያ', 'ሰላሳ', 'አርባ', 'ሃምሳ', 'ስድሳ', 'ሰባ'];

export function amharicNumber(number) {
  if (!Number.isInteger(number) || number < 1 || number > 75) return '';
  if (number < 10) return ONES[number];
  if (number === 10) return TENS[1];
  if (number < 20) return `አስራ ${ONES[number - 10]}`;
  const tens = Math.floor(number / 10);
  const ones = number % 10;
  return ones === 0 ? TENS[tens] : `${TENS[tens]} ${ONES[ones]}`;
}

const URL_TEMPLATE =
  'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=am&q=';

async function main() {
  const outDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../frontend/public/audio/am'
  );
  await mkdir(outDir, { recursive: true });

  for (let number = 1; number <= 75; number++) {
    const word = amharicNumber(number);
    const response = await fetch(`${URL_TEMPLATE}${encodeURIComponent(word)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
      }
    });
    if (!response.ok) {
      throw new Error(`TTS request failed for ${number} (${word}): HTTP ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1000) {
      throw new Error(`TTS clip for ${number} (${word}) looks too small (${bytes.length} bytes)`);
    }
    await writeFile(path.join(outDir, `${number}.mp3`), bytes);
    console.log(`${String(number).padStart(2, ' ')}  ${word}  ${bytes.length} bytes`);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
