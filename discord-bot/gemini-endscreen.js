'use strict';

// Analyse un screenshot de fin de partie Brawl Stars via l'API Gemini
// et renvoie des stats structurées (winner, kills/deaths/dmg/heal/star player
// par joueur). Ne fait AUCUNE écriture en base — c'est au code appelant
// de valider/confirmer avant d'appliquer quoi que ce soit (Elo, notes, etc).

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const endpoint = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    isEndScreen: { type: 'boolean', description: 'true si l\'image est bien un écran de fin de partie Brawl Stars lisible' },
    gameMode: { type: 'string' },
    mapName: { type: 'string' },
    winningTeam: { type: 'string', enum: ['blue', 'red', 'unknown'] },
    players: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          team: { type: 'string', enum: ['blue', 'red'] },
          playerName: { type: 'string' },
          brawler: { type: 'string' },
          kills: { type: 'integer' },
          deaths: { type: 'integer' },
          damage: { type: 'integer', nullable: true },
          damageTaken: { type: 'integer', nullable: true },
          healing: { type: 'integer', nullable: true },
          starPlayer: { type: 'boolean' },
          objective: { type: 'integer', nullable: true },
          powerLevel: { type: 'integer', nullable: true },
          bannedBrawler: { type: 'string', nullable: true }
        },
        required: ['team', 'playerName', 'brawler', 'kills', 'deaths', 'damage', 'damageTaken', 'healing', 'starPlayer', 'objective', 'bannedBrawler']
      }
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'ta confiance globale dans la lecture des chiffres' }
  },
  required: ['isEndScreen', 'gameMode', 'mapName', 'winningTeam', 'players', 'confidence']
};

const PROMPT = `Tu analyses l'écran de statistiques de fin de partie de Brawl Stars / Null's Brawl.

Disposition :
- En haut à gauche : VICTOIRE ou DÉFAITE, du point de vue de l'équipe bleue (à gauche).
  winningTeam = "blue" si VICTOIRE, "red" si DÉFAITE, "unknown" sinon.
- En haut au centre : le mode de jeu (gameMode) puis le nom de la map (mapName).
- 3 colonnes bleues à gauche, 3 rouges à droite : une colonne par joueur.
- En tête de colonne : le pseudo exact (garde symboles, emojis et caractères non latins),
  puis le niveau (powerLevel) et des icônes d'équipement.
- Puis les lignes repérées par les icônes au centre. Les 4 premières sont toujours là :
  1. "kills / deaths"
  2. poing : damage (dégâts infligés)
  3. coeur : healing (soin)
  4. étoile d'impact : damageTaken (dégâts reçus)
  Certains modes ajoutent une 5e ligne, l'objectif (objective), par exemple les gemmes.
  Sans 5e ligne, objective vaut null : c'est normal, la confiance n'en dépend pas.
- Parfois, sous chaque colonne, une icône de brawler barrée : le brawler banni (bannedBrawler).
  Sans cette icône, bannedBrawler vaut null : c'est normal.
- "JOUEUR STAR" désigne le joueur starPlayer.
- brawler : reconnais le personnage en haut de la colonne.

Un fond doré sur une case ne change pas sa valeur. Si l'image n'est pas cet écran ou est
illisible, mets isEndScreen à false et confidence à "low". N'invente JAMAIS une valeur :
mets null si tu ne peux pas la lire.`;

/**
 * @param {Buffer} imageBuffer
 * @param {string} mimeType ex: 'image/png'
 * @returns {Promise<object>} le JSON structuré (voir RESPONSE_SCHEMA)
 */
// Liste des brawlers connus, pour que le modèle choisisse un nom existant.
const BRAWLER_HINT = `\nbrawler et bannedBrawler doivent être un de ces noms, ou "Inconnu" si le portrait ne permet pas de trancher :
${require('./draft').ALL.join(', ')}.`;

async function analyzeEndScreen(imageBuffer, mimeType = 'image/png', model = GEMINI_MODEL, { maps } = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY manquante dans les variables d\'environnement.');
  }

  const base64Image = imageBuffer.toString('base64');

  // Avec une liste de maps, le modèle indique aussi à laquelle correspond le nom lu (même traduit)
  const mapHint = maps?.length
    ? `\nmapMatch : l'entrée de cette liste qui correspond à la map affichée (le jeu peut l'afficher traduite), ou "none" : ${maps.join(', ')}.`
    : '';
  const schema = maps?.length
    ? { ...RESPONSE_SCHEMA, properties: { ...RESPONSE_SCHEMA.properties, mapMatch: { type: 'string', enum: [...maps, 'none'] } }, required: [...RESPONSE_SCHEMA.required, 'mapMatch'] }
    : RESPONSE_SCHEMA;

  const body = {
    contents: [
      {
        parts: [
          { text: PROMPT + BRAWLER_HINT + mapHint },
          { inline_data: { mime_type: mimeType, data: base64Image } }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: 0,
      // petits chiffres et portraits : lecture en haute résolution
      mediaResolution: 'MEDIA_RESOLUTION_HIGH'
    }
  };

  // Modèle surchargé (500/503) : on réessaie après 3 s puis 8 s.
  let response;
  for (const delay of [3000, 8000, 0]) {
    response = await fetch(`${endpoint(model)}?key=${GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (![500, 503].includes(response.status) || !delay) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Gemini API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!text) {
    throw new Error('Réponse Gemini vide ou inattendue.');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Impossible de parser le JSON renvoyé par Gemini: ${err.message}`);
  }

  parsed.warnings = checkStats(parsed);
  return parsed;
}

// Contrôles de cohérence : repère les lectures à vérifier à la main.
function checkStats({ isEndScreen, players = [] }) {
  if (!isEndScreen) return [];
  const warnings = [];
  const sum = (team, key) => players.filter((p) => p.team === team).reduce((n, p) => n + (p[key] || 0), 0);
  for (const team of ['blue', 'red']) {
    const count = players.filter((p) => p.team === team).length;
    if (count !== 3) warnings.push(`équipe ${team} : ${count} joueurs lus au lieu de 3`);
  }
  if (sum('blue', 'kills') !== sum('red', 'deaths') || sum('red', 'kills') !== sum('blue', 'deaths')) {
    warnings.push('les kills ne correspondent pas aux morts adverses');
  }
  if (players.filter((p) => p.starPlayer).length !== 1) warnings.push('star player non identifié');
  return warnings;
}

module.exports = { analyzeEndScreen };
