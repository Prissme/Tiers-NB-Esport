'use strict';

// « !test screen » + capture (serveur de test) : lit les stats et affiche le JSON.
// Aucune écriture en base : ni Elo, ni match.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, Events, MessageFlags, escapeMarkdown } = require('discord.js');
const { analyzeEndScreen } = require('./gemini-endscreen');

const DEFAULT_MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const STRONG_MODEL = 'gemini-3.8-flash';

const shots = new Map(); // id du message résultat -> { url, type, model, voted }
const score = new Map(); // modèle -> { ok, total }

function buttons() {
  const b = (id, label, style) => new ButtonBuilder().setCustomId(`es:${id}`).setLabel(label).setStyle(style);
  return [new ActionRowBuilder().addComponents(
    b('ok', 'Juste', ButtonStyle.Success),
    b('ko', 'Faux', ButtonStyle.Danger),
    b('again', 'Relire', ButtonStyle.Secondary),
    b('strong', 'Essayer 3.8 Flash', ButtonStyle.Primary)
  )];
}

function scoreLine() {
  return [...score].map(([model, s]) => `${model} : ${s.ok}/${s.total} justes`).join(' · ');
}

async function analyze(url, type, model) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image inaccessible (${res.status}), renvoie la capture.`);
  const started = Date.now();
  const result = await analyzeEndScreen(Buffer.from(await res.arrayBuffer()), type, model);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const players = (result.players || []).map((p) =>
    `${p.team === 'blue' ? '🔵' : '🔴'} **${escapeMarkdown(String(p.playerName))}** (${p.brawler}) ${p.kills}/${p.deaths}${p.starPlayer ? ' ⭐' : ''}\n`
    + `dégâts ${p.damage ?? '?'} · soin ${p.healing ?? '?'} · reçus ${p.damageTaken ?? '?'}`
    + `${p.objective != null ? ` · objectif ${p.objective}` : ''}${p.bannedBrawler ? ` · ban ${p.bannedBrawler}` : ''}`);
  const content = [
    `**${model}** · ${seconds} s · confiance ${result.confidence}`,
    result.isEndScreen ? `${result.gameMode} · ${result.mapName} · vainqueur : ${result.winningTeam}` : '⚠️ Pas reconnu comme un écran de fin.',
    ...players,
    ...(result.warnings || []).map((w) => `⚠️ À vérifier : ${w}`)
  ].join('\n').slice(0, 1900);
  return {
    content,
    files: [new AttachmentBuilder(Buffer.from(JSON.stringify(result, null, 2)), { name: 'stats.json' })],
    components: buttons(),
    allowedMentions: { parse: [], repliedUser: false }
  };
}

async function run(message, url, type, model) {
  const thinking = await message.reply({ content: `🔎 Lecture avec ${model}…`, allowedMentions: { repliedUser: false } });
  try {
    await thinking.edit(await analyze(url, type, model));
    shots.set(thinking.id, { url, type, model, voted: false });
  } catch (err) {
    await thinking.edit({ content: `❌ ${String(err?.message || err).slice(0, 1500)}` });
  }
}

async function handleMessage(message) {
  if (!message.member?.permissions.has('ManageGuild')) return;
  const image = message.attachments.first();
  if (!image?.contentType?.startsWith('image/')) {
    await message.reply('📸 **Test des captures** : envoie `!test screen` avec une capture de fin de partie en pièce jointe.\n'
      + (scoreLine() || 'Ensuite, clique « Juste » ou « Faux » pour mesurer la fiabilité.'));
    return;
  }
  await run(message, image.url, image.contentType, DEFAULT_MODEL());
}

async function handleButton(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has('ManageGuild')) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const shot = shots.get(interaction.message.id);
  if (!shot) return interaction.reply({ content: 'Analyse expirée (bot redémarré) : renvoie la capture.', ...ephemeral });
  const action = interaction.customId.slice(3);
  if (action === 'ok' || action === 'ko') {
    if (shot.voted) return interaction.reply({ content: `Déjà noté. ${scoreLine()}`, ...ephemeral });
    shot.voted = true;
    const s = score.get(shot.model) || { ok: 0, total: 0 };
    s.total += 1;
    if (action === 'ok') s.ok += 1;
    score.set(shot.model, s);
    return interaction.reply({ content: scoreLine(), ...ephemeral });
  }
  await interaction.deferUpdate();
  await run(interaction.message, shot.url, shot.type, action === 'strong' ? STRONG_MODEL : DEFAULT_MODEL());
}

function attach(client, errorLog) {
  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('es:')) return;
    handleButton(interaction).catch((err) => errorLog('screentest:', err?.message || err));
  });
}

module.exports = { handleMessage, attach };
