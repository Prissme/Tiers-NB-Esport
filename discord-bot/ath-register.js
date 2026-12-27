'use strict';
// /register : Gemini lit la capture du profil, le joueur confirme, il reçoit le rôle « ATH Player ».

const { ActionRowBuilder, ApplicationCommandOptionType, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const ROLE_NAME = 'ATH Player';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const pending = new Map(); // id Discord -> profil lu, en attente de confirmation

const slashCommands = [{
  name: 'register',
  description: "S'inscrire à Ascension To Heaven avec une capture de ton profil",
  dm_permission: false,
  options: [{ name: 'profil', description: 'Capture de ton profil en jeu', type: ApplicationCommandOptionType.Attachment, required: true }]
}];

const PROMPT = `Cette image doit être l'écran de PROFIL d'un joueur de Brawl Stars ou Null's Brawl.
- isProfile : true seulement si c'est bien un écran de profil lisible.
- playerName : le pseudo exact (garde symboles, emojis et caractères non latins).
- playerTag : le tag qui commence par #, ou null s'il n'est pas visible.
N'invente jamais une valeur.`;

async function readProfile(buffer, mimeType) {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY manquante');
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mimeType, data: buffer.toString('base64') } }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'object',
            properties: { isProfile: { type: 'boolean' }, playerName: { type: 'string' }, playerTag: { type: 'string', nullable: true } },
            required: ['isProfile', 'playerName', 'playerTag']
          }
        }
      })
    }
  );
  if (!response.ok) throw new Error(`Gemini ${response.status}`);
  const data = await response.json();
  return JSON.parse(data.candidates[0].content.parts[0].text);
}

// Tag normalisé : « # abc0 » et « #ABCO » désignent le même compte (le jeu n'utilise pas la lettre O)
function normalizeTag(tag) {
  const clean = String(tag || '').toUpperCase().replace(/O/g, '0').replace(/[^0-9A-Z]/g, '');
  return clean ? `#${clean}` : null;
}

const hasRole = (member) => Boolean(member?.roles?.cache?.some((role) => role.name === ROLE_NAME));

let rolePromise = null;
function ensureRole(guild) {
  const existing = guild.roles.cache.find((role) => role.name === ROLE_NAME);
  if (existing) return Promise.resolve(existing);
  rolePromise ||= guild.roles.create({ name: ROLE_NAME, reason: 'Inscription Ascension To Heaven' })
    .finally(() => { rolePromise = null; });
  return rolePromise;
}

async function handleCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const image = interaction.options.getAttachment('profil', true);
  if (!image.contentType?.startsWith('image/') || image.size > MAX_IMAGE_BYTES) {
    return interaction.editReply('❌ Envoie une image de moins de 8 Mo.');
  }
  const download = await fetch(image.url);
  const profile = await readProfile(Buffer.from(await download.arrayBuffer()), image.contentType);
  const name = String(profile.playerName || '').trim().slice(0, 40);
  if (!profile.isProfile || !name) {
    return interaction.editReply('❌ Je ne reconnais pas un profil lisible. Envoie une capture complète de ton profil.');
  }
  const tag = normalizeTag(profile.playerTag);
  pending.set(interaction.user.id, { name, tag });
  return interaction.editReply({
    content: `Pseudo lu : **${name.replace(/([*_~`|>\\])/g, '\\$1')}**${tag ? ` (${tag})` : ''}\nC'est bien toi ?`,
    allowedMentions: { parse: [] },
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('athreg:ok').setLabel('Confirmer').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('athreg:no').setLabel('Annuler').setStyle(ButtonStyle.Secondary)
    )]
  });
}

async function handleConfirm(interaction, { supabase, getOrCreatePlayer }) {
  const profile = pending.get(interaction.user.id);
  pending.delete(interaction.user.id);
  if (interaction.customId !== 'athreg:ok' || !profile) {
    return interaction.update({ content: 'Inscription annulée. Relance /register.', components: [] });
  }
  await interaction.deferUpdate();
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const player = await getOrCreatePlayer(member.id, member.displayName);
  const { error } = await supabase.from('players')
    .update({ game_name: profile.name, game_tag: profile.tag, registered_at: new Date().toISOString() })
    .eq('id', player.id);
  if (error) {
    // 23505 = tag déjà pris (index unique)
    return interaction.editReply({
      content: error.code === '23505' ? '❌ Ce compte est déjà inscrit par quelqu\'un d\'autre. Contacte le staff.' : '❌ Inscription impossible pour le moment.',
      components: []
    });
  }
  await member.roles.add(await ensureRole(interaction.guild), 'Inscription /register');
  return interaction.editReply({ content: `✅ Inscrit ! Tu as le rôle **${ROLE_NAME}**, tu peux faire \`!join\`.`, components: [] });
}

async function handleInteraction(interaction, deps) {
  const isCommand = interaction.isChatInputCommand() && interaction.commandName === 'register';
  const isButton = interaction.isButton() && interaction.customId.startsWith('athreg:');
  if (!isCommand && !isButton) return false;
  try {
    await (isCommand ? handleCommand(interaction) : handleConfirm(interaction, deps));
  } catch (err) {
    deps.errorLog('/register :', err?.message || err);
    const payload = { content: '❌ Erreur pendant l\'inscription, réessaie dans un instant.', components: [] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(payload) : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral })).catch(() => null);
  }
  return true;
}

module.exports = { slashCommands, handleInteraction, hasRole, ensureRole, normalizeTag, ROLE_NAME };
