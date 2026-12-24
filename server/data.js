const PLAYER_COLORS = ['#D99A18', '#16865B', '#2867C7', '#C43D5B', '#7950A8'];
const STARTING_COINS = 15;

const CARD_DEFINITIONS = [
  ['cat', 3, '小橘猫'], ['cat', 5, '布偶猫'], ['cat', 8, '英短猫'], ['cat', 11, '波斯猫'], ['cat', 15, '黄金招财猫'],
  ['bad_cat', -5, '炸毛黑猫'], ['bad_cat', -8, '噩梦猫王'], ['rabbit', 0, '迷路兔子'],
  ['big_dog', 0, '大狗'], ['small_dog', 0, '小狗'],
];

function createPlayerDeck(playerId) {
  return CARD_DEFINITIONS.map(([kind, value, label], index) => ({ id: `${playerId}-card-${index + 1}`, kind, value, label }));
}

function getRetreatTrack(playerCount) {
  return ({ 3: [3, 6], 4: [2, 4, 6], 5: [2, 3, 4, 6] })[playerCount] || [];
}

module.exports = { PLAYER_COLORS, STARTING_COINS, CARD_DEFINITIONS, createPlayerDeck, getRetreatTrack };
