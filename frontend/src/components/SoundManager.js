// Web Audio API for synthetic UI sounds and the Amharic number calls.
// The number clips are static files under /audio/am/<number>.mp3 so the
// deployed Mini App never calls a TTS service at runtime.
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
let isMuted = localStorage.getItem('joybingo_muted') === 'true';

const NUMBER_CLIP_COUNT = 75;
const COLUMN_LETTERS = ['B', 'I', 'N', 'G', 'O'];

// Caller voices. Keep this list in sync with VOICES in
// scripts/generate-amharic-numbers.mjs. "ameha" keeps the original /audio/am
// folder; the other voices live under /audio/voices/<id>.
export const CALLER_VOICES = [
  { id: 'ameha', label: 'Ameha', hint: 'Male' },
  { id: 'mekdes', label: 'Mekdes', hint: 'Female' },
  { id: 'ameha-deep', label: 'Ameha Deep', hint: 'Low male' },
  { id: 'mekdes-bright', label: 'Mekdes Bright', hint: 'High female' }
];

const storedVoice = localStorage.getItem('relax_caller_voice');
let callerVoiceId = CALLER_VOICES.some((voice) => voice.id === storedVoice) ? storedVoice : 'ameha';
const voiceBase = (id) => (id === 'ameha' ? '/audio/am' : `/audio/voices/${id}`);
const numberClipUrl = (num) => `${voiceBase(callerVoiceId)}/${num}.mp3`;
const letterClipUrl = (letter) => `${voiceBase(callerVoiceId)}/letter-${letter.toLowerCase()}.mp3`;
const bingoClipUrl = () => `${voiceBase(callerVoiceId)}/bingo.mp3`;

// Bingo column letter for a number: B 1-15, I 16-30, N 31-45, G 46-60, O 61-75.
export const columnLetterFor = (number) => COLUMN_LETTERS[Math.floor((number - 1) / 15)] || '';

const clipBuffers = new Map();
const clipRequests = new Map();
const fallbackAudios = new Map();
const activeSources = new Set();
let clipsPreloadedFor = null;
let fallbackToken = 0;

// One note, scheduled at an exact time on the audio clock.
const tone = (type, freq, startOffset, duration, vol = 0.12, endFreq) => {
  if (isMuted) return;
  const t0 = audioCtx.currentTime + startOffset;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + duration);

  // Soft attack, smooth release: no clicks.
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

  osc.connect(gain);
  gain.connect(audioCtx.destination);

  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
};

const createOscillator = (type, freq, duration, vol = 0.1) => tone(type, freq, 0, duration, vol);

// Winning sound: fast rising run, a bass hit, then a held bright chord.
const playWinFanfare = () => {
  const run = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  run.forEach((freq, index) => tone('triangle', freq, index * 0.09, 0.22, 0.16));

  tone('sine', 150, 0.36, 0.45, 0.22, 60); // bass hit
  tone('square', 1046.5, 0.42, 0.5, 0.07); // lead C6
  tone('sine', 1567.98, 0.48, 0.4, 0.07); // G6 shine

  // Held major chord gives the "jackpot" tail.
  [1046.5, 1318.51, 1567.98].forEach((freq) => tone('sine', freq, 0.52, 0.95, 0.07));
};

const stopCurrentCall = () => {
  fallbackToken++;
  activeSources.forEach((source) => {
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
    try {
      source.disconnect();
    } catch {
      // Non-fatal.
    }
  });
  activeSources.clear();
  fallbackAudios.forEach((audio) => {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // Non-fatal.
    }
  });
};

const loadClip = (url) => {
  if (clipBuffers.has(url)) return Promise.resolve(clipBuffers.get(url));
  if (clipRequests.has(url)) return clipRequests.get(url);

  const request = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .then(
      (data) =>
        new Promise((resolve, reject) => {
          audioCtx.decodeAudioData(data, resolve, reject);
        })
    )
    .then((buffer) => {
      clipBuffers.set(url, buffer);
      clipRequests.delete(url);
      return buffer;
    })
    .catch((error) => {
      clipRequests.delete(url);
      throw error;
    });

  clipRequests.set(url, request);
  return request;
};

