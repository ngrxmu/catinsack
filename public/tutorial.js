/**
 * Live In-Game Spotlight Mask Tutorial for 袋中猫 (Cat in the Sack)
 * Immediately runs on a real 3-player AI match using a non-blocking glowing cutout mask.
 */
(() => {
  'use strict';

  const STEPS = [
    {
      id: 'stuff',
      selector: '#handRow',
      title: '① 暗选 1 张牌装入布袋',
      body: '每人原有 10 张牌并随机暗弃 1 张（剩 9 张打 9 轮），起始 <b>15 金币</b>。单击手牌选中 <b>1 张</b>，再点 <b>「确认装袋」</b>（或双击牌面 / 按 Enter）把它秘密塞进布袋！',
      nextLabel: '下一步 →',
    },
    {
      id: 'sack',
      selector: '#sackRow',
      title: '② 袋中暗牌与翻牌节奏',
      body: '3 人局自带「神秘牌手」凑足 <b>4 张牌</b>！开拍先翻开第 1 张，每次有人撤退再翻下 1 张；若前几人都未出价就撤退，则会翻开全部暗牌由最后一人决定是否 <b>1 金币买全袋</b> 或流拍弃置！',
      nextLabel: '下一步 →',
    },
    {
      id: 'bid',
      selector: '#actionDock',
      title: '③ 加价竞拍，或撤退领金币',
      body: '轮到你时可点 <b>+1 / +2 / +3 / 全压</b> 抢拍整袋，或按 <b>P</b> 果断撤退领走递增金币（3 人局 <b>+3 / +6 💰</b>；4 人局 <b>+2 / +4 / +6 💰</b>；5 人局 <b>+2 / +3 / +4 / +6 💰</b>）！',
      nextLabel: '下一步 →',
    },
    {
      id: 'score',
      selector: '#playersList',
      title: '④ 狗猫结算与最终计分',
      body: '🐕 <b>大狗</b>吓跑最高正分猫（无正分猫则吓跑 −5）；<b>小狗</b>吓跑最惨负分猫（无负分猫则吓跑最低正分猫）；<b>2 只及以上狗互咬退场</b>。9 轮后按 <b>猫牌分 + 剩余金币</b> 计分，同分时 <b>猫牌分高者胜</b>！',
      nextLabel: '完成教程 ✓',
      isLast: true,
    },
  ];

  let active = false;
  let armed = false;
  let stepIndex = 0;
  let spotlightEl = null;
  let tipEl = null;
  let rafId = 0;

  function ensureDom() {
    if (!spotlightEl) {
      spotlightEl = document.createElement('div');
      spotlightEl.className = 'tut-spotlight hidden';
      spotlightEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(spotlightEl);
    }
    if (!tipEl) {
      tipEl = document.createElement('aside');
      tipEl.className = 'tut-tip hidden';
      tipEl.setAttribute('role', 'dialog');
      tipEl.setAttribute('aria-live', 'polite');
      tipEl.innerHTML = `
        <div class="tut-tip-head"><span class="tut-badge" id="catTutBadge">现场新手引导</span><button type="button" class="tut-skip" id="catTutSkip">跳过教程 ×</button></div>
        <h3 class="tut-tip-title" id="catTutTitle"></h3>
        <p class="tut-tip-body" id="catTutBody"></p>
        <div class="tut-tip-foot"><button type="button" class="gold-button tut-next-btn" id="catTutNext">下一步 →</button></div>`;
      document.body.appendChild(tipEl);
      tipEl.querySelector('#catTutSkip').addEventListener('click', () => {
        window.CatAudio?.playUi?.();
        stop();
      });
      tipEl.querySelector('#catTutNext').addEventListener('click', () => {
        window.CatAudio?.playUi?.();
        if (STEPS[stepIndex]?.isLast || stepIndex >= STEPS.length - 1) stop();
        else { stepIndex++; renderStep(); }
      });
    }
  }

  function getTargetEl(step) {
    if (!step) return null;
    const el = document.querySelector(step.selector);
    if (!el || el.classList.contains('hidden')) return null;
    const r = el.getBoundingClientRect();
    return (r.width >= 4 && r.height >= 4) ? el : null;
  }

  function positionOverlay() {
    if (!active || !spotlightEl || !tipEl) return;
    const step = STEPS[stepIndex];
    const target = getTargetEl(step);
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (target) {
      const r = target.getBoundingClientRect();
      const left = Math.max(4, r.left - pad);
      const top = Math.max(4, r.top - pad);
      const width = Math.min(vw - left - 4, r.width + pad * 2);
      const height = Math.min(vh - top - 4, r.height + pad * 2);
      spotlightEl.style.left = `${left}px`;
      spotlightEl.style.top = `${top}px`;
      spotlightEl.style.width = `${Math.max(40, width)}px`;
      spotlightEl.style.height = `${Math.max(36, height)}px`;
      spotlightEl.classList.remove('hidden');

      tipEl.classList.remove('hidden');
      const tipW = tipEl.offsetWidth || Math.min(350, vw - 24);
      const tipH = tipEl.offsetHeight || 160;
      const tipLeft = Math.max(12, Math.min(vw - tipW - 12, left + width / 2 - tipW / 2));
      const spaceAbove = top - 14;
      const spaceBelow = vh - (top + height) - 14;
      const tipTop = (spaceAbove >= tipH && spaceAbove >= spaceBelow)
        ? Math.max(12, top - tipH - 14)
        : (spaceBelow >= tipH ? top + height + 14 : Math.max(12, Math.min(vh - tipH - 12, spaceAbove > spaceBelow ? 14 : vh - tipH - 14)));
      tipEl.style.left = `${tipLeft}px`;
      tipEl.style.top = `${tipTop}px`;
    } else {
      spotlightEl.classList.add('hidden');
      tipEl.classList.remove('hidden');
      const tipW = tipEl.offsetWidth || Math.min(350, vw - 24);
      tipEl.style.left = `${Math.max(12, (vw - tipW) / 2)}px`;
      tipEl.style.top = `${Math.max(76, vh * 0.2)}px`;
    }
  }

  function renderStep() {
    ensureDom();
    if (!active) return;
    const step = STEPS[stepIndex];
    if (!step) { stop(); return; }
    tipEl.querySelector('#catTutBadge').textContent = `现场新手引导 ${stepIndex + 1} / ${STEPS.length}`;
    tipEl.querySelector('#catTutTitle').textContent = step.title;
    tipEl.querySelector('#catTutBody').innerHTML = step.body;
    tipEl.querySelector('#catTutNext').textContent = step.nextLabel;
    const target = getTargetEl(step);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    positionOverlay();
    setTimeout(positionOverlay, 240);
  }

  function startOnCurrentGame(game) {
    ensureDom();
    active = true;
    armed = false;
    if (game?.phase === 'STUFF' || game?.phase === 'DISCARD') stepIndex = 0;
    else if (game?.phase === 'AUCTION') stepIndex = 1;
    else stepIndex = 3;
    renderStep();
  }

  function arm() { armed = true; }
  function stop() {
    active = false;
    armed = false;
    spotlightEl?.classList.add('hidden');
    tipEl?.classList.add('hidden');
  }

  function sync(game, meId) {
    if (!game) return;
    if (armed && !active) { startOnCurrentGame(game); return; }
    if (!active) return;
    const cur = STEPS[stepIndex];
    if (!cur) { stop(); return; }
    if (cur.id === 'stuff' && game.phase === 'AUCTION') stepIndex = 1;
    else if (cur.id === 'sack' && game.phase === 'AUCTION' && game.currentTurnId === meId) stepIndex = 2;
    else if (cur.id === 'bid' && (game.phase === 'ROUND_RESOLVE' || game.phase === 'GAME_OVER')) stepIndex = 3;
    renderStep();
  }

  function schedule() {
    if (!active) return;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(positionOverlay);
  }
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('scroll', schedule, { passive: true });

  window.CatTutorial = { arm, startOnCurrentGame, sync, stop };
})();
