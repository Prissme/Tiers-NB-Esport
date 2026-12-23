// Calcul des points d'un tournoi à partir des matchs du bracket.
// Module pur (aucun accès Discord / Supabase) pour pouvoir être testé seul.
//
// Bracket attendu : 16 équipes, élimination directe + petite finale
//   round 1 = Round 1 (8 matchs), round 2 = Quarts (4), round 3 = Demies (2),
//   round 4 = Finale (1), round 5 = Petite finale (1)  →  16 matchs au total
//
// Valeurs de tier : E=1, D=2, C=3, B=4, A=5, S=6. Le tier d'une équipe = moyenne des joueurs, arrondie au plus proche.

const TIER_LETTERS = ['E', 'D', 'C', 'B', 'A', 'S'];
const TIER_B = 4;
const TIER_A = 5;
const TIER_S = 6;
const ROUND_COUNTS = { 1: 8, 2: 4, 3: 2, 4: 1, 5: 1 };
const PETITE_FINALE_ROUND = 5;
const TOTAL_MATCHES = 16;
const TEAM_COUNT = 16;

// Normalise un nom d'équipe : espaces multiples et bords supprimés (les noms Discord en ont souvent).
function cleanName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function teamTierValue(playerValues) {
  const average = playerValues.reduce((sum, value) => sum + value, 0) / playerValues.length;
  return Math.min(TIER_S, Math.max(1, Math.round(average)));
}

// Points gagnés / perdus pour un match, vu depuis l'équipe.
function matchPoints({ teamValue, oppValue, won }) {
  const gap = Math.abs(teamValue - oppValue);
  if (won) {
    if (oppValue < teamValue) return gap >= 3 ? 0 : 1;          // vs tier inférieur
    if (oppValue === teamValue) return teamValue === TIER_S ? 1 : 2; // vs même tier
    return gap >= 3 ? 5 : 3;                                    // vs tier supérieur
  }
  if (oppValue < teamValue) return gap >= 3 ? -5 : -3;          // défaite vs tier inférieur
  if (oppValue === teamValue) return -2;                        // défaite vs même tier
  return -1;                                                    // défaite vs tier supérieur
}

// Points selon le round de sortie (round 4 = finale, perdant = 2e).
const ELIMINATION_POINTS = { 1: -1, 2: 0, 3: 1, 4: 2 };
function eliminationPoints(round) {
  return ELIMINATION_POINTS[round] ?? 0;
}

// Bonus de placement (top 1 = +3, top 2 = +2, top 3-4 = +1).
function topBonus(place) {
  if (place === 1) return 3;
  if (place === 2) return 2;
  if (place === 3 || place === 4) return 1;
  return 0;
}

// Malus de tier, retiré du total : B = -1, A = -2, S = -3.
function tierMalus(teamValue) {
  if (teamValue === TIER_S) return -3;
  if (teamValue === TIER_A) return -2;
  if (teamValue === TIER_B) return -1;
  return 0;
}

// Place d'une équipe selon le round où elle est sortie (finale : 2e, demies : 3, quarts : 5-8, R1 : 9-16).
// Les places 3 et 4 de la petite finale sont attribuées à part dans computePlacements.
const PLACE_BY_ELIMINATION_ROUND = { 4: 2, 3: 3, 2: 5, 1: 9 };

