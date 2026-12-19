// Generates the Amharic number clips (1-75), the bingo letter clips (B, I, N,
// G, O) and the BINGO win clip for each caller voice using Microsoft's neural
// voices. Run manually when the clips need to change:
//   node scripts/generate-amharic-numbers.mjs
//   node scripts/generate-amharic-numbers.mjs --voice=ameha --bingo-only
//   node scripts/generate-amharic-numbers.mjs --voice=mekdes --letters-only
// The generated MP3 files are committed under frontend/public/audio so the
// deployed Mini App never depends on a TTS service at runtime.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

// Caller voices. Keep this list in sync with CALLER_VOICES in
// frontend/src/components/SoundManager.js. "ameha" keeps the original /audio/am
// folder; the other voices live under /audio/voices/<id>.
export const VOICES = [
  { id: 'ameha', voice: 'am-ET-AmehaNeural', dir: 'am' },
  { id: 'mekdes', voice: 'am-ET-MekdesNeural', dir: 'voices/mekdes' },
  {
    id: 'ameha-deep',
    voice: 'am-ET-AmehaNeural',
    dir: 'voices/ameha-deep',
    prosody: { pitch: '-12Hz', rate: '0.94' }
  },
  {
    id: 'mekdes-bright',
    voice: 'am-ET-MekdesNeural',
    dir: 'voices/mekdes-bright',
    prosody: { pitch: '+10Hz', rate: '1.06' }
  }
];

// Amharic letter names: B = ቢ (bee), I = አይ (eye), N = ኤን (en), G = ጂ (jee), O = ኦ (oh).
const LETTERS = [
  ['b', 'ቢ'],
  ['i', 'አይ'],
  ['n', 'ኤን'],
  ['g', 'ጂ'],
  ['o', 'ኦ']
];

const BINGO_WORD = 'ቢንጎ!';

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

const synthesize = (tts, word, prosody = {}) => {
  const { audioStream } = tts.toStream(word, prosody);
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

const parseArgs = () => {
  const args = process.argv.slice(2);
  const selected = [];
  for (const arg of args) {
    if (arg.startsWith('--voice=')) selected.push(arg.slice('--voice='.length));
  }
  const voices = selected.length ? VOICES.filter((v) => selected.includes(v.id)) : VOICES;
  if (selected.length && voices.length !== selected.length) {
    const known = VOICES.map((v) => v.id).join(', ');
    throw new Error(`Unknown voice. Use one of: ${known}`);
  }
  return {
    voices,
    lettersOnly: args.includes('--letters-only'),
    bingoOnly: args.includes('--bingo-only'),
    skipExisting: args.includes('--skip-existing')
  };
};

async function main() {
  const { voices, lettersOnly, bingoOnly, skipExisting } = parseArgs();
  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../frontend/public/audio');

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 45000 });

  const writeClip = async (outDir, fileName, label, voice, word, prosody) => {
    const filePath = path.join(outDir, fileName);
    const bytes = await synthesize(tts, word, prosody);
    if (bytes.length < 1000) {
      throw new Error(`TTS clip for ${label} (${word}) looks too small (${bytes.length} bytes)`);
    }
    await writeFile(filePath, bytes);
    console.log(`[${voice.id}] ${label}  ${word}  ${bytes.length} bytes`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  };

  try {
    for (const voice of voices) {
      const outDir = path.join(publicDir, voice.dir);
      await mkdir(outDir, { recursive: true });
      await tts.setMetadata(voice.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const prosody = voice.prosody || {};

      if (!lettersOnly && !bingoOnly) {
        for (let number = 1; number <= 75; number++) {
          if (skipExisting && voice.id !== 'ameha') {
            // Skip already generated files on a re-run.
            try {
              const { access } = await import('node:fs/promises');
              await access(path.join(outDir, `${number}.mp3`));
              continue;
            } catch {
              // Missing: generate it.
            }
          }
          await writeClip(outDir, `${number}.mp3`, String(number).padStart(2, ' '), voice, amharicNumber(number), prosody);
        }
      }

      if (!bingoOnly) {
        for (const [letter, word] of LETTERS) {
          await writeClip(outDir, `letter-${letter}.mp3`, `letter-${letter}`, voice, word, prosody);
        }
      }

      if (!lettersOnly) {
        await writeClip(outDir, 'bingo.mp3', 'bingo', voice, BINGO_WORD, prosody);
      }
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
