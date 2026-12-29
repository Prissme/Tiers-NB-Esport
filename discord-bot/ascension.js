'use strict';
// Règles d'Ascension To Heaven : fonctions pures, sans Discord ni base (testables avec node).

const RULES = {
  honorStart: 100, honorMax: 200,
  honorPlayed: 0, mvpHonor: 2, honorDodge: -20,
  honorNoShow: -10, noShowLockMin: 15, readyMs: 60_000,
  captainMinHonor: 80,
  dodgeApPenalty: 20,
  heavenSlots: 5, heavenMinAp: 500,
  pickMs: 30_000
};

// Paliers d'AP : on ne franchit pas le palier sans l'Honneur demandé
const HONOR_GATES = [{ ap: 300, honor: 130 }, { ap: 400, honor: 150 }, { ap: 500, honor: 170 }];

const MU = 25;
const SIGMA = 25 / 3;
const BETA = 25 / 6;
const TAU = 25 / 300;
const AVERAGE_AP = 180; // un joueur moyen se stabilise vers Ruins / Citadel

const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// AP « cible » d'un niveau caché : mu 25 = 180 AP, 1 point de mu = 20 AP
const targetAp = (mu) => clamp((mu - MU) * 20 + AVERAGE_AP, 0, 600);

// Un nouveau joueur part du niveau moyen avec une forte incertitude
function level(player) {
  return {
    mu: num(player.mu, MU),
    sigma: num(player.sigma, SIGMA)
  };
}

// Mise à jour bayésienne en équipes (Weng-Lin, Bradley-Terry à deux équipes)
function rateTeams(blue, red, winner) {
  const prepare = (team) => team.map((p) => {
    const { mu, sigma } = level(p);
    return { mu, variance: sigma ** 2 + TAU ** 2 };
  });
  const teams = { blue: prepare(blue), red: prepare(red) };
  const sum = (team, key) => team.reduce((total, p) => total + p[key], 0);
  const c = Math.sqrt(sum(teams.blue, 'variance') + sum(teams.red, 'variance') + 2 * BETA ** 2);
  const update = (side, other) => {
    const p = 1 / (1 + Math.exp((sum(teams[other], 'mu') - sum(teams[side], 'mu')) / c));
    const score = winner === side ? 1 : 0;
    const teamVar = sum(teams[side], 'variance');
    const shrink = (Math.sqrt(teamVar) / c) * (teamVar / c ** 2) * p * (1 - p);
    return teams[side].map(({ mu, variance }) => ({
      mu: mu + (variance / c) * (score - p),
      sigma: Math.sqrt(variance * Math.max(1 - (variance / teamVar) * shrink, 0.0001))
    }));
  };
  return { blue: update('blue', 'red'), red: update('red', 'blue') };
}

// AP gagnés ou perdus : 10 à 30 selon l'écart entre le niveau caché et les AP affichés
function apDelta(ap, mu, won) {
  const gap = (targetAp(mu) - ap) / 10;
  return won ? Math.round(clamp(20 + gap, 10, 30)) : -Math.round(clamp(20 - gap, 10, 30));
}

// `unlocked` = nombre de paliers déjà ouverts (players.honor_gate, marge de 10 points comprise)
function applyGate(oldAp, newAp, honor, unlocked = 0) {
  const gate = HONOR_GATES.find((g, i) => i >= unlocked && oldAp < g.ap && newAp >= g.ap && honor < g.honor);
  return gate ? { ap: gate.ap - 1, gate } : { ap: newAp, gate: null };
}

// Ce qui manque pour le palier suivant : AP, Honneur ou les deux (texte affiché au joueur)
function nextGoal(ap, honor, next, unlocked = 0) {
  if (!next) return 'Highest rank reached';
  const index = HONOR_GATES.findIndex((g) => g.ap === next.min);
  const missing = index >= unlocked ? Math.max(0, HONOR_GATES[index].honor - honor) : 0;
  // Assez d'AP : il manque soit de l'Honneur, soit une place dans le top
  if (!missing) return ap >= next.min ? `Reach the top ${RULES.heavenSlots} to enter ${next.name}` : `${next.min - ap} AP to ${next.name}`;
  if (ap >= next.min - 1) return `${next.name} locked: ${missing} more Honor needed`;
  return `${next.min - ap} AP and ${missing} Honor to ${next.name}`;
}

// Capitaines : les deux meilleurs niveaux cachés parmi ceux qui ont assez d'Honneur.
// `first` est le moins fort : il choisit en premier.
function pickCaptains(players) {
  const eligible = (p) => (num(p.honor, RULES.honorStart) >= RULES.captainMinHonor ? 1 : 0);
  const sorted = [...players].sort((a, b) => eligible(b) - eligible(a) || level(b).mu - level(a).mu);
  const [a, b] = sorted;
  const [best, first] = level(a).mu >= level(b).mu ? [a, b] : [b, a];
  const pool = players.filter((p) => p !== a && p !== b).sort((x, y) => level(y).mu - level(x).mu);
  return { best, first, pool };
}

// Ordre 1-2-1 : le moins fort, deux fois le meilleur, puis le dernier au moins fort
const PICK_ORDER = ['red', 'blue', 'blue', 'red'];

// Draft entièrement automatique (tests et secours)
function autoDraft(players) {
  const { best, first, pool } = pickCaptains(players);
  const teams = { blue: [best], red: [first] };
  pool.forEach((p, i) => teams[PICK_ORDER[i]].push(p));
  return teams;
}

module.exports = { RULES, HONOR_GATES, MU, SIGMA, level, targetAp, rateTeams, apDelta, applyGate, nextGoal, pickCaptains, PICK_ORDER, autoDraft };
