'use strict';

const META_DEFAULT = 'STANDARD';

// META_POWER supprimé (plus de bonus BUFFIES)
const META_POWER = {};

const ALL = [
  'Shelly', 'Colt', 'Brock', 'Nita', 'Jessie', 'Bull', 'Rosa', 'El Primo', 'Poco', 'Darryl',
  'Piper', 'Belle', 'Gene', 'Spike', 'Crow', 'Leon', 'Max', 'Sandy', 'Mortis', 'Frank',
  'Buster', 'Tara', 'Pam', 'Gus', 'Juju', 'Ruffs', 'Carl', 'Mina', 'Otis', 'Alli',
  'Griff', 'Meeple', 'Squeak', 'Surge', 'Trunk', 'Shade', 'Sam', 'Cordelius', 'Emz', 'Maisie',
  'Penny', 'Gale', 'Janet', 'Amber', 'Charlie', 'Lily', 'Hank', 'Moe', 'Chester', 'Finx',
  'Kenji', 'Ash', 'Rico', 'Melodie', 'Byron', 'Draco', 'Lumi',
  'Glowy', 'Kit', 'Najia', 'Gray', 'Damian', 'Sirius', 'Colette', 'Ziggy',
  'Berry', 'Dynamike', 'Bo', 'Stu', 'Bolt',
  'Pierce', 'Angelo', 'Bibi', 'Pearl', 'Edgar', 'Lou', 'Fang', 'Nova', 'Meg', 'Clancy',
  'Barley', 'Doug', 'Sprout', 'Nani', 'Tick', 'Grom', 'Willow', 'Larry & Lawrie',
  // Ajouts tier list du 26/07
  'Wendy', '8-Bit', 'Nori', 'Kaze', 'Jae-Yong', 'Gigi', 'RT', 'Lola', 'Ollie',
  'Bonnie', 'Buzz', 'Eve', 'Mandy', 'Jacky', 'Mr. P', 'Bea', 'Chuck', 'Mico', 'Cosmo', 'Vince', 'Thunder Frogs', 'Rey', 'Ruby'
];

// BASE_PRIORITY = priorité par défaut, valable pour toute map sans données spécifiques.
// MAP_PRIORITY_OVERRIDES permet de surcharger ces valeurs pour une map donnée dès qu'on a
// assez de recul (retours communautaires, résultats de matchs) sans devoir tout redéfinir.
// Clé = buildMapKey(mode, mapName), ex: "gemgrab|hard rock mine".
const MAP_PRIORITY_OVERRIDES = {
  // "gemgrab|hard rock mine": { Tara: 2, Frank: 1 },
};

function buildMapKey(mode, name) {
  const m = String(mode || 'unknown').trim().toLowerCase();
  const n = String(name || 'unknown').trim().toLowerCase();
  return `${m}|${n}`;
}

function getMapPriority(brawler, mapKey) {
  const overrides = mapKey ? MAP_PRIORITY_OVERRIDES[mapKey] : null;
  const base = (overrides && Object.prototype.hasOwnProperty.call(overrides, brawler))
    ? overrides[brawler]
    : (MAP_PRIORITY[brawler] || 0);

  // La tier list statique reste le point de départ (cold start), mais dès qu'on a assez
  // de vrais résultats de matchs SUR CETTE MAP précise pour ce brawler, on l'ajuste à la
  // hausse ou à la baisse — exactement le même principe que getLearnedCounters, mais pour
  // la priorité de map plutôt que pour les counters.
  const mapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
  return base + learnedSoloAdjustment(mapBucket, brawler);
}

const MAP_PRIORITY = {
  // Priorité 3 — meta S/SS/SSS (top absolu)
  Wendy: 3, Damian: 3, Bolt: 3, Nova: 3, Max: 3, Surge: 3, '8-Bit': 3, Griff: 3, Edgar: 3, Lou: 3, Kenji: 3,

  // Priorité 2 — tier A, top picks
  Meg: 2, Lumi: 2, Meeple: 2, Brock: 2, Ruffs: 2, Chester: 2, Emz: 2, Kit: 2, Pierce: 2, Angelo: 2,
  Otis: 2, Crow: 2, Byron: 2, Leon: 2, Shade: 2, Nori: 2, Charlie: 2, Stu: 2, Piper: 2, Pearl: 2,
  Carl: 2, Finx: 2, Mortis: 2, Colt: 2, Gene: 2, Alli: 2, Kaze: 2, Gale: 2, Glowy: 2,

  // Priorité 1 — tier B, picks solides
  Amber: 1, Sirius: 1, Penny: 1, Rico: 1, Moe: 1, Belle: 1, Mina: 1, Nita: 1, Najia: 1, Bo: 1,
  Lily: 1, Sandy: 1, Colette: 1, 'Jae-Yong': 1, Berry: 1, Ash: 1, Spike: 1, Cordelius: 1, Gray: 1,
  Trunk: 1, Poco: 1, Gus: 1, Gigi: 1, Willow: 1, Tara: 1, Fang: 1, 'Larry & Lawrie': 1, Hank: 1,
  Nani: 1, Bibi: 1, RT: 1, Lola: 1, Bull: 1, Ollie: 1, Melodie: 1, Janet: 1, Sprout: 1, Juju: 1,

  // Priorité 0 — tier C/D, sous-optimaux
  Bonnie: 0, Jessie: 0, Bea: 0, Shelly: 0, Buster: 0, Tick: 0, Clancy: 0, Barley: 0, Frank: 0,
  Buzz: 0, Ziggy: 0, Squeak: 0, Maisie: 0, Pam: 0, Eve: 0, Mandy: 0, Draco: 0, Darryl: 0, Mico: 0,
  Doug: 0, Dynamike: 0, Chuck: 0, Rosa: 0, Jacky: 0, Sam: 0, 'Mr. P': 0, 'El Primo': 0, Grom: 0,
};

