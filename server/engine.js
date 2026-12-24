const { STARTING_COINS, createPlayerDeck, getRetreatTrack } = require('./data');

function createGameState(inputPlayers) {
  if (!Array.isArray(inputPlayers) || inputPlayers.length < 3 || inputPlayers.length > 5) throw new Error('PLAYER_COUNT');
  const players = inputPlayers.map((p) => {
    const deck = createPlayerDeck(p.id);
    const dropIndex = Math.floor(Math.random() * deck.length);
    const [discardedCard] = deck.splice(dropIndex, 1);
    const isBot = Boolean(p.isBot || p.bot);
    return {
      id: p.id,
      name: p.name,
      seat: p.seat,
      color: p.color,
      isBot,
      opyUsername: isBot ? '' : (p.opyUsername || p.username || ''),
      coins: STARTING_COINS,
      hand: deck,
      discardedCard,
      wonCards: [],
      submittedCardId: null,
      passed: false,
      passedReward: 0,
    };
  });
  let virtualDeck = [];
  const hasVirtualPlayer = players.length === 3;
  if (hasVirtualPlayer) {
    virtualDeck = createPlayerDeck('virtual');
    virtualDeck.splice(Math.floor(Math.random() * virtualDeck.length), 1);
    for (let i = virtualDeck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [virtualDeck[i], virtualDeck[j]] = [virtualDeck[j], virtualDeck[i]];
    }
  }
  const intro = hasVirtualPlayer
    ? '3 人局已自动加入「神秘牌手」（虚拟玩家）！每人已随机暗弃 1 张牌，请选 1 张牌装入布袋。'
    : '拍卖会开始！每人已随机暗弃 1 张牌，请选 1 张牌装入布袋。';
  return { phase: 'STUFF', round: 1, totalRounds: 9, actionSeq: 1, startPlayerId: players[0].id, players, hasVirtualPlayer, virtualDeck, sack: [], retreatSlots: [], highestBid: 0, highestBidderId: null, currentTurnId: null, roundSummary: null, rankings: null, logs: [intro] };
}

function resolveSack(sackEntries) {
  const entries = sackEntries.map((entry) => ({ ...entry, status: 'pending' }));
  const bigDogs = entries.filter((e) => e.kind === 'big_dog'), smallDogs = entries.filter((e) => e.kind === 'small_dog');
  const dogs = [...bigDogs, ...smallDogs];
  let message = '';
  if (dogs.length >= 2) {
    dogs.forEach((dog) => { dog.status = 'dog_cancel'; });
    message = '袋中出现多只狗互相追打退场，所有猫安全留下！';
  } else if (bigDogs.length === 1 || smallDogs.length === 1) {
    const big = bigDogs.length === 1;
    const candidate = entries
      .filter((e) => (big ? e.kind === 'cat' : e.kind === 'bad_cat'))
      .sort((a, b) => (big ? b.value - a.value : a.value - b.value))[0];
    dogs[0].status = 'dog_used';
    if (candidate) candidate.status = 'scared';
    message = candidate
      ? `${big ? '大狗' : '小狗'}出现，吓跑了${candidate.label}！`
      : `${big ? '大狗' : '小狗'}出现，但袋中没有${big ? '正分' : '负分'}猫。`;
  }
  for (const entry of entries) if (entry.kind === 'rabbit') entry.status = 'rabbit';
  const keptCats = entries.filter((e) => (e.kind === 'cat' || e.kind === 'bad_cat') && e.status === 'pending').map((e) => ({ ...e, status: 'kept' }));
  for (const entry of entries) if (entry.status === 'pending') entry.status = 'kept';
  const netCats = keptCats.reduce((sum, card) => sum + card.value, 0);
  return { entries, keptCats, netCats, events: message ? [message] : [] };
}

function clockwisePlayers(game, fromId) {
  const index = game.players.findIndex((p) => p.id === fromId);
  return Array.from({ length: game.players.length }, (_, offset) => game.players[(index + offset + game.players.length) % game.players.length]);
}
function nextEligible(game, fromId, predicate = (p) => !p.passed) {
  return clockwisePlayers(game, fromId).find((p) => predicate(p) && p.id !== fromId) || null;
}
function finishAuction(game, winner) {
  winner.coins -= game.highestBid;
  for (const entry of game.sack) entry.revealed = true;
  const result = resolveSack(game.sack.map((entry) => entry.card));
  game.sack.forEach((entry, idx) => { entry.status = result.entries[idx]?.status || 'kept'; });
  winner.wonCards.push(...result.keptCats);
  game.roundSummary = {
    winnerId: winner.id,
    winnerName: winner.name,
    winnerOpyUsername: winner.isBot ? '' : (winner.opyUsername || ''),
    bid: game.highestBid,
    paid: game.highestBid,
    ...result,
  };
  game.logs = game.logs || [];
  const keptText = result.keptCats.length
    ? result.keptCats.map((c) => `${c.label}(${c.value > 0 ? '+' : ''}${c.value})`).join('、')
    : '无留存猫牌';
  game.logs.push(`第 ${game.round} 轮：${winner.name} 以 ${game.highestBid} 金币拍下布袋，收入【${keptText}】（净分 ${result.netCats >= 0 ? '+' : ''}${result.netCats}）`);
  for (const ev of result.events) game.logs.push(ev);
  game.startPlayerId = winner.id;
  game.phase = 'ROUND_RESOLVE';
  game.currentTurnId = null;
}

