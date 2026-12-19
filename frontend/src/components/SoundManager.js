// Web Audio API for synthetic UI sounds and the Amharic number calls.
// The number clips are static files under /audio/am/<number>.mp3 so the
// deployed Mini App never calls a TTS service at runtime.
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
let isMuted = localStorage.getItem('joybingo_muted') === 'true';

const NUMBER_CLIP_COUNT = 75;
const numberClipUrl = (num) => `/audio/am/${num}.mp3`;

const clipBuffers = new Map();
const clipRequests = new Map();
const fallbackAudios = new Map();
let clipsPreloaded = false;
let currentSource = null;
let currentFallback = null;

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
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {
      // Already stopped.
    }
    try {
      currentSource.disconnect();
    } catch {
      // Non-fatal.
    }
    currentSource = null;
  }
  if (currentFallback) {
    try {
      currentFallback.pause();
      currentFallback.currentTime = 0;
    } catch {
      // Non-fatal.
    }
    currentFallback = null;
  }
};

const loadClip = (number) => {
  if (clipBuffers.has(number)) return Promise.resolve(clipBuffers.get(number));
  if (clipRequests.has(number)) return clipRequests.get(number);

  const request = fetch(numberClipUrl(number))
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
      clipBuffers.set(number, buffer);
      clipRequests.delete(number);
      return buffer;
    })
    .catch((error) => {
      clipRequests.delete(number);
      throw error;
    });

  clipRequests.set(number, request);
  return request;
};

// Fetch and decode all 75 clips in the background while the player waits for
// the round to start. Safe to call repeatedly.
export const preloadNumberClips = () => {
  if (clipsPreloaded) return;
  clipsPreloaded = true;

  let next = 1;
  const loadBatch = () => {
    const batch = [];
    for (let i = 0; i < 6 && next <= NUMBER_CLIP_COUNT; i++) {
      batch.push(loadClip(next++).catch(() => {}));
    }
    Promise.all(batch).then(() => {
      if (next <= NUMBER_CLIP_COUNT) setTimeout(loadBatch, 30);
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

// Play the Amharic pronunciation of a drawn number. A new call interrupts the
// previous one so the last ball is always the one the player hears.
export const playNumberCall = (number) => {
  if (isMuted || !Number.isInteger(number) || number < 1 || number > NUMBER_CLIP_COUNT) return;
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  stopCurrentCall();

  const buffer = clipBuffers.get(number);
  if (buffer) {
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(audioCtx.destination);
    source.onended = () => {
      if (currentSource === source) currentSource = null;
    };
    currentSource = source;
    source.start();
    return;
  }

  // Still loading: use an HTMLAudio element right away and warm the buffer.
  loadClip(number).catch(() => {});
  let audio = fallbackAudios.get(number);
  if (!audio) {
    audio = new Audio(numberClipUrl(number));
    audio.preload = 'auto';
    fallbackAudios.set(number, audio);
  }
  try {
    audio.currentTime = 0;
    currentFallback = audio;
    const playing = audio.play();
    if (playing && typeof playing.catch === 'function') playing.catch(() => {});
  } catch {
    // Ignore autoplay rejections.
  }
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
