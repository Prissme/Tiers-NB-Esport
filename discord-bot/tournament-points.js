// Calcul des points d'un tournoi à partir des matchs du bracket.
// Module pur (aucun accès Discord / Supabase) pour pouvoir être testé seul.
//
// Bracket attendu : 16 équipes, élimination directe, 4 rounds
//   round 1 = Round 1 (8 matchs), round 2 = Quarts (4), round 3 = Demies (2), round 4 = Finale (1)
//
// Valeurs de tier : E=1, D=2, C=3, B=4, A=5, S=6. Le tier d'une équipe = moyenne des joueurs, arrondie à l'inférieur.

const TIER_LETTERS = ['E', 'D', 'C', 'B', 'A', 'S'];
const TIER_S = 6;
const TIER_A = 5;
const ROUND_COUNTS = { 1: 8, 2: 4, 3: 2, 4: 1 };
const TOTAL_MATCHES = 15;
const TEAM_COUNT = 16;

function teamTierValue(playerValues) {
  const average = playerValues.reduce((sum, value) => sum + value, 0) / playerValues.length;
  return Math.min(TIER_S, Math.max(1, Math.floor(average)));
}

// Points gagnés / perdus pour un match, vu depuis l'équipe.
function matchPoints({ teamValue, oppValue, won }) {
  if (won) {
    if (oppValue < teamValue) return teamValue - oppValue >= 3 ? 0 : 1; // vs tier inférieur
    if (oppValue === teamValue) return teamValue === TIER_S ? 1 : 2; // vs même tier
    return oppValue === TIER_S ? 2 : 3; // vs tier supérieur
  }
  if (oppValue < teamValue) return -3; // défaite vs tier inférieur
  if (oppValue === teamValue) return -2; // défaite vs même tier
  return -1; // défaite vs tier supérieur
}

// Pénalité d'élimination, selon le round où l'équipe est sortie.
function eliminationPoints(round, teamValue) {
  if (round === 1) return teamValue >= TIER_A ? -3 : -1;
  if (round === 2) return teamValue >= TIER_A ? -1 : 0;
  return 0;
}

// Bonus de placement (top 1 = +3, top 2 = +2, top 3-4 = +1), réduit selon le tier de l'équipe.
function topBonus(place, teamValue) {
  const base = place === 1 ? 3 : place === 2 ? 2 : place === 3 ? 1 : 0;
  if (base === 0) return 0;
  if (teamValue === TIER_S) return base - 2;
  if (teamValue === TIER_A) return base - 1;
  return base;
}

// Place d'une équipe selon le round où elle est sortie (finale : 2e, demies : 3-4, quarts : 5-8, R1 : 9-16).
const PLACE_BY_ELIMINATION_ROUND = { 4: 2, 3: 3, 2: 5, 1: 9 };

// Valide la structure des matchs et renvoie des matchs normalisés.
// Match attendu : { round, team1, team2, sets: [s1, s2], rounds: [r1, r2], winner }
function normalizeMatches(rawMatches) {
  if (!Array.isArray(rawMatches) || rawMatches.length !== TOTAL_MATCHES) {
    throw new Error(`Il faut ${TOTAL_MATCHES} matchs (reçu ${Array.isArray(rawMatches) ? rawMatches.length : 0}).`);
  }

  const roundCounts = {};
  const matches = rawMatches.map((raw, index) => {
    const where = `match ${index + 1}`;
    if (!Object.prototype.hasOwnProperty.call(ROUND_COUNTS, raw?.round)) {
      throw new Error(`${where} : "round" doit valoir 1, 2, 3 ou 4.`);
    }
    if (typeof raw.team1 !== 'string' || typeof raw.team2 !== 'string' || raw.team1.trim() === raw.team2.trim()) {
      throw new Error(`${where} : "team1" et "team2" doivent être deux équipes différentes.`);
    }
    if (!Array.isArray(raw.sets) || raw.sets.length !== 2 || !raw.sets.every(Number.isInteger)) {
      throw new Error(`${where} : "sets" doit être [sets team1, sets team2], ex. [2, 1].`);
    }
    if (!Array.isArray(raw.rounds) || raw.rounds.length !== 2 || !raw.rounds.every((n) => Number.isInteger(n) && n >= 0)) {
      throw new Error(`${where} : "rounds" manquant ou invalide (rounds gagnés par team1 et team2, ex. [7, 4]).`);
    }

    const team1 = raw.team1.trim();
    const team2 = raw.team2.trim();
    let winner;
    if (raw.winner?.trim?.() === team1) winner = team1;
    else if (raw.winner?.trim?.() === team2) winner = team2;
    else throw new Error(`${where} : "winner" doit être team1 ou team2.`);

    const winnerSets = winner === team1 ? raw.sets[0] : raw.sets[1];
    const loserSets = winner === team1 ? raw.sets[1] : raw.sets[0];
    if (winnerSets <= loserSets) {
      throw new Error(`${where} : le vainqueur doit avoir plus de sets que l'autre équipe.`);
    }

    roundCounts[raw.round] = (roundCounts[raw.round] || 0) + 1;
    return { round: raw.round, team1, team2, sets: raw.sets, rounds: raw.rounds, winner };
  });

  for (const [round, expected] of Object.entries(ROUND_COUNTS)) {
    if ((roundCounts[round] || 0) !== expected) {
      throw new Error(`Round ${round} : ${expected} match(s) attendu(s), ${roundCounts[round] || 0} reçu(s).`);
    }
  }

  return matches;
}