// FALLBACK_COUNTERS = table de secours (cold start) utilisée UNIQUEMENT quand on n'a pas
// encore assez de vrais résultats de matchs pour un brawler donné (cf. REAL_RESULTS_CACHE
// et getLearnedCounters plus bas). Dès que suffisamment de matchs réels sont reportés via
// !draft resultat / les boutons "Vrai résultat", ces données codées en dur sont ignorées
// au profit des counters observés en jeu.
const FALLBACK_COUNTERS = {
  Bull: ['Shelly', 'Spike', 'Edgar'],
  Rosa: ['Shelly', 'Spike'],
  'El Primo': ['Shelly', 'Spike'],
  Darryl: ['Shelly'],
  Jessie: ['Belle'],
  Nita: ['Belle'],
  Poco: ['Spike', 'Emz', 'Shade'],
  Piper: ['Gene', 'Angelo'],
  Brock: ['Gene', 'Moe', 'Sirius', 'Angelo', 'Pierce'],
  Mortis: ['Shelly', 'Spike', 'Nita', 'Charlie', 'Sam', 'Chester'],
  Frank: ['Shelly', 'Spike', 'Colt', 'Bull', 'Edgar', 'Colette'],
  Buster: ['Spike', 'Colt', 'Belle'],
  Tara: ['Gene', 'Belle'],
  Pam: ['Spike', 'Belle'],
  Gus: ['Mortis', 'Leon'],
  Juju: ['Gene', 'Belle'],
  Ruffs: ['Spike', 'Belle', 'Gene', 'Glowy', 'Pierce'],
  Carl: ['Shelly', 'Spike'],
  Mina: ['Gene', 'Belle', 'Crow'],
  Otis: ['Gene', 'Belle', 'Spike', 'Colt', 'Crow', 'Chester'],
  Alli: ['Shelly', 'Spike', 'Nita', 'Kit', 'Bull', 'Otis', 'Crow'],
  Griff: ['Belle', 'Gene', 'Moe', 'Finx', 'Pierce'],
  Meeple: ['Belle', 'Gene', 'Mortis', 'Emz', 'Crow', 'Shade', 'Griff'],
  Squeak: ['Gene', 'Belle', 'Kenji'],
  Surge: ['Otis', 'Belle', 'Gene'],
  Trunk: ['Colt', 'Spike', 'Emz'],
  Sam: ['Shelly', 'Spike', 'Otis'],
  Cordelius: ['Belle', 'Gene', 'Otis'],
  Emz: ['Gene', 'Piper', 'Moe'],
  Maisie: ['Belle', 'Gene'],
  Penny: ['Mortis', 'Gale', 'Gene'],
  Gale: ['Gene', 'Belle', 'Mortis'],
  Janet: ['Belle', 'Gene', 'Piper', 'Spike', 'Colt'],
  Amber: ['Spike', 'Otis', 'Gene', 'Ash'],
  Charlie: ['Gene', 'Belle', 'Spike'],
  Lily: ['Shelly', 'Spike', 'Emz', 'Ash'],
  Hank: ['Spike', 'Otis', 'Colt'],
  Moe: ['Belle', 'Gene', 'Piper', 'Kenji'],
  Chester: ['Gene', 'Belle', 'Glowy', 'Pierce', 'Bolt', 'Ash', 'Otis', 'Griff', 'Najia'],
  Finx: ['Belle', 'Gene', 'Piper', 'Ash', 'Crow'],
  Kenji: ['Shelly', 'Spike', 'Otis', 'Dynamike'],
  Ash: ['Shelly', 'Emz', 'Spike', 'Shade', 'Griff'],
  Rico: ['Piper', 'Gene', 'Spike'],
  Melodie: ['Gene', 'Belle', 'Otis'],
  Byron: ['Mortis', 'Crow', 'Dynamike', 'Gene', 'Glowy', 'Angelo'],
  Berry: ['Dynamike', 'Mortis', 'Byron'],
  Draco: ['Spike', 'Otis'],
  Lumi: ['Gene', 'Belle'],
  Shade: ['Mortis', 'Frank', 'Emz', 'Kit', 'Najia', 'Damian'],
  Glowy: ['Kit', 'Bull', 'Najia', 'Sirius', 'Bolt'],
  Kit: ['Gray', 'Damian', 'Sirius'],
  Colette: ['Gray', 'Damian', 'Sirius', 'Crow', 'Moe', 'Ash', 'Shade', 'Najia'],
  Ziggy: ['Gray', 'Damian', 'Sirius'],
  Stu: ['Crow', 'Meeple'],
  Colt: ['Gene', 'Glowy'],
  Bolt: ['Gene', 'Chester', 'Glowy', 'Shelly'],
  Najia: ['Pierce', 'Crow', 'Moe'],
  Pearl: ['Angelo', 'Pierce', 'Otis'],
  Pierce: ['Sirius', 'Glowy', 'Mortis', 'Bolt', 'Edgar'],
  Angelo: ['Leon', 'Sirius'],
  Leon: ['Charlie', 'Angelo', 'Crow'],
  Dynamike: ['Edgar', 'Mortis'],
  Fang: ['Surge', 'Shelly'],
  Bo: ['Nova', 'Colette', 'Emz'],
  Meg: ['Crow', 'Leon'],
  Edgar: ['Gale', 'Clancy', 'Shelly'],
  Max: ['Shelly', 'Crow'],
  Sandy: ['Gene', 'Otis'],
  Darryl: ['Shelly', 'Spike'],
  Jessie: ['Belle', 'Mortis'],
  Barley: ['Gene', 'Belle', 'Mortis', 'Edgar'],
  Doug: ['Mortis', 'Crow', 'Dynamike', 'Gene', 'Angelo'],
  Sprout: ['Gene', 'Belle', 'Mortis', 'Crow'],
  Nani: ['Gene', 'Angelo', 'Leon', 'Mortis'],
  Tick: ['Edgar', 'Mortis', 'Leon'],
  Grom: ['Edgar', 'Mortis', 'Gene'],
  Willow: ['Mortis', 'Leon', 'Angelo'],
};

const USER_FIRST_TURN = ['USER', 'AI', 'AI', 'USER', 'USER', 'AI'];
const AI_FIRST_TURN = ['AI', 'USER', 'USER', 'AI', 'AI', 'USER'];
const TURN = USER_FIRST_TURN;

// =========================================================================
// RÔLES STRATÉGIQUES & CONFIG
// =========================================================================
const SUPPORTS = new Set(['Gus', 'Pam', 'Ruffs', 'Poco', 'Byron', 'Lumi', 'Kit', 'Gray', 'Berry', 'Doug']);
const MELEES = new Set(['Frank', 'Bull', 'Hank', 'Ash', 'El Primo', 'Mortis', 'Sam', 'Kenji', 'Lily', 'Rosa', 'Darryl', 'Draco', 'Trunk', 'Shade', 'Damian', 'Bolt', 'Bibi', 'Edgar', 'Fang', 'Nova', 'Meg']);
const SNIPERS_POKE = new Set(['Piper', 'Belle', 'Brock', 'Colt', 'Rico', 'Maisie', 'Janet', 'Najia', 'Colette', 'Dynamike', 'Bo', 'Griff', 'Pierce', 'Angelo', 'Pearl', 'Charlie', 'Penny', 'Lou', 'Amber', 'Barley', 'Sprout', 'Nani', 'Tick', 'Grom']);
const DIVE_UNITS = new Set(['Mortis', 'Alli', 'Crow', 'Lily', 'Kenji', 'Melodie', 'Glowy', 'Sirius', 'Ziggy', 'Stu', 'Bolt', 'Edgar', 'Leon', 'Fang', 'Shade']);
const DISABLES = new Set(['Spike', 'Otis', 'Rico', 'Cordelius', 'Bo', 'Gene', 'Chester', 'Mina', 'Charlie', 'Lou', 'Emz', 'Gale', 'Sprout', 'Willow']);

// Structure : { byMap: Map<mapKey, {pairs, trios}>, global: {pairs, trios} }
// "global" agrège TOUTES les maps confondues et sert de repli quand une paire/trio n'a pas
// encore assez d'échantillons sur la map précise (cold start par map).
let COMMUNITY_DRAFTS_CACHE = { byMap: new Map(), global: { trios: new Map(), pairs: new Map() } };

const MIN_SAMPLES = { pairs: 2, trios: 3 };

// =========================================================================
// APPRENTISSAGE CONTINU BASÉ SUR LES VRAIS RÉSULTATS DE MATCHS
// =========================================================================
// Contrairement à COMMUNITY_DRAFTS_CACHE (basé sur des votes/opinions "j'aime / j'aime pas"),
// REAL_RESULTS_CACHE est construit à partir des victoires/défaites RÉELLEMENT reportées par
// les joueurs après avoir joué la partie (table draft_matches, colonne real_winner).
// C'est une source de vérité plus fiable : on lui fait donc plus confiance (seuils
// d'échantillons plus bas, bonus plus marqués) et elle prime sur les votes communautaires,
// qui priment eux-mêmes sur les tables codées en dur (FALLBACK_COUNTERS / trios manuels),
// qui ne servent plus que de "cold start" tant qu'on manque de données réelles.
let REAL_RESULTS_CACHE = {
  byMap: new Map(),
  // "solo" = performance individuelle d'un brawler (indépendante des paires/trios/counters) :
  // sert à faire évoluer metaPowerOf (pouvoir global) et getMapPriority (priorité de map)
  // au fil des vrais résultats, plutôt que de rester figés sur des tables codées en dur.
  global: { trios: new Map(), pairs: new Map(), counters: new Map(), solo: new Map() }
};

