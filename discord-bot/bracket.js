'use strict';

// Rendu du bracket (Pillow, Python) : écrit un JSON temporaire, lance le script, renvoie le PNG.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function runRenderer(payload) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bracket-'));
    const input = path.join(tmp, 'in.json');
    const output = path.join(tmp, 'bracket.png');
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    fs.writeFileSync(input, JSON.stringify(payload), 'utf-8');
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

function renderBracketPng(teams, title = 'PRISSCUP') {
  if (!Array.isArray(teams) || teams.length !== 16) {
    return Promise.reject(new Error(`16 équipes attendues pour le bracket (${Array.isArray(teams) ? teams.length : 0} reçues).`));
  }
  return runRenderer({ teams, title });
}

const forfeit = (m, winner, side) => (winner && m.a_name && m.b_name ? (winner === side ? 'W' : 'FF') : null);

// Bracket à jour : chaque match avec ses équipes actuelles et son vainqueur.
// matches = lignes de tournament_matches (round, idx, a_name, b_name, a_key, b_key, winner_key).
function renderBracketFromMatches(matches, title = 'PRISSCUP') {
  const payload = {
    title,
    matches: matches.map((m) => {
      const winner = m.winner_key ? (m.winner_key === m.a_key ? 'a' : m.winner_key === m.b_key ? 'b' : null) : null;
      // score = "W-L" du point de vue du vainqueur
      const parts = m.score ? String(m.score).split('-').map(Number) : null;
      const [w, l] = parts && parts.length === 2 && parts.every(Number.isFinite) ? parts : [null, null];
      return {
        round: m.round,
        idx: m.idx,
        a: m.a_name ?? null,
        b: m.b_name ?? null,
        winner,
        // Forfait (vainqueur sans score, avec un adversaire) : « W » / « FF »
        sa: w !== null ? (winner === 'a' ? w : winner === 'b' ? l : null) : forfeit(m, winner, 'a'),
        sb: w !== null ? (winner === 'b' ? w : winner === 'a' ? l : null) : forfeit(m, winner, 'b')
      };
    })
  };
  return runRenderer(payload);
}

module.exports = { renderBracketPng, renderBracketFromMatches };
