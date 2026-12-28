'use strict';
// Champs d'un joueur de match relus depuis sa ligne « players »

const num = (value, fallback) => (typeof value === 'number' ? value : fallback);

function currentStats(row, honorStart, normalizeRating) {
  const wins = num(row.wins, 0);
  const losses = num(row.losses, 0);
  return {
    playerId: row.id,
    soloElo: normalizeRating(row.solo_elo),
    mu: num(row.mm_mu, undefined),
    sigma: num(row.mm_sigma, undefined),
    honor: num(row.honor, honorStart),
    honorGate: row.honor_gate,
    wins,
    losses,
    games: num(row.games_played, wins + losses),
    winStreak: num(row.win_streak, 0),
    loseStreak: num(row.lose_streak, 0)
  };
}

module.exports = { currentStats };