const MIN_SAMPLES_REAL = { pairs: 2, trios: 2, counters: 2, solo: 3 };

// =========================================================================
// SCORE DE WILSON — SEUILLAGE STATISTIQUEMENT FIABLE
// =========================================================================
// Un ratio brut (up/total) est trompeur sur petit échantillon : 2 victoires sur 3 (66%)
// n'a pas la même fiabilité que 200 victoires sur 300 (66% aussi), pourtant les deux
// passaient avant les mêmes seuils fixes (>=0.55, >=0.65...). L'intervalle de Wilson donne
// une borne basse/haute qui se resserre automatiquement autour du ratio réel à mesure que
// les échantillons s'accumulent : peu de données => bornes larges => on n'agit que sur des
// signaux francs ; beaucoup de données => bornes serrées => on peut agir sur des signaux
// plus fins. z=1.64 correspond à un intervalle de confiance à ~90% (unilatéral).
const WILSON_Z = 1.64;

function wilsonInterval(up, total) {
  if (!total) return { lower: 0, upper: 1, center: 0.5 };
  const z = WILSON_Z;
  const n = total;
  const phat = up / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const margin = z * Math.sqrt((phat * (1 - phat) + z2 / (4 * n)) / n);
  const center = (phat + z2 / (2 * n)) / denom;
  const lower = Math.max(0, center - margin / denom);
  const upper = Math.min(1, center + margin / denom);
  return { lower, upper, center };
}

// Vrai si on peut affirmer avec confiance que le ratio réel dépasse `threshold` (borne basse).
function wilsonConfidentAbove(up, total, threshold) {
  return wilsonInterval(up, total).lower >= threshold;
}

// Vrai si on peut affirmer avec confiance que le ratio réel est sous `threshold` (borne haute).
function wilsonConfidentBelow(up, total, threshold) {
  return wilsonInterval(up, total).upper <= threshold;
}

// Ajustement appris (bonus/malus) basé sur la performance SOLO d'un brawler (win rate
// individuel, indépendant des paires/trios/counters) dans un bucket donné (map précise ou
// global). Sert de base à la fois à getMapPriority (ajustement par map) et à metaPowerOf
// (ajustement global, ex. suite à un patch d'équilibrage). Wilson garantit qu'on n'agit
// que quand on a assez de recul pour être confiant, peu importe le nombre brut d'échantillons.
function learnedSoloAdjustment(bucket, brawler) {
  const stat = bucket?.solo?.get(brawler);
  if (!stat || stat.total < MIN_SAMPLES_REAL.solo) return 0;
  if (wilsonConfidentAbove(stat.up, stat.total, 0.60)) return 1.5;
  if (wilsonConfidentAbove(stat.up, stat.total, 0.55)) return 0.75;
  if (wilsonConfidentBelow(stat.up, stat.total, 0.40)) return -1.5;
  if (wilsonConfidentBelow(stat.up, stat.total, 0.45)) return -0.75;
  return 0;
}

// Recharge REAL_RESULTS_CACHE depuis Supabase à partir des drafts dont le résultat réel
// (real_winner) a été reporté par un joueur. Pour chaque match :
//  - les brawlers du camp GAGNANT forment des paires/trios "positifs"
//  - les brawlers du camp PERDANT forment des paires/trios "négatifs"
//  - pour chaque brawler gagnant W face à un brawler perdant L, on incrémente la stat de
//    counter W->L (W a battu L dans ce contexte), ce qui remplace petit à petit
//    FALLBACK_COUNTERS par de la donnée observée en jeu.
// Demi-vie (en jours) utilisée pour pondérer les vrais résultats de matchs par ancienneté :
// un match reporté aujourd'hui compte pour 1, un match reporté il y a AGE_HALF_LIFE_DAYS
// jours ne compte plus que pour 0.5, etc. Le meta de Brawl Stars bouge vite (updates
// d'équilibrage régulières), donc un résultat vieux de plusieurs mois doit peser beaucoup
// moins qu'un résultat d'hier sans pour autant être totalement ignoré.
const AGE_HALF_LIFE_DAYS = 45;

function recencyWeight(reportedAt) {
  if (!reportedAt) return 1; // pas de date connue → on ne pénalise pas (ancien schéma / valeur manquante)
  const ageMs = Date.now() - new Date(reportedAt).getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  if (!Number.isFinite(ageDays) || ageDays < 0) return 1;
  return Math.pow(0.5, ageDays / AGE_HALF_LIFE_DAYS);
}

async function refreshRealResultsCache(supabaseClient) {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('draft_matches')
      .select('user_picks, ai_picks, map_mode, map_name, real_winner, user_victoire, real_winner_reported_at')
      .not('real_winner', 'is', null)
      .neq('real_winner', 'draw');
    if (error) throw error;

    const byMap = new Map();
    const global = { trios: new Map(), pairs: new Map(), counters: new Map(), solo: new Map() };

    const ensureMapBucket = (mapKey) => {
      if (!byMap.has(mapKey)) byMap.set(mapKey, { trios: new Map(), pairs: new Map(), counters: new Map(), solo: new Map() });
      return byMap.get(mapKey);
    };
    // `weight` (pondération de récence) remplace le "+1" fixe d'origine : un match récent
    // pèse presque 1, un match ancien pèse une fraction, sans jamais tomber à 0 (long tail).
    const bump = (bucket, kind, key, isWin, weight) => {
      const current = bucket[kind].get(key) || { up: 0, down: 0, total: 0 };
      if (isWin) current.up += weight; else current.down += weight;
      current.total += weight;
      bucket[kind].set(key, current);
    };

    for (const row of (data || [])) {
      // user_victoire est un champ explicite et sans ambiguïté (booléen, généré côté
      // Supabase) : true = la draft de l'utilisateur a gagné, false = celle de l'IA a
      // gagné. On ne se base plus sur une réinterprétation du texte real_winner ici.
      if (row.user_victoire === null || row.user_victoire === undefined) continue;
      const winnerPicks = row.user_victoire ? (row.user_picks || []) : (row.ai_picks || []);
      const loserPicks = row.user_victoire ? (row.ai_picks || []) : (row.user_picks || []);
      if (winnerPicks.length < 2) continue;

      const weight = recencyWeight(row.real_winner_reported_at);
      const mapKey = buildMapKey(row.map_mode, row.map_name);
      const mapBucket = ensureMapBucket(mapKey);

      // Paires côté gagnant = paires "positives", côté perdant = paires "négatives"
      for (let i = 0; i < winnerPicks.length; i++) {
        for (let j = i + 1; j < winnerPicks.length; j++) {
          const sorted = [winnerPicks[i], winnerPicks[j]].sort();
          const key = `${sorted[0]}_${sorted[1]}`;
          bump(mapBucket, 'pairs', key, true, weight);
          bump(global, 'pairs', key, true, weight);
        }
      }
      for (let i = 0; i < loserPicks.length; i++) {
        for (let j = i + 1; j < loserPicks.length; j++) {
          const sorted = [loserPicks[i], loserPicks[j]].sort();
          const key = `${sorted[0]}_${sorted[1]}`;
          bump(mapBucket, 'pairs', key, false, weight);
          bump(global, 'pairs', key, false, weight);
        }
      }

      // Trios stricts (uniquement si le camp a bien 3 picks)
      if (winnerPicks.length === 3) {
        const sorted = [...winnerPicks].sort();
        const key = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
        bump(mapBucket, 'trios', key, true, weight);
        bump(global, 'trios', key, true, weight);
      }
      if (loserPicks.length === 3) {
        const sorted = [...loserPicks].sort();
        const key = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
        bump(mapBucket, 'trios', key, false, weight);
        bump(global, 'trios', key, false, weight);
      }

      // Counters : chaque brawler gagnant W vs chaque brawler perdant L de ce match
      for (const w of winnerPicks) {
        for (const l of loserPicks) {
          if (w === l) continue;
          const key = `${w}->${l}`;
          bump(mapBucket, 'counters', key, true, weight);
          bump(global, 'counters', key, true, weight);
          // La relation inverse (L a affronté W et a perdu) compte comme un échantillon
          // négatif pour "L counter W", sans quoi seule la moitié du signal serait captée.
          const reverseKey = `${l}->${w}`;
          bump(mapBucket, 'counters', reverseKey, false, weight);
          bump(global, 'counters', reverseKey, false, weight);
        }
      }

      // Performance individuelle (indépendante des paires/trios) : sert de base à
      // metaPowerOf (pouvoir global appris) et à l'ajustement appris de getMapPriority.
      for (const w of winnerPicks) {
        bump(mapBucket, 'solo', w, true, weight);
        bump(global, 'solo', w, true, weight);
      }
      for (const l of loserPicks) {
        bump(mapBucket, 'solo', l, false, weight);
        bump(global, 'solo', l, false, weight);
      }
    }

    REAL_RESULTS_CACHE = { byMap, global };
    console.log(`[Draft AI] Apprentissage réel synchronisé : ${byMap.size} maps, ${global.trios.size} trios et ${global.pairs.size} paires basés sur des vrais résultats de matchs (pondérés par récence, demi-vie ${AGE_HALF_LIFE_DAYS}j).`);
  } catch (err) {
    console.error("[Draft AI] Erreur de synchronisation du cache de résultats réels:", err);
  }
}

