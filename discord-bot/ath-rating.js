'use strict';
// Note de performance d'Ascension To Heaven (1 à 10). Calcul déterministe : Gemini lit la capture, il ne note pas.
//
// 1. Chaque stat est rapportée à la moyenne des 6 joueurs du match (neutralise durée et mode).
// 2. Elle est comparée à l'historique du même brawler et mode ; avec peu de données, on s'appuie
//    sur le rôle, puis sur le mode, puis sur une valeur neutre (moyennes « rétrécies »).
// 3. Les poids partent d'une grille par rôle, puis apprennent quelles stats accompagnent les victoires.

const draft = require('./draft');

const METRICS = ['kills', 'deaths', 'damage', 'damageTaken', 'healing', 'objective'];
const SIGN = { kills: 1, deaths: -1, damage: 1, damageTaken: 1, healing: 1, objective: 1 };
const ROLE_WEIGHTS = {
  //          kills deaths damage taken heal objective
  support: [0.6, 1.0, 0.6, 0.3, 1.4, 1.1],
  tank: [0.9, 0.7, 0.9, 1.0, 0.3, 1.2],
  sniper: [1.2, 1.2, 1.5, 0.0, 0.1, 0.8],
  dive: [1.5, 1.1, 1.0, 0.3, 0.2, 0.9],
  other: [1.0, 1.0, 1.2, 0.4, 0.4, 1.0]
};
const HALF_LIFE_DAYS = 45;
const SHRINK = 8;          // poids (en matchs) du niveau de repli
const PRIOR_SD = 0.45;
const LEARN_HALF = 200;    // à 200 lignes, poids appris et grille comptent à égalité
const CALIBRATED_AT = 60;  // en dessous, la note est « provisoire » pour ce mode

const roleOf = (brawler) =>
  draft.SUPPORTS.has(brawler) ? 'support'
    : draft.MELEES.has(brawler) ? 'tank'
      : draft.SNIPERS_POKE.has(brawler) ? 'sniper'
        : draft.DIVE_UNITS.has(brawler) ? 'dive' : 'other';

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function lobbyRatios(players) {
  const means = Object.fromEntries(METRICS.map((m) => {
    const values = players.map((p) => p[m]).filter(Number.isFinite);
    return [m, values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0];
  }));
  return players.map((p) => Object.fromEntries(METRICS
    .filter((m) => Number.isFinite(p[m]) && means[m] > 0)
    .map((m) => [m, clamp(p[m] / means[m], 0, 4)])));
}

// Moyenne et écart-type pondérés par récence, rétrécis vers le niveau parent
function shrunk(rows, metric, parent, now) {
  let w = 0, sum = 0, sq = 0;
  for (const row of rows) {
    const x = row.ratios?.[metric];
    if (!Number.isFinite(x)) continue;
    const age = Math.max(0, (now - Date.parse(row.created_at || now)) / 86_400_000);
    const k = 0.5 ** (age / HALF_LIFE_DAYS);
    w += k; sum += k * x; sq += k * x * x;
  }
  const mean = (sum + SHRINK * parent.mean) / (w + SHRINK);
  const second = (sq + SHRINK * (parent.sd ** 2 + parent.mean ** 2)) / (w + SHRINK);
  return { mean, sd: Math.max(0.2, Math.sqrt(Math.max(0, second - mean ** 2))) };
}

// Écart moyen gagnants - perdants : une stat qui sépare mieux les deux pèse davantage
function learnedWeights(history) {
  const out = METRICS.map((metric) => {
    const side = (won) => {
      const values = history.filter((r) => r.won === won).map((r) => r.ratios?.[metric]).filter(Number.isFinite);
      return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
    };
    const win = side(true), loss = side(false);
    return win === null || loss === null ? 0 : Math.max(0, SIGN[metric] * (win - loss));
  });
  const total = out.reduce((a, b) => a + b, 0);
  return total > 0 ? out.map((v) => (v * METRICS.length) / total) : null;
}

/**
 * @param players  [{ discordId, brawler, won, starPlayer, kills, deaths, damage, damageTaken, healing, objective }]
 * @param history  lignes de ath_match_stats des matchs précédents
 */
function rateMatch(players, mode, history, now = Date.now()) {
  const ratios = lobbyRatios(players);
  const modeRows = history.filter((r) => r.mode === mode);
  const learned = learnedWeights(history);
  const lambda = learned ? history.length / (history.length + LEARN_HALF) : 0;

  return players.map((player, i) => {
    const role = roleOf(player.brawler);
    const roleRows = modeRows.filter((r) => roleOf(r.brawler) === role);
    const brawlerRows = roleRows.filter((r) => r.brawler === player.brawler);
    let score = 0, norm = 0;
    METRICS.forEach((metric, m) => {
      const x = ratios[i][metric];
      if (x === undefined) return;
      const byMode = shrunk(modeRows, metric, { mean: 1, sd: PRIOR_SD }, now);
      const byRole = shrunk(roleRows, metric, byMode, now);
      const base = shrunk(brawlerRows, metric, byRole, now);
      const weight = (1 - lambda) * ROLE_WEIGHTS[role][m] + lambda * (learned?.[m] ?? 0);
      score += weight * SIGN[metric] * clamp((x - base.mean) / base.sd, -2.5, 2.5);
      norm += weight ** 2;
    });
    const composite = norm > 0 ? score / Math.sqrt(norm) : 0;
    const raw = 6 + 1.35 * composite + (player.won ? 0.35 : -0.35) + (player.starPlayer ? 0.4 : 0);
    return {
      ...player,
      ratios: ratios[i],
      rating: Math.round(clamp(raw, 1, 10) * 10) / 10,
      provisional: modeRows.length < CALIBRATED_AT
    };
  });
}

async function recordMatch(supabase, { matchId, mode, map, players }) {
  const { data: history, error } = await supabase.from('ath_match_stats')
    .select('brawler,mode,won,ratios,created_at')
    .neq('match_id', matchId)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw new Error(error.message);
  const rated = rateMatch(players, mode, history || []);
  const { error: saveError } = await supabase.from('ath_match_stats').upsert(rated.map((p) => ({
    match_id: matchId, discord_id: p.discordId, mode, map, brawler: p.brawler, won: p.won, star_player: Boolean(p.starPlayer),
    kills: p.kills, deaths: p.deaths, damage: p.damage, damage_taken: p.damageTaken, healing: p.healing, objective: p.objective,
    ratios: p.ratios, rating: p.rating
  })), { onConflict: 'match_id,discord_id' });
  if (saveError) throw new Error(saveError.message);
  return rated;
}

async function averageRating(supabase, discordId, last = 20) {
  const { data, error } = await supabase.from('ath_match_stats')
    .select('rating').eq('discord_id', discordId).order('created_at', { ascending: false }).limit(last);
  if (error || !data?.length) return null;
  return data.reduce((a, r) => a + Number(r.rating), 0) / data.length;
}

module.exports = { rateMatch, recordMatch, averageRating, roleOf };
