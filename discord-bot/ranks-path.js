'use strict';

// Carte du chemin des rangs « Ascension To Heaven » (Pillow, Python) :
// écrit un JSON temporaire, lance render_ranks_path.py, renvoie le PNG.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const pngCache = new Map();
const PNG_CACHE_MAX = 60;

function renderRanksPathPng(payload) {
  const key = JSON.stringify(payload);
  if (pngCache.has(key)) return Promise.resolve(pngCache.get(key));
  return renderPngUncached(payload).then((png) => {
    pngCache.set(key, png);
    if (pngCache.size > PNG_CACHE_MAX) pngCache.delete(pngCache.keys().next().value);
    return png;
  });
}

function renderPngUncached(payload) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ranks-path-'));
    const input = path.join(tmp, 'in.json');
    const output = path.join(tmp, 'ranks-path.png');
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    fs.writeFileSync(input, JSON.stringify(payload), 'utf-8');
    execFile(
      process.env.PYTHON_BIN || 'python3',
      [path.join(__dirname, 'render_ranks_path.py'), input, output],
      { timeout: 60_000 },
      (err, _stdout, stderr) => {
        if (err) {
          cleanup();
          return reject(new Error(`rendu du chemin des rangs échoué : ${stderr || err.message}`));
        }
        const png = fs.readFileSync(output);
        cleanup();
        resolve(png);
      }
    );
  });
}

module.exports = { renderRanksPathPng };
