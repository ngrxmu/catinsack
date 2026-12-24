(() => {
  const canvas = document.getElementById('fxCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const coinColors = ['#f8e2a3', '#e8bd54', '#fff5cc', '#c28d32'];
  const emeraldColors = ['#6ee7b7', '#34d399', '#f6d67d', '#d1fae5'];
  const trapColors = ['#f87171', '#fb923c', '#fda4af', '#b91c1c'];
  const confettiColors = ['#f6d67d', '#dfb44e', '#6ee7b7', '#e57962', '#fff1be', '#93c5fd'];

  const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reducedMotion = Boolean(reducedMotionQuery?.matches);
  reducedMotionQuery?.addEventListener?.('change', (ev) => {
    reducedMotion = Boolean(ev.matches);
    if (reducedMotion) {
      ambientMotes = [];
      if (!particles.length) ctx.clearRect(0, 0, width, height);
    } else {
      seedMotes();
      scheduleFrame();
    }
  });

  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let ambientMotes = [];
  let animationFrame = 0;
  let waveTimers = [];

  function seedMotes() {
    if (reducedMotion) {
      ambientMotes = [];
      return;
    }
    const count = Math.min(26, Math.max(12, Math.floor((width * height) / 55000)));
    ambientMotes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 0.9 + Math.random() * 1.9,
      vy: -(0.12 + Math.random() * 0.24),
      vx: (Math.random() - 0.5) * 0.14,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.12 + Math.random() * 0.24,
    }));
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seedMotes();
    if (!particles.length && !ambientMotes.length) {
      ctx.clearRect(0, 0, width, height);
    } else {
      scheduleFrame();
    }
  }

  function scheduleFrame() {
    if (document.hidden) return;
    if (!animationFrame && (particles.length || ambientMotes.length)) {
      animationFrame = requestAnimationFrame(draw);
    }
  }

  function addParticle(p) {
    if (reducedMotion) return;
    particles.push(p);
    scheduleFrame();
  }

  function makeCoin(x, y) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.55;
    const speed = 3.2 + Math.random() * 6.4;
    addParticle({
      kind: 'coin',
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.4,
      size: 4.5 + Math.random() * 4.8,
      color: coinColors[(Math.random() * coinColors.length) | 0],
      spin: Math.random() * Math.PI * 2,
      spinSpeed: (Math.random() - 0.5) * 0.32,
      phase: Math.random() * Math.PI * 2,
      life: 56 + Math.random() * 34,
      maxLife: 90,
    });
  }

  function drawCoin(p, alpha) {
    const squash = Math.max(0.14, Math.abs(Math.cos(p.spin)));
    ctx.globalAlpha = alpha;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 11;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, p.size * squash, p.size * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 250, 224, 0.92)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = alpha * 0.85;
    ctx.fillStyle = '#fffbe3';
    ctx.beginPath();
    ctx.ellipse(
      -p.size * squash * 0.22,
      -p.size * 0.18,
      Math.max(0.6, p.size * squash * 0.18),
      p.size * 0.34,
      -0.35,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }

  function drawRing(p, alpha) {
    const progress = 1 - p.life / p.maxLife;
    const radius = p.startR + (p.endR - p.startR) * (1 - Math.pow(1 - progress, 3));
    ctx.globalAlpha = alpha * (1 - progress) * 0.85;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = Math.max(1, (1 - progress) * 3.5);
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  function drawPuff(p, alpha) {
    const progress = 1 - p.life / p.maxLife;
    const radius = p.size * (0.7 + progress * 1.4);
    ctx.globalAlpha = alpha * 0.45;
    ctx.fillStyle = p.color;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  function drawConfetti(p, alpha, time) {
    ctx.globalAlpha = alpha;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = p.kind === 'spark' ? 12 : 5;
    ctx.strokeStyle = p.color;
    ctx.fillStyle = p.color;
    if (p.kind === 'ribbon') {
      ctx.beginPath();
      ctx.moveTo(-p.size * 0.4, -p.length / 2);
      ctx.quadraticCurveTo(p.size * (1.4 + Math.sin(time / 100) * 0.8), 0, -p.size * 0.3, p.length / 2);
      ctx.lineWidth = p.size * 0.72;
      ctx.lineCap = 'round';
      ctx.stroke();
    } else if (p.kind === 'spark') {
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-p.size * 2.2, 0);
      ctx.lineTo(p.size * 2.2, 0);
      ctx.moveTo(0, -p.size * 2.2);
      ctx.lineTo(0, p.size * 2.2);
      ctx.stroke();
    } else {
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.68);
    }
    ctx.shadowBlur = 0;
  }

  function drawMotes(time) {
    if (!ambientMotes.length) return;
    for (const m of ambientMotes) {
      m.y += m.vy;
      m.x += m.vx + Math.sin(time / 2200 + m.phase) * 0.12;
      if (m.y < -10) {
        m.y = height + 10;
        m.x = Math.random() * width;
      }
      if (m.x < -10) m.x = width + 10;
      if (m.x > width + 10) m.x = -10;
      const pulse = 0.6 + 0.4 * Math.sin(time / 1400 + m.phase);
      ctx.globalAlpha = m.alpha * pulse;
      ctx.fillStyle = '#f6df9d';
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function draw(time) {
    animationFrame = 0;
    ctx.clearRect(0, 0, width, height);
    drawMotes(time);

    const active = [];
    for (const p of particles) {
      if (p.kind !== 'ring') {
        p.x += p.vx || 0;
        p.y += p.vy || 0;
        if (p.kind === 'coin') p.vy += 0.17;
        else if (p.kind === 'puff') { p.vx *= 0.96; p.vy *= 0.96; p.vy -= 0.02; }
        else p.vy += 0.068;
        if (p.sway) p.vx += Math.sin(time / 180 + (p.phase || 0)) * p.sway;
        if (p.vx) p.vx *= 0.994;
        p.spin = (p.spin || 0) + (p.spinSpeed || 0);
      }
      p.life -= 1;
      if (p.life <= 0) continue;

      const fade = Math.min(1, p.life / 20, (p.maxLife - p.life + 6) / 10);
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.spin && p.kind !== 'ring' && p.kind !== 'puff') ctx.rotate(p.spin);
      if (p.kind === 'coin') drawCoin(p, fade);
      else if (p.kind === 'ring') drawRing(p, fade);
      else if (p.kind === 'puff') drawPuff(p, fade);
      else drawConfetti(p, fade, time);
      ctx.restore();
      active.push(p);
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    particles = active;
    scheduleFrame();
  }

  function coinBurst(x = width / 2, y = height / 2, count = 26) {
    if (reducedMotion) return;
    for (let i = 0; i < Math.max(0, Math.floor(count)); i++) makeCoin(x, y);
  }

  function gavelStrike(x = width / 2, y = height * 0.42, color = '#f6d67d') {
    if (reducedMotion) return;
    addParticle({ kind: 'ring', x, y, startR: 12, endR: 92, color, life: 26, maxLife: 26 });
    addParticle({ kind: 'ring', x, y, startR: 6, endR: 58, color: '#fff4c8', life: 20, maxLife: 20 });
    for (let i = 0; i < 14; i++) {
      const a = (Math.PI * 2 * i) / 14 + Math.random() * 0.25;
      const sp = 2.4 + Math.random() * 3.8;
      addParticle({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 0.6,
        size: 1.8 + Math.random() * 2.2,
        color,
        spin: Math.random() * Math.PI,
        spinSpeed: 0.12,
        life: 26 + Math.random() * 14,
        maxLife: 40,
      });
    }
  }

  function revealEmerald(x = width / 2, y = height * 0.42) {
    if (reducedMotion) return;
    addParticle({ kind: 'ring', x, y, startR: 16, endR: 130, color: '#6ee7b7', life: 32, maxLife: 32 });
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2 + Math.random() * 5.8;
      addParticle({
        kind: i % 3 === 0 ? 'coin' : 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 2.2,
        size: i % 3 === 0 ? 4.2 : 2 + Math.random() * 2.6,
        color: emeraldColors[i % emeraldColors.length],
        spin: Math.random() * Math.PI * 2,
        spinSpeed: (Math.random() - 0.5) * 0.28,
        life: 44 + Math.random() * 28,
        maxLife: 72,
      });
    }
  }

  function revealTrap(x = width / 2, y = height * 0.42) {
    if (reducedMotion) return;
    addParticle({ kind: 'ring', x, y, startR: 14, endR: 108, color: '#f87171', life: 28, maxLife: 28 });
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.4 + Math.random() * 4.2;
      addParticle({
        kind: i < 12 ? 'puff' : 'spark',
        x: x + (Math.random() - 0.5) * 32,
        y: y + (Math.random() - 0.5) * 20,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 1.0,
        size: i < 12 ? 9 + Math.random() * 10 : 2 + Math.random() * 2.2,
        color: trapColors[i % trapColors.length],
        spin: Math.random() * Math.PI,
        spinSpeed: (Math.random() - 0.5) * 0.16,
        life: 36 + Math.random() * 22,
        maxLife: 58,
      });
    }
  }

  function celebrate() {
    if (reducedMotion) return;
    const waveCount = 3;
    const particlesPerWave = 72;
    for (let wave = 0; wave < waveCount; wave++) {
      const centerY = height * (0.24 + wave * 0.18);
      const timer = window.setTimeout(() => {
        waveTimers = waveTimers.filter((t) => t !== timer);
        for (let i = 0; i < particlesPerWave; i++) {
          const x = width * (0.08 + Math.random() * 0.84);
          const y = centerY + (Math.random() - 0.5) * height * 0.16;
          const roll = Math.random();
          const kind = roll < 0.5 ? 'ribbon' : roll < 0.82 ? 'confetti' : 'spark';
          addParticle({
            kind,
            x,
            y,
            vx: (Math.random() - 0.5) * 7,
            vy: -2.6 - Math.random() * 5,
            size: kind === 'spark' ? 1.6 + Math.random() * 2.4 : 3 + Math.random() * 5,
            length: 10 + Math.random() * 18,
            color: confettiColors[(Math.random() * confettiColors.length) | 0],
            spin: Math.random() * Math.PI * 2,
            spinSpeed: (Math.random() - 0.5) * 0.22,
            sway: Math.random() * 0.07 + 0.02,
            phase: Math.random() * Math.PI * 2,
            life: 76 + Math.random() * 42,
            maxLife: 124,
          });
        }
      }, wave * 240);
      waveTimers.push(timer);
    }
  }

  function clear() {
    particles = [];
    waveTimers.forEach((t) => window.clearTimeout(t));
    waveTimers = [];
    if (!ambientMotes.length) {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      ctx.clearRect(0, 0, width, height);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleFrame();
  });
  window.addEventListener('resize', resize);
  resize();

  window.CatVFX = { coinBurst, gavelStrike, revealEmerald, revealTrap, celebrate, clear };
})();
