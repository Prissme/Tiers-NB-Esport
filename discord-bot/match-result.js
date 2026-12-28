'use strict';
// Vérification d'une capture de fin de partie : fonctions pures (ni Discord ni base).

const { nameKey, botWinner } = require('./gamenames');

// Tolère les confusions de lecture classiques : O/0 et I/l/1
const looseKey = (name) => nameKey(name).replace(/o/g, '0').replace(/[il|]/g, '1');

/**
 * @param {object} screen   lecture renvoyée par analyzeEndScreen
 * @param {object} teams    { blue: [...], red: [...] } du match
 * @param {Map} gameNames   id Discord -> pseudo en jeu (/register)
 * @param {string} map      map attendue
 * @returns {{ winner: ('blue'|'red'|null), problems: string[] }}
 */
function verifyScreen(screen, teams, gameNames, map) {
  if (!screen?.isEndScreen || screen.confidence === 'low') {
    return { winner: null, problems: ['The screenshot is not a readable end screen with stats.'] };
  }
  const players = screen.players || [];
  if (players.length !== 6) return { winner: null, problems: [`${players.length}/6 players read on the screenshot.`] };

  const problems = [];
  if (map && String(screen.mapMatch || '').toLowerCase() !== map.toLowerCase()) {
    problems.push(`Wrong map: read "${screen.mapName || '?'}", expected "${map}".`);
  }

  // Association un pour un entre les colonnes de la capture et les joueurs du match
  const participants = [...teams.blue, ...teams.red];
  const assigned = {};
  const used = new Set();
  players.forEach((column, i) => {
    const key = looseKey(column.playerName);
    const found = participants.find((p) => !used.has(p.discordId) && key && looseKey(gameNames.get(p.discordId)) === key);
    if (found) {
      assigned[i] = found.discordId;
      used.add(found.discordId);
    }
  });
  const missing = participants.filter((p) => !used.has(p.discordId));
  if (missing.length) {
    problems.push(`Names not found: ${missing.map((p) => gameNames.get(p.discordId) || `${p.displayName} (no registered name)`).join(', ')}.`);
  }
  if (problems.length) return { winner: null, problems };

  // 3 colonnes d'un même côté = une même équipe
  const sides = ['blue', 'red'].map((side) => players.filter((p) => p.team === side).length);
  if (sides[0] !== 3 || sides[1] !== 3) return { winner: null, problems: ['Teams on the screenshot are not 3v3.'] };

  const { winner, problem } = botWinner(players, screen.winningTeam, assigned, teams);
  if (winner) return { winner, problems: [], assigned };
  return {
    winner: null,
    problems: [problem === 'vainqueur illisible' ? 'Victory/Defeat is unreadable.' : 'Teams do not match the draft.']
  };
}

module.exports = { verifyScreen, looseKey };
