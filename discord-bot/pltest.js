'use strict';

// « !test pl » (serveur de test) : file → match → capture → confirmation → Elo.
// Joueurs fictifs, tout reste en mémoire : aucune écriture en base.
// L'équilibrage et le calcul d'Elo sont ceux du vrai bot (passés par attach).

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, Events, MessageFlags, escapeMarkdown } = require('discord.js');
const { nameKey, knownAssignments, botWinner } = require('./gamenames');
const { analyzeEndScreen } = require('./gemini-endscreen');

let rules = null;
const games = new Map(); // salon -> { queue, match, reading, log }
const links = new Map(); // pseudo en jeu -> id Discord (mémoire seulement pour le test)

const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`plt:${id}`).setLabel(label).setStyle(style);

function game(channelId) {
  if (!games.has(channelId)) games.set(channelId, { queue: [], match: null, reading: null, log: '' });
  return games.get(channelId);
}

function player(id, name, elo) {
  return { discordId: id, playerId: id, displayName: name, soloElo: elo, mu: 25 + (elo - 180) / 20, wins: 0, losses: 0, games: 0, winStreak: 0, loseStreak: 0, shieldActive: false, shieldThreshold: 0 };
}

function view(g) {
  const lines = ['**Test Ascension To Heaven** (joueurs fictifs, rien n\'est enregistré)'];
  if (!g.match) {
    lines.push(`File : ${g.queue.length}/6 ${g.queue.map((p) => p.displayName).join(', ')}`);
  } else {
    for (const [color, label] of [['blue', '🔵 Bleue'], ['red', '🔴 Rouge']]) {
      lines.push(`${label} : ${g.match.teams[color].map((p) => `${p.displayName} (${p.soloElo})`).join(', ')}`);
    }
    if (g.match.resolved) lines.push(g.log);
    else if (g.reading) lines.push(...readingLines(g));
    else lines.push('Envoie `!test pl` avec une capture, ou choisis le vainqueur à la main.');
  }
  const row = [];
  if (!g.match) {
    row.push(button('join', 'Rejoindre', ButtonStyle.Success), button('fill', 'Remplir avec des robots', ButtonStyle.Primary));
  } else if (!g.match.resolved) {
    if (g.reading && result(g).winner) row.push(button('confirm', 'Confirmer la lecture', ButtonStyle.Success), button('reject', 'Rejeter'));
    row.push(button('blue', 'Bleue gagne', ButtonStyle.Primary), button('red', 'Rouge gagne', ButtonStyle.Danger));
  }
  row.push(button('reset', 'Tout effacer'));
  const menu = g.match && !g.match.resolved && g.reading ? whoMenu(g) : null;
  return {
    content: lines.join('\n').slice(0, 1900),
    components: [...(menu ? [menu] : []), new ActionRowBuilder().addComponents(...row.slice(0, 5))],
    allowedMentions: { parse: [], repliedUser: false }
  };
}

const participants = (g) => [...g.match.teams.blue, ...g.match.teams.red];
const result = (g) => botWinner(g.reading.players, g.reading.screenWinner, g.reading.assigned, g.match.teams);

function readingLines(g) {
  const { players, assigned } = g.reading;
  const { winner, problem } = result(g);
  return [
    '**Capture lue** (gauche = équipe de celui qui l\'a prise)',
    ...players.map((p, i) => {
      const who = participants(g).find((x) => x.discordId === assigned[i]);
      return `${p.team === 'blue' ? 'Gauche' : 'Droite'} · ${escapeMarkdown(String(p.playerName))} → ${who ? who.displayName : '?'}`;
    }),
    winner ? `Vainqueur dans ce match : ${winner === 'blue' ? '🔵 Bleue' : '🔴 Rouge'}` : `⚠️ ${problem}`
  ];
}

// Un menu à la fois, pour le premier pseudo pas encore associé.
function whoMenu(g) {
  const { players, assigned, skipped } = g.reading;
  const index = players.findIndex((_, i) => !assigned[i] && !skipped.has(i));
  const free = participants(g).filter((p) => !Object.values(assigned).includes(p.discordId));
  if (index < 0 || !free.length) return null;
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`plt:who:${index}`)
    .setPlaceholder(`Qui est ${players[index].playerName} ?`.slice(0, 150))
    .addOptions(
      ...free.map((p) => ({ label: p.displayName.slice(0, 100), value: p.discordId })),
      { label: 'Passer ce pseudo', value: 'skip' }
    ));
}

