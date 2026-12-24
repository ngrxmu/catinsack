(() => {
  const $ = id => document.getElementById(id);
  const state = {
    clientId: localStorage.getItem('catinsack_client') || (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`),
    platformAuth: null,
    nickname: localStorage.getItem('catinsack_name') || '',
    pendingRoomJoinFromUrl: null,
    socket: null,
    room: null,
    rooms: [],
    selectedCard: null,
    customBid: 1,
    reconnect: 700,
    heartbeat: 0,
    toastTimer: 0,
    currentView: '',
    lastPhase: null,
    lastRound: null,
    lastGameOver: false,
    tutorialBoot: false,
  };
  localStorage.setItem('catinsack_client', state.clientId);
  $('nicknameInput').value = state.nickname;

  const queryCode = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();
  if (queryCode) {
    state.pendingRoomJoinFromUrl = queryCode.slice(0, 4);
    $('roomCodeInput').value = state.pendingRoomJoinFromUrl;
  }

  let isEmbedded = false;
  try {
    isEmbedded = window.self !== window.top;
  } catch {
    isEmbedded = true;
  }
  if (isEmbedded) {
    const backLink = $('backHubLink');
    if (backLink) {
      backLink.addEventListener('click', (ev) => {
        ev.preventDefault();
        try {
          window.parent.postMessage({ type: 'opy:close-arcade' }, window.location.origin);
        } catch {}
      });
    }
  }

  const phaseNames = { DISCARD: '开局暗弃', STUFF: '装袋阶段', AUCTION: '竞价拍卖', ROUND_RESOLVE: '开袋结算', GAME_OVER: '最终排名' };
  const send = (type, data = {}) => { if (state.socket?.readyState === WebSocket.OPEN) state.socket.send(JSON.stringify({ type, ...data })); };
  function toast(text) { const node = $('toast'); node.textContent = text; node.classList.add('show'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => node.classList.remove('show'), 2600); }
  function setConnection(text, kind) { $('connectionText').textContent = text; $('connectionDot').parentElement.className = `connection ${kind}`; }

  function syncAccountUI() {
    const input = $('nicknameInput');
    const badge = $('accountSyncBadge');
    const synced = Boolean(state.platformAuth && state.platformAuth.nickname);
    if (input) {
      input.readOnly = synced;
      input.classList.toggle('synced-readonly', synced);
      if (synced) input.value = state.platformAuth.nickname;
    }
    if (badge) {
      if (synced) {
        const suffix = state.platformAuth.username ? ` · @${state.platformAuth.username}` : '';
        badge.textContent = `已同步 OpenPlayYard 账号${suffix}`;
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    }
  }

  function applyPlatformAuth(auth) {
    if (!auth || !auth.nickname) return;
    const cleanNick = String(auth.nickname).trim().slice(0, 32);
    if (!cleanNick) return;
    state.platformAuth = {
      provider: auth.provider || 'openplayyard',
      id: auth.id || '',
      username: auth.username || '',
      nickname: cleanNick,
      role: auth.role || 'player',
    };
    if (auth.clientId) state.clientId = auth.clientId;
    syncAccountUI();
  }

  async function hydratePlatformProfile() {
    try {
      const res = await fetch('api/me', { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) {
        const nextUrl = encodeURIComponent(location.pathname + location.search);
        location.href = `/?next=${nextUrl}`;
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.authenticated && data.user) {
        applyPlatformAuth({
          provider: data.provider || 'openplayyard',
          id: data.user.id,
          username: data.user.username,
          nickname: data.user.nickname || data.user.username || '玩家',
          role: data.user.role,
          clientId: data.user.clientId,
        });
      }
    } catch {
      // Ignore transient network errors; WS WELCOME will also sync identity
    }
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = location.pathname.endsWith('/') ? location.pathname : `${location.pathname}/`;
    const wsUrl = `${proto}//${location.host}${basePath}ws`;
    try {
      state.socket = new WebSocket(wsUrl);
      state.socket.onopen = () => {
        state.reconnect = 700; setConnection('已连接', 'connected');
        send('HELLO', { clientId: state.clientId });
        clearInterval(state.heartbeat); state.heartbeat = setInterval(() => send('PING', { ts: Date.now() }), 20000);
      };
      state.socket.onmessage = event => { try { handleMessage(JSON.parse(event.data)); } catch (err) { console.error('[catinsack] message error:', err); } };
      state.socket.onclose = () => { clearInterval(state.heartbeat); setConnection('重新连接中', 'disconnected'); setTimeout(connect, state.reconnect); state.reconnect = Math.min(state.reconnect * 1.7, 18000); };
      state.socket.onerror = () => state.socket.close();
    } catch { setConnection('重新连接中', 'disconnected'); setTimeout(connect, state.reconnect); }
  }

  function handleMessage(message) {
    switch (message.type) {
      case 'PONG': break;
      case 'WELCOME':
        if (message.clientId) state.clientId = message.clientId;
        if (message.authProvider && message.nickname) {
          applyPlatformAuth({
            provider: message.authProvider,
            username: message.username || '',
            nickname: message.nickname,
            role: message.role || 'player',
            clientId: message.clientId,
          });
        }
        break;
      case 'LOBBY_LIST':
        state.rooms = message.rooms || [];
        renderRooms();
        if (message.resetRoom) { state.room = null; showView('lobbyView'); }
        if (state.pendingRoomJoinFromUrl && !state.room) {
          const code = state.pendingRoomJoinFromUrl;
          state.pendingRoomJoinFromUrl = null;
          $('roomCodeInput').value = code;
          const joinName = state.platformAuth?.nickname || state.nickname || '玩家';
          send('JOIN_ROOM', { name: joinName, code });
        }
        break;
      case 'ROOM_STATE': state.room = message.room || null; renderRoom(); break;
      case 'LEFT_ROOM': state.room = null; state.tutorialBoot = false; window.CatTutorial?.stop(); showView('lobbyView'); send('LIST_ROOMS'); break;
      case 'REPLACED': toast(message.message || '你的连接已在其他位置接管'); state.socket.close(); break;
      case 'ERROR': state.tutorialBoot = false; toast(message.message || '操作未能完成'); break;
    }
  }

  function opyPlayerAttrs(player) {
    if (!player || player.isBot || !player.opyUsername) return '';
    const displayName = player.name || '玩家';
    return ` data-opy-username="${esc(player.opyUsername)}" data-opy-name="${esc(displayName)}" title="点击查看 ${esc(displayName)} 的各游戏胜率"`;
  }

  function showView(id) { for (const view of ['lobbyView', 'waitingView', 'gameView']) $(view).classList.toggle('hidden', view !== id); state.currentView = id; }
  function renderRooms() {
    const list = $('roomsList');
    if (!state.rooms.length) { list.innerHTML = '<div class="empty-state">暂时没有公开房间</div>'; return; }
    list.innerHTML = state.rooms.map(room => {
      const joinable = room.status === 'WAITING' && (room.playerCount ?? 0) < (room.maxPlayers ?? 5);
      const label = room.status !== 'WAITING' ? '对局中' : (room.playerCount >= (room.maxPlayers ?? 5) ? '已满' : '加入');
      return `<div class="room-item"><span>${esc(room.hostName || '玩家的房间')} <small>${esc(room.playerCount ?? 0)}/${esc(room.maxPlayers ?? 5)} 位 · ${esc(room.code || '')}</small></span><button class="outline-button" data-join="${esc(room.code || '')}" ${joinable ? '' : 'disabled'}>${label}</button></div>`;
    }).join('');
    list.querySelectorAll('[data-join]:not(:disabled)').forEach(button => button.onclick = () => { $('roomCodeInput').value = button.dataset.join; joinRoom(); });
  }
  function renderRoom() {
    const room = state.room; if (!room) { showView('lobbyView'); return; }
    const isWaiting = !room.game || String(room.status || '').toLowerCase() === 'waiting';
    if (isWaiting) state.lastGameOver = false;
    const me = room.meId || room.players?.find(player => player.id === state.clientId)?.id;
    if (isWaiting) {
      showView('waitingView'); $('roomCode').textContent = room.code || '----';
      const players = room.players || []; $('seatCount').textContent = `${players.length} / 5`;
      const host = me === room.hostId;
      $('seatGrid').innerHTML = [...players.map(player => {
        const opyAttr = opyPlayerAttrs(player);
        return `<div class="seat${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><div class="seat-name"><span style="color:${safeColor(player.color)}">●</span> ${esc(player.name || '玩家')}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''} ${player.id === room.hostId ? '<span class="crown">♛</span>' : ''}</div><div class="seat-meta">${player.isBot ? 'AI 玩家' : (player.online === false ? '离线中' : '已就座')}</div>${host && player.id !== me ? `<button class="kick" data-opy-ignore="1" data-kick="${esc(player.id)}" title="移出玩家">×</button>` : ''}</div>`;
      }), ...Array.from({ length: Math.max(0, 5 - players.length) }, () => '<div class="seat empty">等待玩家加入…</div>')].join('');
      $('seatGrid').querySelectorAll('[data-kick]').forEach(button => button.onclick = () => send('REMOVE_PLAYER', { targetId: button.dataset.kick }));
      $('hostControls').classList.toggle('hidden', !host); $('startBtn').disabled = players.length < 3; renderChat(room.chat || [], $('waitingChat'));
      if (state.tutorialBoot && host) {
        if (players.length < 3) send('ADD_BOT');
        else { state.tutorialBoot = false; send('START_GAME'); }
      }
    } else if (room.game) { state.tutorialBoot = false; showView('gameView'); renderGame(room, me); }
  }
  function renderGame(room, me) {
    const game = room.game, players = game.players || [], mePlayer = players.find(player => player.id === me) || {};
    $('roundNum').textContent = game.round ?? 1; $('phaseBadge').textContent = phaseNames[game.phase] || '游戏进行中';
    const current = players.find(player => player.id === game.currentTurnId);
    $('turnNote').textContent = game.phase === 'AUCTION' ? (current?.id === me ? '轮到你决定' : `等待 ${current?.name || '玩家'} 出价或撤退…`) : (current ? `当前行动：${current.name}` : '牌局进行中');
    $('highestBid').innerHTML = `当前最高价 <b>${esc(game.highestBid ?? 0)}</b> 💰${game.highestBidderId ? ` · ${esc(players.find(p => p.id === game.highestBidderId)?.name || '')}` : ''}`;
    $('retreatTrack').innerHTML = (game.retreatSlots || []).map((slot, i) => `<div class="retreat-medal ${slot.takenBy ? 'taken' : ''}">第${i + 1}撤退<b>+${esc(slot.amount)} 💰</b>${slot.takenByName ? `<small>${esc(slot.takenByName)} 已领取</small>` : '<small>尚未领取</small>'}</div>`).join('');
    $('sackRow').innerHTML = (game.sack || []).map(item => cardMarkup(item.card, item.revealed, item.ownerName, item.ownerColor, item.status)).join('');
    $('playersList').innerHTML = players.map(player => {
      let status = player.passed ? `已撤退 +${player.passedReward || 0}💰` : player.submitted ? '已提交' : player.id === game.currentTurnId && game.phase === 'AUCTION' ? '出价中' : '思考中';
      const won = player.wonCards || [];
      const opyAttr = opyPlayerAttrs(player);
      return `<div class="player-row${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><div class="player-main"><i class="color-dot" style="background:${safeColor(player.color)};color:${safeColor(player.color)}"></i><span class="player-name">${esc(player.name || '玩家')}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''}${player.id === me ? ' · 你' : ''}</span><span class="player-status">${status}</span></div><div class="player-stats"><span>💰 ${esc(player.coins ?? 0)}</span><span>猫分 ${esc(player.catScore ?? 0)}</span><span>${won.length} 张</span></div></div>`;
    }).join('');
    $('logsList').innerHTML = (game.logs || []).slice(-30).reverse().map(line => `<div class="log-line">${esc(line)}</div>`).join('');
    renderChat(room.chat || [], $('gameChat'));
    const hand = game.myHand || []; const submitted = Boolean(mePlayer.submitted || game.mySubmittedCardId); const canSelect = (game.phase === 'DISCARD' || game.phase === 'STUFF') && !submitted;
    if (!hand.some(card => card.id === state.selectedCard) || !canSelect) state.selectedCard = null;
    $('handHint').textContent = canSelect ? (state.selectedCard ? '已选择一张牌' : '点击选择，再确认') : '等待下一步行动';
    $('handRow').innerHTML = hand.map(card => cardMarkup(card, true, '', '', '', canSelect, state.selectedCard === card.id)).join('');
    $('handRow').querySelectorAll('[data-card]').forEach(node => node.onclick = () => { if (!canSelect) return; state.selectedCard = node.dataset.card; CatAudio.playCardFlip(); renderGame(room, me); });
    renderActions(room, me, mePlayer);
    if (game.phase === 'ROUND_RESOLVE' && (state.lastPhase !== 'ROUND_RESOLVE' || state.lastRound !== game.round)) {
      const summary = game.roundSummary || {};
      if ((game.sack || []).some(item => item.status === 'scared' || item.status === 'dog_cancel')) CatAudio.playDogBark();
      CatAudio.playWinSack();
      if (summary.winnerId === me) CatVFX.coinBurst();
    }
    state.lastPhase = game.phase; state.lastRound = game.round;
    if (game.phase !== 'GAME_OVER') state.lastGameOver = false;
    if (game.phase === 'GAME_OVER') showGameOver(game);
    window.CatTutorial?.sync(game, me);
  }
  function renderActions(room, me, mePlayer) {
    const game = room.game, dock = $('actionDock');
    if (game.phase === 'DISCARD' || game.phase === 'STUFF') {
      const discard = game.phase === 'DISCARD'; const submitted = Boolean(mePlayer.submitted || game.mySubmittedCardId);
      dock.innerHTML = `<div class="action-title">${discard ? '请暗弃 1 张牌（本局不参与）' : submitted ? '已装袋，等待其他玩家…' : '请暗选 1 张牌装入袋中'}</div><div class="action-sub">${discard ? '点击手牌选择，确认后这张牌将从本轮移除。' : '你的选择会被秘密装入袋中。'}</div>${!submitted ? `<div class="action-buttons"><button id="confirmCard" class="gold-button" ${state.selectedCard ? '' : 'disabled'}>${discard ? '确认弃牌' : '确认装袋'}</button></div>` : ''}`;
      $('confirmCard')?.addEventListener('click', () => { if (!state.selectedCard) return; gameAction({ type: discard ? 'DISCARD_CARD' : 'STUFF_CARD', cardId: state.selectedCard }); state.selectedCard = null; CatAudio.playCardFlip(); });
    } else if (game.phase === 'AUCTION' && game.currentTurnId === me) {
      const minBid = (game.highestBid || 0) + 1, coins = mePlayer.coins || 0;
      dock.innerHTML = `<div class="action-head"><span class="action-title">轮到你了</span><span class="action-sub">当前 ${game.highestBid || 0} 💰 · 余额 ${coins} 💰</span></div><div class="bid-compact-row">${[1,2].map(n => { const target = (game.highestBid || 0) + n; return `<button class="gold-button quick-bid" data-amount="${target}" ${target > coins ? 'disabled' : ''}>比上家+${n} <span>(${target}💰)</span></button>`; }).join('')}<button class="outline-button retreat-button" id="retreatBtn">${retreatLabel(game)}</button></div><div class="custom-bid compact"><span class="custom-bid-label">自选</span><button id="bidDown" aria-label="减少">−</button><span id="bidTarget">${Math.max(minBid, state.customBid)}</span><button id="bidUp" aria-label="增加">＋</button><button class="outline-button custom-submit" id="customBidBtn">出价</button></div>`;
      dock.querySelectorAll('.quick-bid').forEach(button => button.onclick = () => doBid(Number(button.dataset.amount)));
      const updateBid = () => {
        const cantAfford = coins < minBid;
        state.customBid = cantAfford ? minBid : Math.max(minBid, Math.min(coins, state.customBid));
        $('bidTarget').textContent = cantAfford ? '不足' : state.customBid;
        $('bidDown').disabled = cantAfford || state.customBid <= minBid;
        $('bidUp').disabled = cantAfford || state.customBid >= coins;
        $('customBidBtn').disabled = cantAfford || state.customBid > coins;
      };
      $('bidDown').onclick = () => { state.customBid--; updateBid(); }; $('bidUp').onclick = () => { state.customBid++; updateBid(); }; updateBid();
      $('customBidBtn').onclick = () => doBid(state.customBid); $('retreatBtn').onclick = () => { send('GAME_ACTION', { action: { type: 'PASS' } }); CatAudio.playRetreatCoins(); const rect = $('retreatBtn').getBoundingClientRect(); CatVFX.coinBurst(rect.left + rect.width / 2, rect.top); };
    } else if (game.phase === 'AUCTION') dock.innerHTML = `<div class="action-title">${game.currentTurnId ? `等待 ${esc(room.players?.find(p => p.id === game.currentTurnId)?.name || '玩家')} 出价或撤退…` : '等待拍卖继续…'}</div><div class="action-sub">可以在自己的回合加价，或领取撤退金币。</div>`;
    else if (game.phase === 'ROUND_RESOLVE') {
      const summary = game.roundSummary || {};
      dock.innerHTML = `<div class="action-title">${esc(summary.winnerName || '本轮结算')} ${summary.paid != null ? `· 支付 ${esc(summary.paid)} 💰` : ''}</div><div class="action-sub">净猫分 ${esc(summary.netCats ?? 0)} · ${esc((summary.events || []).join('　/　') || '袋中牌已揭晓')}</div><div class="action-buttons"><button class="gold-button" id="nextRoundBtn">进入下一轮 →</button></div>`;
      $('nextRoundBtn').onclick = () => send('GAME_ACTION', { action: { type: 'NEXT_ROUND' } });
    } else {
      dock.innerHTML = '<div class="action-title">牌局结束</div><div class="action-buttons"><button class="gold-button" id="reopenRankBtn">查看最终排名</button></div>';
      $('reopenRankBtn').onclick = () => showGameOver(game);
    }
  }
  function doBid(amount) { if (!Number.isFinite(amount)) return; send('GAME_ACTION', { action: { type: 'BID', amount } }); CatAudio.playBid(); }
  function retreatLabel(game) { const slot = (game.retreatSlots || []).find(item => !item.takenBy); return slot ? `撤退并领取 +${slot.amount} 💰` : '撤退'; }
  function gameAction(action) { send('GAME_ACTION', { action }); }
  function cardMarkup(card, revealed, owner, color, status, selectable = false, selected = false) {
    if (!revealed || !card) return `<div class="card sack-card ${selectable ? 'dimmed' : ''}" aria-label="袋中暗牌"><svg class="card-art" viewBox="0 0 100 140" role="img"><defs><linearGradient id="sack" x2="0" y2="1"><stop stop-color="#78613b"/><stop offset="1" stop-color="#30271b"/></linearGradient></defs><rect x="2" y="2" width="96" height="136" rx="9" fill="url(#sack)" stroke="#d0ae62"/><path d="M21 48 Q50 35 79 48 L85 117 Q50 133 15 117Z" fill="#665338" stroke="#d9bd78" stroke-width="2"/><path d="M22 53 Q50 65 78 53 M18 111 Q50 99 82 111 M50 45V124 M22 76L78 93 M78 73L22 96" fill="none" stroke="#a58a55" stroke-width="2" opacity=".8"/><path d="M23 44 Q50 33 77 44" fill="none" stroke="#e5cc8d" stroke-width="4"/><text x="50" y="94" text-anchor="middle" fill="#f1d885" font-size="42" font-family="Georgia">?</text></svg><span class="owner-ribbon" style="--owner-color:${safeColor(color)}">${esc(owner || '袋中')}</span></div>`;
    const kind = String(card.kind || '').toLowerCase(); const value = Number(card.value || 0);
    let type = 'positive';
    if (kind.includes('big')) type = 'bigDog';
    else if (kind.includes('small')) type = 'smallDog';
    else if (kind.includes('rabbit')) type = 'rabbit';
    else if (kind.includes('bad') || kind.includes('neg') || value < 0) type = 'negative';
    const artMap = { positive: 'assets/cat_pos.jpg', negative: 'assets/cat_neg.jpg', rabbit: 'assets/rabbit.jpg', bigDog: 'assets/big_dog.jpg', smallDog: 'assets/small_dog.jpg' };
    const label = card.label || (type === 'bigDog' ? '大狗' : type === 'smallDog' ? '小狗' : type === 'rabbit' ? '迷路兔子' : `${value > 0 ? '+' : ''}${value}`);
    const scoreText = type === 'positive' ? `+${value}` : type === 'negative' ? `${value}` : type === 'rabbit' ? '0' : (type === 'bigDog' ? '大狗' : '小狗');
    const effectText = type === 'positive' ? `${label}` : type === 'negative' ? `${label}` : type === 'rabbit' ? '0分 · 障眼法' : type === 'bigDog' ? '吓跑最高正分猫' : '吓跑最惨负分猫';
    const statusLabel = status === 'scared' ? '被吓跑!' : status === 'dog_cancel' ? '互咬退场!' : '';
    return `<div class="card animal-card card-type-${type} ${selected ? 'selected' : ''} ${selectable && !selected ? 'dimmed' : ''} ${status === 'scared' || status === 'dog_cancel' ? 'scared' : ''} ${status === 'kept' ? 'kept' : ''}" ${selectable ? `data-card="${esc(card.id)}"` : ''}><div class="card-img-wrap"><img class="card-img" src="${artMap[type]}" alt="${esc(label)}" loading="eager" draggable="false" /><span class="card-score-pill">${esc(scoreText)}</span></div><div class="card-meta"><strong class="card-title-sm">${type === 'positive' || type === 'negative' ? esc(scoreText) + ' 分' : esc(scoreText)}</strong><span class="card-effect">${esc(effectText)}</span></div>${owner ? `<span class="owner-ribbon" style="--owner-color:${safeColor(color)}">${esc(owner)}</span>` : ''}${statusLabel ? `<span class="stamp">${statusLabel}</span>` : ''}</div>`;
  }
  function renderChat(messages, node) { node.innerHTML = messages.slice(-40).map(message => `<div class="chat-line"><b>${esc(typeof message === 'string' ? '系统' : message.name || '玩家')}</b>${esc(typeof message === 'string' ? message : message.text || '')}</div>`).join(''); node.scrollTop = node.scrollHeight; }
  function showRules() {
    $('modalContent').innerHTML = `<div class="eyebrow">QUICK GUIDE</div><h2>30 秒看懂袋中猫</h2><p class="modal-copy">开局系统自动随机暗弃每人 1 张牌（保留 9 张打 9 轮）；3 人局会自动加入 1 名「神秘牌手」虚拟玩家使每轮布袋共 4 张牌。每轮默认翻开第 1 张牌后开始竞拍，每次有人撤退领金币并翻开下一张，最后一张暗牌在赢家收走布袋时才揭晓！</p><div class="rules-grid"><div class="rule-card">🐱<b>幸运猫　+3 / +5 / +8 / +11 / +15</b><p>正分猫计入猫牌分。</p></div><div class="rule-card">🐈‍⬛<b>黑猫　−5 / −8</b><p>负分猫会拉低总分。</p></div><div class="rule-card">🐇<b>兔子　0</b><p>不增加也不减少猫牌分。</p></div><div class="rule-card">🐕<b>大狗</b><p>吓跑袋中最高正分猫。</p></div><div class="rule-card">🐕<b>小狗</b><p>吓跑袋中最惨负分猫。</p></div><div class="rule-card">🐕🐕<b>多狗规则</b><p>袋中出现 2 只及以上狗时互相追打退场，不吓跑任何猫。</p></div></div><p class="modal-copy">撤退顺序可领取递增金币（3 人局第 1 撤退 +3、第 2 撤退 +6）。最终得分 = 猫牌分 + 剩余金币。</p>`;
    openModal();
  }
  function showGameOver(game) {
    if ($('modalBackdrop').classList.contains('hidden') || !$('modalContent').dataset.gameover) CatAudio.playGameOver();
    $('modalContent').dataset.gameover = 'true'; const rankings = game.rankings || [];
    const ordered = [...rankings].sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0) || (b.coins || 0) - (a.coins || 0));
    const isHost = state.room?.hostId === state.clientId;
    $('modalContent').innerHTML = `<div class="eyebrow">GAME COMPLETE</div><h2>本局名次</h2><div class="podium">${ordered.map((p, i) => {
      const opyAttr = opyPlayerAttrs(p);
      return `<div class="podium-place${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><span>${['🥇','🥈','🥉'][i] || '✦'}</span><strong>${esc(p.name)}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''}</strong><small>猫牌 ${esc(p.catScore ?? 0)} + 金币 ${esc(p.coins ?? 0)} = ${esc(p.totalScore ?? 0)} 分</small></div>`;
    }).join('')}</div><div class="modal-actions"><button class="gold-button" id="returnWaiting" ${isHost ? '' : 'disabled'}>${isHost ? '返回候场室' : '等待房主返回'}</button><button class="outline-button" id="leaveGame">离开房间</button></div>`;
    $('returnWaiting').onclick = () => { $('modalContent').dataset.gameover = ''; closeModal(); send('RETURN_TO_WAITING'); };
    $('leaveGame').onclick = () => { $('modalContent').dataset.gameover = ''; closeModal(); send('LEAVE_ROOM'); };
    if (!state.lastGameOver) { CatVFX.celebrate(); state.lastGameOver = true; } openModal();
  }
  function openModal() { $('modalBackdrop').classList.remove('hidden'); }
  function closeModal() { $('modalBackdrop').classList.add('hidden'); }
  function safeColor(color) { return /^#[\da-f]{3,8}$/i.test(color || '') ? color : '#d5b45e'; }
  function esc(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
  function saveName() {
    if (state.platformAuth && state.platformAuth.nickname) return state.platformAuth.nickname;
    state.nickname = $('nicknameInput').value.trim().slice(0, 32) || '玩家';
    localStorage.setItem('catinsack_name', state.nickname);
    return state.nickname;
  }
  function joinRoom() { const code = $('roomCodeInput').value.trim().toUpperCase(); if (code.length !== 4) return toast('请输入四位房间码'); const name = saveName(); send('JOIN_ROOM', { name, code }); }
  function sendChat(input) { const text = input.value.trim(); if (text) { send('CHAT', { text }); input.value = ''; } }
  $('createBtn').onclick = () => { const name = saveName(); send('CREATE_ROOM', { name }); };
  $('joinBtn').onclick = joinRoom; $('roomCodeInput').oninput = event => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); };
  $('refreshRooms').onclick = () => send('LIST_ROOMS'); $('addBotBtn').onclick = () => send('ADD_BOT'); $('startBtn').onclick = () => send('START_GAME'); $('leaveWaiting').onclick = () => send('LEAVE_ROOM');
  $('copyInvite').onclick = async () => {
    const invite = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room?.code || '')}`;
    try { await navigator.clipboard.writeText(invite); } catch { const field = document.createElement('textarea'); field.value = invite; document.body.append(field); field.select(); document.execCommand('copy'); field.remove(); }
    toast('邀请链接已复制');
  };
  $('waitingChatForm').onsubmit = event => { event.preventDefault(); sendChat($('waitingChatInput')); }; $('gameChatForm').onsubmit = event => { event.preventDefault(); sendChat($('gameChatInput')); };
  function launchLiveTutorial() {
    CatAudio.playUi();
    if (state.room?.game) {
      window.CatTutorial?.startOnCurrentGame(state.room.game);
      return;
    }
    window.CatTutorial?.arm();
    state.tutorialBoot = true;
    if (!state.room) {
      if (!state.platformAuth?.nickname && !$('nicknameInput').value.trim()) $('nicknameInput').value = '见习拍手';
      const name = saveName();
      send('CREATE_ROOM', { name });
    } else if (state.room.hostId === state.clientId) {
      if ((state.room.players || []).length < 3) send('ADD_BOT');
      else { state.tutorialBoot = false; send('START_GAME'); }
    }
  }
  $('tutorialBtn').onclick = launchLiveTutorial;
  $('lobbyTutorialBtn').onclick = launchLiveTutorial;
  $('rulesBtn').onclick = showRules; $('modalClose').onclick = closeModal; $('modalBackdrop').onclick = event => { if (event.target === $('modalBackdrop')) closeModal(); };
  $('soundBtn').onclick = () => { const muted = CatAudio.toggleMute(); $('soundBtn').innerHTML = `${muted ? '♫̸' : '♫'} <span>音效${muted ? '关' : '开'}</span>`; if (!muted) CatAudio.playUi(); };
  { const muted = CatAudio.isMuted(); $('soundBtn').innerHTML = `${muted ? '♫̸' : '♫'} <span>音效${muted ? '关' : '开'}</span>`; }
  document.querySelectorAll('.mobile-tabs button').forEach(button => button.onclick = () => { document.querySelectorAll('.mobile-tabs button').forEach(item => item.classList.toggle('active', item === button)); $('logsTab').classList.toggle('hidden', button.dataset.tab !== 'logs'); $('chatTab').classList.toggle('hidden', button.dataset.tab !== 'chat'); });

  hydratePlatformProfile();
  connect();
})();