// Valide la structure des matchs et renvoie des matchs normalisés.
// Match attendu : { round, team1, team2, sets: [s1, s2], winner }
function normalizeMatches(rawMatches) {
  if (!Array.isArray(rawMatches) || rawMatches.length !== TOTAL_MATCHES) {
    throw new Error(`Il faut ${TOTAL_MATCHES} matchs (reçu ${Array.isArray(rawMatches) ? rawMatches.length : 0}).`);
  }

  const roundCounts = {};
  const matches = rawMatches.map((raw, index) => {
    const where = `match ${index + 1}`;
    if (!Object.prototype.hasOwnProperty.call(ROUND_COUNTS, raw?.round)) {
      throw new Error(`${where} : "round" doit valoir 1, 2, 3, 4 ou 5.`);
    }
    if (typeof raw.team1 !== 'string' || typeof raw.team2 !== 'string' || cleanName(raw.team1) === cleanName(raw.team2)) {
      throw new Error(`${where} : "team1" et "team2" doivent être deux équipes différentes.`);
    }
    if (!Array.isArray(raw.sets) || raw.sets.length !== 2 || !raw.sets.every(Number.isInteger)) {
      throw new Error(`${where} : "sets" doit être [sets team1, sets team2], ex. [2, 1].`);
    }

    const team1 = cleanName(raw.team1);
    const team2 = cleanName(raw.team2);
    const winnerName = cleanName(raw.winner);
    let winner;
    if (winnerName === team1) winner = team1;
    else if (winnerName === team2) winner = team2;
    else throw new Error(`${where} : "winner" doit être team1 ou team2.`);

    const winnerSets = winner === team1 ? raw.sets[0] : raw.sets[1];
    const loserSets = winner === team1 ? raw.sets[1] : raw.sets[0];
    if (winnerSets <= loserSets) {
      throw new Error(`${where} : le vainqueur doit avoir plus de sets que l'autre équipe.`);
    }

    roundCounts[raw.round] = (roundCounts[raw.round] || 0) + 1;
    return { round: raw.round, team1, team2, sets: raw.sets, winner };
  });

  for (const [round, expected] of Object.entries(ROUND_COUNTS)) {
    if ((roundCounts[round] || 0) !== expected) {
      throw new Error(`Round ${round} : ${expected} match(s) attendu(s), ${roundCounts[round] || 0} reçu(s).`);
    }
  }

  return matches;
}

// Calcule la place et le round de défaite de chaque équipe.
// La petite finale (round 5) ne compte pas comme élimination : ses joueurs ont déjà perdu en demi-finale.
function computePlacements(matches) {
  const teams = new Set();
  const eliminatedIn = new Map(); // équipe -> round de sa défaite (hors petite finale)
  for (const match of matches) {
    teams.add(match.team1);
    teams.add(match.team2);
    if (match.round === PETITE_FINALE_ROUND) continue;
    const loser = match.winner === match.team1 ? match.team2 : match.team1;
    if (eliminatedIn.has(loser)) {
      throw new Error(`« ${loser} » apparaît en défaite plus d'une fois : bracket incohérent.`);
    }
    eliminatedIn.set(loser, match.round);
  }

  // Moins de 16 équipes possible : une absente sans remplaçant laisse une place vide.
  if (teams.size < 2 || teams.size > TEAM_COUNT) {
    throw new Error(`Entre 2 et ${TEAM_COUNT} équipes attendues dans le bracket (${teams.size} trouvées).`);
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

  const petite = matches.find((match) => match.round === PETITE_FINALE_ROUND);
  if (petite) {
    for (const team of [petite.team1, petite.team2]) {
      if (eliminatedIn.get(team) !== 3) {
        throw new Error(`« ${team} » doit avoir perdu en demi-finale pour jouer la petite finale.`);
      }
    }
    const petiteLoser = petite.winner === petite.team1 ? petite.team2 : petite.team1;
    placements.set(petite.winner, 3);
    placements.set(petiteLoser, 4);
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

    for (const match of matches) {
      if (match.team1 !== team && match.team2 !== team) continue;
      const isTeam1 = match.team1 === team;
      const opponent = isTeam1 ? match.team2 : match.team1;
      const oppValue = tierValues.get(opponent);
      if (!oppValue) throw new Error(`Tier introuvable pour « ${opponent} ».`);

      matchTotal += matchPoints({ teamValue, oppValue, won: match.winner === team });
      setsW += isTeam1 ? match.sets[0] : match.sets[1];
      setsL += isTeam1 ? match.sets[1] : match.sets[0];
    }

    const place = placements.get(team);
    const elimPts = eliminatedIn.has(team) ? eliminationPoints(eliminatedIn.get(team)) : 0;
    const bonus = topBonus(place);
    const tierPts = tierMalus(teamValue);

    return {
      team,
      place,
      tier: TIER_LETTERS[teamValue - 1],
      matchPts: matchTotal,
      elimPts,
      bonus,
      tierPts,
      total: matchTotal + elimPts + bonus + tierPts,
      setsW,
      setsL
    };
  }).sort((a, b) => a.place - b.place || b.total - a.total);
}

module.exports = {
  TIER_LETTERS,
  cleanName,
  teamTierValue,
  matchPoints,
  eliminationPoints,
  topBonus,
  tierMalus,
  normalizeMatches,
  computePlacements,
  computeTournament
};
