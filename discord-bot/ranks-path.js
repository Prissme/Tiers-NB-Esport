'use strict';

// Carte du chemin des rangs « Ascension To Heaven » (Pillow, Python) :
// écrit un JSON temporaire, lance render_ranks_path.py, renvoie le PNG.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function renderRanksPathPng(payload) {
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