function handleAction(game, playerId, action) {
  if (!game || !action) return false;
  const player = game.players.find((p) => p.id === playerId);
  if (!player) return false;
  if (game.phase === 'DISCARD' && action.type === 'DISCARD_CARD') {
    const index = player.hand.findIndex((c) => c.id === action.cardId);
    if (index < 0 || player.hand.length !== 10) return false;
    player.hand.splice(index, 1);
    if (game.players.every((p) => p.hand.length === 9)) game.phase = 'STUFF';
  } else if (game.phase === 'STUFF' && action.type === 'STUFF_CARD') {
    const card = player.hand.find((c) => c.id === action.cardId);
    if (!card || player.submittedCardId) return false;
    player.hand = player.hand.filter((c) => c.id !== card.id);
    player.submittedCardId = card.id;
    player.submittedCard = card;
    if (game.players.every((p) => p.submittedCardId)) {
      const playerEntries = clockwisePlayers(game, game.startPlayerId).map((p) => ({ playerId: p.id, card: p.submittedCard, revealed: false }));
      for (let i = playerEntries.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [playerEntries[i], playerEntries[j]] = [playerEntries[j], playerEntries[i]];
      }
      if (game.hasVirtualPlayer && game.virtualDeck?.length) {
        const vCard = game.virtualDeck.pop();
        game.sack = [{ playerId: 'virtual', card: vCard, revealed: true }, ...playerEntries];
      } else {
        game.sack = playerEntries;
        if (game.sack.length) game.sack[0].revealed = true;
      }
      game.retreatSlots = getRetreatTrack(game.players.length).map((amount) => ({ amount, claimed: false, takenBy: null, takenByName: null }));
      game.highestBid = 0; game.highestBidderId = null; game.currentTurnId = game.startPlayerId; game.phase = 'AUCTION';
      (game.logs = game.logs || []).push(game.hasVirtualPlayer ? `第 ${game.round} 轮装袋完成（共 4 张含神秘牌手），已翻开首张牌，开始竞拍！` : `第 ${game.round} 轮装袋完成，已翻开首张牌，开始竞拍！`);
    }
  } else if (game.phase === 'AUCTION' && game.currentTurnId === playerId && !player.passed && action.type === 'BID') {
    if (!Number.isInteger(action.amount) || action.amount <= game.highestBid || action.amount > player.coins) return false;
    game.highestBid = action.amount; game.highestBidderId = playerId;
    (game.logs = game.logs || []).push(`${player.name} 出价 ${action.amount} 金币`);
    const next = nextEligible(game, playerId);
    if (next) game.currentTurnId = next.id;
  } else if (game.phase === 'AUCTION' && game.currentTurnId === playerId && !player.passed && action.type === 'PASS') {
    player.passed = true;
    const slot = game.retreatSlots.find((s) => !s.claimed);
    if (slot) { slot.claimed = true; slot.takenBy = player.id; slot.takenByName = player.name; player.coins += slot.amount; player.passedReward = slot.amount; (game.logs = game.logs || []).push(`${player.name} 撤退并领走 +${slot.amount} 金币`); }
    else { (game.logs = game.logs || []).push(`${player.name} 撤退`); }
    const remaining = game.players.filter((p) => !p.passed);
    if (remaining.length === 1) finishAuction(game, remaining[0]);
    else if (remaining.length === 0) finishAuction(game, player);
    else {
      const nextCard = game.sack.find((entry) => !entry.revealed);
      if (nextCard) nextCard.revealed = true;
      game.currentTurnId = nextEligible(game, playerId)?.id || remaining[0].id;
    }
  } else if (game.phase === 'ROUND_RESOLVE' && action.type === 'NEXT_ROUND') {
    if (game.round >= game.totalRounds) {
      game.phase = 'GAME_OVER';
      const sorted = game.players
        .map((p) => ({
          id: p.id,
          name: p.name,
          opyUsername: p.isBot ? '' : (p.opyUsername || ''),
          isBot: Boolean(p.isBot),
          color: p.color,
          catScore: p.wonCards.reduce((sum, c) => sum + c.value, 0),
          coins: p.coins,
          wonCards: p.wonCards.map((c) => ({ ...c })),
        }))
        .map((p) => ({ ...p, totalScore: p.catScore + p.coins }))
        .sort((a, b) => b.totalScore - a.totalScore || b.coins - a.coins);
      const topScore = sorted[0]?.totalScore;
      const topCoins = sorted[0]?.coins;
      game.rankings = sorted.map((r) => ({
        ...r,
        isWinner: r.totalScore === topScore && r.coins === topCoins,
      }));
    } else {
      game.round++;
      for (const p of game.players) { p.submittedCardId = null; p.submittedCard = null; p.passed = false; p.passedReward = 0; }
      game.sack = []; game.retreatSlots = []; game.highestBid = 0; game.highestBidderId = null; game.roundSummary = null; game.phase = 'STUFF';
    }
  } else return false;
  game.actionSeq++;
  return true;
}

