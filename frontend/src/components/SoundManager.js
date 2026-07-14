// Using Web Audio API for synthetic sounds to avoid needing external audio files
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
let isMuted = localStorage.getItem('joybingo_muted') === 'true';

const createOscillator = (type, freq, duration, vol = 0.1) => {
  if (isMuted) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  
  osc.type = type;
  osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
  
  gain.gain.setValueAtTime(vol, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration);
  
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  
  osc.start();
  osc.stop(audioCtx.currentTime + duration);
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
      setTimeout(() => createOscillator('sine', 800, 0.1, 0.1), 50);
      break;
    case 'bingo':
      // Victory fanfare
      createOscillator('square', 440, 0.2, 0.2); // A4
      setTimeout(() => createOscillator('square', 554, 0.2, 0.2), 200); // C#5
      setTimeout(() => createOscillator('square', 659, 0.2, 0.2), 400); // E5
      setTimeout(() => createOscillator('square', 880, 0.6, 0.2), 600); // A5
      break;
    case 'purchase':
      // Cash register ping
      createOscillator('triangle', 1200, 0.1, 0.2);
      setTimeout(() => createOscillator('sine', 1600, 0.3, 0.2), 100);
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
