'use strict';

// Carte animée de !queue (Pillow) : ni AP ni classement ne sont transmis au rendu.
const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

// Dernière carte gardée en mémoire : une file inchangée répond sans recalcul
let lastKey = null;
let lastCard = null;

async function renderQueueCard(players, size) {
  const key = JSON.stringify([players, size]);
  if (key !== lastKey) {
    const started = Date.now();
    const card = renderFresh(players, size);
    lastKey = key;
    lastCard = card;
    card.then(
      () => console.log(`[QueueCard] rendu en ${Date.now() - started} ms`),
      () => { if (lastCard === card) lastKey = null; }
    );
  }
  return lastCard;
}

async function renderFresh(players, size) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'queue-'));
  const input = path.join(tmp, 'in.json');
  const output = path.join(tmp, 'queue.gif');
  try {
    // Photos de profil téléchargées ici ; en cas d'échec, le rendu affiche l'initiale
    const cards = await Promise.all(players.map(async ({ avatarUrl, ...player }, i) => {
      if (!avatarUrl) return player;
      try {
        const res = await fetch(avatarUrl, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return player;
        const file = path.join(tmp, `avatar-${i}.png`);
        await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
        return { ...player, avatar: file };
      } catch {
        return player;
      }
    }));
    await fs.writeFile(input, JSON.stringify({ players: cards, size }), 'utf-8');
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

module.exports = { renderQueueCard };