function buildClientView(game, viewerId) {
  if (!game) return null;
  const viewer = game.players.find((p) => p.id === viewerId);
  const playerMap = new Map(game.players.map((p) => [p.id, p]));
  return {
    phase: game.phase,
    round: game.round,
    totalRounds: game.totalRounds,
    actionSeq: game.actionSeq,
    startPlayerId: game.startPlayerId,
    myHand: viewer ? viewer.hand.map((c) => ({ ...c })) : [],
    mySubmittedCardId: viewer ? (viewer.submittedCardId || null) : null,
    logs: (game.logs || []).slice(-30),
    players: game.players.map((p) => {
      const catScore = p.wonCards.reduce((sum, c) => sum + c.value, 0);
      const submitted = game.phase === 'DISCARD' ? p.hand.length < 10 : Boolean(p.submittedCardId);
      return {
        id: p.id,
        name: p.name,
        opyUsername: p.isBot ? '' : (p.opyUsername || ''),
        isBot: Boolean(p.isBot),
        color: p.color,
        coins: p.coins,
        catScore,
        totalScore: catScore + p.coins,
        wonCards: p.wonCards.map((c) => ({ ...c })),
        handCount: p.hand.length,
        submitted,
        myHand: p.id === viewerId ? p.hand.map((c) => ({ ...c })) : undefined,
        submittedCardId: p.id === viewerId ? p.submittedCardId : undefined,
        passed: p.passed,
        passedReward: p.passedReward,
      };
    }),
    sack: game.sack.map((entry) => {
      const isVirtual = entry.playerId === 'virtual';
      const owner = isVirtual ? null : playerMap.get(entry.playerId);
      return {
        playerId: entry.playerId,
        ownerId: entry.playerId,
        ownerName: isVirtual ? '神秘牌手' : (owner?.name || '玩家'),
        ownerColor: isVirtual ? '#a78bfa' : (owner?.color || '#d5b45e'),
        revealed: entry.revealed,
        status: entry.status || undefined,
        card: entry.revealed ? { ...entry.card } : null,
      };
    }),
    retreatSlots: game.retreatSlots.map((s) => ({
      amount: s.amount,
      claimed: Boolean(s.claimed),
      takenBy: s.takenBy || null,
      takenByName: s.takenByName || null,
    })),
    highestBid: game.highestBid,
    highestBidderId: game.highestBidderId,
    currentTurnId: game.currentTurnId,
    roundSummary: game.roundSummary,
    rankings: game.rankings
      ? game.rankings.map((r) => ({
          id: r.id,
          name: r.name,
          opyUsername: r.isBot ? '' : (r.opyUsername || ''),
          isBot: Boolean(r.isBot),
          isWinner: Boolean(r.isWinner),
          color: r.color,
          catScore: r.catScore,
          coins: r.coins,
          totalScore: r.totalScore,
          wonCards: (r.wonCards || []).map((c) => ({ ...c })),
        }))
      : null,
  };
}

function decideBotAction(game, botId) {
  const player = game.players.find((p) => p.id === botId);
  if (!player) return null;
  if (game.phase === 'DISCARD') {
    if (player.hand.length !== 10) return null;
    const preferred = player.hand.filter((c) => c.kind === 'rabbit' || c.kind === 'bad_cat').sort((a, b) => a.value - b.value)[0];
    return { type: 'DISCARD_CARD', cardId: (preferred || player.hand[Math.random() * player.hand.length | 0]).id };
  }
  if (game.phase === 'STUFF') {
    if (player.submittedCardId) return null;
    const card = player.hand[Math.random() * player.hand.length | 0];
    return card && { type: 'STUFF_CARD', cardId: card.id };
  }
  if (game.phase === 'AUCTION' && game.currentTurnId === botId) {
    const known = game.sack
      .filter((e) => e.revealed || e.playerId === botId)
      .map((e) => e.card)
      .filter(Boolean);
    const hiddenCount = Math.max(0, game.sack.length - known.length);
    const knownNet = resolveSack(known).netCats;
    const expected = knownNet + hiddenCount * 2.2;
    const reward = game.retreatSlots.find((s) => !s.claimed)?.amount || 0;
    const nextBid = game.highestBid + 1;
    if (expected > nextBid + reward * 0.75 && nextBid <= player.coins) return { type: 'BID', amount: nextBid };
    return { type: 'PASS' };
  }
  return null;
}

module.exports = { createGameState, resolveSack, handleAction, buildClientView, decideBotAction };
