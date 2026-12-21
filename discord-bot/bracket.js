'use strict';

// Rendu du bracket (Pillow, Python) : écrit un JSON temporaire, lance le script, renvoie le PNG.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function renderBracketPng(teams, title = 'PRISSCUP') {
  if (!Array.isArray(teams) || teams.length !== 16) {
    return Promise.reject(new Error(`16 équipes attendues pour le bracket (${Array.isArray(teams) ? teams.length : 0} reçues).`));
  }
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracket-'));
    const input = path.join(tmp, 'in.json');
    const output = path.join(tmp, 'bracket.png');
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    fs.writeFileSync(input, JSON.stringify({ teams, title }), 'utf-8');
    execFile(
      process.env.PYTHON_BIN || 'python3',
      [path.join(__dirname, 'render_bracket.py'), input, output],
      { timeout: 60_000 },
      (err, _stdout, stderr) => {
        if (err) {
          cleanup();
          return reject(new Error(`rendu du bracket échoué : ${stderr || err.message}`));
        }
        const png = fs.readFileSync(output);
        cleanup();
        resolve(png);
      }
    );
  });
}

module.exports = { renderBracketPng };
