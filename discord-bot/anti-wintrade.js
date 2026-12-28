'use strict';
// Protections contre le wintrade : capture recyclée, alertes au staff, gains réduits entre habitués.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const LIMITS = {
  sameStatsColumns: 4,      // colonnes identiques à un ancien match = capture recyclée
  groupSize: 5,             // gains réduits : au moins 5 joueurs en commun (réglé pour 10-15 actifs)
  freeMatchesPerDay: 5,     // gains pleins pour les 5 premiers matchs du groupe sur 24 h
  repeatGainFactor: 0.5,
  alertDays: 7,
  alertGroupSize: 6,        // alerte : exactement les 6 mêmes joueurs
  alertMatches: 5,          // matchs de ces 6 joueurs (celui-ci compris)
  alertFlips: 3,            // changements de camp gagnant entre ces matchs
  fastResultMs: 2 * 60 * 1000
};

// ---------- Capture recyclée ----------
// Une capture recadrée change d'empreinte mais garde ses chiffres : on compare les colonnes.
// Sans dégâts ni dégâts reçus lisibles, la colonne est trop pauvre pour être comparée.
const columnKey = (c) => (c.damage > 0 && c.damageTaken > 0
  ? [c.kills, c.deaths, c.damage, c.damageTaken, c.healing].join('/')
  : null);

const sameColumns = (a, b) => {
  const left = b.map(columnKey).filter(Boolean);
  return a.map(columnKey).filter((key) => {
    const i = key ? left.indexOf(key) : -1;
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  }).length;
};

// Renvoie l'id du match d'origine, ou null. `pending` : résultats pas encore appliqués.
async function findRecycledScreen(supabase, { matchId, players, pending = [] }) {
  const reused = pending.find((p) => p.matchId !== matchId && sameColumns(players, p.players) >= LIMITS.sameStatsColumns);
  if (reused) return reused.matchId;

  const damages = players.map((p) => p.damage).filter((d) => d > 0);
  if (!damages.length) return null;
  const { data, error } = await supabase.from('ath_match_stats')
    .select('match_id,kills,deaths,damage,damage_taken,healing')
    .in('damage', damages).neq('match_id', matchId).limit(1000);
  if (error) throw new Error(error.message);

  const matches = new Map();
  for (const row of data || []) {
    if (!matches.has(row.match_id)) matches.set(row.match_id, []);
    matches.get(row.match_id).push({ ...row, damageTaken: row.damage_taken });
  }
  const found = [...matches].find(([, rows]) => sameColumns(players, rows) >= LIMITS.sameStatsColumns);
  return found ? found[0] : null;
}

// ---------- Historique d'un groupe ----------
// Les ID Discord dépassent la précision des nombres JS : les colonnes sont lues en texte (« {1,2,3} »)
const idList = (value) => (Array.isArray(value) ? value.map(String) : String(value ?? '').match(/\d+/g) || []);
const playersOf = (match) => [...idList(match.team1_ids), ...idList(match.team2_ids)];
const shared = (match, players) => playersOf(match).filter((id) => players.includes(id));

// Matchs terminés de la période où au moins un de ces joueurs était présent, du plus ancien au plus récent.
// Filtre fait ici : il ne dépend pas du type des colonnes team1_ids / team2_ids.
async function recentMatches(supabase, { matchId, players, sinceMs, now = Date.now() }) {
  const { data, error } = await supabase.from('matches')
    .select('id,team1_ids::text,team2_ids::text,winner,completed_at')
    .eq('status', 'completed')
    .gte('completed_at', new Date(now - sinceMs).toISOString())
    .neq('id', matchId)
    .order('completed_at', { ascending: false })
    .limit(1000);
  if (error) throw new Error(error.message);
  return (data || []).filter((match) => shared(match, players).length).reverse();
}

// Joueurs de ce match qui ont déjà joué `freeMatchesPerDay` matchs avec le même groupe en 24 h
function repeatPlayers(history, players, now = Date.now()) {
  const today = history.filter((m) => Date.parse(m.completed_at) >= now - DAY);
  return new Set(players.filter((id) => today.filter((m) => {
    const group = shared(m, players);
    return group.includes(id) && group.length >= LIMITS.groupSize;
  }).length >= LIMITS.freeMatchesPerDay));
}

const winnersOf = (match) => {
  const winner = String(match.winner);
  if (winner === 'blue' || winner === 'team1') return idList(match.team1_ids);
  if (winner === 'red' || winner === 'team2') return idList(match.team2_ids);
  return null;
};

// Raisons d'alerter le staff. `current` = le match qui vient d'être validé.
function alertReasons(history, current, { createdAt, postedAt }) {
  const players = playersOf(current);
  const reasons = [];

  const group = [...history.filter((m) => shared(m, players).length >= LIMITS.alertGroupSize), current];
  const winners = group.map(winnersOf).filter(Boolean);
  // Le camp gagnant « change » quand il partage au plus 1 joueur avec le précédent
  const flips = winners.slice(1)
    .filter((team, i) => team.filter((id) => winners[i].includes(id)).length <= 1).length;
  if (group.length >= LIMITS.alertMatches && flips >= LIMITS.alertFlips) {
    reasons.push(`same group played ${group.length} matches in ${LIMITS.alertDays} days, winners flipped ${flips} times`);
  }

  const elapsed = postedAt - new Date(createdAt).getTime();
  if (Number.isFinite(elapsed) && elapsed < LIMITS.fastResultMs) {
    reasons.push(`end screen posted ${Math.max(0, Math.round(elapsed / 1000))} s after the match was created`);
  }
  return reasons;
}

// Réduit uniquement les gains : réduire aussi les pertes aiderait les complices
function reduceGains(updates, changes, repeaters) {
  const reduced = [];
  changes.forEach((change, i) => {
    if (change.delta <= 0 || !repeaters.has(String(change.player.discordId))) return;
    const delta = Math.round(change.delta * LIMITS.repeatGainFactor);
    change.delta = delta;
    change.newRating = change.oldRating + delta;
    updates[i].ap = change.newRating;
    reduced.push(change.player);
  });
  return reduced;
}

module.exports = { idList, LIMITS, DAY, sameColumns, findRecycledScreen, recentMatches, repeatPlayers, alertReasons, reduceGains };