// Cherche d'abord la stat sur la map précise (si assez d'échantillons), sinon retombe sur
// l'agrégat global toutes maps confondues. Priorité : résultats réels > votes communautaires.
// Retourne aussi la "source" pour debug/monitoring.
function getSynergyStat(kind, key, mapKey) {
  const realMapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
  const realMapStat = realMapBucket ? realMapBucket[kind].get(key) : null;
  if (realMapStat && realMapStat.total >= MIN_SAMPLES_REAL[kind]) {
    return { stat: realMapStat, source: 'real_map' };
  }
  const realGlobalStat = REAL_RESULTS_CACHE.global[kind].get(key);
  if (realGlobalStat && realGlobalStat.total >= MIN_SAMPLES_REAL[kind]) {
    return { stat: realGlobalStat, source: 'real_global' };
  }

  const mapBucket = mapKey ? COMMUNITY_DRAFTS_CACHE.byMap.get(mapKey) : null;
  const mapStat = mapBucket ? mapBucket[kind].get(key) : null;
  if (mapStat && mapStat.total >= MIN_SAMPLES[kind]) {
    return { stat: mapStat, source: 'map' };
  }
  const globalStat = COMMUNITY_DRAFTS_CACHE.global[kind].get(key);
  if (globalStat && globalStat.total >= MIN_SAMPLES[kind]) {
    return { stat: globalStat, source: 'global' };
  }
  return null;
}

// Renvoie la liste des brawlers qui contrent réellement `brawler`, triés du plus fiable
// au moins fiable, en se basant sur REAL_RESULTS_CACHE.counters ; si aucun échantillon
// suffisant n'existe encore, on retombe sur FALLBACK_COUNTERS (table codée en dur).
function getLearnedCounters(brawler, mapKey) {
  const results = [];
  const seen = new Set();

  const collect = (bucket) => {
    if (!bucket) return;
    for (const [key, stat] of bucket.counters.entries()) {
      const [w, l] = key.split('->');
      if (l !== brawler || seen.has(w)) continue;
      if (stat.total < MIN_SAMPLES_REAL.counters) continue;
      if (!wilsonConfidentAbove(stat.up, stat.total, 0.55)) continue;
      const ratio = stat.up / stat.total;
      results.push({ brawler: w, ratio, samples: stat.total });
      seen.add(w);
    }
  };

  const mapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
  collect(mapBucket);
  collect(REAL_RESULTS_CACHE.global);

  if (results.length > 0) {
    return results.sort((a, b) => b.ratio - a.ratio).map((r) => r.brawler);
  }

  // Cold start : pas encore assez de vrais résultats pour ce brawler → table de secours.
  return FALLBACK_COUNTERS[brawler] || [];
}

// Bonus/malus de score à appliquer quand `candidate` fait suite à `lastUserPick`, basé en
// priorité sur les vrais résultats observés (ratio de victoires précis), et sur un bonus
// fixe de secours si on ne dispose pas encore d'assez de données réelles.
function getCounterBonus(lastUserPick, candidate, mapKey) {
  if (!lastUserPick) return 0;

  const key = `${candidate}->${lastUserPick}`;
  const mapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
  const mapStat = mapBucket ? mapBucket.counters.get(key) : null;
  if (mapStat && mapStat.total >= MIN_SAMPLES_REAL.counters) {
    if (wilsonConfidentAbove(mapStat.up, mapStat.total, 0.55)) return 1.5 + mapStat.up / mapStat.total;
    if (wilsonConfidentBelow(mapStat.up, mapStat.total, 0.45)) return -1.0;
  } else {
    const globalStat = REAL_RESULTS_CACHE.global.counters.get(key);
    if (globalStat && globalStat.total >= MIN_SAMPLES_REAL.counters) {
      if (wilsonConfidentAbove(globalStat.up, globalStat.total, 0.55)) return 1.5 + globalStat.up / globalStat.total;
      if (wilsonConfidentBelow(globalStat.up, globalStat.total, 0.45)) return -1.0;
    }
  }

  // Cold start : table de secours codée en dur.
  if ((FALLBACK_COUNTERS[lastUserPick] || []).includes(candidate)) return 2.5;
  return 0;
}

const NAME_LOOKUP = ALL.reduce((acc, name) => { acc.set(normalizeName(name), name); return acc; }, new Map());
const NORMALIZED_BRAWLERS = ALL.map((name) => ({ name, normalized: normalizeName(name) })).sort((a, b) => b.normalized.length - a.normalized.length);

function normalizeName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function resolveBrawler(input) { const normalized = normalizeName(input); return NAME_LOOKUP.get(normalized) || null; }

function findBrawlerInText(text) {
  const normalized = normalizeName(text);
  if (!normalized) return null;
  for (const entry of NORMALIZED_BRAWLERS) {
    if (normalized.includes(entry.normalized)) return entry.name;
  }
  return null;
}

// Cache communautaire Supabase
// Remplace ta fonction existante dans draft.js
// =========================================================================
// CACHE COMMUNAUTAIRE & INTELLIGENCE EN TEMPS RÉEL
// =========================================================================

