(() => {
  const STORAGE_KEY = 'catinsack_sound';
  let muted = false;
  let context = null;
  let masterBus = null;

  try {
    muted = localStorage.getItem(STORAGE_KEY) === 'muted';
  } catch {}

  function getEngine() {
    if (muted) return null;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      if (!context) {
        context = new AudioContextClass();
        const compressor = context.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-14, context.currentTime);
        compressor.knee.setValueAtTime(12, context.currentTime);
        compressor.ratio.setValueAtTime(5, context.currentTime);
        compressor.attack.setValueAtTime(0.004, context.currentTime);
        compressor.release.setValueAtTime(0.18, context.currentTime);

        const masterGain = context.createGain();
        masterGain.gain.setValueAtTime(0.9, context.currentTime);

        compressor.connect(masterGain);
        masterGain.connect(context.destination);
        masterBus = compressor;
      }
      if (context.state === 'suspended') context.resume().catch(() => {});
      return { ctx: context, bus: masterBus };
    } catch {
      return null;
    }
  }

  function voice(frequency, duration, options = {}) {
    const eng = getEngine();
    if (!eng) return;
    const { ctx, bus } = eng;
    const start = ctx.currentTime + (options.delay || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const peak = options.volume ?? 0.05;

    osc.type = options.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, frequency), start);
    if (options.midFrequency && options.midTime) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, options.midFrequency), start + options.midTime);
    }
    if (options.endFrequency) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, options.endFrequency), start + duration);
    }
    if (options.detune) osc.detune.setValueAtTime(options.detune, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + (options.attack || 0.01));
    if (options.sustainTime && options.sustainLevel) {
      gain.gain.exponentialRampToValueAtTime(options.sustainLevel, start + options.sustainTime);
    }
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    let tail = osc;
    if (options.filterFreq) {
      const filter = ctx.createBiquadFilter();
      filter.type = options.filterType || 'lowpass';
      filter.frequency.setValueAtTime(options.filterFreq, start);
      if (options.filterEndFreq) {
        filter.frequency.exponentialRampToValueAtTime(options.filterEndFreq, start + duration);
      }
      if (options.filterQ) filter.Q.setValueAtTime(options.filterQ, start);
      tail.connect(filter);
      tail = filter;
    }
    tail.connect(gain);
    gain.connect(bus);

    osc.start(start);
    osc.stop(start + duration + 0.03);
  }

  function noise(duration, options = {}) {
    const eng = getEngine();
    if (!eng) return;
    const { ctx, bus } = eng;
    const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const start = ctx.currentTime + (options.delay || 0);

    source.buffer = buffer;
    filter.type = options.filter || 'bandpass';
    filter.frequency.setValueAtTime(options.cutoff || 1100, start);
    if (options.endCutoff) {
      filter.frequency.exponentialRampToValueAtTime(options.endCutoff, start + duration);
    }
    if (options.q) filter.Q.setValueAtTime(options.q, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(options.volume || 0.03, start + (options.attack || 0.008));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(bus);
    source.start(start);
    source.stop(start + duration + 0.02);
  }

  function coinClink(delay = 0, pitchScale = 1, vol = 0.042) {
    const f1 = 2480 * pitchScale;
    const f2 = 3890 * pitchScale;
    const f3 = 5620 * pitchScale;
    voice(f1, 0.24, { type: 'sine', volume: vol, delay, attack: 0.002 });
    voice(f2, 0.19, { type: 'triangle', volume: vol * 0.55, delay: delay + 0.003, attack: 0.002 });
    voice(f3, 0.13, { type: 'sine', volume: vol * 0.28, delay: delay + 0.005, attack: 0.002 });
    noise(0.022, { filter: 'highpass', cutoff: 4200, volume: vol * 0.4, delay });
  }

  function gavelTap(delay = 0, intensity = 1) {
    // Warm resonant oak gavel strike on sounding block
    voice(220, 0.095, { type: 'triangle', endFrequency: 96, volume: 0.11 * intensity, delay, attack: 0.002 });
    voice(580, 0.065, { type: 'sine', endFrequency: 310, volume: 0.06 * intensity, delay, attack: 0.002 });
    voice(1120, 0.032, { type: 'triangle', endFrequency: 720, volume: 0.028 * intensity, delay, attack: 0.001 });
    noise(0.035, { filter: 'bandpass', cutoff: 950, endCutoff: 420, q: 1.6, volume: 0.065 * intensity, delay, attack: 0.001 });
  }

  function storeMuteState() {
    try {
      localStorage.setItem(STORAGE_KEY, muted ? 'muted' : 'on');
    } catch {}
  }

  const api = {
    playCardFlip() {
      noise(0.095, { filter: 'bandpass', cutoff: 1750, endCutoff: 900, q: 1.4, volume: 0.045 });
      voice(210, 0.06, { type: 'triangle', endFrequency: 130, volume: 0.048, delay: 0.03, attack: 0.003 });
    },
    playSackStuff() {
      // Tactile coarse burlap rustle + soft drop into cloth sack
      noise(0.18, { filter: 'bandpass', cutoff: 720, endCutoff: 1350, q: 1.2, volume: 0.055, attack: 0.02 });
      noise(0.13, { filter: 'lowpass', cutoff: 520, volume: 0.04, delay: 0.09, attack: 0.015 });
      voice(145, 0.11, { type: 'sine', endFrequency: 78, volume: 0.06, delay: 0.11, attack: 0.005 });
    },
    playBid() {
      // Auction gavel strike + rising gold coin clink
      gavelTap(0, 0.92);
      coinClink(0.06, 0.96, 0.034);
      [440, 554.37, 659.25].forEach((freq, i) => {
        voice(freq, 0.34, { type: 'triangle', volume: 0.034, delay: 0.04 + i * 0.045 });
      });
    },
    playRetreatCoins() {
      // Crisp cascading gold coins into brass tray
      const pitches = [0.92, 1.04, 1.16, 0.98, 1.24, 1.1];
      pitches.forEach((scale, index) => {
        coinClink(index * 0.062, scale, 0.044 - index * 0.003);
      });
    },
    playCatMeow() {
      // Playful warm cat meow with rising-falling vocal formant
      voice(460, 0.34, {
        type: 'sawtooth',
        midFrequency: 790,
        midTime: 0.12,
        endFrequency: 510,
        volume: 0.042,
        attack: 0.03,
        filterType: 'bandpass',
        filterFreq: 1150,
        filterEndFreq: 1850,
        filterQ: 3.8,
      });
      voice(920, 0.28, {
        type: 'sine',
        midFrequency: 1520,
        midTime: 0.12,
        endFrequency: 1020,
        volume: 0.018,
        delay: 0.015,
        attack: 0.035,
      });
    },
    playDogBark() {
      // Punchy double bark with formant growl
      [0, 0.19].forEach((offset, idx) => {
        const base = idx === 0 ? 195 : 172;
        voice(base, 0.13, {
          type: 'sawtooth',
          endFrequency: base * 0.44,
          volume: 0.072,
          delay: offset,
          attack: 0.004,
          filterType: 'bandpass',
          filterFreq: 680,
          filterEndFreq: 310,
          filterQ: 2.2,
        });
        voice(base * 0.62, 0.12, {
          type: 'triangle',
          endFrequency: base * 0.34,
          volume: 0.052,
          delay: offset + 0.01,
          attack: 0.004,
        });
        noise(0.06, { filter: 'bandpass', cutoff: 900, q: 1.5, volume: 0.035, delay: offset });
      });
    },
    playTrapTrombone() {
      // Comical muted "wah-wah-wah-waaaah" trombone on trap / negative / abandoned sack
      const notes = [
        { f: 233.08, dur: 0.22, delay: 0.0 },
        { f: 220.00, dur: 0.22, delay: 0.23 },
        { f: 207.65, dur: 0.22, delay: 0.46 },
        { f: 196.00, dur: 0.62, delay: 0.69, end: 184.0 },
      ];
      notes.forEach((n) => {
        voice(n.f, n.dur, {
          type: 'sawtooth',
          endFrequency: n.end || n.f * 0.985,
          volume: 0.048,
          delay: n.delay,
          attack: 0.025,
          filterType: 'lowpass',
          filterFreq: 860,
          filterEndFreq: 420,
          filterQ: 2.4,
        });
        voice(n.f * 2, n.dur * 0.9, {
          type: 'triangle',
          endFrequency: (n.end || n.f) * 1.97,
          volume: 0.016,
          delay: n.delay + 0.01,
          attack: 0.03,
        });
      });
    },
    playWinSack() {
      // Celebratory double gavel strike + warm brass/chime victory fanfare
      gavelTap(0, 1.0);
      gavelTap(0.14, 1.15);
      [392, 493.88, 587.33, 783.99, 987.77].forEach((freq, idx) => {
        const delay = 0.22 + idx * 0.085;
        voice(freq, 0.52, { type: 'triangle', volume: 0.046, delay });
        voice(freq * 1.5, 0.38, { type: 'sine', volume: 0.018, delay: delay + 0.012 });
      });
      coinClink(0.54, 1.12, 0.032);
    },
    playGameOver() {
      const chords = [
        [392, 493.88, 587.33],
        [349.23, 440, 523.25],
        [329.63, 392, 493.88],
        [392, 493.88, 587.33, 783.99],
      ];
      chords.forEach((chord, idx) => {
        chord.forEach((freq) => {
          voice(freq, idx === 3 ? 1.25 : 0.46, {
            type: 'triangle',
            volume: 0.034,
            delay: idx * 0.38,
          });
        });
      });
      [783.99, 880, 987.77, 1174.66].forEach((freq, idx) => {
        voice(freq, 0.55, { type: 'sine', volume: 0.016, delay: idx * 0.38 + 0.04 });
      });
      coinClink(1.16, 1.0, 0.032);
      coinClink(1.26, 1.18, 0.028);
    },
    playUi() {
      voice(760, 0.052, { type: 'triangle', volume: 0.022, attack: 0.003 });
      voice(1140, 0.042, { type: 'sine', volume: 0.012, delay: 0.006, attack: 0.003 });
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
    },
  };

  window.CatAudio = api;
  document.addEventListener('pointerdown', () => getEngine(), { passive: true });
  document.addEventListener('keydown', () => getEngine(), { passive: true });
})();
