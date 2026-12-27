'use strict';

// Associe les pseudos lus sur une capture aux 6 joueurs d'un match.

// Garde les caractères chinois et les symboles ; ignore casse et espaces.
function nameKey(name) {
  return String(name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

// Pré-remplit avec les liens connus, seulement parmi les participants du match.
function knownAssignments(screenPlayers, participants, links) {
  const ids = new Set(participants.map((p) => p.discordId));
  const used = new Set();
  const assigned = {};
  screenPlayers.forEach((p, i) => {
    const id = links.get(nameKey(p.playerName));
    if (id && ids.has(id) && !used.has(id)) {
      assigned[i] = id;
      used.add(id);
    }
  });
  return assigned;
}

// Le « bleu » de la capture est l'équipe de celui qui l'a prise : on en déduit
// l'équipe du bot gagnante grâce aux joueurs reconnus.
function botWinner(screenPlayers, screenWinner, assigned, teams) {
  if (!['blue', 'red'].includes(screenWinner)) return { winner: null, problem: 'vainqueur illisible' };
  const botTeam = (id) => (teams.blue.some((p) => p.discordId === id) ? 'blue' : 'red');
  const sides = new Set(Object.entries(assigned).map(([i, id]) => (screenPlayers[i].team === botTeam(id) ? 'same' : 'swapped')));
  if (!sides.size) return { winner: null, problem: 'associe au moins un joueur' };
  if (sides.size > 1) return { winner: null, problem: 'les associations se contredisent (coéquipiers placés en adversaires)' };
  const swapped = sides.has('swapped');
  return { winner: swapped ? (screenWinner === 'blue' ? 'red' : 'blue') : screenWinner, problem: null };
}

module.exports = { nameKey, knownAssignments, botWinner };
