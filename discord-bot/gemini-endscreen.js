'use strict';

// Analyse un screenshot de fin de partie Brawl Stars via l'API Gemini
// et renvoie des stats structurées (winner, kills/deaths/dmg/heal/star player
// par joueur). Ne fait AUCUNE écriture en base — c'est au code appelant
// de valider/confirmer avant d'appliquer quoi que ce soit (Elo, notes, etc).

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
// Les portraits demandent un modèle plus fort que la lecture des chiffres
const BRAWLER_MODEL = process.env.GEMINI_BRAWLER_MODEL || 'gemini-3.8-flash';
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

const BRAWLER_PROMPT = `Cette image est un écran de fin de partie Brawl Stars avec 6 colonnes (3 à gauche, 3 à droite).
Identifie UNIQUEMENT le personnage illustré en haut de chaque colonne, de gauche à droite.
Pour chaque colonne, commence par décrire ce que tu vois (silhouette, visage, coiffure ou casque, arme, couleurs),
puis donne le nom. Le personnage peut porter un skin qui change ses couleurs : fie-toi d'abord à la silhouette,
au visage et à l'arme. Ne confonds pas avec l'icône barrée sous la colonne (brawler banni).
Donne aussi box : le cadre [ymin, xmin, ymax, xmax], sur une échelle de 0 à 1000, du personnage seul.
Ne devine pas d'après le pseudo. En cas de doute réel, réponds "Inconnu".`;

const BRAWLER_SCHEMA = {
  type: 'object',
  properties: {
    columns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          brawler: { type: 'string', enum: [...require('./draft').ALL, 'Inconnu'] },
          box: { type: 'array', items: { type: 'integer' } }
        },
        required: ['description', 'brawler', 'box'],
        propertyOrdering: ['description', 'brawler', 'box']
      }
    }
  },
  required: ['columns']
};

// Envoi à Gemini. Modèle surchargé (500/503) : on réessaie après 3 s puis 8 s.
async function callGemini(model, prompt, image, schema) {
  const body = {
    contents: [{ parts: [{ text: prompt }, { inline_data: image }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: 0,
      // petits chiffres et portraits : lecture en haute résolution
      mediaResolution: 'MEDIA_RESOLUTION_HIGH'
    }
  };

  let response;
  for (const delay of [3000, 8000, 0]) {
    response = await fetch(`${endpoint(model)}?key=${GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000)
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

  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Impossible de parser le JSON renvoyé par Gemini: ${err.message}`);
  }
}

async function analyzeEndScreen(imageBuffer, mimeType = 'image/png', model = GEMINI_MODEL, { maps } = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY manquante dans les variables d\'environnement.');
  }

  const image = { mime_type: mimeType, data: imageBuffer.toString('base64') };

  // Avec une liste de maps, le modèle indique aussi à laquelle correspond le nom lu (même traduit)
  const mapHint = maps?.length
    ? `\nmapMatch : l'entrée de cette liste qui correspond à la map affichée (le jeu peut l'afficher traduite), ou "none" : ${maps.join(', ')}.`
    : '';
  const schema = maps?.length
    ? { ...RESPONSE_SCHEMA, properties: { ...RESPONSE_SCHEMA.properties, mapMatch: { type: 'string', enum: [...maps, 'none'] } }, required: [...RESPONSE_SCHEMA.required, 'mapMatch'] }
    : RESPONSE_SCHEMA;

  // Les deux lectures partent en parallèle ; si celle des portraits échoue, on garde la première
  const [parsed, portraits] = await Promise.all([
    callGemini(model, PROMPT + BRAWLER_HINT + mapHint, image, schema),
    callGemini(BRAWLER_MODEL, BRAWLER_PROMPT, image, BRAWLER_SCHEMA).catch((err) => {
      console.warn('Lecture des brawlers impossible :', err.message);
      return null;
    })
  ]);

  // Les colonnes sont dans le même ordre (gauche à droite) des deux côtés
  const apply = (reading) => {
    if (reading?.columns?.length === 6 && parsed.players?.length === 6) {
      parsed.players.forEach((player, i) => { player.brawler = reading.columns[i].brawler; });
      parsed.portraitBoxes = reading.columns.map((c) => c.box);
    }
  };
  apply(portraits);

  // Deux fois le même brawler dans une équipe : erreur de lecture, on relit une fois
  if (duplicates(parsed.players).length) {
    const names = duplicates(parsed.players).map((p) => p.brawler);
    const again = `\nUne première lecture a donné deux fois ${[...new Set(names)].join(', ')} dans la même équipe, ce qui est impossible. Au moins une des deux est fausse : compare ces colonnes attentivement.`;
    apply(await callGemini(BRAWLER_MODEL, BRAWLER_PROMPT + again, image, BRAWLER_SCHEMA).catch((err) => {
      console.warn('Relecture des brawlers impossible :', err.message);
      return null;
    }));
    // Toujours en double : « Inconnu » plutôt qu'une note calculée sur un faux brawler
    duplicates(parsed.players).forEach((p) => { p.brawler = 'Inconnu'; });
  }

  parsed.warnings = checkStats(parsed);
  return parsed;
}

// Joueurs qui partagent leur brawler avec un coéquipier
function duplicates(players = []) {
  return players.filter((p) => p.brawler && p.brawler !== 'Inconnu'
    && players.some((q) => q !== p && q.team === p.team && q.brawler === p.brawler));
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