// Cache mis à jour à la volée
async function refreshCommunityDraftsCache(supabaseClient) {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('draft_community_evals')
      .select('brawler_1, brawler_2, brawler_3, upvotes, downvotes, mid_votes, map_mode, map_name');
    if (error) throw error;

    const byMap = new Map();
    const global = { trios: new Map(), pairs: new Map() };

    const ensureMapBucket = (mapKey) => {
      if (!byMap.has(mapKey)) byMap.set(mapKey, { trios: new Map(), pairs: new Map() });
      return byMap.get(mapKey);
    };
    const accumulate = (bucket, kind, key, up, down, total) => {
      const current = bucket[kind].get(key) || { up: 0, down: 0, total: 0 };
      current.up += up;
      current.down += down;
      current.total += total;
      bucket[kind].set(key, current);
    };

    for (const row of data) {
      const up = row.upvotes || 0;
      const down = row.downvotes || 0;
      const mid = row.mid_votes || 0;
      const total = up + down + mid;

      if (total === 0) continue;

      const brawlers = [row.brawler_1, row.brawler_2, row.brawler_3].filter(Boolean);
      // Toutes les lignes ont une map (map_mode/map_name par défaut 'unknown' côté insertion),
      // donc "unknown|unknown" existe aussi comme une map à part entière dans byMap — ce n'est
      // pas grave, elle est simplement peu utile et se fera dépasser par le fallback global.
      const mapKey = buildMapKey(row.map_mode, row.map_name);
      const mapBucket = ensureMapBucket(mapKey);

      // 1. Enregistrement du Trio strict (par map + global)
      if (brawlers.length === 3) {
        const sortedTrio = [...brawlers].sort();
        const trioKey = `${sortedTrio[0]}_${sortedTrio[1]}_${sortedTrio[2]}`;
        accumulate(mapBucket, 'trios', trioKey, up, down, total);
        accumulate(global, 'trios', trioKey, up, down, total);
      }

      // 2. Décomposition en Duos (Paires) pour l'apprentissage en temps réel (par map + global)
      for (let i = 0; i < brawlers.length; i++) {
        for (let j = i + 1; j < brawlers.length; j++) {
          const sortedPair = [brawlers[i], brawlers[j]].sort();
          const pairKey = `${sortedPair[0]}_${sortedPair[1]}`;
          accumulate(mapBucket, 'pairs', pairKey, up, down, total);
          accumulate(global, 'pairs', pairKey, up, down, total);
        }
      }
    }

    COMMUNITY_DRAFTS_CACHE = { byMap, global };
    console.log(`[Draft AI] Cerveau temps réel synchronisé : ${byMap.size} maps, ${global.trios.size} trios et ${global.pairs.size} synergies de duos (global toutes maps).`);
  } catch (err) {
    console.error("[Draft AI] Erreur de synchronisation du cache:", err);
  }
}

function getMetaConfig() {
  return {
    comebackBonus: 1.5, doubleDiveNoStopPenalty: 1.0, supportPressurePenalty: 2.0,
    hankPenalty: 1.0, kenjiPenalty: 0.5, frankPenalty: 0.8, defeatCompositionPenalty: 1.5
  };
}

// Pouvoir global appris d'un brawler (indépendant de la map précise) : reflète, par
// exemple, un patch d'équilibrage récent, à partir du win rate individuel observé toutes
// maps confondues. Reste à 0 tant qu'on n'a pas assez de vrais résultats (cold start).
function metaPowerOf(brawler, metaProfile) {
  return learnedSoloAdjustment(REAL_RESULTS_CACHE.global, brawler);
}

function metaHpBonusOf(brawler) {
  if (brawler === 'Mina') return 0;
  if (MELEES.has(brawler)) return 0.6;
  if (SUPPORTS.has(brawler)) return 0.4;
  if (SNIPERS_POKE.has(brawler)) return 0.2;
  return 0.3;
}

// FALLBACK_TRIOS = table de secours (cold start), utilisée uniquement tant qu'aucun vrai
// résultat de match / vote communautaire suffisant n'existe pour le trio en question
// (cf. boucle dans evaluateDraft). Ce sont les anciens bonus/malus "TRIOS HISTORIQUES
// MANUELS", conservés comme point de départ raisonnable avant que l'apprentissage réel
// prenne le relais.
const FALLBACK_TRIOS = [
  { trio: ['Kit', 'Bull', 'Najia'], bonus: 2.0 },
  { trio: ['Glowy', 'Shade', 'Alli'], bonus: -1.5 },
  { trio: ['Gray', 'Damian', 'Sirius'], bonus: 2.0 },
  { trio: ['Kit', 'Colette', 'Ziggy'], bonus: -1.5 },
  { trio: ['Shelly', 'Dynamike', 'Bo'], bonus: 2.0 },
  { trio: ['Byron', 'Berry', 'Kenji'], bonus: -1.8 },
  { trio: ['Crow', 'Chester', 'Meeple'], bonus: 2.0 },
  { trio: ['Otis', 'Stu', 'Colette'], bonus: -1.5 },
  { trio: ['Glowy', 'Gene', 'Chester'], bonus: 2.0 },
  { trio: ['Bolt', 'Byron', 'Ruffs'], bonus: -1.5 },
  { trio: ['Moe', 'Finx', 'Sirius'], bonus: 2.0 },
  { trio: ['Colette', 'Brock', 'Griff'], bonus: -1.5 },
  { trio: ['Angelo', 'Pierce', 'Mina'], bonus: 2.2 },
  { trio: ['Byron', 'Pearl', 'Brock'], bonus: -1.5 },
  { trio: ['Edgar', 'Crow', 'Chester'], bonus: 2.5 },
  { trio: ['Mina', 'Stu', 'Meeple'], bonus: -1.5 },
  { trio: ['Bolt', 'Penny', 'Crow'], bonus: 2.5 },
  { trio: ['Pierce', 'Lou', 'Chester'], bonus: -1.5 },
  { trio: ['Charlie', 'Leon', 'Angelo'], bonus: 2.2 },
  { trio: ['Gene', 'Mortis', 'Belle'], bonus: -1.5 },
  { trio: ['Edgar', 'Colette', 'Surge'], bonus: 2.7 },
  { trio: ['Dynamike', 'Frank', 'Fang'], bonus: -1.5 },
  { trio: ['Ash', 'Moe', 'Najia'], bonus: 2.8 },
  { trio: ['Colette', 'Chester', 'Lily'], bonus: -1.5 },
  { trio: ['Ash', 'Ruffs', 'Otis'], bonus: 2.9 },
  { trio: ['Chester', 'Amber', 'Finx'], bonus: -1.5 },
  { trio: ['Kenji', 'Crow', 'Otis'], bonus: 2.8 },
  { trio: ['Pearl', 'Chester', 'Alli'], bonus: -1.5 },
  { trio: ['Shade', 'Lumi', 'Colette'], bonus: 2.6 },
  { trio: ['Ash', 'Poco', 'Chester'], bonus: -1.5 },
  { trio: ['Ash', 'Griff', 'Chester'], bonus: 2.7 },
  { trio: ['Edgar', 'Colette', 'Meeple'], bonus: -1.5 },
  { trio: ['Chester', 'Shade', 'Pierce'], bonus: 2.6 },
  { trio: ['Colette', 'Meeple', 'Ruffs'], bonus: -1.5 },
  { trio: ['Nova', 'Crow', 'Leon'], bonus: 2.8 },
  { trio: ['Edgar', 'Bo', 'Meg'], bonus: -1.5 },
  { trio: ['Kenji', 'Colette', 'Chester'], bonus: 2.6 },
  { trio: ['Moe', 'Bo', 'Leon'], bonus: -1.5 },
  { trio: ['Najia', 'Emz', 'Edgar'], bonus: 2.7 },
  { trio: ['Chester', 'Meeple', 'Pierce'], bonus: -1.5 },
  { trio: ['Moe', 'Crow', 'Finx'], bonus: 2.7 },
  { trio: ['Najia', 'Emz', 'Chester'], bonus: -1.5 },
  { trio: ['Sam', 'Nova', 'Crow'], bonus: 2.8 },
  { trio: ['Sirius', 'Najia', 'Mortis'], bonus: -1.5 },
  { trio: ['Chester', 'Najia', 'Kenji'], bonus: 2.6 },
  { trio: ['Colette', 'Mortis', 'Squeak'], bonus: -1.5 },
  { trio: ['Clancy', 'Gale', 'Byron'], bonus: 2.9 },
  { trio: ['Edgar', 'Berry', 'Charlie'], bonus: -1.5 }
];

