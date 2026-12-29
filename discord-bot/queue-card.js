'use strict';

// Cartes animées (Pillow) de !queue et des matchs : ni AP ni classement ne sont transmis au rendu.
const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

// Remplace l'URL de la photo par un fichier local ; en cas d'échec, le rendu affiche l'initiale
async function withAvatar(tmp, { avatarUrl, ...player }, label) {
  if (!avatarUrl) return player;
  try {
    const res = await fetch(avatarUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return player;
    const file = path.join(tmp, `avatar-${label}.png`);
    await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
    return { ...player, avatar: file };
  } catch {
    return player;
  }
}

const withAvatars = (tmp, players, prefix) =>
  Promise.all(players.map((player, i) => withAvatar(tmp, player, `${prefix}${i}`)));

async function renderCard(data) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'card-'));
  const input = path.join(tmp, 'in.json');
  const output = path.join(tmp, 'card.out');
  try {
    const payload = { ...data };
    if (data.profile) payload.profile = await withAvatar(tmp, data.profile, 'profile');
    if (data.players) payload.players = await withAvatars(tmp, data.players, 'p');
    if (data.teams) {
      payload.teams = {
        blue: await withAvatars(tmp, data.teams.blue, 'b'),
        red: await withAvatars(tmp, data.teams.red, 'r')
      };
    }
    await fs.writeFile(input, JSON.stringify(payload), 'utf-8');
    await new Promise((resolve, reject) => {
      execFile(
        process.env.PYTHON_BIN || 'python3',
        [path.join(__dirname, 'render_queue.py'), input, output],
        { timeout: 60_000 },
        (err, _stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())
      );
    });
    return await fs.readFile(output);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

async function timed(label, data) {
  const started = Date.now();
  const image = await renderCard(data);
  console.log(`[QueueCard] ${label} en ${Date.now() - started} ms`);
  return image;
}

// Dernière carte de file gardée en mémoire : une file inchangée répond sans recalcul
let cache = { key: null, gif: null };

const cachedQueueCard = (players, size) =>
  (cache.key === JSON.stringify([players, size]) ? cache.gif : null);

async function renderQueueCard(players, size) {
  const gif = await timed('animation rendue', { players, size });
  cache = { key: JSON.stringify([players, size]), gif };
  return gif;
}

// Cache mémoire des images fixes : une même file ou un même profil ne se rend qu'une fois
const renderCache = new Map();
const RENDER_CACHE_MAX = 60;

async function memoRender(key, build) {
  if (renderCache.has(key)) {
    const value = renderCache.get(key);
    renderCache.delete(key);
    renderCache.set(key, value);
    return value;
  }
  const value = await build();
  renderCache.set(key, value);
  if (renderCache.size > RENDER_CACHE_MAX) renderCache.delete(renderCache.keys().next().value);
  return value;
}

const renderQueueStill = (players, size) => memoRender(`queue:${JSON.stringify([players, size])}`,
  () => timed('image fixe rendue', { players, size, still: true }));

// match = { matchId, map, mode, teams: { blue, red } }
const renderMatchCard = (match, still = false) =>
  timed(still ? 'match (image fixe) rendu' : 'match (animation) rendu', { ...match, still });

const renderProfileCard = (profile, still = false) => (still
  ? memoRender(`profile:${JSON.stringify(profile)}`, () => timed('profil (image fixe) rendu', { profile, still: true }))
  : timed('profil (animation) rendu', { profile, still }));

// Prépare le décor en cache après le démarrage, pour que le premier !queue ne le paie pas
setTimeout(() => {
  renderCard({ players: [], size: 6, still: true })
    .catch((err) => console.error('[QueueCard] préparation impossible :', err.message));
}, 30_000).unref();

const renderBanner = () => memoRender('banner', () => timed('bannière rendue', { banner: true }));
// match = { matchId, map, mode, provisional, results: [{ name, brawler, rating, kills, deaths, team, won }] }
const renderResultsCard = (match) => timed('résultats rendus', match);

module.exports = { renderBanner, renderResultsCard, renderQueueCard, renderQueueStill, cachedQueueCard, renderMatchCard, renderProfileCard };
