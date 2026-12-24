const assert = require('assert');
const { createPlayerDeck, getRetreatTrack } = require('./data');
const { createGameState, resolveSack, handleAction, buildClientView, decideBotAction } = require('./engine');

for (const id of ['a', 'b', 'c', 'd', 'e']) assert.strictEqual(createPlayerDeck(id).length, 10);
assert.deepStrictEqual(getRetreatTrack(3), [3, 6]);
assert.deepStrictEqual(getRetreatTrack(4), [2, 4, 6]);
assert.deepStrictEqual(getRetreatTrack(5), [2, 3, 4, 6]);

const card = (kind, value = 0, label = kind) => ({ id: `${kind}-${value}-${label}`, kind, value, label });
let result = resolveSack([card('cat', 3), card('cat', 15), card('bad_cat', -8), card('big_dog')]);
assert.strictEqual(result.entries.find((entry) => entry.kind === 'cat' && entry.value === 15).status, 'scared');
assert.strictEqual(result.netCats, -5);
result = resolveSack([card('bad_cat', -5), card('bad_cat', -8), card('cat', 15), card('small_dog')]);
assert.strictEqual(result.entries.find((entry) => entry.kind === 'bad_cat' && entry.value === -8).status, 'scared');
result = resolveSack([card('cat', 3), card('cat', 15), card('small_dog')]);
assert.strictEqual(result.entries.find((entry) => entry.kind === 'cat' && entry.value === 3).status, 'scared');
assert.strictEqual(result.netCats, 15, 'small_dog scares lowest positive cat when no negative cats exist');
result = resolveSack([card('bad_cat', -5), card('bad_cat', -8), card('big_dog')]);
assert.strictEqual(result.entries.find((entry) => entry.kind === 'bad_cat' && entry.value === -5).status, 'scared');
assert.strictEqual(result.netCats, -8, 'big_dog scares lowest-valued negative cat (-5) when no positive cats exist');
result = resolveSack([card('cat', 3), card('bad_cat', -5), card('big_dog'), card('small_dog')]);
assert.strictEqual(result.keptCats.length, 2);
assert.strictEqual(result.netCats, -2);
result = resolveSack([card('rabbit')]);
assert.strictEqual(result.netCats, 0);
assert.strictEqual(result.entries[0].status, 'rabbit');

const players = ['p1', 'p2', 'p3'].map((id) => ({ id, name: id, bot: true }));
const game = createGameState(players);
function submitBots(actionType) {
  for (const player of game.players) {
    const action = decideBotAction(game, player.id);
    assert(action, `expected ${actionType} action for ${player.id}`);
    assert.strictEqual(action.type, actionType);
    assert.strictEqual(handleAction(game, player.id, action), true);
  }
}

assert.strictEqual(game.phase, 'STUFF');
assert.strictEqual(game.hasVirtualPlayer, true);
assert.strictEqual(game.virtualDeck.length, 9);
assert(game.players.every((p) => p.hand.length === 9));
let priorTotal = game.players.reduce((sum, player) => sum + player.coins, 0);
for (let round = 1; round <= 9; round++) {
  submitBots('STUFF_CARD');
  assert.strictEqual(game.sack.length, 4, '3-player sack must have 4 cards including virtual player');
  assert.strictEqual(game.sack[0].playerId, 'virtual');
  assert.strictEqual(game.sack[0].revealed, true);
  assert.strictEqual(game.sack[3].revealed, false, 'last card stays hidden during auction');
  let turnGuard = 0;
  while (game.phase === 'AUCTION') {
    assert(++turnGuard <= 100, 'auction became stuck');
    const player = game.players.find((entry) => entry.id === game.currentTurnId);
    const action = decideBotAction(game, player.id);
    assert(action, 'bot turn has no action');
    assert(handleAction(game, player.id, action));
  }
  assert.strictEqual(game.phase, 'ROUND_RESOLVE');
  const coinTotal = game.players.reduce((sum, player) => sum + player.coins, 0);
  const rewards = game.players.reduce((sum, player) => sum + player.passedReward, 0);
  assert.strictEqual(coinTotal, priorTotal + rewards - game.roundSummary.bid, 'coin total must reflect retreat rewards and the winning bid');
  priorTotal = coinTotal;
  for (const player of game.players) {
    const view = buildClientView(game, player.id);
    for (const entry of view.sack) if (!entry.revealed) assert.strictEqual(entry.card, null);
    for (const opponent of view.players) if (opponent.id !== player.id) assert.strictEqual(opponent.myHand, undefined);
  }
  assert(handleAction(game, game.startPlayerId, { type: 'NEXT_ROUND' }));
}
assert.strictEqual(game.phase, 'GAME_OVER');
assert.strictEqual(game.rankings.length, 3);
assert(game.rankings.every((entry) => Number.isFinite(entry.totalScore)));
assert(game.players.every((player) => player.coins >= 0));
console.log('All CAT IN THE SACK tests passed.');