// =========================================================================
// ÉVALUATION DE LA STRATÉGIE
// =========================================================================
function evaluateDraft(picks, metaProfile = META_DEFAULT, mapKey = null) {
  const cfg = getMetaConfig(metaProfile);
  let score = 0;

  for (const b of picks) {
    score += getMapPriority(b, mapKey) + metaPowerOf(b, metaProfile) + metaHpBonusOf(b);
  }

  const has = (x) => picks.includes(x);

  // --- TRIOS : apprentissage réel > votes communautaires > table de secours ---
  // FALLBACK_TRIOS n'est appliquée QUE si aucune donnée réelle/communautaire suffisante
  // n'existe encore pour ce trio précis (cf. getSynergyStat plus bas, qui a déjà la
  // priorité et vérifie exactement les mêmes clés). Ainsi, dès que des vrais résultats de
  // matchs s'accumulent pour un trio donné, le bonus codé en dur est automatiquement
  // remplacé par le ratio de victoires observé.
  for (const { trio, bonus } of FALLBACK_TRIOS) {
    if (!trio.every(has)) continue;
    const sorted = [...trio].sort();
    const trioKey = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
    if (getSynergyStat('trios', trioKey, mapKey)) continue; // déjà couvert par de la vraie donnée
    score += bonus;
  }

  // --- CONNECTIVITÉ SUPABASE EN TEMPS RÉEL (DYNAMIC SYNERGIES) ---
  // Priorité aux stats de la map précise ; repli automatique sur le global toutes maps
  // confondues si la map n'a pas encore assez d'échantillons (cf. getSynergyStat).
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      const sortedPair = [picks[i], picks[j]].sort();
      const pairKey = `${sortedPair[0]}_${sortedPair[1]}`;
      const found = getSynergyStat('pairs', pairKey, mapKey);
      if (found) {
        if (wilsonConfidentAbove(found.stat.up, found.stat.total, 0.65)) score += 1.5;
        if (wilsonConfidentBelow(found.stat.up, found.stat.total, 0.35)) score -= 1.5;
      }
    }
  }

  if (picks.length === 3) {
    const sortedTrio = [...picks].sort();
    const trioKey = `${sortedTrio[0]}_${sortedTrio[1]}_${sortedTrio[2]}`;
    const found = getSynergyStat('trios', trioKey, mapKey);
    if (found) {
      if (wilsonConfidentAbove(found.stat.up, found.stat.total, 0.70)) score += 2.0;
      if (wilsonConfidentBelow(found.stat.up, found.stat.total, 0.35)) score -= 2.5;
    }
  }

  // --- LOGIQUE ARCHÉTYPES ---
  if (has('Tara') || has('Gene') || has('Belle') || has('Juju') || has('Mina') || has('Otis') || has('Griff') || has('Meeple') || has('Squeak') || has('Spike') || has('Cordelius') || has('Emz') || has('Maisie') || has('Moe') || has('Finx') || has('Rico') || has('Lumi') || has('Charlie') || has('Najia') || has('Colette') || has('Dynamike') || has('Chester') || has('Pierce') || has('Angelo') || has('Amber')) {
    score += 1;
  }

  const diveCount = [...DIVE_UNITS].filter((d) => has(d)).length;
  if (diveCount > 0) score += 1;
  if (diveCount >= 2 && !['Otis', 'Spike', 'Rico', 'Cordelius', 'Shelly', 'Chester', 'Charlie', 'Lou', 'Emz', 'Gale'].some(x => has(x))) {
    score -= cfg.doubleDiveNoStopPenalty;
  }

  const supportCount = [...SUPPORTS].filter((s) => has(s)).length;
  if (supportCount > 0) score += 0.5;
  if (supportCount >= 2) score -= cfg.supportPressurePenalty;

  const hasDisable = ['Spike', 'Otis', 'Rico', 'Bo', 'Gene', 'Chester', 'Mina', 'Charlie', 'Lou', 'Emz', 'Gale'].some(x => has(x));
  if (hasDisable) score += 1;
  if (diveCount > 0 && hasDisable) score += cfg.comebackBonus;

  if (has('Bull')) score += 0.2;
  if (has('Hank')) score -= cfg.hankPenalty;
  if (has('Frank')) score -= cfg.frankPenalty;
  if (has('Kenji')) score -= cfg.kenjiPenalty;
  if (has('Ash') && !(has('Moe') && has('Najia')) && !(has('Ruffs') && has('Otis')) && !(has('Griff') && has('Chester'))) score -= 1.0;

  if ([...MELEES].filter((m) => has(m)).length >= 2) score -= 1.5;

  return score;
}

// Nombre de candidats explorés pour anticiper la réponse du joueur (cf. pickAI). Trié par
// priorité statique décroissante pour garder les meilleurs candidats plausibles sans
// scanner tout le pool disponible (~90 brawlers) à chaque candidat de l'IA.
const LOOKAHEAD_POOL_SIZE = 20;

// Simule le meilleur coup que le joueur pourrait jouer ensuite (parmi `pool`), en supposant
// qu'il cherche lui aussi à maximiser son propre score — et éventuellement à contrer le
// dernier pick de l'IA (`aiLastPick`). Renvoie le score projeté du joueur après ce coup
// hypothétique, ou son score actuel si aucune amélioration n'est trouvée / pool vide.
function simulateUserBestReply(aiLastPick, userPicks, pool, metaProfile, mapKey) {
  let bestScore = evaluateDraft(userPicks, metaProfile, mapKey);
  for (const candidate of pool) {
    let score = evaluateDraft([...userPicks, candidate], metaProfile, mapKey);
    score += getCounterBonus(aiLastPick, candidate, mapKey);
    if (score > bestScore) bestScore = score;
  }
  return bestScore;
}

function pickAI({ available, lastUserPick, aiPicks = [], userPicks = [], metaProfile = META_DEFAULT, mapKey = null }) {
  if (!available.length) return '';

  let bestPick = available[0];
  let bestDelta = -Infinity;

  for (const candidate of available) {
    let currentAiPicks = [...aiPicks, candidate];
    let aiScore = evaluateDraft(currentAiPicks, metaProfile, mapKey);

    aiScore += getCounterBonus(lastUserPick, candidate, mapKey);

    const remainingAfterCandidate = available.filter(b => b !== candidate && !aiPicks.includes(b));

    if (currentAiPicks.length < 3) {
      let bestTrioBonus = 0;
      for (const b2 of remainingAfterCandidate.slice(0, 15)) {
        const simulatedTrio = [...currentAiPicks, b2].slice(0, 3);
        if (simulatedTrio.length === 3) {
          const sorted = [...simulatedTrio].sort();
          const cacheKey = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
          const found = getSynergyStat('trios', cacheKey, mapKey);
          if (found) {
            if (wilsonConfidentAbove(found.stat.up, found.stat.total, 0.70)) bestTrioBonus = Math.max(bestTrioBonus, 2.0);
            if (wilsonConfidentBelow(found.stat.up, found.stat.total, 0.35)) bestTrioBonus = Math.min(bestTrioBonus, -2.5);
          }
        }
      }
      aiScore += bestTrioBonus;
    }

    // --- LOOKAHEAD : anticipe la meilleure réponse du joueur à ce candidat plutôt que de
    // comparer à son score actuel figé. Un pick qui semble bon dans l'instant peut être un
    // mauvais choix s'il laisse un contre-pick évident au joueur juste après.
    let userScore;
    if (userPicks.length < 3 && remainingAfterCandidate.length) {
      const pool = remainingAfterCandidate
        .slice()
        .sort((a, b) => getMapPriority(b, mapKey) - getMapPriority(a, mapKey))
        .slice(0, LOOKAHEAD_POOL_SIZE);
      userScore = simulateUserBestReply(candidate, userPicks, pool, metaProfile, mapKey);
    } else {
      userScore = evaluateDraft(userPicks, metaProfile, mapKey);
    }

    let delta = aiScore - userScore;

    if (delta > bestDelta) {
      bestDelta = delta;
      bestPick = candidate;
    }
  }

  return bestPick;
}

