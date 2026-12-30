'use strict';
// Règles d'Ascension To Heaven : fonctions pures, sans Discord ni base (testables avec node).

const RULES = {
  honorStart: 100, honorMax: 200,
  honorPlayed: 0, mvpHonor: 2, honorDodge: -20,
  honorNoShow: -10, noShowLockMin: 15, readyMs: 60_000,
  captainMinHonor: 80,
  dodgeApPenalty: 20,
  heavenSlots: 5, heavenMinAp: 500,
  voteMs: 30_000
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

// Toutes les façons de faire deux équipes égales, de la plus équilibrée à la moins équilibrée (niveau caché).
// Le premier joueur reste en bleu pour ne pas compter deux fois la même composition.
function balancedSplits(players, count = 3) {
  const size = Math.floor(players.length / 2);
  const total = (team) => team.reduce((sum, p) => sum + level(p).mu, 0);
  const splits = [];
  const build = (blue, from) => {
    if (blue.length === size) {
      const red = players.filter((p) => !blue.includes(p));
      splits.push({ blue, red, gap: Math.abs(total(blue) - total(red)) });
      return;
    }
    for (let i = from; i < players.length; i += 1) build([...blue, players[i]], i + 1);
  };
  build([players[0]], 1);
  return splits.sort((a, b) => a.gap - b.gap).slice(0, count).map(({ blue, red }) => ({ blue, red }));
}

// Équipes sans vote (tests et secours) : la composition la plus équilibrée
const autoDraft = (players) => balancedSplits(players, 1)[0];

module.exports = { RULES, HONOR_GATES, MU, SIGMA, level, targetAp, rateTeams, apDelta, applyGate, nextGoal, balancedSplits, autoDraft };