// Fetch and decode all 75 number clips and the 5 letter clips in the background
// while the player waits for the round to start. Safe to call repeatedly.
export const preloadNumberClips = () => {
  if (clipsPreloadedFor === callerVoiceId) return;
  clipsPreloadedFor = callerVoiceId;

  const urls = [bingoClipUrl()];
  for (let number = 1; number <= NUMBER_CLIP_COUNT; number++) urls.push(numberClipUrl(number));
  COLUMN_LETTERS.forEach((letter) => urls.push(letterClipUrl(letter)));

  let next = 0;
  const loadBatch = () => {
    const batch = [];
    for (let i = 0; i < 6 && next < urls.length; i++) {
      batch.push(loadClip(urls[next++]).catch(() => {}));
    }
    Promise.all(batch).then(() => {
      if (next < urls.length) setTimeout(loadBatch, 30);
    });
  };
  loadBatch();
};

// Unlock the AudioContext on the first user gesture (Telegram / iOS require it).
const unlockAudio = () => {
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  preloadNumberClips();
};

if (typeof document !== 'undefined') {
  const onFirstGesture = () => unlockAudio();
  document.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
  document.addEventListener('touchstart', onFirstGesture, { once: true, passive: true });
  document.addEventListener('keydown', onFirstGesture, { once: true });
  document.addEventListener('click', onFirstGesture, { once: true });
}

// The TTS clips have silence at the start and at the end. Play only the spoken
// part so the number starts right after the letter, with no pause between them.
const SILENCE_THRESHOLD = 0.012;
const HEAD_PAD_SEC = 0.015;
const TAIL_PAD_SEC = 0.03;
const trimmedRanges = new WeakMap();
const trimmedRange = (buffer) => {
  const cached = trimmedRanges.get(buffer);
  if (cached) return cached;

  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const length = buffer.length;
  const isLoud = (index) => {
    for (let c = 0; c < channels.length; c++) {
      if (Math.abs(channels[c][index]) > SILENCE_THRESHOLD) return true;
    }
    return false;
  };

  let first = 0;
  while (first < length && !isLoud(first)) first++;
  let last = length - 1;
  while (last > first && !isLoud(last)) last--;

  let range = { start: 0, duration: buffer.duration };
  if (first < last) {
    const rate = buffer.sampleRate;
    const start = Math.max(0, first / rate - HEAD_PAD_SEC);
    const end = Math.min(buffer.duration, (last + 1) / rate + TAIL_PAD_SEC);
    range = { start, duration: Math.max(0.05, end - start) };
  }
  trimmedRanges.set(buffer, range);
  return range;
};

// Play the call for a drawn number: the column letter first, then the Amharic
// pronunciation of the number (for example "B" then "ten"). A new call
// interrupts the previous one so the last ball is always the one the player hears.
const JOIN_GAP_SEC = 0.015;

// Schedule loaded clips back to back on the audio clock. The silence at the
// start and end of each clip is skipped, so the number follows the letter
// almost at once.
const playBuffers = (buffers) => {
  let when = audioCtx.currentTime + 0.01;
  buffers.forEach((buffer) => {
    const range = trimmedRange(buffer);
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(audioCtx.destination);
    source.onended = () => activeSources.delete(source);
    activeSources.add(source);
    source.start(when, range.start, range.duration);
    when += range.duration + JOIN_GAP_SEC;
  });
};

export const getCallerVoice = () => callerVoiceId;

export const setCallerVoice = (id) => {
  if (!CALLER_VOICES.some((voice) => voice.id === id) || id === callerVoiceId) return callerVoiceId;
  callerVoiceId = id;
  localStorage.setItem('relax_caller_voice', id);
  stopCurrentCall();
  preloadNumberClips();
  return callerVoiceId;
};

