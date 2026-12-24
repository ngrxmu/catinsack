(() => {
  const canvas = document.getElementById('fxCanvas');
  if (!canvas) return;

  const context = canvas.getContext('2d');
  if (!context) return;

  const coinColors = ['#f7dfa1', '#e8bd54', '#fff3c4', '#bd8b31'];
  const confettiColors = ['#f6d67d', '#dfb44e', '#74c99a', '#e57962', '#fff1be'];
  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let animationFrame = 0;
  let waveTimers = [];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!particles.length) context.clearRect(0, 0, width, height);
  }

  function scheduleFrame() {
    if (!animationFrame && particles.length) animationFrame = requestAnimationFrame(draw);
  }

  function addParticle(particle) {
    particles.push(particle);
    scheduleFrame();
  }

  function makeCoin(x, y) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 2.4 + Math.random() * 6;
    const size = 4 + Math.random() * 5;
    addParticle({
      kind: 'coin', x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.8,
      size,
      color: coinColors[Math.floor(Math.random() * coinColors.length)],
      spin: Math.random() * Math.PI * 2,
      spinSpeed: (Math.random() - 0.5) * 0.28,
      life: 58 + Math.random() * 34,
      maxLife: 92
    });
  }

  function makeConfetti(x, y, color, kind) {
    const angle = Math.PI * (0.13 + Math.random() * 0.74);
    const speed = 2.5 + Math.random() * 6;
    addParticle({
      kind, x, y,
      vx: Math.cos(angle) * speed * (Math.random() < 0.5 ? -1 : 1),
      vy: Math.sin(angle) * speed - 3.2,
      size: kind === 'spark' ? 1.5 + Math.random() * 2.4 : 3 + Math.random() * 5,
      length: 8 + Math.random() * 16,
      color,
      spin: Math.random() * Math.PI * 2,
      spinSpeed: (Math.random() - 0.5) * 0.22,
      sway: Math.random() * 0.08 + 0.025,
      phase: Math.random() * Math.PI * 2,
      life: 72 + Math.random() * 52,
      maxLife: 124
    });
  }

  function drawCoin(particle, alpha) {
    const squash = Math.max(0.12, Math.abs(Math.cos(particle.spin)));
    context.globalAlpha = alpha;
    context.shadowColor = particle.color;
    context.shadowBlur = 12;
    context.fillStyle = particle.color;
    context.beginPath();
    context.ellipse(0, 0, particle.size * squash, particle.size * 0.68, 0, 0, Math.PI * 2);
    context.fill();
    context.shadowBlur = 0;
    context.strokeStyle = 'rgba(255, 249, 218, 0.9)';
    context.lineWidth = 1;
    context.stroke();
    context.globalAlpha = alpha * 0.88;
    context.fillStyle = '#fffbe3';
    context.beginPath();
    context.ellipse(-particle.size * squash * 0.22, -particle.size * 0.2, Math.max(0.6, particle.size * squash * 0.16), particle.size * 0.35, -0.35, 0, Math.PI * 2);
    context.fill();
  }

  function drawConfetti(particle, alpha, time) {
    context.globalAlpha = alpha;
    context.shadowColor = particle.color;
    context.shadowBlur = particle.kind === 'spark' ? 10 : 5;
    context.strokeStyle = particle.color;
    context.fillStyle = particle.color;
    if (particle.kind === 'ribbon') {
      context.beginPath();
      context.moveTo(-particle.size * 0.4, -particle.length / 2);
      context.quadraticCurveTo(particle.size * (1.4 + Math.sin(time / 100) * 0.8), 0, -particle.size * 0.3, particle.length / 2);
      context.lineWidth = particle.size * 0.75;
      context.lineCap = 'round';
      context.stroke();
    } else if (particle.kind === 'spark') {
      context.lineWidth = 1.2;
      context.beginPath();
      context.moveTo(-particle.size * 2, 0);
      context.lineTo(particle.size * 2, 0);
      context.moveTo(0, -particle.size * 2);
      context.lineTo(0, particle.size * 2);
      context.stroke();
    } else {
      context.fillRect(-particle.size / 2, -particle.size / 2, particle.size, particle.size * 0.7);
    }
  }

  function draw(time) {
    animationFrame = 0;
    context.clearRect(0, 0, width, height);
    const active = [];
    for (const particle of particles) {
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.vy += particle.kind === 'coin' ? 0.15 : 0.065;
      particle.vx += Math.sin(time / 180 + particle.phase) * (particle.sway || 0.008);
      particle.vx *= 0.994;
      particle.spin += particle.spinSpeed;
      particle.life -= 1;
      if (particle.life <= 0) continue;

      const fade = Math.min(1, particle.life / 22, (particle.maxLife - particle.life + 8) / 12);
      context.save();
      context.translate(particle.x, particle.y);
      context.rotate(particle.spin);
      if (particle.kind === 'coin') drawCoin(particle, fade);
      else drawConfetti(particle, fade, time);
      context.restore();
      active.push(particle);
    }
    context.globalAlpha = 1;
    context.shadowBlur = 0;
    particles = active;
    scheduleFrame();
  }

  function coinBurst(x, y, count = 26) {
    if (x === undefined || y === undefined) {
      x = width / 2;
      y = height / 2;
    }
    for (let index = 0; index < Math.max(0, Math.floor(count)); index++) makeCoin(x, y);
  }

  function celebrate() {
    const waveCount = 3;
    const particlesPerWave = 72;
    for (let wave = 0; wave < waveCount; wave++) {
      const centerY = height * (0.25 + wave * 0.18);
      const timer = window.setTimeout(() => {
        waveTimers = waveTimers.filter(activeTimer => activeTimer !== timer);
        for (let index = 0; index < particlesPerWave; index++) {
          const x = width * (0.08 + Math.random() * 0.84);
          const y = centerY + (Math.random() - 0.5) * height * 0.16;
          const kindRoll = Math.random();
          const kind = kindRoll < 0.52 ? 'ribbon' : kindRoll < 0.85 ? 'confetti' : 'spark';
          addParticle({
            kind, x, y,
            vx: (Math.random() - 0.5) * 7,
            vy: -2.5 - Math.random() * 5,
            size: kind === 'spark' ? 1.5 + Math.random() * 2.4 : 3 + Math.random() * 5,
            length: 10 + Math.random() * 18,
            color: confettiColors[Math.floor(Math.random() * confettiColors.length)],
            spin: Math.random() * Math.PI * 2,
            spinSpeed: (Math.random() - 0.5) * 0.22,
            sway: Math.random() * 0.07 + 0.02,
            phase: Math.random() * Math.PI * 2,
            life: 76 + Math.random() * 42,
            maxLife: 124
          });
        }
      }, wave * 240);
      waveTimers.push(timer);
    }
  }

  function clear() {
    particles = [];
    waveTimers.forEach(timer => window.clearTimeout(timer));
    waveTimers = [];
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    context.clearRect(0, 0, width, height);
  }

  window.addEventListener('resize', resize);
  resize();
  window.CatVFX = { coinBurst, celebrate, clear };
})();