// Calcule la place, la round d'élimination et l'équipe qui a perdu chaque équipe.
function computePlacements(matches) {
  const teams = new Set();
  const eliminatedIn = new Map(); // équipe -> round de sa seule défaite
  for (const match of matches) {
    teams.add(match.team1);
    teams.add(match.team2);
    const loser = match.winner === match.team1 ? match.team2 : match.team1;
    if (eliminatedIn.has(loser)) {
      throw new Error(`« ${loser} » apparaît en défaite plus d'une fois : bracket incohérent.`);
    }
    eliminatedIn.set(loser, match.round);
  }

  if (teams.size !== TEAM_COUNT) {
    throw new Error(`${TEAM_COUNT} équipes attendues dans le bracket (${teams.size} trouvées).`);
  }

  const champions = [...teams].filter((team) => !eliminatedIn.has(team));
  if (champions.length !== 1) {
    throw new Error('Le bracket doit avoir exactement un vainqueur final.');
  }

  const placements = new Map();
  placements.set(champions[0], 1);
  for (const [team, round] of eliminatedIn) {
    placements.set(team, PLACE_BY_ELIMINATION_ROUND[round]);
  }

  return { placements, eliminatedIn };
}

// Calcule les lignes finales : une par équipe.
// tierValues : Map équipe -> valeur de tier (1 à 6). Les équipes doivent exister dans les matchs.
function computeTournament({ matches, tierValues }) {
  const { placements, eliminatedIn } = computePlacements(matches);

  return [...placements.keys()].map((team) => {
    const teamValue = tierValues.get(team);
    if (!teamValue) throw new Error(`Tier introuvable pour « ${team} ».`);

    let matchTotal = 0;
    let setsW = 0;
    let setsL = 0;
    let roundsWon = 0;

    for (const match of matches) {
      if (match.team1 !== team && match.team2 !== team) continue;
      const isTeam1 = match.team1 === team;
      const opponent = isTeam1 ? match.team2 : match.team1;
      const oppValue = tierValues.get(opponent);
      if (!oppValue) throw new Error(`Tier introuvable pour « ${opponent} ».`);

      matchTotal += matchPoints({ teamValue, oppValue, won: match.winner === team });
      setsW += isTeam1 ? match.sets[0] : match.sets[1];
      setsL += isTeam1 ? match.sets[1] : match.sets[0];
      roundsWon += isTeam1 ? match.rounds[0] : match.rounds[1];
    }

    const place = placements.get(team);
    const elimPts = eliminatedIn.has(team) ? eliminationPoints(eliminatedIn.get(team), teamValue) : 0;
    const bonus = topBonus(place, teamValue);

    return {
      team,
      place,
      tier: TIER_LETTERS[teamValue - 1],
      matchPts: matchTotal,
      elimPts,
      bonus,
      total: matchTotal + elimPts + bonus,
      setsW,
      setsL,
      roundsWon
    };
  }).sort((a, b) => a.place - b.place || b.total - a.total);
}

module.exports = {
  TIER_LETTERS,
  teamTierValue,
  matchPoints,
  eliminationPoints,
  topBonus,
  normalizeMatches,
  computePlacements,
  computeTournament
};