// Play a short sample ("B" then "ten") with the chosen voice, without saving it.
export const previewCallerVoice = (id) => {
  if (!CALLER_VOICES.some((voice) => voice.id === id) || isMuted) return;
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  stopCurrentCall();
  const token = fallbackToken;
  const base = voiceBase(id);
  const urls = [`${base}/letter-b.mp3`, `${base}/10.mp3`];
  Promise.all(urls.map((url) => loadClip(url)))
    .then((buffers) => {
      if (token !== fallbackToken || isMuted) return;
      playBuffers(buffers);
    })
    .catch(() => {});
};

// Winner announcement: the selected caller voice says "Bingo!".
export const playBingoCall = () => {
  if (isMuted) return;
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  stopCurrentCall();
  const token = fallbackToken;
  const url = bingoClipUrl();
  const ready = clipBuffers.get(url);
  if (ready) {
    playBuffers([ready]);
    return;
  }
  loadClip(url)
    .then((buffer) => {
      if (token !== fallbackToken || isMuted) return;
      playBuffers([buffer]);
    })
    .catch(() => {
      // No voice clip: fall back to the synth fanfare.
      if (token !== fallbackToken || isMuted) return;
      playWinFanfare();
    });
};

export const playNumberCall = (number) => {
  if (isMuted || !Number.isInteger(number) || number < 1 || number > NUMBER_CLIP_COUNT) return;
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  stopCurrentCall();

  const letter = columnLetterFor(number);
  const urls = [letterClipUrl(letter), numberClipUrl(number)];
  const buffers = urls.map((url) => clipBuffers.get(url));

  // Normal path: both clips are loaded.
  if (buffers.every(Boolean)) {
    playBuffers(buffers);
    return;
  }

  // Still loading: fetch the clips and fall back to HTMLAudio elements in order.
  urls.forEach((url) => loadClip(url).catch(() => {}));
  const token = fallbackToken;
  let index = 0;
  const playNext = () => {
    if (token !== fallbackToken || isMuted || index >= urls.length) return;
    const url = urls[index++];
    let audio = fallbackAudios.get(url);
    if (!audio) {
      audio = new Audio(url);
      audio.preload = 'auto';
      fallbackAudios.set(url, audio);
    }
    audio.onended = playNext;
    try {
      audio.currentTime = 0;
      const playing = audio.play();
      if (playing && typeof playing.catch === 'function') playing.catch(() => {});
    } catch {
      // Ignore autoplay rejections.
    }
  };
  playNext();
};

export const playSound = (type) => {
  if (isMuted) return;

  // Resume context if suspended (browser policy)
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  switch (type) {
    case 'bingo':
    case 'win':
      playWinFanfare();
      break;
    case 'purchase':
      // Cash register ping
      createOscillator('triangle', 1200, 0.1, 0.2);
      tone('sine', 1600, 0.1, 0.3, 0.2);
      break;
  }
};

export const toggleMute = () => {
  isMuted = !isMuted;
  localStorage.setItem('joybingo_muted', isMuted);
  if (isMuted) {
    stopCurrentCall();
  } else {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    preloadNumberClips();
  }
  return isMuted;
};

const SPEAKER_ON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>`;
const SPEAKER_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6"/><path d="m21 9-5 6"/></svg>`;

export const renderSoundToggle = () => {
  return `<button id="btn-sound-toggle" class="sound-toggle" type="button" title="Toggle Sound" aria-label="${isMuted ? 'Unmute sound' : 'Mute sound'}">
    ${isMuted ? SPEAKER_OFF : SPEAKER_ON}
  </button>`;
};

export const attachSoundToggleEvent = () => {
  const btn = document.getElementById('btn-sound-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const muted = toggleMute();
      btn.innerHTML = muted ? SPEAKER_OFF : SPEAKER_ON;
      btn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
    });
  }
};
