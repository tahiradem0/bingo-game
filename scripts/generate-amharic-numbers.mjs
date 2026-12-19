// Generates the Amharic number clips (1-75) and the bingo letter clips (B, I,
// N, G, O) played by the caller in the game room using Microsoft's neural Ameha
// voice (am-ET-AmehaNeural). Run manually when the clips need to change:
//   node scripts/generate-amharic-numbers.mjs
//   node scripts/generate-amharic-numbers.mjs --letters-only
// The generated MP3 files are committed under frontend/public/audio/am so the
// deployed Mini App never depends on a TTS service at runtime.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const VOICE = 'am-ET-AmehaNeural';

// Amharic letter names: B = ቢ (bee), I = አይ (eye), N = ኤን (en), G = ጂ (jee), O = ኦ (oh).
const LETTERS = [
  ['b', 'ቢ'],
  ['i', 'አይ'],
  ['n', 'ኤን'],
  ['g', 'ጂ'],
  ['o', 'ኦ']
];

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

const synthesize = (tts, word) => {
  const { audioStream } = tts.toStream(word);
  const chunks = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out synthesizing "${word}"`)), 45000);
    const finish = () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    };
    audioStream.on('data', (chunk) => chunks.push(chunk));
    audioStream.on('end', finish);
    audioStream.on('close', finish);
    audioStream.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
};

async function main() {
  const outDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../frontend/public/audio/am'
  );
  await mkdir(outDir, { recursive: true });

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 45000 });
  await tts.setMetadata(VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

  const lettersOnly = process.argv.includes('--letters-only');

  try {
    if (!lettersOnly) {
      for (let number = 1; number <= 75; number++) {
        const word = amharicNumber(number);
        const bytes = await synthesize(tts, word);
        if (bytes.length < 1000) {
          throw new Error(`TTS clip for ${number} (${word}) looks too small (${bytes.length} bytes)`);
        }
        await writeFile(path.join(outDir, `${number}.mp3`), bytes);
        console.log(`${String(number).padStart(2, ' ')}  ${word}  ${bytes.length} bytes`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    for (const [letter, word] of LETTERS) {
      const bytes = await synthesize(tts, word);
      if (bytes.length < 1000) {
        throw new Error(`TTS clip for letter ${letter} (${word}) looks too small (${bytes.length} bytes)`);
      }
      await writeFile(path.join(outDir, `letter-${letter}.mp3`), bytes);
      console.log(`letter-${letter}  ${word}  ${bytes.length} bytes`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    tts.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