function firstPickScore(brawler, metaProfile = META_DEFAULT, mapKey = null) {
  return getMapPriority(brawler, mapKey) + metaPowerOf(brawler, metaProfile) + metaHpBonusOf(brawler) + evaluateDraft([brawler], metaProfile, mapKey);
}

/**
 * Calcule les bans IA selon qui pick en premier.
 *
 * - Si l'IA pick en premier (firstPick === 'AI') :
 *   Elle banne les meilleurs picks adverses (ce qui gênerait l'utilisateur pour contrer son ouverture).
 *   Stratégie offensive : bannir les counters potentiels de ses futurs picks.
 *
 * - Si l'IA pick en second (firstPick === 'USER') :
 *   Elle banne les meilleurs picks du pool (pour forcer l'utilisateur à se rabattre sur du sous-optimal).
 *   Stratégie défensive : bannir les meilleures options du pool global.
 */
function computeAIBans(metaProfile, bannedByUser, firstPick = 'USER', mapKey = null) {
  const candidates = ALL.filter((b) => !bannedByUser.has(b));

  if (firstPick === 'AI') {
    // L'IA pick en premier : elle identifie ses 3 meilleurs picks potentiels,
    // puis banne les counters de ces picks parmi les brawlers disponibles.
    const topAIPicks = [...candidates]
      .map((b) => ({ b, s: firstPickScore(b, metaProfile, mapKey) }))
      .sort((x, y) => y.s - x.s)
      .slice(0, 5)
      .map((x) => x.b);

    // Collecter tous les counters potentiels des top picks IA
    const counterSet = new Set();
    for (const pick of topAIPicks) {
      for (const counter of getLearnedCounters(pick, mapKey)) {
        if (candidates.includes(counter)) counterSet.add(counter);
      }
    }

    // Parmi ces counters, bannir les 3 les mieux scorés
    const counterBans = [...counterSet]
      .map((b) => ({ b, s: firstPickScore(b, metaProfile, mapKey) }))
      .sort((x, y) => y.s - x.s)
      .slice(0, 3)
      .map((x) => x.b);

    // Si on a moins de 3 counters, compléter avec les meilleurs picks du pool
    if (counterBans.length < 3) {
      const alreadyBanned = new Set(counterBans);
      const fillers = [...candidates]
        .filter((b) => !alreadyBanned.has(b))
        .map((b) => ({ b, s: firstPickScore(b, metaProfile, mapKey) }))
        .sort((x, y) => y.s - x.s)
        .slice(0, 3 - counterBans.length)
        .map((x) => x.b);
      return [...counterBans, ...fillers];
    }

    return counterBans;
  }

  // firstPick === 'USER' : l'IA pick en second, stratégie défensive
  // Bannir les 3 meilleurs picks du pool pour affaiblir le choix adverse
  return [...candidates]
    .map((b) => ({ b, s: firstPickScore(b, metaProfile, mapKey) }))
    .sort((x, y) => y.s - x.s)
    .slice(0, 3)
    .map((x) => x.b);
}

function createSession(ownerId, metaProfile = META_DEFAULT, options = {}) {
  const firstPick = options.firstPick || (Math.random() < 0.5 ? 'USER' : 'AI');
  // La map (mode + nom) doit être connue AVANT le calcul des bans IA pour que ceux-ci
  // reflètent déjà le meta de cette map précise (fallback global si pas assez de données).
  const map = options.map || null;
  const mapKey = map ? buildMapKey(map.mode, map.name) : null;
  // Les bans IA sont calculés une seule fois, dès la création de la session,
  // AVANT que l'utilisateur ait banni quoi que ce soit. Ils ne dépendent donc
  // jamais des bans de l'utilisateur et ne doivent pas être affichés tant que
  // celui-ci n'a pas terminé ses 3 bans (voir unified-bot.js).
  const aiBans = computeAIBans(metaProfile, new Set(), firstPick, mapKey);
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    ownerId, metaProfile, firstPick, turnOrder: firstPick === 'AI' ? AI_FIRST_TURN : USER_FIRST_TURN,
    isAIDraft: options.isAIDraft ?? true,
    map, mapKey,
    phase: 'BAN', userBans: [], aiBans, userPicks: [], aiPicks: [], step: 0,
    resultSaved: false, resultAnnounced: false
  };
}

function getAIBans(session) {
  // Bans figés au moment de la création de la session (voir createSession).
  return session.aiBans || [];
}
function getGlobalBans(session) { return new Set([...getAIBans(session), ...session.userBans]); }
function getAvailable(session) { const bans = getGlobalBans(session); const taken = new Set([...session.userPicks, ...session.aiPicks]); return ALL.filter((b) => !bans.has(b) && !taken.has(b)); }
function getTurn(session) { const order = session.turnOrder || TURN; return session.step >= order.length ? null : order[session.step]; }
function isDraftDone(session) { return session.step >= (session.turnOrder || TURN).length; }

function applyUserBan(session, brawler) {
  // Un brawler banni côté IA peut aussi être banni côté joueur (ban commun
  // possible des deux côtés) : on ne bloque plus ce cas. On empêche
  // uniquement de bannir deux fois le même brawler soi-même.
  if (session.phase !== 'BAN' || session.userBans.length >= 3 || session.userBans.includes(brawler)) return { ok: false };
  session.userBans.push(brawler);
  if (session.userBans.length >= 3) { session.phase = 'DRAFT'; session.step = 0; }
  return { ok: true };
}

function applyUserPick(session, brawler) {
  if (session.phase !== 'DRAFT' || isDraftDone(session) || getTurn(session) !== 'USER' || !getAvailable(session).includes(brawler)) return { ok: false };
  session.userPicks.push(brawler);
  session.step += 1;
  return { ok: true };
}

function runAiPicks(session) {
  while (session.phase === 'DRAFT' && !isDraftDone(session) && getTurn(session) === 'AI') {
    const available = getAvailable(session);
    if (!available.length) break;
    const pick = pickAI({ available, lastUserPick: session.userPicks[session.userPicks.length - 1], aiPicks: session.aiPicks, userPicks: session.userPicks, metaProfile: session.metaProfile, mapKey: session.mapKey });
    if (!pick) break;
    session.aiPicks.push(pick);
    session.step += 1;
  }
}

function summarizeResult(session) {
  if (session.phase !== 'DRAFT' || !isDraftDone(session)) return null;
  const userScore = evaluateDraft(session.userPicks, session.metaProfile, session.mapKey);
  const aiScore = evaluateDraft(session.aiPicks, session.metaProfile, session.mapKey);
  return { userScore, aiScore, winner: userScore > aiScore ? 'user' : (aiScore > userScore ? 'ai' : 'draw') };
}

