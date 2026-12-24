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
      submittedCard: null,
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
  return {
    phase: 'STUFF',
    round: 1,
    totalRounds: 9,
    actionSeq: 1,
    startPlayerId: players[0].id,
    players,
    hasVirtualPlayer,
    virtualDeck,
    sack: [],
    retreatSlots: [],
    highestBid: 0,
    highestBidderId: null,
    currentTurnId: null,
    finalOffer: false,
    noRetreatNextRound: false,
    noRetreatThisRound: false,
    roundSummary: null,
    roundHistory: [],
    rankings: null,
    logs: [intro],
  };
}

/**
 * Official Cat in the Sack (Felix / Felicity / Filou) dog & cat resolution:
 * - 2+ dogs (any combination): dogs chase each other away; NO cats are removed.
 * - Exactly 1 Big Dog: chases the highest-value positive cat; if there are no positive cats,
 *   chases the lowest-valued negative cat (-5 before -8, i.e. numerically highest cat value).
 * - Exactly 1 Small Dog: chases the worst/highest negative cat (-8 before -5); if there are no
 *   negative cats, chases the lowest-valued positive cat (+3 before +15, i.e. numerically lowest cat value).
 * - Rabbits (value 0) are never chased by dogs and score 0.
 */
function resolveSack(sackEntries) {
  const entries = sackEntries.map((entry) => ({ ...entry, status: 'pending', scaredBy: null }));
  const bigDogs = entries.filter((e) => e.kind === 'big_dog');
  const smallDogs = entries.filter((e) => e.kind === 'small_dog');
  const dogs = [...bigDogs, ...smallDogs];
  let message = '';

  if (dogs.length >= 2) {
    dogs.forEach((dog) => { dog.status = 'dog_cancel'; });
    message = '袋中出现多只狗互相追打退场，所有猫安全留下！';
  } else if (bigDogs.length === 1) {
    dogs[0].status = 'dog_used';
    const posCats = entries.filter((e) => e.kind === 'cat').sort((a, b) => b.value - a.value);
    const negCats = entries.filter((e) => e.kind === 'bad_cat').sort((a, b) => b.value - a.value);
    const candidate = posCats[0] || negCats[0] || null;
    if (candidate) {
      candidate.status = 'scared';
      candidate.scaredBy = 'big_dog';
      const valText = candidate.value > 0 ? `+${candidate.value}` : `${candidate.value}`;
      message = candidate.kind === 'cat'
        ? `大狗出现，吓跑了最高正分猫「${candidate.label} (${valText})」！`
        : `大狗出现（袋中无正分猫），吓跑了「${candidate.label} (${valText})」！`;
    } else {
      message = '大狗出现，但袋中没有任何猫牌。';
    }
  } else if (smallDogs.length === 1) {
    dogs[0].status = 'dog_used';
    const negCats = entries.filter((e) => e.kind === 'bad_cat').sort((a, b) => a.value - b.value);
    const posCats = entries.filter((e) => e.kind === 'cat').sort((a, b) => a.value - b.value);
    const candidate = negCats[0] || posCats[0] || null;
    if (candidate) {
      candidate.status = 'scared';
      candidate.scaredBy = 'small_dog';
      const valText = candidate.value > 0 ? `+${candidate.value}` : `${candidate.value}`;
      message = candidate.kind === 'bad_cat'
        ? `小狗出现，吓跑了最惨负分猫「${candidate.label} (${valText})」！`
        : `小狗出现（袋中无负分猫），吓跑了最低正分猫「${candidate.label} (${valText})」！`;
    } else {
      message = '小狗出现，但袋中没有任何猫牌。';
    }
  }

  for (const entry of entries) {
    if (entry.kind === 'rabbit') entry.status = 'rabbit';
  }
  const keptCats = entries
    .filter((e) => (e.kind === 'cat' || e.kind === 'bad_cat') && e.status === 'pending')
    .map((e) => ({ ...e, status: 'kept' }));
  for (const entry of entries) {
    if (entry.status === 'pending') entry.status = 'kept';
  }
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

function recordRoundHistory(game, summary) {
  game.roundHistory = game.roundHistory || [];
  const playerMap = new Map(game.players.map((p) => [p.id, p]));
  game.roundHistory.push({
    round: game.round,
    winnerId: summary.winnerId || null,
    winnerName: summary.winnerName || '流拍弃置',
    winnerColor: summary.winnerId ? (playerMap.get(summary.winnerId)?.color || '#e8c16c') : '#9aa99c',
    abandoned: Boolean(summary.abandoned),
    bid: summary.bid || 0,
    netCats: summary.netCats || 0,
    cards: game.sack.map((e) => {
      const isVirtual = e.playerId === 'virtual';
      const owner = isVirtual ? null : playerMap.get(e.playerId);
      return {
        kind: e.card.kind,
        value: e.card.value,
        label: e.card.label,
        ownerId: e.playerId,
        ownerName: isVirtual ? '神秘牌手' : (owner?.name || '玩家'),
        ownerColor: isVirtual ? '#a78bfa' : (owner?.color || '#d5b45e'),
        status: e.status || 'kept',
      };
    }),
  });
}

function finishAuction(game, winner) {
  winner.coins -= game.highestBid;
  for (const entry of game.sack) entry.revealed = true;
  const result = resolveSack(game.sack.map((entry) => entry.card));
  game.sack.forEach((entry, idx) => {
    entry.status = result.entries[idx]?.status || 'kept';
    entry.scaredBy = result.entries[idx]?.scaredBy || null;
  });
  winner.wonCards.push(...result.keptCats);
  game.roundSummary = {
    winnerId: winner.id,
    winnerName: winner.name,
    winnerOpyUsername: winner.isBot ? '' : (winner.opyUsername || ''),
    abandoned: false,
    bid: game.highestBid,
    paid: game.highestBid,
    ...result,
  };
  recordRoundHistory(game, game.roundSummary);
  game.logs = game.logs || [];
  const keptText = result.keptCats.length
    ? result.keptCats.map((c) => `${c.label}(${c.value > 0 ? '+' : ''}${c.value})`).join('、')
    : '无留存猫牌';
  game.logs.push(`第 ${game.round} 轮：${winner.name} 以 ${game.highestBid} 金币拍下布袋，收入【${keptText}】（净分 ${result.netCats >= 0 ? '+' : ''}${result.netCats}）`);
  for (const ev of result.events) game.logs.push(ev);
  game.startPlayerId = winner.id;
  game.noRetreatNextRound = false;
  game.finalOffer = false;
  game.phase = 'ROUND_RESOLVE';
  game.currentTurnId = null;
}

function finishAbandonedAuction(game) {
  for (const entry of game.sack) entry.revealed = true;
  const result = resolveSack(game.sack.map((entry) => entry.card));
  game.sack.forEach((entry, idx) => {
    entry.status = result.entries[idx]?.status || 'kept';
    entry.scaredBy = result.entries[idx]?.scaredBy || null;
  });
  const abandonEvent = '全员放弃竞拍，本轮袋中牌全部弃置！下轮不设撤退金币，首拍玩家不变。';
  game.roundSummary = {
    winnerId: null,
    winnerName: '全员放弃 · 本袋流拍',
    winnerOpyUsername: '',
    abandoned: true,
    bid: 0,
    paid: 0,
    ...result,
    events: [...result.events, abandonEvent],
  };
  recordRoundHistory(game, game.roundSummary);
  game.logs = game.logs || [];
  game.logs.push(`第 ${game.round} 轮：${abandonEvent}`);
  game.noRetreatNextRound = true;
  game.finalOffer = false;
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
      const playerEntries = clockwisePlayers(game, game.startPlayerId).map((p) => ({
        playerId: p.id,
        card: p.submittedCard,
        revealed: false,
      }));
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
      game.noRetreatThisRound = Boolean(game.noRetreatNextRound);
      game.noRetreatNextRound = false;
      game.finalOffer = false;
      game.retreatSlots = getRetreatTrack(game.players.length).map((amount) => ({
        amount: game.noRetreatThisRound ? 0 : amount,
        claimed: false,
        takenBy: null,
        takenByName: null,
      }));
      game.highestBid = 0;
      game.highestBidderId = null;
      game.currentTurnId = game.startPlayerId;
      game.phase = 'AUCTION';
      const noRetreatNote = game.noRetreatThisRound ? '（因上轮流拍，本轮无撤退金币）' : '';
      (game.logs = game.logs || []).push(
        game.hasVirtualPlayer
          ? `第 ${game.round} 轮装袋完成（共 4 张含神秘牌手），已翻开首张牌，开始竞拍！${noRetreatNote}`
          : `第 ${game.round} 轮装袋完成，已翻开首张牌，开始竞拍！${noRetreatNote}`
      );
    }
  } else if (game.phase === 'AUCTION' && game.currentTurnId === playerId && !player.passed && action.type === 'BID') {
    if (!Number.isInteger(action.amount) || action.amount < 1 || action.amount <= game.highestBid || action.amount > player.coins) {
      return false;
    }
    game.highestBid = action.amount;
    game.highestBidderId = playerId;
    (game.logs = game.logs || []).push(`${player.name} 出价 ${action.amount} 金币`);
    const remaining = game.players.filter((p) => !p.passed);
    if (remaining.length === 1) {
      finishAuction(game, player);
    } else {
      const next = nextEligible(game, playerId);
      if (next) game.currentTurnId = next.id;
      else finishAuction(game, player);
    }
  } else if (game.phase === 'AUCTION' && game.currentTurnId === playerId && !player.passed && action.type === 'PASS') {
    // The current highest bidder cannot pass on their own winning bid
    if (game.highestBidderId === playerId) return false;
    player.passed = true;
    const slot = game.retreatSlots.find((s) => !s.claimed);
    if (slot) {
      slot.claimed = true;
      slot.takenBy = player.id;
      slot.takenByName = player.name;
      player.coins += slot.amount;
      player.passedReward = slot.amount;
      (game.logs = game.logs || []).push(
        slot.amount > 0
          ? `${player.name} 撤退并领走 +${slot.amount} 金币`
          : `${player.name} 撤退（本轮无撤退金币）`
      );
    } else {
      (game.logs = game.logs || []).push(`${player.name} 放弃买下本袋`);
    }

    const remaining = game.players.filter((p) => !p.passed);
    if (remaining.length === 1) {
      if (game.highestBid > 0) {
        finishAuction(game, remaining[0]);
      } else {
        // Official all-but-last-pass rule: reveal ALL remaining cards so the last player
        // can inspect the entire sack and either buy it for 1 coin or pass to discard all cards.
        for (const entry of game.sack) entry.revealed = true;
        game.finalOffer = true;
        game.currentTurnId = remaining[0].id;
        (game.logs = game.logs || []).push(
          `其余玩家均未出价撤退！袋中所有牌已全部翻开，${remaining[0].name} 可选择以 1 金币买下整袋或放弃流拍。`
        );
      }
    } else if (remaining.length === 0) {
      finishAbandonedAuction(game);
    } else {
      const nextCard = game.sack.find((entry) => !entry.revealed);
      if (nextCard) nextCard.revealed = true;
      game.currentTurnId = nextEligible(game, playerId)?.id || remaining[0].id;
    }
  } else if (game.phase === 'ROUND_RESOLVE' && action.type === 'NEXT_ROUND') {
    if (game.round >= game.totalRounds) {
      game.phase = 'GAME_OVER';
      // Official scoring: totalScore = catScore + remaining coins; tie-breaker = highest catScore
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
        .sort((a, b) => b.totalScore - a.totalScore || b.catScore - a.catScore);
      const topScore = sorted[0]?.totalScore;
      const topCatScore = sorted[0]?.catScore;
      game.rankings = sorted.map((r) => ({
        ...r,
        isWinner: r.totalScore === topScore && r.catScore === topCatScore,
      }));
    } else {
      game.round++;
      for (const p of game.players) {
        p.submittedCardId = null;
        p.submittedCard = null;
        p.passed = false;
        p.passedReward = 0;
      }
      game.sack = [];
      game.retreatSlots = [];
      game.highestBid = 0;
      game.highestBidderId = null;
      game.finalOffer = false;
      game.noRetreatThisRound = false;
      game.roundSummary = null;
      game.phase = 'STUFF';
    }
  } else {
    return false;
  }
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
    finalOffer: Boolean(game.finalOffer),
    noRetreatThisRound: Boolean(game.noRetreatThisRound),
    myHand: viewer ? viewer.hand.map((c) => ({ ...c })) : [],
    mySubmittedCardId: viewer ? (viewer.submittedCardId || null) : null,
    mySubmittedCard: viewer && viewer.submittedCard ? { ...viewer.submittedCard } : null,
    logs: (game.logs || []).slice(-30),
    roundHistory: (game.roundHistory || []).map((h) => ({
      ...h,
      cards: (h.cards || []).map((c) => ({ ...c })),
    })),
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
        scaredBy: entry.scaredBy || undefined,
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
    const remaining = game.players.filter((p) => !p.passed);
    if (game.finalOffer || (remaining.length === 1 && game.highestBid === 0)) {
      const exactNet = resolveSack(game.sack.map((e) => e.card)).netCats;
      if (exactNet >= 2 && player.coins >= 1) return { type: 'BID', amount: 1 };
      return { type: 'PASS' };
    }
    const known = game.sack
      .filter((e) => e.revealed || e.playerId === botId)
      .map((e) => e.card)
      .filter(Boolean);
    const hiddenCount = Math.max(0, game.sack.length - known.length);
    const knownNet = resolveSack(known).netCats;
    const expected = knownNet + hiddenCount * 2.1;
    const reward = game.retreatSlots.find((s) => !s.claimed)?.amount || 0;
    const nextBid = game.highestBid + 1;
    if (expected > nextBid + reward * 0.72 && nextBid <= player.coins) return { type: 'BID', amount: nextBid };
    return { type: 'PASS' };
  }
  return null;
}

module.exports = { createGameState, resolveSack, handleAction, buildClientView, decideBotAction };
