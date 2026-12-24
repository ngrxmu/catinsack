(() => {
  const STORAGE_KEY = 'catinsack_sound';
  let muted = false;
  let context;

  try {
    muted = localStorage.getItem(STORAGE_KEY) === 'muted';
  } catch {}

  function getContext() {
    if (muted) return null;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      context ||= new AudioContextClass();
      if (context.state === 'suspended') context.resume().catch(() => {});
      return context;
    } catch {
      return null;
    }
  }

  function voice(frequency, duration, options = {}) {
    const ctx = getContext();
    if (!ctx) return;

    const start = ctx.currentTime + (options.delay || 0);
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const peak = options.volume ?? 0.045;
    oscillator.type = options.type || 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    if (options.endFrequency) {
      oscillator.frequency.exponentialRampToValueAtTime(options.endFrequency, start + duration);
    }
    if (options.detune) oscillator.detune.setValueAtTime(options.detune, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + (options.attack || 0.012));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.025);
  }

  function noise(duration, options = {}) {
    const ctx = getContext();
    if (!ctx) return;
    const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const start = ctx.currentTime + (options.delay || 0);
    source.buffer = buffer;
    filter.type = options.filter || 'highpass';
    filter.frequency.setValueAtTime(options.cutoff || 900, start);
    gain.gain.setValueAtTime(options.volume || 0.025, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(start);
    source.stop(start + duration + 0.01);
  }

  function storeMuteState() {
    try {
      localStorage.setItem(STORAGE_KEY, muted ? 'muted' : 'on');
    } catch {}
  }

  const api = {
    playCardFlip() {
      noise(0.14, { volume: 0.035, cutoff: 1250 });
      noise(0.075, { volume: 0.018, cutoff: 500, filter: 'lowpass', delay: 0.065 });
      voice(185, 0.075, { type: 'triangle', volume: 0.055, delay: 0.075 });
      voice(112, 0.09, { type: 'sine', volume: 0.025, delay: 0.08 });
    },
    playBid() {
      [392, 494, 587].forEach((frequency, index) => {
        voice(frequency, 0.55, { type: 'triangle', volume: 0.045, delay: index * 0.075 });
        voice(frequency * 2.01, 0.38, { type: 'sine', volume: 0.018, delay: index * 0.075 + 0.01 });
      });
    },
    playRetreatCoins() {
      [1046, 1318, 1568, 1175, 1760, 1397].forEach((frequency, index) => {
        const delay = index * 0.075;
        voice(frequency, 0.22, { type: 'sine', volume: 0.038, delay });
        voice(frequency * 2.76, 0.13, { type: 'triangle', volume: 0.012, delay });
      });
    },
    playDogBark() {
      voice(175, 0.12, { type: 'sawtooth', endFrequency: 82, volume: 0.065, attack: 0.004 });
      voice(105, 0.12, { type: 'triangle', endFrequency: 62, volume: 0.04, delay: 0.015, attack: 0.004 });
      voice(155, 0.14, { type: 'sawtooth', endFrequency: 72, volume: 0.06, delay: 0.19, attack: 0.004 });
      voice(92, 0.13, { type: 'triangle', endFrequency: 55, volume: 0.038, delay: 0.205, attack: 0.004 });
    },
    playWinSack() {
      [392, 494, 587, 784, 988].forEach((frequency, index) => {
        const delay = index * 0.11;
        voice(frequency, 0.62, { type: 'triangle', volume: 0.045, delay });
        voice(frequency * 1.5, 0.48, { type: 'sine', volume: 0.018, delay: delay + 0.015 });
      });
      [392, 494, 587].forEach(frequency => voice(frequency, 0.9, { type: 'sine', volume: 0.022, delay: 0.48 }));
    },
    playGameOver() {
      const chords = [[392, 494, 587], [349, 440, 523], [330, 392, 494], [392, 494, 587]];
      chords.forEach((chord, index) => chord.forEach(frequency => {
        voice(frequency, index === 3 ? 1.15 : 0.48, {
          type: 'triangle', volume: 0.032, delay: index * 0.42
        });
      }));
      [784, 698, 659, 784].forEach((frequency, index) => {
        voice(frequency, 0.6, { type: 'sine', volume: 0.014, delay: index * 0.42 + 0.03 });
      });
    },
    playUi() {
      voice(740, 0.055, { type: 'triangle', volume: 0.022 });
      voice(1110, 0.045, { type: 'sine', volume: 0.012, delay: 0.006 });
    },
    isMuted() {
      return muted;
    },
    setMuted(value) {
      muted = Boolean(value);
      storeMuteState();
      return muted;
    },
    toggleMute() {
      return api.setMuted(!muted);
    }
  };

  window.CatAudio = api;
  document.addEventListener('pointerdown', () => getContext());
  document.addEventListener('keydown', () => getContext());
})();