function estimateWinChance(userScore, aiScore) { return Math.round((1 / (1 + Math.exp(-(userScore - aiScore)))) * 100); }

function analyzePicks(picks, metaProfile, mapKey = null) {
  return {
    mapPriority: picks.reduce((sum, b) => sum + getMapPriority(b, mapKey), 0),
    metaPower: picks.reduce((sum, b) => sum + metaPowerOf(b, metaProfile), 0),
    hpBonus: picks.reduce((sum, b) => sum + metaHpBonusOf(b), 0),
    supports: picks.filter((b) => SUPPORTS.has(b)).length,
    melees: picks.filter((b) => MELEES.has(b)).length,
    snipers: picks.filter((b) => SNIPERS_POKE.has(b)).length,
    disables: picks.filter((b) => DISABLES.has(b)).length,
    dives: picks.filter((b) => DIVE_UNITS.has(b)).length
  };
}

function buildVictoryArguments(session) {
  const summary = summarizeResult(session);
  if (!summary || summary.winner === 'draw') return ['Overall balanced compositions.'];

  const isUser = summary.winner === 'user';
  const winnerPicks = isUser ? session.userPicks : session.aiPicks;
  const loserPicks = isUser ? session.aiPicks : session.userPicks;
  const wM = analyzePicks(winnerPicks, session.metaProfile, session.mapKey);
  const lM = analyzePicks(loserPicks, session.metaProfile, session.mapKey);

  const reasons = [];
  const add = (score, text) => { if (score > 0) reasons.push({ score, text }); };

  if (winnerPicks.includes('Clancy') && winnerPicks.includes('Gale') && winnerPicks.includes('Byron')) add(2.9, "Gale completely neutralizes Edgar's jumps, while Clancy ramps up under Byron's healing.");
  if (winnerPicks.includes('Sam') && winnerPicks.includes('Nova') && winnerPicks.includes('Crow')) add(2.8, "Sam punishes melee brawlers hard while Crow's poison reveals bushes.");
  if (winnerPicks.includes('Ash') && winnerPicks.includes('Ruffs') && winnerPicks.includes('Otis')) add(2.9, "Ruffs' buffs and Otis' silence let Ash (Carry) tear through the frontline.");

  add(wM.mapPriority - lM.mapPriority, 'Better map priority and ranged lane control.');
  add(wM.metaPower - lM.metaPower, 'Higher intrinsic value and raw brawler power.');
  add(wM.hpBonus - lM.hpBonus, 'Superior tankiness, making it easier to hold zone.');

  for (const lp of loserPicks) {
    for (const wp of winnerPicks) {
      if (getLearnedCounters(lp, session.mapKey).includes(wp)) add(1.5, `${wp} mechanically counters ${lp}'s gameplay.`);
    }
  }

  return reasons.sort((a, b) => b.score - a.score).map(r => r.text).slice(0, 3);
}

module.exports = {
  SUPPORTS, MELEES, SNIPERS_POKE, DIVE_UNITS,
  ALL, META_DEFAULT, TURN, resolveBrawler, findBrawlerInText, createSession,
  getAIBans, getAvailable, getTurn, isDraftDone, applyUserBan, applyUserPick,
  runAiPicks, summarizeResult, estimateWinChance, buildVictoryArguments, refreshCommunityDraftsCache,
  refreshRealResultsCache, buildMapKey, getLearnedCounters,
  // Utilitaire pour l'embed /counters : renvoie les duos (map ou global) impliquant un
  // brawler donné, en priorisant les vrais résultats de matchs sur les votes communautaires.
  getPartnerStats(brawler, mapKey = null) {
    const collect = (bucket, source) => {
      const out = [];
      if (!bucket) return out;
      for (const [key, stat] of bucket.pairs.entries()) {
        const [a, b] = key.split('_');
        if (a !== brawler && b !== brawler) continue;
        const minSamples = source.startsWith('real') ? MIN_SAMPLES_REAL.pairs : MIN_SAMPLES.pairs;
        if (stat.total < minSamples) continue;
        out.push({ partner: a === brawler ? b : a, ratio: stat.up / stat.total, samples: stat.total, source });
      }
      return out;
    };

    const realMapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
    const results = [
      ...collect(realMapBucket, 'real_map'),
      ...collect(REAL_RESULTS_CACHE.global, 'real_global'),
      ...collect(mapKey ? COMMUNITY_DRAFTS_CACHE.byMap.get(mapKey) : null, 'community_map'),
      ...collect(COMMUNITY_DRAFTS_CACHE.global, 'community_global')
    ];

    // Dédoublonne en gardant la meilleure source par partenaire (real > community).
    const bestByPartner = new Map();
    for (const r of results) {
      const existing = bestByPartner.get(r.partner);
      if (!existing || r.source.startsWith('real') && !existing.source.startsWith('real')) {
        bestByPartner.set(r.partner, r);
      }
    }
    return [...bestByPartner.values()].sort((a, b) => b.ratio - a.ratio);
  },

  // Utilitaire pour !meta : classement des brawlers par priorité sur une map donnée
  // (table statique MAP_PRIORITY / MAP_PRIORITY_OVERRIDES), regroupé par palier.
  getMapPriorityRanking(mapKey = null) {
    return ALL
      .map((brawler) => ({ brawler, priority: getMapPriority(brawler, mapKey) }))
      .filter((entry) => entry.priority > 0)
      .sort((a, b) => b.priority - a.priority || a.brawler.localeCompare(b.brawler));
  },

  // Utilitaire pour !meta : snapshot de ce que l'IA a réellement appris sur une map
  // donnée (vrais résultats de matchs en priorité, votes communautaires en repli), plus
  // un indicateur du volume de données disponible pour juger si l'apprentissage avance.
  getMapTopComps(mapKey) {
    const formatBucketTop = (bucket, kind, minSamples, limit = 5) => {
      if (!bucket) return [];
      const out = [];
      for (const [key, stat] of bucket[kind].entries()) {
        if (stat.total < minSamples) continue;
        out.push({ brawlers: key.split('_'), ratio: stat.up / stat.total, samples: stat.total });
      }
      return out.sort((a, b) => b.ratio - a.ratio || b.samples - a.samples).slice(0, limit);
    };

    const realMapBucket = mapKey ? REAL_RESULTS_CACHE.byMap.get(mapKey) : null;
    const communityMapBucket = mapKey ? COMMUNITY_DRAFTS_CACHE.byMap.get(mapKey) : null;

    const countSamples = (bucket, kind) => {
      if (!bucket) return 0;
      let total = 0;
      for (const stat of bucket[kind].values()) total += stat.total;
      return total;
    };

    return {
      realPairs: formatBucketTop(realMapBucket, 'pairs', MIN_SAMPLES_REAL.pairs),
      realTrios: formatBucketTop(realMapBucket, 'trios', MIN_SAMPLES_REAL.trios),
      communityPairs: formatBucketTop(communityMapBucket, 'pairs', MIN_SAMPLES.pairs),
      communityTrios: formatBucketTop(communityMapBucket, 'trios', MIN_SAMPLES.trios),
      learningStats: {
        realMatchSamples: countSamples(realMapBucket, 'pairs'),
        realPairsObserved: realMapBucket ? realMapBucket.pairs.size : 0,
        realTriosObserved: realMapBucket ? realMapBucket.trios.size : 0,
        communityVoteSamples: countSamples(communityMapBucket, 'pairs'),
        communityPairsObserved: communityMapBucket ? communityMapBucket.pairs.size : 0,
        communityTriosObserved: communityMapBucket ? communityMapBucket.trios.size : 0
      }
    };
  }
};
