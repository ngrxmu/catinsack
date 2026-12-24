const assert = require('assert');
const { STARTING_COINS, CARD_DEFINITIONS, createPlayerDeck, getRetreatTrack } = require('../server/data');
const { createGameState, resolveSack, handleAction, buildClientView, decideBotAction } = require('../server/engine');

const makeCard = (kind, value = 0, label = kind, id = `${kind}-${value}-${Math.random().toString(36).slice(2, 6)}`) => ({
  id,
  kind,
  value,
  label,
});

function makePlayers(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i + 1}`,
    name: `玩家${i + 1}`,
    seat: i,
    color: ['#D99A18', '#16865B', '#2867C7', '#C43D5B', '#7950A8'][i],
    isBot: false,
    opyUsername: `user_${i + 1}`,
  }));
}

function stuffSpecificCards(game, cardByPlayerId) {
  for (const p of game.players) {
    const card = cardByPlayerId[p.id];
    assert.ok(card, `missing card for ${p.id}`);
    p.hand = [card, ...p.hand.filter((c) => c.id !== card.id)];
    assert.strictEqual(handleAction(game, p.id, { type: 'STUFF_CARD', cardId: card.id }), true);
  }
}

console.log('=== 1. 官方牌组构成、初始金币与各人数配置 ===');
assert.strictEqual(STARTING_COINS, 15, 'official starting coins must be 15');
assert.strictEqual(CARD_DEFINITIONS.length, 10, 'official per-player deck has 10 cards');
const sampleDeck = createPlayerDeck('test');
assert.deepStrictEqual(
  sampleDeck.filter((c) => c.kind === 'cat').map((c) => c.value).sort((a, b) => a - b),
  [3, 5, 8, 11, 15],
  'positive cats must be +3, +5, +8, +11, +15'
);
assert.deepStrictEqual(
  sampleDeck.filter((c) => c.kind === 'bad_cat').map((c) => c.value).sort((a, b) => a - b),
  [-8, -5],
  'negative cats must be -8, -5'
);
assert.strictEqual(sampleDeck.filter((c) => c.kind === 'rabbit' && c.value === 0).length, 1);
assert.strictEqual(sampleDeck.filter((c) => c.kind === 'big_dog').length, 1);
assert.strictEqual(sampleDeck.filter((c) => c.kind === 'small_dog').length, 1);

assert.deepStrictEqual(getRetreatTrack(3), [3, 6], '3P retreat track: [3, 6]');
assert.deepStrictEqual(getRetreatTrack(4), [2, 4, 6], '4P retreat track: [2, 4, 6]');
assert.deepStrictEqual(getRetreatTrack(5), [2, 3, 4, 6], '5P retreat track: [2, 3, 4, 6]');

for (const count of [3, 4, 5]) {
  const g = createGameState(makePlayers(count));
  assert.strictEqual(g.totalRounds, 9, 'official game lasts 9 rounds');
  assert.strictEqual(g.players.length, count);
  assert.ok(g.players.every((p) => p.coins === 15), `${count}P starts with 15 coins`);
  assert.ok(g.players.every((p) => p.hand.length === 9 && Boolean(p.discardedCard)), `${count}P discards 1 card randomly`);
  assert.strictEqual(g.hasVirtualPlayer, count === 3, 'only 3P uses virtual 4th deck');
  assert.strictEqual(g.virtualDeck.length, count === 3 ? 9 : 0);
}
assert.throws(() => createGameState(makePlayers(2)), /PLAYER_COUNT/);
assert.throws(() => createGameState(makePlayers(6)), /PLAYER_COUNT/);

console.log('=== 2. 大狗 / 小狗 / 多狗 / 兔子 全部官方结算边界 ===');
// 2a. Single Big Dog with positive & negative cats -> scares highest positive cat
{
  const res = resolveSack([makeCard('cat', 3), makeCard('cat', 15), makeCard('bad_cat', -8), makeCard('big_dog')]);
  assert.strictEqual(res.entries.find((e) => e.value === 15).status, 'scared');
  assert.strictEqual(res.entries.find((e) => e.value === 15).scaredBy, 'big_dog');
  assert.strictEqual(res.entries.find((e) => e.kind === 'big_dog').status, 'dog_used');
  assert.strictEqual(res.netCats, 3 - 8);
}

// 2b. Single Big Dog with NO positive cats -> scares lowest-valued negative cat (-5 over -8)
{
  const res = resolveSack([makeCard('bad_cat', -5), makeCard('bad_cat', -8), makeCard('rabbit', 0), makeCard('big_dog')]);
  assert.strictEqual(res.entries.find((e) => e.value === -5).status, 'scared');
  assert.strictEqual(res.entries.find((e) => e.value === -8).status, 'kept');
  assert.strictEqual(res.entries.find((e) => e.kind === 'rabbit').status, 'rabbit');
  assert.strictEqual(res.netCats, -8);
}

// 2c. Single Small Dog with negative & positive cats -> scares worst negative cat (-8 over -5)
{
  const res = resolveSack([makeCard('bad_cat', -5), makeCard('bad_cat', -8), makeCard('cat', 11), makeCard('small_dog')]);
  assert.strictEqual(res.entries.find((e) => e.value === -8).status, 'scared');
  assert.strictEqual(res.entries.find((e) => e.value === -8).scaredBy, 'small_dog');
  assert.strictEqual(res.entries.find((e) => e.kind === 'small_dog').status, 'dog_used');
  assert.strictEqual(res.netCats, 11 - 5);
}

// 2d. Single Small Dog with NO negative cats -> scares lowest positive cat (+3 over +15)
{
  const res = resolveSack([makeCard('cat', 3), makeCard('cat', 15), makeCard('rabbit', 0), makeCard('small_dog')]);
  assert.strictEqual(res.entries.find((e) => e.value === 3).status, 'scared');
  assert.strictEqual(res.entries.find((e) => e.value === 15).status, 'kept');
  assert.strictEqual(res.entries.find((e) => e.kind === 'rabbit').status, 'rabbit');
  assert.strictEqual(res.netCats, 15);
}

// 2e. Dogs NEVER scare rabbits when no cats exist
{
  const r1 = resolveSack([makeCard('rabbit', 0), makeCard('big_dog')]);
  assert.strictEqual(r1.entries.find((e) => e.kind === 'rabbit').status, 'rabbit');
  assert.strictEqual(r1.netCats, 0);
  const r2 = resolveSack([makeCard('rabbit', 0), makeCard('small_dog')]);
  assert.strictEqual(r2.entries.find((e) => e.kind === 'rabbit').status, 'rabbit');
  assert.strictEqual(r2.netCats, 0);
}

// 2f. 2+ dogs (2 big, 2 small, or 1 big + 1 small, or 3 dogs) -> all dogs cancel, NO cats scared
for (const dogs of [
  [makeCard('big_dog'), makeCard('big_dog')],
  [makeCard('small_dog'), makeCard('small_dog')],
  [makeCard('big_dog'), makeCard('small_dog')],
  [makeCard('big_dog'), makeCard('small_dog'), makeCard('big_dog')],
]) {
  const res = resolveSack([makeCard('cat', 15), makeCard('bad_cat', -8), ...dogs]);
  assert.strictEqual(res.keptCats.length, 2, 'all cats must remain when 2+ dogs appear');
  assert.strictEqual(res.netCats, 7);
  assert.ok(res.entries.filter((e) => e.kind === 'big_dog' || e.kind === 'small_dog').every((d) => d.status === 'dog_cancel'));
}

console.log('=== 3. 竞价校验（禁 0 出价、严禁超金币、不可自撤、递增撤退金币） ===');
{
  const g = createGameState(makePlayers(4));
  stuffSpecificCards(g, {
    p1: makeCard('cat', 15, '黄金招财猫', 'c1'),
    p2: makeCard('cat', 8, '英短猫', 'c2'),
    p3: makeCard('bad_cat', -5, '炸毛黑猫', 'c3'),
    p4: makeCard('rabbit', 0, '迷路兔子', 'c4'),
  });
  assert.strictEqual(g.phase, 'AUCTION');
  assert.strictEqual(g.sack.filter((e) => e.revealed).length, 1, '1st card revealed at start');
  assert.strictEqual(g.currentTurnId, 'p1');

  // Cannot bid 0, negative, float, or more than held coins (15)
  assert.strictEqual(handleAction(g, 'p1', { type: 'BID', amount: 0 }), false);
  assert.strictEqual(handleAction(g, 'p1', { type: 'BID', amount: -2 }), false);
  assert.strictEqual(handleAction(g, 'p1', { type: 'BID', amount: 2.5 }), false);
  assert.strictEqual(handleAction(g, 'p1', { type: 'BID', amount: 16 }), false);
  // Out-of-turn action rejected
  assert.strictEqual(handleAction(g, 'p2', { type: 'BID', amount: 1 }), false);

  // p1 bids 4, p2 passes (+2 coins, reveals 2nd card), p3 bids 5, p4 passes (+4 coins, reveals 3rd card)
  assert.strictEqual(handleAction(g, 'p1', { type: 'BID', amount: 4 }), true);
  assert.strictEqual(g.currentTurnId, 'p2');
  assert.strictEqual(handleAction(g, 'p2', { type: 'BID', amount: 4 }), false, 'must strictly raise');
  assert.strictEqual(handleAction(g, 'p2', { type: 'PASS' }), true);
  assert.strictEqual(g.players[1].coins, 17, '1st passer in 4P gets +2');
  assert.strictEqual(g.sack.filter((e) => e.revealed).length, 2);

  assert.strictEqual(handleAction(g, 'p3', { type: 'BID', amount: 5 }), true);
  assert.strictEqual(handleAction(g, 'p4', { type: 'PASS' }), true);
  assert.strictEqual(g.players[3].coins, 19, '2nd passer in 4P gets +4');
  assert.strictEqual(g.sack.filter((e) => e.revealed).length, 3);

  // Now p1 passes (+6 coins) -> p3 wins at 5 coins, becomes next startPlayerId!
  assert.strictEqual(g.currentTurnId, 'p1');
  assert.strictEqual(handleAction(g, 'p1', { type: 'PASS' }), true);
  assert.strictEqual(g.players[0].coins, 21, '3rd passer in 4P gets +6');
  assert.strictEqual(g.phase, 'ROUND_RESOLVE');
  assert.strictEqual(g.players[2].coins, 10, 'winner p3 paid 5 coins (15 - 5 = 10)');
  assert.strictEqual(g.roundSummary.winnerId, 'p3');
  assert.strictEqual(g.roundSummary.netCats, 18);
  assert.strictEqual(g.startPlayerId, 'p3');
  assert.strictEqual(g.roundHistory.length, 1);
}

console.log('=== 4. 官方特例：前 N-1 人均未出价撤退（翻开全牌 -> 1 金币买下 或 全员流拍） ===');
// 4a. Last player chooses to buy all revealed cards for 1 coin
{
  const g = createGameState(makePlayers(3));
  stuffSpecificCards(g, {
    p1: makeCard('cat', 15, '黄金招财猫', 'a1'),
    p2: makeCard('cat', 8, '英短猫', 'a2'),
    p3: makeCard('cat', 5, '布偶猫', 'a3'),
  });
  assert.strictEqual(handleAction(g, 'p1', { type: 'PASS' }), true); // +3
  assert.strictEqual(g.players[0].coins, 18);
  assert.strictEqual(handleAction(g, 'p2', { type: 'PASS' }), true); // +6
  assert.strictEqual(g.players[1].coins, 21);

  // p3 has NOT been forced to take the sack at 0! All 4 cards are now revealed for finalOffer!
  assert.strictEqual(g.phase, 'AUCTION');
  assert.strictEqual(g.finalOffer, true);
  assert.strictEqual(g.currentTurnId, 'p3');
  assert.strictEqual(g.sack.every((e) => e.revealed), true, 'all cards (including last 2 in 3P) must be revealed');

  // p3 buys for 1 coin and wins immediately
  assert.strictEqual(handleAction(g, 'p3', { type: 'BID', amount: 1 }), true);
  assert.strictEqual(g.phase, 'ROUND_RESOLVE');
  assert.strictEqual(g.players[2].coins, 14, 'p3 pays 1 coin');
  assert.strictEqual(g.roundSummary.winnerId, 'p3');
  assert.strictEqual(g.roundSummary.abandoned, false);
  assert.strictEqual(g.startPlayerId, 'p3');
}

// 4b. Last player ALSO passes -> sack abandoned, startPlayer unchanged, next round has NO retreat coins!
{
  const g = createGameState(makePlayers(3));
  const origStart = g.startPlayerId;
  stuffSpecificCards(g, {
    p1: makeCard('bad_cat', -8, '噩梦猫王', 'b1'),
    p2: makeCard('bad_cat', -5, '炸毛黑猫', 'b2'),
    p3: makeCard('rabbit', 0, '迷路兔子', 'b3'),
  });
  assert.strictEqual(handleAction(g, 'p1', { type: 'PASS' }), true); // +3
  assert.strictEqual(handleAction(g, 'p2', { type: 'PASS' }), true); // +6
  assert.strictEqual(g.finalOffer, true);
  assert.strictEqual(g.currentTurnId, 'p3');
  assert.strictEqual(handleAction(g, 'p3', { type: 'PASS' }), true); // abandons sack!

  assert.strictEqual(g.phase, 'ROUND_RESOLVE');
  assert.strictEqual(g.roundSummary.abandoned, true);
  assert.strictEqual(g.roundSummary.winnerId, null);
  assert.strictEqual(g.roundSummary.paid, 0);
  assert.strictEqual(g.players[2].coins, 15, 'last player receives 0 extra coins and pays 0');
  assert.ok(g.players.every((p) => p.wonCards.length === 0), 'abandoned sack cards are discarded');
  assert.strictEqual(g.startPlayerId, origStart, 'startPlayerId stays unchanged after abandon');
  assert.strictEqual(g.noRetreatNextRound, true);

  // Advance to Round 2 -> retreat track must have 0 coins!
  assert.strictEqual(handleAction(g, origStart, { type: 'NEXT_ROUND' }), true);
  assert.strictEqual(g.round, 2);
  for (const p of g.players) {
    assert.strictEqual(handleAction(g, p.id, { type: 'STUFF_CARD', cardId: p.hand[0].id }), true);
  }
  assert.strictEqual(g.phase, 'AUCTION');
  assert.strictEqual(g.noRetreatThisRound, true);
  assert.deepStrictEqual(g.retreatSlots.map((s) => s.amount), [0, 0], 'no mice on retreat cards after all-pass');
  const p1CoinsBefore = g.players[0].coins;
  assert.strictEqual(handleAction(g, g.currentTurnId, { type: 'PASS' }), true);
  assert.strictEqual(g.players[0].coins, p1CoinsBefore, 'passing in no-retreat round grants 0 coins');
}

// 4c. Bot decision on finalOffer: buys profitable sack for 1 coin, abandons negative trap sack
{
  const g = createGameState(makePlayers(3));
  g.players[2].isBot = true;
  g.virtualDeck = [makeCard('cat', 15, '黄金招财猫', 'v1')];
  stuffSpecificCards(g, {
    p1: makeCard('cat', 8, '英短猫', 'd1'),
    p2: makeCard('rabbit', 0, '迷路兔子', 'd2'),
    p3: makeCard('cat', 5, '布偶猫', 'd3'),
  });
  handleAction(g, 'p1', { type: 'PASS' });
  handleAction(g, 'p2', { type: 'PASS' });
  assert.deepStrictEqual(decideBotAction(g, 'p3'), { type: 'BID', amount: 1 });
}

console.log('=== 5. 官方终局计分与平分决胜（同分时猫牌分高者胜） ===');
{
  const g = createGameState(makePlayers(3));
  g.round = 9;
  g.phase = 'ROUND_RESOLVE';
  // p1: 20 cat + 10 coins = 30 total
  // p2: 15 cat + 15 coins = 30 total (tied totalScore, LOWER catScore -> MUST lose tie-breaker to p1!)
  // p3: 10 cat + 10 coins = 20 total
  g.players[0].wonCards = [makeCard('cat', 15), makeCard('cat', 5)];
  g.players[0].coins = 10;
  g.players[1].wonCards = [makeCard('cat', 15)];
  g.players[1].coins = 15;
  g.players[2].wonCards = [makeCard('cat', 10)];
  g.players[2].coins = 10;

  assert.strictEqual(handleAction(g, 'p1', { type: 'NEXT_ROUND' }), true);
  assert.strictEqual(g.phase, 'GAME_OVER');
  assert.strictEqual(g.rankings[0].id, 'p1', 'higher catScore must win tie-breaker');
  assert.strictEqual(g.rankings[0].isWinner, true);
  assert.strictEqual(g.rankings[1].id, 'p2');
  assert.strictEqual(g.rankings[1].isWinner, false);

  // Exact tie in both totalScore AND catScore -> shared victory
  const g2 = createGameState(makePlayers(3));
  g2.round = 9;
  g2.phase = 'ROUND_RESOLVE';
  g2.players[0].wonCards = [makeCard('cat', 15)];
  g2.players[0].coins = 15;
  g2.players[1].wonCards = [makeCard('cat', 15)];
  g2.players[1].coins = 15;
  g2.players[2].wonCards = [makeCard('cat', 3)];
  g2.players[2].coins = 10;
  assert.strictEqual(handleAction(g2, 'p1', { type: 'NEXT_ROUND' }), true);
  assert.strictEqual(g2.rankings[0].isWinner, true);
  assert.strictEqual(g2.rankings[1].isWinner, true);
  assert.strictEqual(g2.rankings[2].isWinner, false);
}

console.log('=== 6. 客户端视图隐私校验（不泄露对手暗牌与手牌，仅回显本人已装牌） ===');
{
  const g = createGameState(makePlayers(4));
  stuffSpecificCards(g, {
    p1: makeCard('cat', 15, '黄金招财猫', 's1'),
    p2: makeCard('bad_cat', -8, '噩梦猫王', 's2'),
    p3: makeCard('big_dog', 0, '大狗', 's3'),
    p4: makeCard('small_dog', 0, '小狗', 's4'),
  });
  const viewP1 = buildClientView(g, 'p1');
  assert.strictEqual(viewP1.mySubmittedCard.id, 's1');
  for (const slot of viewP1.sack) {
    if (!slot.revealed) assert.strictEqual(slot.card, null, 'unrevealed sack cards must remain null');
  }
  for (const p of viewP1.players) {
    if (p.id !== 'p1') assert.strictEqual(p.myHand, undefined);
  }
}

console.log('🎉 ALL OFFICIAL CAT IN THE SACK RULES TESTS PASSED!');
