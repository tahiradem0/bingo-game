// Using Web Audio API for synthetic sounds to avoid needing external audio files
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
let isMuted = localStorage.getItem('joybingo_muted') === 'true';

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

export const playSound = (type) => {
  if (isMuted) return;

  // Resume context if suspended (browser policy)
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  switch(type) {
    case 'ballCall':
      // Short pop sound
      createOscillator('sine', 600, 0.1, 0.2);
      tone('sine', 800, 0.05, 0.1, 0.1);
      break;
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
  return isMuted;
};

export const renderSoundToggle = () => {
  return `<button id="btn-sound-toggle" class="sound-toggle" title="Toggle Sound">
    ${isMuted ? '🔇' : '🔊'}
  </button>`;
};

export const attachSoundToggleEvent = () => {
  const btn = document.getElementById('btn-sound-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const muted = toggleMute();
      btn.innerText = muted ? '🔇' : '🔊';
      // Try to resume audio context on first interaction
      if (!muted && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
    });
  }
};