function finish(g, outcome) {
  const { changes, shieldLogLines } = rules.computePlRatings(g.match, outcome);
  g.match.resolved = true;
  g.log = [
    `**Victoire ${outcome === 'blue' ? 'bleue' : 'rouge'}**`,
    ...changes.map((c) => `${c.player.displayName} : ${c.oldRating} → ${c.newRating} (${c.delta >= 0 ? '+' : ''}${c.delta})`),
    ...shieldLogLines
  ].join('\n');
}

async function handleMessage(message) {
  if (!message.member?.permissions.has('ManageGuild')) return;
  const g = game(message.channel.id);
  const image = message.attachments.first();
  const match = g.match;
  if (!image?.contentType?.startsWith('image/') || !match || match.resolved) {
    await message.channel.send(view(g));
    return;
  }
  const thinking = await message.channel.send('🔎 Lecture de la capture…');
  try {
    const res = await fetch(image.url);
    const result_ = await analyzeEndScreen(Buffer.from(await res.arrayBuffer()), image.contentType);
    if (g.match !== match || match.resolved) {
      await thinking.edit('Le match a changé pendant la lecture, renvoie la capture.');
      return;
    }
    // Même règle que « !endscreen » : lecture peu sûre = rejetée.
    const players = result_.players || [];
    if (!result_.isEndScreen || result_.confidence === 'low' || !players.length) {
      g.reading = null;
      await thinking.edit('❌ Capture illisible : renvoie-la ou choisis le vainqueur à la main.');
      return;
    }
    g.reading = { players, screenWinner: result_.winningTeam, assigned: knownAssignments(players, participants(g), links), skipped: new Set() };
    await thinking.edit(view(g));
  } catch (err) {
    await thinking.edit(`❌ ${String(err?.message || err).slice(0, 1500)}`);
  }
}

async function handleButton(interaction) {
  if (!interaction.memberPermissions?.has('ManageGuild')) return interaction.reply({ content: '❌ Réservé aux admins.', flags: MessageFlags.Ephemeral });
  const action = interaction.customId.slice(4);
  if (action === 'reset') games.delete(interaction.channelId);
  const g = game(interaction.channelId);

  if (!g.match && action === 'join' && !g.queue.some((p) => p.discordId === interaction.user.id)) {
    g.queue.push(player(interaction.user.id, interaction.user.username, 0));
  }
  if (!g.match && action === 'fill') {
    const elos = [0, 40, 90, 140, 210, 320];
    while (g.queue.length < 6) g.queue.push(player(`bot${g.queue.length}`, `Robot ${g.queue.length + 1}`, elos[g.queue.length]));
  }
  if (!g.match && g.queue.length >= 6) {
    g.match = { teams: rules.assignRandomTeams(g.queue), bestOf: rules.bestOf, kFactor: rules.kFactor, resolved: false };
  }
  if (g.match && !g.match.resolved) {
    if (action === 'blue' || action === 'red') finish(g, action);
    if (action.startsWith('who:') && g.reading) {
      const index = Number(action.slice(4));
      const [id] = interaction.values;
      if (id === 'skip') g.reading.skipped.add(index);
      else g.reading.assigned[index] = id;
    }
    if (action === 'confirm' && g.reading && result(g).winner) {
      // Les pseudos ne sont mémorisés qu'à la confirmation.
      for (const [i, id] of Object.entries(g.reading.assigned)) links.set(nameKey(g.reading.players[i].playerName), id);
      finish(g, result(g).winner);
    }
    if (action === 'reject') g.reading = null;
  }
  await interaction.update(view(g));
}

function attach(client, errorLog, plRules) {
  rules = plRules;
  client.on(Events.InteractionCreate, (interaction) => {
    if (!(interaction.isButton() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith('plt:')) return;
    handleButton(interaction).catch((err) => errorLog('pltest:', err?.message || err));
  });
}

module.exports = { handleMessage, attach };
