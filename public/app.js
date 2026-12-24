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
    activeTab: 'history',
    lastPhase: null,
    lastRound: null,
    lastHighestBid: 0,
    lastPlayerCoins: {},
    coinDeltas: {},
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

  const phaseNames = {
    DISCARD: '开局暗弃',
    STUFF: '装袋阶段',
    AUCTION: '竞价拍卖',
    ROUND_RESOLVE: '开袋结算',
    GAME_OVER: '最终排名',
  };
  const send = (type, data = {}) => {
    if (state.socket?.readyState === WebSocket.OPEN) state.socket.send(JSON.stringify({ type, ...data }));
  };
  function toast(text) {
    const node = $('toast');
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
  }
  function setConnection(text, kind) {
    $('connectionText').textContent = text;
    $('connectionDot').parentElement.className = `connection ${kind}`;
  }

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
        state.reconnect = 700;
        setConnection('已连接', 'connected');
        send('HELLO', { clientId: state.clientId });
        clearInterval(state.heartbeat);
        state.heartbeat = setInterval(() => send('PING', { ts: Date.now() }), 20000);
      };
      state.socket.onmessage = event => {
        try {
          handleMessage(JSON.parse(event.data));
        } catch (err) {
          console.error('[catinsack] message error:', err);
        }
      };
      state.socket.onclose = () => {
        clearInterval(state.heartbeat);
        setConnection('重新连接中', 'disconnected');
        setTimeout(connect, state.reconnect);
        state.reconnect = Math.min(state.reconnect * 1.7, 18000);
      };
      state.socket.onerror = () => state.socket.close();
    } catch {
      setConnection('重新连接中', 'disconnected');
      setTimeout(connect, state.reconnect);
    }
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
        if (message.resetRoom) {
          state.room = null;
          state.lastPlayerCoins = {};
          showView('lobbyView');
        }
        if (state.pendingRoomJoinFromUrl && !state.room) {
          const code = state.pendingRoomJoinFromUrl;
          state.pendingRoomJoinFromUrl = null;
          $('roomCodeInput').value = code;
          const joinName = state.platformAuth?.nickname || state.nickname || '玩家';
          send('JOIN_ROOM', { name: joinName, code });
        }
        break;
      case 'ROOM_STATE':
        state.room = message.room || null;
        renderRoom();
        break;
      case 'LEFT_ROOM':
        state.room = null;
        state.lastPlayerCoins = {};
        state.tutorialBoot = false;
        window.CatTutorial?.stop();
        showView('lobbyView');
        send('LIST_ROOMS');
        break;
      case 'REPLACED':
        toast(message.message || '你的连接已在其他位置接管');
        state.socket.close();
        break;
      case 'ERROR':
        state.tutorialBoot = false;
        toast(message.message || '操作未能完成');
        break;
    }
  }

  function opyPlayerAttrs(player) {
    if (!player || player.isBot || !player.opyUsername) return '';
    const displayName = player.name || '玩家';
    return ` data-opy-username="${esc(player.opyUsername)}" data-opy-name="${esc(displayName)}" title="点击查看 ${esc(displayName)} 的各游戏胜率"`;
  }

  function showView(id) {
    for (const view of ['lobbyView', 'waitingView', 'gameView']) $(view).classList.toggle('hidden', view !== id);
    state.currentView = id;
  }

  function renderRooms() {
    const list = $('roomsList');
    if (!state.rooms.length) {
      list.innerHTML = '<div class="empty-state">暂时没有公开房间</div>';
      return;
    }
    list.innerHTML = state.rooms.map(room => {
      const joinable = room.status === 'WAITING' && (room.playerCount ?? 0) < (room.maxPlayers ?? 5);
      const label = room.status !== 'WAITING' ? '对局中' : (room.playerCount >= (room.maxPlayers ?? 5) ? '已满' : '加入');
      return `<div class="room-item"><span>${esc(room.hostName || '玩家的房间')} <small>${esc(room.playerCount ?? 0)}/${esc(room.maxPlayers ?? 5)} 位 · ${esc(room.code || '')}</small></span><button class="outline-button" data-join="${esc(room.code || '')}" ${joinable ? '' : 'disabled'}>${label}</button></div>`;
    }).join('');
    list.querySelectorAll('[data-join]:not(:disabled)').forEach(button => {
      button.onclick = () => {
        $('roomCodeInput').value = button.dataset.join;
        joinRoom();
      };
    });
  }

  function renderRoom() {
    const room = state.room;
    if (!room) { showView('lobbyView'); return; }
    const isWaiting = !room.game || String(room.status || '').toLowerCase() === 'waiting';
    if (isWaiting) {
      state.lastGameOver = false;
      state.lastPlayerCoins = {};
      state.coinDeltas = {};
    }
    const me = room.meId || room.players?.find(player => player.id === state.clientId)?.id;
    if (isWaiting) {
      showView('waitingView');
      $('roomCode').textContent = room.code || '----';
      const players = room.players || [];
      $('seatCount').textContent = `${players.length} / 5`;
      const host = me === room.hostId;
      $('seatGrid').innerHTML = [
        ...players.map(player => {
          const opyAttr = opyPlayerAttrs(player);
          return `<div class="seat${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><div class="seat-name"><span style="color:${safeColor(player.color)}">●</span> ${esc(player.name || '玩家')}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''} ${player.id === room.hostId ? '<span class="crown">♛</span>' : ''}</div><div class="seat-meta">${player.isBot ? 'AI 玩家' : (player.online === false ? '离线中' : '已就座')}</div>${host && player.id !== me ? `<button class="kick" data-opy-ignore="1" data-kick="${esc(player.id)}" title="移出玩家">×</button>` : ''}</div>`;
        }),
        ...Array.from({ length: Math.max(0, 5 - players.length) }, () => '<div class="seat empty">等待玩家加入…</div>'),
      ].join('');
      $('seatGrid').querySelectorAll('[data-kick]').forEach(button => {
        button.onclick = () => send('REMOVE_PLAYER', { targetId: button.dataset.kick });
      });
      $('hostControls').classList.toggle('hidden', !host);
      $('startBtn').disabled = players.length < 3;
      renderChat(room.chat || [], $('waitingChat'));
      if (state.tutorialBoot && host) {
        if (players.length < 3) send('ADD_BOT');
        else { state.tutorialBoot = false; send('START_GAME'); }
      }
    } else if (room.game) {
      state.tutorialBoot = false;
      showView('gameView');
      renderGame(room, me);
    }
  }

  function tableCenter() {
    const rect = $('sackRow')?.getBoundingClientRect();
    if (rect && rect.width > 0) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    return { x: window.innerWidth / 2, y: window.innerHeight * 0.42 };
  }

  function formatCardTag(card) {
    if (!card) return '';
    if (card.kind === 'big_dog') return '🐕 大狗';
    if (card.kind === 'small_dog') return '🐶 小狗';
    if (card.kind === 'rabbit') return '🐇 兔子 (0)';
    return `${card.value > 0 ? '🐱' : '🐈‍⬛'} ${card.label} (${card.value > 0 ? '+' : ''}${card.value})`;
  }

  function renderHistory(history) {
    const node = $('historyList');
    if (!node) return;
    if (!history || !history.length) {
      node.innerHTML = '<div class="empty-state">首轮揭晓后将在此追踪全部已现牌</div>';
      return;
    }
    node.innerHTML = [...history].reverse().map(entry => {
      const chips = (entry.cards || []).map(c => {
        const cls = c.kind === 'cat' ? 'hc-pos'
          : c.kind === 'bad_cat' ? 'hc-neg'
          : c.kind === 'big_dog' ? 'hc-bigdog'
          : c.kind === 'small_dog' ? 'hc-smalldog'
          : 'hc-rabbit';
        const short = c.kind === 'big_dog' ? '大狗'
          : c.kind === 'small_dog' ? '小狗'
          : c.kind === 'rabbit' ? '兔 0'
          : `${c.value > 0 ? '+' : ''}${c.value}`;
        const struck = c.status === 'scared' || c.status === 'dog_cancel' ? ' is-struck' : '';
        return `<span class="history-chip ${cls}${struck}" title="${esc(c.ownerName || '')}：${esc(c.label || short)}"><i style="background:${safeColor(c.ownerColor)}"></i>${esc(short)}</span>`;
      }).join('');
      const meta = entry.abandoned
        ? '<span class="history-abandoned">全员放弃 · 流拍</span>'
        : `<span class="history-winner"><i style="background:${safeColor(entry.winnerColor)}"></i>${esc(entry.winnerName)} · ${esc(entry.bid)}💰 → <b>${entry.netCats >= 0 ? '+' : ''}${esc(entry.netCats)}</b>分</span>`;
      return `<div class="history-round"><div class="history-round-head"><b>R${esc(entry.round)}</b>${meta}</div><div class="history-chips">${chips}</div></div>`;
    }).join('');
  }

  function renderGame(room, me) {
    const game = room.game;
    const players = game.players || [];
    const mePlayer = players.find(player => player.id === me) || {};
    const isMyTurnAuction = game.phase === 'AUCTION' && game.currentTurnId === me;

    // Detect coin deltas for smooth visual feedback
    const now = Date.now();
    for (const p of players) {
      const prev = state.lastPlayerCoins[p.id];
      if (typeof prev === 'number' && prev !== p.coins) {
        state.coinDeltas[p.id] = { diff: p.coins - prev, expiresAt: now + 2200 };
      }
      state.lastPlayerCoins[p.id] = p.coins;
    }

    $('roundNum').textContent = game.round ?? 1;
    $('phaseBadge').textContent = game.finalOffer ? '独享终选' : (phaseNames[game.phase] || '游戏进行中');
    $('phaseBadge').classList.toggle('is-urgent', isMyTurnAuction);

    const current = players.find(player => player.id === game.currentTurnId);
    $('turnNote').textContent = game.phase === 'AUCTION'
      ? (current?.id === me
          ? (game.finalOffer ? '所有暗牌已揭晓 · 决定是否 1 金币买下整袋！' : '轮到你出价或撤退！')
          : `等待 ${current?.name || '玩家'} 出价或撤退…`)
      : game.phase === 'STUFF'
        ? (mePlayer.submitted ? '已装袋，等待其他玩家装入暗牌…' : '选择 1 张手牌秘密装入布袋')
        : (game.phase === 'ROUND_RESOLVE' ? '袋中牌已全部揭晓，即将进入下一轮' : '牌局已结束');

    $('feltTable')?.classList.toggle('is-my-turn', isMyTurnAuction);

    // Retreat track with next-claimable spotlight
    const firstOpenIdx = (game.retreatSlots || []).findIndex(s => !s.takenBy);
    $('retreatTrack').innerHTML = (game.retreatSlots || []).map((slot, i) => {
      const isNext = i === firstOpenIdx && game.phase === 'AUCTION';
      const zeroClass = slot.amount === 0 ? ' is-zero' : '';
      return `<div class="retreat-medal ${slot.takenBy ? 'taken' : ''} ${isNext ? 'is-next' : ''}${zeroClass}"><span class="retreat-order">第 ${i + 1} 撤退</span><b>${slot.amount > 0 ? `+${esc(slot.amount)} 💰` : '无金币'}</b>${slot.takenByName ? `<small>${esc(slot.takenByName)} 已领</small>` : `<small>${isNext ? '当前可领' : '待领取'}</small>`}</div>`;
    }).join('');

    // Highest bid badge + pulse on increase
    const highestBidder = players.find(p => p.id === game.highestBidderId);
    const bidNode = $('highestBid');
    bidNode.innerHTML = highestBidder
      ? `当前最高价 <b>${esc(game.highestBid ?? 0)}</b> 💰 · <span class="bidder-tag"><i style="background:${safeColor(highestBidder.color)}"></i>${esc(highestBidder.name)}</span>`
      : `当前最高价 <b>0</b> 💰 · <span class="muted">尚无人出价</span>`;
    if (game.phase === 'AUCTION' && (game.highestBid || 0) > (state.lastHighestBid || 0)) {
      bidNode.classList.remove('bid-pulse');
      void bidNode.offsetWidth;
      bidNode.classList.add('bid-pulse');
    }
    state.lastHighestBid = game.phase === 'AUCTION' ? (game.highestBid || 0) : 0;

    // Live pass-reward preview pill
    const passPreview = $('passPreview');
    if (game.phase === 'AUCTION') {
      const nextSlot = (game.retreatSlots || []).find(s => !s.takenBy);
      if (game.finalOffer) {
        passPreview.innerHTML = '✦ 独享终选 · <b>1 💰</b> 买下全袋或放弃流拍';
        passPreview.className = 'pass-preview is-final-offer';
      } else if (game.noRetreatThisRound) {
        passPreview.innerHTML = '⚠ 上轮流拍 · 本轮撤退 <b>+0 💰</b>';
        passPreview.className = 'pass-preview is-warn';
      } else if (nextSlot) {
        passPreview.innerHTML = `现在放弃可领 <b>+${esc(nextSlot.amount)} 💰</b>`;
        passPreview.className = 'pass-preview';
      } else {
        passPreview.className = 'pass-preview hidden';
      }
    } else {
      passPreview.className = 'pass-preview hidden';
    }

    // Viewer's own stuffed-card reminder (strictly private to viewer)
    const stuffedBadge = $('myStuffedBadge');
    if (game.mySubmittedCard && (game.phase === 'STUFF' || game.phase === 'AUCTION')) {
      stuffedBadge.innerHTML = `你装入的牌：<b>${esc(formatCardTag(game.mySubmittedCard))}</b>`;
      stuffedBadge.classList.remove('hidden');
    } else {
      stuffedBadge.classList.add('hidden');
    }

    // Burlap Sack Showcase
    $('sackRow').innerHTML = (game.sack || []).map(item =>
      cardMarkup(item.card, item.revealed, item.ownerName, item.ownerColor, item.status, false, false, item.ownerId === me, item.scaredBy)
    ).join('');

    // Sidebar Players with active-bidder spotlight, coin delta, and won cats
    $('playersList').innerHTML = players.map(player => {
      const isActive = player.id === game.currentTurnId && game.phase === 'AUCTION';
      const isHighest = player.id === game.highestBidderId && game.phase === 'AUCTION' && (game.highestBid || 0) > 0;
      const isStart = player.id === game.startPlayerId;
      let status = player.passed
        ? (player.passedReward > 0 ? `已撤退 +${player.passedReward}💰` : '已撤退')
        : isActive
          ? (game.finalOffer ? '终选决定中' : '竞价思考中')
          : player.submitted
            ? '已装袋'
            : '选牌中';
      const won = player.wonCards || [];
      const opyAttr = opyPlayerAttrs(player);
      const deltaObj = state.coinDeltas[player.id];
      const deltaHtml = deltaObj && deltaObj.expiresAt > now
        ? `<span class="coin-delta ${deltaObj.diff > 0 ? 'up' : 'down'}">${deltaObj.diff > 0 ? '+' : ''}${deltaObj.diff}</span>`
        : '';
      const wonHtml = won.length
        ? `<div class="mini-cats">${won.map(c => `<span class="mini-cat ${c.value < 0 ? 'neg' : 'pos'}">${c.value > 0 ? '+' : ''}${esc(c.value)}</span>`).join('')}</div>`
        : '';
      return `<div class="player-row${isActive ? ' is-active-turn' : ''}${player.passed ? ' is-passed' : ''}${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><div class="player-main"><i class="color-dot" style="background:${safeColor(player.color)};color:${safeColor(player.color)}"></i><span class="player-name">${esc(player.name || '玩家')}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''}${player.id === me ? ' <em class="me-tag">你</em>' : ''}${isHighest ? ' <span class="lead-tag" title="当前最高出价者">👑</span>' : (isStart ? ' <span class="start-tag" title="本轮首拍玩家">★</span>' : '')}</span><span class="player-status${isActive ? ' active' : ''}">${esc(status)}</span></div><div class="player-stats"><span class="stat-coins">💰 <b>${esc(player.coins ?? 0)}</b>${deltaHtml}</span><span>🐱 ${esc(player.catScore ?? 0)} 分</span><span>总 ${esc(player.totalScore ?? 0)}</span></div>${wonHtml}</div>`;
    }).join('');

    renderHistory(game.roundHistory || []);
    $('logsList').innerHTML = (game.logs || []).slice(-30).reverse().map(line => `<div class="log-line">${esc(line)}</div>`).join('');
    renderChat(room.chat || [], $('gameChat'));

    // Hand
    const hand = game.myHand || [];
    const submitted = Boolean(mePlayer.submitted || game.mySubmittedCardId);
    const canSelect = (game.phase === 'DISCARD' || game.phase === 'STUFF') && !submitted;
    if (!hand.some(card => card.id === state.selectedCard) || !canSelect) state.selectedCard = null;
    $('handHint').textContent = canSelect
      ? (state.selectedCard ? '再次点击该牌或按 Enter 确认装袋' : '单击选牌 · 双击直接装袋')
      : (submitted && game.phase === 'STUFF' ? '已装袋，等待开拍' : `剩余 ${hand.length} 张`);
    $('handRow').innerHTML = hand.map(card => cardMarkup(card, true, '', '', '', canSelect, state.selectedCard === card.id)).join('');
    $('handRow').querySelectorAll('[data-card]').forEach(node => {
      node.onclick = () => {
        if (!canSelect) return;
        const cardId = node.dataset.card;
        if (state.selectedCard === cardId) {
          confirmSelectedCard(game.phase === 'DISCARD');
          return;
        }
        state.selectedCard = cardId;
        CatAudio.playCardFlip();
        renderGame(room, me);
      };
    });

    renderActions(room, me, mePlayer);

    // Round resolve audio & VFX climax
    if (game.phase === 'ROUND_RESOLVE' && (state.lastPhase !== 'ROUND_RESOLVE' || state.lastRound !== game.round)) {
      const summary = game.roundSummary || {};
      const center = tableCenter();
      const hadDogEvent = (game.sack || []).some(item => item.status === 'scared' || item.status === 'dog_cancel');
      if (hadDogEvent) {
        CatAudio.playDogBark();
        CatVFX.revealTrap(center.x, center.y);
      }
      if (summary.abandoned) {
        CatAudio.playTrapTrombone();
        CatVFX.revealTrap(center.x, center.y);
      } else if ((summary.netCats || 0) < 0) {
        CatAudio.playTrapTrombone();
        CatVFX.revealTrap(center.x, center.y);
      } else {
        CatAudio.playWinSack();
        if ((summary.netCats || 0) >= 8) {
          setTimeout(() => CatAudio.playCatMeow(), 220);
          CatVFX.revealEmerald(center.x, center.y);
        } else {
          CatVFX.gavelStrike(center.x, center.y, '#f6d67d');
        }
        if (summary.winnerId === me) CatVFX.coinBurst(center.x, center.y, 32);
      }
    }

    state.lastPhase = game.phase;
    state.lastRound = game.round;
    if (game.phase !== 'GAME_OVER') state.lastGameOver = false;
    if (game.phase === 'GAME_OVER') showGameOver(game);
    window.CatTutorial?.sync(game, me);
  }

  function confirmSelectedCard(isDiscard = false) {
    if (!state.selectedCard) return;
    gameAction({ type: isDiscard ? 'DISCARD_CARD' : 'STUFF_CARD', cardId: state.selectedCard });
    state.selectedCard = null;
    if (isDiscard) CatAudio.playCardFlip();
    else CatAudio.playSackStuff();
  }

  function renderActions(room, me, mePlayer) {
    const game = room.game;
    const dock = $('actionDock');

    if (game.phase === 'DISCARD' || game.phase === 'STUFF') {
      const discard = game.phase === 'DISCARD';
      const submitted = Boolean(mePlayer.submitted || game.mySubmittedCardId);
      dock.innerHTML = `<div class="action-head"><span class="action-title">${discard ? '请暗弃 1 张牌（本局不参与）' : submitted ? '✓ 已秘密装袋，等待其他玩家…' : '请暗选 1 张牌装入布袋'}</span><span class="action-sub">${discard ? '选牌后按 Enter 或点击确认' : submitted ? '你可以查看已现牌追踪准备接下来的竞价' : '单击选牌，再次点击或按 Enter 确认装袋'}</span></div>${!submitted ? `<div class="action-buttons"><button id="confirmCard" class="gold-button" ${state.selectedCard ? '' : 'disabled'}>${discard ? '确认弃牌' : '确认装袋'} <kbd>Enter</kbd></button></div>` : ''}`;
      $('confirmCard')?.addEventListener('click', () => confirmSelectedCard(discard));
    } else if (game.phase === 'AUCTION' && game.currentTurnId === me) {
      const coins = mePlayer.coins || 0;
      if (game.finalOffer) {
        const previewNet = computeLocalSackNet(game.sack || []);
        const canBuy = coins >= 1;
        dock.innerHTML = `<div class="action-head"><span class="action-title">✦ 独享终选 · 全部暗牌已翻开</span><span class="action-sub">本袋净猫分 <b>${previewNet >= 0 ? '+' : ''}${previewNet}</b> · 余额 ${coins} 💰</span></div><div class="bid-compact-row"><button class="gold-button quick-bid" id="finalBuyBtn" ${canBuy ? '' : 'disabled'}>以 1 金币买下整袋 <span>(1💰)</span> <kbd>Enter</kbd></button><button class="outline-button retreat-button" id="retreatBtn">放弃并弃置全袋 <kbd>P</kbd></button></div><div class="shortcut-hint">若放弃，本袋全部弃置；下轮不放撤退金币，首拍玩家不变。</div>`;
        $('finalBuyBtn')?.addEventListener('click', () => doBid(1, $('finalBuyBtn')));
        $('retreatBtn')?.addEventListener('click', () => doPass($('retreatBtn')));
        return;
      }

      const minBid = (game.highestBid || 0) + 1;
      const presets = [1, 2, 3].map(n => ({ label: `+${n}`, amount: (game.highestBid || 0) + n }));
      const showAllIn = coins >= minBid && !presets.some(p => p.amount === coins);
      const presetHtml = presets.map(p => `<button class="gold-button quick-bid" data-amount="${p.amount}" ${p.amount > coins ? 'disabled' : ''}>${p.label} <span>(${p.amount}💰)</span></button>`).join('')
        + (showAllIn ? `<button class="gold-button quick-bid all-in-btn" data-amount="${coins}">全压 <span>(${coins}💰)</span></button>` : '');

      dock.innerHTML = `<div class="action-head"><span class="action-title">轮到你竞价</span><span class="action-sub">当前最高 ${game.highestBid || 0} 💰 · 你的余额 <b>${coins} 💰</b></span></div><div class="bid-compact-row">${presetHtml}<button class="outline-button retreat-button" id="retreatBtn">${retreatLabel(game)} <kbd>P</kbd></button></div><div class="custom-bid compact"><span class="custom-bid-label">自选出价</span><button id="bidDown" aria-label="减少">−</button><span id="bidTarget">${Math.max(minBid, state.customBid)}</span><button id="bidUp" aria-label="增加">＋</button><button class="outline-button custom-submit" id="customBidBtn">确认出价 <kbd>Enter</kbd></button></div><div class="shortcut-hint">快捷键：<kbd>↑</kbd>/<kbd>+</kbd> 加价 · <kbd>↓</kbd>/<kbd>-</kbd> 减价 · <kbd>Enter</kbd> 出价 · <kbd>P</kbd> 撤退 · <kbd>Esc</kbd> 关弹窗</div>`;

      dock.querySelectorAll('.quick-bid').forEach(button => {
        button.onclick = () => doBid(Number(button.dataset.amount), button);
      });
      const updateBid = () => {
        const cantAfford = coins < minBid;
        state.customBid = cantAfford ? minBid : Math.max(minBid, Math.min(coins, state.customBid));
        $('bidTarget').textContent = cantAfford ? '金币不足' : `${state.customBid} 💰`;
        $('bidDown').disabled = cantAfford || state.customBid <= minBid;
        $('bidUp').disabled = cantAfford || state.customBid >= coins;
        $('customBidBtn').disabled = cantAfford || state.customBid > coins;
      };
      $('bidDown').onclick = () => { state.customBid--; CatAudio.playUi(); updateBid(); };
      $('bidUp').onclick = () => { state.customBid++; CatAudio.playUi(); updateBid(); };
      updateBid();
      $('customBidBtn').onclick = () => doBid(state.customBid, $('customBidBtn'));
      $('retreatBtn').onclick = () => doPass($('retreatBtn'));
    } else if (game.phase === 'AUCTION') {
      const nextSlot = (game.retreatSlots || []).find(item => !item.takenBy);
      const waitNote = game.finalOffer
        ? '全员未出价，等待最后一位玩家决定是否以 1 金币买下整袋…'
        : (nextSlot && nextSlot.amount > 0
            ? `轮到你时可加价竞拍，或撤退领取 +${nextSlot.amount} 💰。`
            : '轮到你时可加价竞拍或撤退。');
      dock.innerHTML = `<div class="action-head"><span class="action-title">${game.currentTurnId ? `等待 ${esc(room.players?.find(p => p.id === game.currentTurnId)?.name || '玩家')} 决定…` : '等待拍卖继续…'}</span><span class="action-sub">${esc(waitNote)}</span></div>`;
    } else if (game.phase === 'ROUND_RESOLVE') {
      const summary = game.roundSummary || {};
      const winnerAttr = !summary.abandoned && summary.winnerOpyUsername
        ? ` class="opy-ps-clickable inline-winner" data-opy-username="${esc(summary.winnerOpyUsername)}" data-opy-name="${esc(summary.winnerName || '玩家')}" title="点击查看 ${esc(summary.winnerName || '玩家')} 胜率"`
        : '';
      const headText = summary.abandoned
        ? '本轮流拍 · 袋中牌全部弃置'
        : `<span${winnerAttr}>${esc(summary.winnerName || '本轮结算')}${winnerAttr ? ' 📊' : ''}</span> 支付 ${esc(summary.paid ?? 0)} 💰 拍下布袋`;
      dock.innerHTML = `<div class="action-head"><span class="action-title">${headText}</span><span class="action-sub">净猫分 <b>${(summary.netCats ?? 0) >= 0 ? '+' : ''}${esc(summary.netCats ?? 0)}</b> · ${esc((summary.events || []).join(' / ') || '袋中牌已揭晓')}</span></div><div class="action-buttons"><button class="gold-button" id="nextRoundBtn">进入下一轮 → <kbd>Enter</kbd></button></div>`;
      $('nextRoundBtn').onclick = () => { CatAudio.playUi(); send('GAME_ACTION', { action: { type: 'NEXT_ROUND' } }); };
    } else {
      dock.innerHTML = '<div class="action-head"><span class="action-title">9 轮拍卖圆满结束</span><span class="action-sub">查看本局积分与胜率统计</span></div><div class="action-buttons"><button class="gold-button" id="reopenRankBtn">查看最终排名</button></div>';
      $('reopenRankBtn').onclick = () => showGameOver(game);
    }
  }

  function computeLocalSackNet(sack) {
    const cards = sack.map(s => s.card).filter(Boolean);
    const bigDogs = cards.filter(c => c.kind === 'big_dog');
    const smallDogs = cards.filter(c => c.kind === 'small_dog');
    const dogs = bigDogs.length + smallDogs.length;
    let scaredId = null;
    if (dogs === 1) {
      if (bigDogs.length === 1) {
        const pos = cards.filter(c => c.kind === 'cat').sort((a, b) => b.value - a.value);
        const neg = cards.filter(c => c.kind === 'bad_cat').sort((a, b) => b.value - a.value);
        scaredId = (pos[0] || neg[0])?.id || null;
      } else {
        const neg = cards.filter(c => c.kind === 'bad_cat').sort((a, b) => a.value - b.value);
        const pos = cards.filter(c => c.kind === 'cat').sort((a, b) => a.value - b.value);
        scaredId = (neg[0] || pos[0])?.id || null;
      }
    }
    return cards
      .filter(c => (c.kind === 'cat' || c.kind === 'bad_cat') && c.id !== scaredId)
      .reduce((sum, c) => sum + c.value, 0);
  }

  function doBid(amount, sourceBtn = null) {
    if (!Number.isInteger(amount) || amount < 1) return;
    send('GAME_ACTION', { action: { type: 'BID', amount } });
    CatAudio.playBid();
    const rect = sourceBtn?.getBoundingClientRect() || $('highestBid')?.getBoundingClientRect();
    if (rect) CatVFX.gavelStrike(rect.left + rect.width / 2, rect.top + rect.height / 2, '#f6d67d');
  }

  function doPass(sourceBtn = null) {
    const game = state.room?.game;
    const slot = (game?.retreatSlots || []).find(item => !item.takenBy);
    send('GAME_ACTION', { action: { type: 'PASS' } });
    if (slot && slot.amount > 0 && !game?.finalOffer) {
      CatAudio.playRetreatCoins();
      const rect = sourceBtn?.getBoundingClientRect();
      if (rect) CatVFX.coinBurst(rect.left + rect.width / 2, rect.top, 18 + slot.amount * 3);
    } else {
      CatAudio.playUi();
    }
  }

  function retreatLabel(game) {
    const slot = (game.retreatSlots || []).find(item => !item.takenBy);
    if (!slot) return '放弃本袋';
    return slot.amount > 0 ? `撤退领 +${slot.amount} 💰` : '撤退（+0 💰）';
  }

  function gameAction(action) {
    send('GAME_ACTION', { action });
  }

  function cardMarkup(card, revealed, owner, color, status, selectable = false, selected = false, isMineHidden = false, scaredBy = null) {
    if (!revealed || !card) {
      return `<div class="card sack-card ${selectable ? 'dimmed' : ''}${isMineHidden ? ' is-my-sack-card' : ''}" aria-label="袋中暗牌"><svg class="card-art" viewBox="0 0 100 140" role="img"><defs><linearGradient id="sackGrad" x2="0" y2="1"><stop stop-color="#8b6f43"/><stop offset=".55" stop-color="#584326"/><stop offset="1" stop-color="#2b2013"/></linearGradient></defs><rect x="2" y="2" width="96" height="136" rx="9" fill="url(#sackGrad)" stroke="#d9b769" stroke-width="1.5"/><path d="M22 46 Q50 32 78 46 L86 116 Q50 134 14 116Z" fill="#6b5434" stroke="#e4c780" stroke-width="2"/><path d="M23 52 Q50 64 77 52 M18 109 Q50 97 82 109 M50 44V124 M22 74L78 92 M78 72L22 94" fill="none" stroke="#b09158" stroke-width="1.8" opacity=".75"/><path d="M28 41 C38 30 62 30 72 41" fill="none" stroke="#f2d995" stroke-width="3.5" stroke-linecap="round"/><circle cx="50" cy="40" r="4" fill="#f3d685"/><text x="50" y="95" text-anchor="middle" fill="#f6df96" font-size="40" font-family="Georgia">?</text></svg><span class="owner-ribbon" style="--owner-color:${safeColor(color)}">${esc(owner || '袋中')}</span>${isMineHidden ? '<span class="mine-pill">你的暗牌</span>' : ''}</div>`;
    }
    const kind = String(card.kind || '').toLowerCase();
    const value = Number(card.value || 0);
    let type = 'positive';
    if (kind.includes('big')) type = 'bigDog';
    else if (kind.includes('small')) type = 'smallDog';
    else if (kind.includes('rabbit')) type = 'rabbit';
    else if (kind.includes('bad') || kind.includes('neg') || value < 0) type = 'negative';

    const artMap = {
      positive: 'assets/cat_pos.jpg',
      negative: 'assets/cat_neg.jpg',
      rabbit: 'assets/rabbit.jpg',
      bigDog: 'assets/big_dog.jpg',
      smallDog: 'assets/small_dog.jpg',
    };
    const label = card.label || (type === 'bigDog' ? '大狗' : type === 'smallDog' ? '小狗' : type === 'rabbit' ? '迷路兔子' : `${value > 0 ? '+' : ''}${value}`);
    const scoreText = type === 'positive' ? `+${value}` : type === 'negative' ? `${value}` : type === 'rabbit' ? '0' : (type === 'bigDog' ? '大狗' : '小狗');
    const effectText = type === 'positive'
      ? label
      : type === 'negative'
        ? label
        : type === 'rabbit'
          ? '0分 · 障眼法'
          : type === 'bigDog'
            ? '吓最高正猫/次−5'
            : '吓最惨负猫/次+3';

    let statusLabel = '';
    if (status === 'scared') statusLabel = scaredBy === 'small_dog' ? '小狗吓跑!' : '大狗吓跑!';
    else if (status === 'dog_cancel') statusLabel = '互咬退场!';
    else if (status === 'dog_used') statusLabel = '已出击!';
    else if (status === 'rabbit') statusLabel = '0分路过';

    const struckClass = status === 'scared' || status === 'dog_cancel' ? ' scared is-cancelled' : '';
    const dogUsedClass = status === 'dog_used' ? ' dog-used' : '';
    const keptClass = status === 'kept' ? ' kept' : '';

    return `<div class="card animal-card card-type-${type} ${selected ? 'selected' : ''} ${selectable && !selected ? 'dimmed' : ''}${struckClass}${dogUsedClass}${keptClass}" ${selectable ? `data-card="${esc(card.id)}"` : ''}><div class="card-img-wrap"><img class="card-img" src="${artMap[type]}" alt="${esc(label)}" loading="eager" draggable="false" /><span class="card-score-pill">${esc(scoreText)}</span></div><div class="card-meta"><strong class="card-title-sm">${type === 'positive' || type === 'negative' ? esc(scoreText) + ' 分' : esc(scoreText)}</strong><span class="card-effect">${esc(effectText)}</span></div>${owner ? `<span class="owner-ribbon" style="--owner-color:${safeColor(color)}">${esc(owner)}</span>` : ''}${status === 'scared' || status === 'dog_cancel' ? '<span class="cancel-slash" aria-hidden="true"></span>' : ''}${statusLabel ? `<span class="stamp stamp-${esc(status)}">${statusLabel}</span>` : ''}</div>`;
  }

  function renderChat(messages, node) {
    node.innerHTML = messages.slice(-40).map(message => `<div class="chat-line"><b>${esc(typeof message === 'string' ? '系统' : message.name || '玩家')}</b>${esc(typeof message === 'string' ? message : message.text || '')}</div>`).join('');
    node.scrollTop = node.scrollHeight;
  }

  function showRules() {
    $('modalContent').innerHTML = `<div class="eyebrow">OFFICIAL RULES · DIE KATZE IM SACK</div><h2>30 秒看懂袋中猫（官方标准规则）</h2><p class="modal-copy">每人手持 10 张相同动物牌（起始 <b>15 金币</b>），开局系统随机暗弃 1 张（剩 9 张打 9 轮）。3 人局自动加入「神秘牌手」暗牌堆使每轮布袋共 4 张牌。每轮翻开首张牌后竞拍；每次有人撤退领走递增金币并翻开下 1 张牌，直至仅剩 1 人拍下整袋。</p><div class="rules-grid"><div class="rule-card">🐱<b>幸运猫 +3/+5/+8/+11/+15</b><p>正分猫计入你的猫牌分。</p></div><div class="rule-card">🐈‍⬛<b>黑猫 −5 / −8</b><p>负分猫会拉低你的猫牌分。</p></div><div class="rule-card">🐇<b>兔子 0</b><p>纯障眼法，0 分且不会被狗吓跑。</p></div><div class="rule-card">🐕<b>大狗（仅 1 只）</b><p>吓跑最高正分猫；若袋中无正分猫，则吓跑最小负分猫（−5 优先于 −8）。</p></div><div class="rule-card">🐶<b>小狗（仅 1 只）</b><p>吓跑最惨负分猫（−8 优先于 −5）；若袋中无负分猫，则吓跑最低正分猫（如 +3）。</p></div><div class="rule-card">🐕🐕<b>多狗互咬</b><p>袋中出现 2 只及以上狗（无论大小）时互相追打退场，所有猫安全留下。</p></div></div><p class="modal-copy"><b>撤退金币：</b>3 人局 +3/+6；4 人局 +2/+4/+6；5 人局 +2/+3/+4/+6。<br><b>全员未出价特例：</b>若前 N−1 人均未出价撤退，则翻开袋中全部暗牌，最后 1 人可选择 <b>1 金币买下整袋</b> 或 <b>放弃流拍</b>（流拍则弃置全袋，下轮不设撤退金币且首拍不变）。<br><b>终局计分：</b>最终得分 = 猫牌分 + 剩余金币；若总分相同，<b>猫牌分更高者获胜</b>！</p>`;
    openModal();
  }

  function showGameOver(game) {
    if ($('modalBackdrop').classList.contains('hidden') || !$('modalContent').dataset.gameover) CatAudio.playGameOver();
    $('modalContent').dataset.gameover = 'true';
    const rankings = game.rankings || [];
    const ordered = [...rankings].sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0) || (b.catScore || 0) - (a.catScore || 0));
    const isHost = state.room?.hostId === state.clientId;
    $('modalContent').innerHTML = `<div class="eyebrow">GAME COMPLETE</div><h2>本局名次</h2><p class="modal-copy podium-note">最终计分 = 猫牌分 + 剩余金币（同分时猫牌分更高者胜出）</p><div class="podium">${ordered.map((p, i) => {
      const opyAttr = opyPlayerAttrs(p);
      const medal = p.isWinner ? '🥇' : (['🥇', '🥈', '🥉'][i] || '✦');
      return `<div class="podium-place${p.isWinner ? ' is-winner' : ''}${opyAttr ? ' opy-ps-clickable' : ''}"${opyAttr}><span>${medal}</span><strong>${esc(p.name)}${opyAttr ? ' <span class="opy-stat-hint">📊</span>' : ''}</strong><small>猫牌 ${esc(p.catScore ?? 0)} + 金币 ${esc(p.coins ?? 0)} = <b>${esc(p.totalScore ?? 0)} 分</b></small></div>`;
    }).join('')}</div><div class="modal-actions"><button class="gold-button" id="returnWaiting" ${isHost ? '' : 'disabled'}>${isHost ? '返回候场室' : '等待房主返回'}</button><button class="outline-button" id="leaveGame">离开房间</button></div>`;
    $('returnWaiting').onclick = () => { $('modalContent').dataset.gameover = ''; closeModal(); send('RETURN_TO_WAITING'); };
    $('leaveGame').onclick = () => { $('modalContent').dataset.gameover = ''; closeModal(); send('LEAVE_ROOM'); };
    if (!state.lastGameOver) { CatVFX.celebrate(); state.lastGameOver = true; }
    openModal();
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

  function joinRoom() {
    const code = $('roomCodeInput').value.trim().toUpperCase();
    if (code.length !== 4) return toast('请输入四位房间码');
    const name = saveName();
    send('JOIN_ROOM', { name, code });
  }

  function sendChat(input) {
    const text = input.value.trim();
    if (text) {
      send('CHAT', { text });
      input.value = '';
    }
  }

  function switchFeedTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.feed-tabs button').forEach(item => {
      item.classList.toggle('active', item.dataset.tab === tab);
    });
    ['history', 'logs', 'chat'].forEach(name => {
      $(`${name}Tab`)?.classList.toggle('hidden', name !== tab);
    });
  }

  // Keyboard shortcuts: Esc, P, +/ArrowUp, -/ArrowDown, Enter
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('modalBackdrop').classList.contains('hidden')) {
        event.preventDefault();
        closeModal();
      }
      return;
    }
    const target = event.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
      return;
    }
    if (state.currentView !== 'gameView' || !$('modalBackdrop').classList.contains('hidden')) return;
    const game = state.room?.game;
    if (!game) return;
    const me = state.room.meId || state.room.players?.find(p => p.id === state.clientId)?.id;

    if (game.phase === 'STUFF' || game.phase === 'DISCARD') {
      if (event.key === 'Enter' && state.selectedCard) {
        event.preventDefault();
        confirmSelectedCard(game.phase === 'DISCARD');
      }
      return;
    }

    if (game.phase === 'ROUND_RESOLVE') {
      if (event.key === 'Enter') {
        event.preventDefault();
        $('nextRoundBtn')?.click();
      }
      return;
    }

    if (game.phase === 'AUCTION' && game.currentTurnId === me) {
      const k = event.key;
      if (k === 'p' || k === 'P') {
        event.preventDefault();
        $('retreatBtn')?.click();
      } else if (k === 'ArrowUp' || k === '+' || k === '=') {
        event.preventDefault();
        $('bidUp')?.click();
      } else if (k === 'ArrowDown' || k === '-' || k === '_') {
        event.preventDefault();
        $('bidDown')?.click();
      } else if (k === 'Enter') {
        event.preventDefault();
        if (game.finalOffer) $('finalBuyBtn')?.click();
        else $('customBidBtn')?.click();
      }
    }
  });

  $('createBtn').onclick = () => { const name = saveName(); send('CREATE_ROOM', { name }); };
  $('joinBtn').onclick = joinRoom;
  $('roomCodeInput').oninput = event => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  };
  $('refreshRooms').onclick = () => send('LIST_ROOMS');
  $('addBotBtn').onclick = () => send('ADD_BOT');
  $('startBtn').onclick = () => send('START_GAME');
  $('leaveWaiting').onclick = () => send('LEAVE_ROOM');
  $('copyInvite').onclick = async () => {
    const invite = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room?.code || '')}`;
    try {
      await navigator.clipboard.writeText(invite);
    } catch {
      const field = document.createElement('textarea');
      field.value = invite;
      document.body.append(field);
      field.select();
      document.execCommand('copy');
      field.remove();
    }
    toast('邀请链接已复制');
  };
  $('waitingChatForm').onsubmit = event => { event.preventDefault(); sendChat($('waitingChatInput')); };
  $('gameChatForm').onsubmit = event => { event.preventDefault(); sendChat($('gameChatInput')); };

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
  $('rulesBtn').onclick = showRules;
  $('modalClose').onclick = closeModal;
  $('modalBackdrop').onclick = event => { if (event.target === $('modalBackdrop')) closeModal(); };
  $('soundBtn').onclick = () => {
    const muted = CatAudio.toggleMute();
    $('soundBtn').innerHTML = `${muted ? '♫̸' : '♫'} <span>音效${muted ? '关' : '开'}</span>`;
    if (!muted) CatAudio.playUi();
  };
  {
    const muted = CatAudio.isMuted();
    $('soundBtn').innerHTML = `${muted ? '♫̸' : '♫'} <span>音效${muted ? '关' : '开'}</span>`;
  }
  document.querySelectorAll('.feed-tabs button').forEach(button => {
    button.onclick = () => {
      CatAudio.playUi();
      switchFeedTab(button.dataset.tab);
    };
  });

  hydratePlatformProfile();
  connect();
})();
