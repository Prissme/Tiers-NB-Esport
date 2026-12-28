'use strict';
// /register : Gemini lit la capture du profil, le joueur confirme, il reçoit le rôle « ATH Player ».

const { ActionRowBuilder, ApplicationCommandOptionType, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const { looseKey } = require('./match-result');

const NAME_PATTERN = /^ATH\s*\|?\s*\S/i; // compte dédié, renommé « ATH <pseudo> »
const BAD_NAME = '❌ Create a new in-game account named **ATH <your name>** (the bot uses this name to recognise you on end screens), then run /register with its profile.';
const TAKEN_NAME = '❌ Another player already uses this name. Pick a different one, rename the account and run /register again.';
const ROLE_NAME = 'ATH Player';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// Frein aux smurfs : un compte Discord tout neuf ne peut pas s'inscrire
const MIN_ACCOUNT_DAYS = Number(process.env.MIN_ACCOUNT_DAYS || 30);
// Ancienneté sur le serveur avant de pouvoir s'inscrire
const MIN_SERVER_DAYS = Number(process.env.MIN_SERVER_DAYS ?? 0);
const NO_TAG = '❌ Your player tag (#...) must be visible on the screenshot. Send your full profile screen.';
const pending = new Map(); // id Discord -> profil lu, en attente de confirmation

// Chaque lecture appelle Gemini : délai, plafond par joueur et plafond global (sur 24 h glissantes)
const COOLDOWN_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const USER_DAILY_LIMIT = Number(process.env.REGISTER_USER_LIMIT || 5);
const GLOBAL_DAILY_LIMIT = Number(process.env.REGISTER_GLOBAL_LIMIT || 200);
const attempts = new Map(); // id Discord -> dates des essais (remis à zéro au redémarrage)

// Renvoie le message de refus, ou null après avoir compté l'essai
function takeAttempt(userId, now = Date.now()) {
  let total = 0;
  for (const [id, dates] of attempts) {
    const recent = dates.filter((date) => now - date < DAY_MS);
    if (recent.length) attempts.set(id, recent);
    else attempts.delete(id);
    total += recent.length;
  }
  const mine = attempts.get(userId) || [];
  const wait = mine.length ? mine.at(-1) + COOLDOWN_MS - now : 0;
  if (wait > 0) return `⏳ Wait ${Math.ceil(wait / 1000)} s before trying again.`;
  if (mine.length >= USER_DAILY_LIMIT) return `❌ ${USER_DAILY_LIMIT} attempts in 24 h: come back tomorrow, or ask the staff.`;
  if (total >= GLOBAL_DAILY_LIMIT) return '❌ Registrations are full for today. Try again tomorrow.';
  attempts.set(userId, [...mine, now]);
  return null;
}

const slashCommands = [{
  name: 'register',
  description: 'Register with the profile screenshot of your new « ATH yourname » account',
  dm_permission: false,
  options: [{ name: 'profile', description: 'Screenshot of your in-game profile', type: ApplicationCommandOptionType.Attachment, required: true }]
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

// Même comparaison que la vérification des captures : deux noms confondus là sont refusés ici
async function isNameTaken(supabase, name, discordId) {
  const key = looseKey(name);
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('players')
      .select('discord_id,game_name').not('game_name', 'is', null).order('id').range(from, from + 999);
    if (error) throw new Error(error.message);
    if (data.some((p) => String(p.discord_id) !== discordId && looseKey(p.game_name) === key)) return true;
    if (data.length < 1000) return false;
  }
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

async function handleCommand(interaction, { supabase }) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const ageDays = (Date.now() - interaction.user.createdTimestamp) / 86_400_000;
  if (ageDays < MIN_ACCOUNT_DAYS) {
    return interaction.editReply(`❌ Your Discord account must be at least ${MIN_ACCOUNT_DAYS} days old to register.`);
  }
  const joined = interaction.member?.joinedTimestamp;
  if (!joined || (Date.now() - joined) / 86_400_000 < MIN_SERVER_DAYS) {
    return interaction.editReply(`❌ You need to be on this server for ${MIN_SERVER_DAYS} days before registering.`);
  }
  const image = interaction.options.getAttachment('profile', true);
  if (!image.contentType?.startsWith('image/') || image.size > MAX_IMAGE_BYTES) {
    return interaction.editReply('❌ Send an image under 8 MB.');
  }
  // Compté avant tout appel : deux commandes simultanées ne passent pas
  const refused = takeAttempt(interaction.user.id);
  if (refused) return interaction.editReply(refused);
  const download = await fetch(image.url);
  const profile = await readProfile(Buffer.from(await download.arrayBuffer()), image.contentType);
  const name = String(profile.playerName || '').trim().slice(0, 40);
  if (!profile.isProfile || !name) {
    return interaction.editReply('❌ I can\'t read a profile there. Send a full screenshot of your profile.');
  }
  if (!NAME_PATTERN.test(name)) return interaction.editReply(BAD_NAME);
  if (await isNameTaken(supabase, name, interaction.user.id)) return interaction.editReply(TAKEN_NAME);
  const tag = normalizeTag(profile.playerTag);
  if (!tag) return interaction.editReply(NO_TAG);
  pending.set(interaction.user.id, { name, tag });
  return interaction.editReply({
    content: `Name read: **${name.replace(/([*_~`|>\\])/g, '\\$1')}** (${tag})\nIs that you?`,
    allowedMentions: { parse: [] },
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('athreg:ok').setLabel('Confirm').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('athreg:no').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    )]
  });
}

async function handleConfirm(interaction, { supabase, getOrCreatePlayer }) {
  const profile = pending.get(interaction.user.id);
  pending.delete(interaction.user.id);
  if (interaction.customId !== 'athreg:ok' || !profile) {
    return interaction.update({ content: 'Registration cancelled. Run /register again.', components: [] });
  }
  await interaction.deferUpdate();
  if (await isNameTaken(supabase, profile.name, interaction.user.id)) {
    return interaction.editReply({ content: TAKEN_NAME, components: [] });
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const player = await getOrCreatePlayer(member.id, member.displayName);
  const { error } = await supabase.from('players')
    .update({ game_name: profile.name, game_tag: profile.tag, registered_at: new Date().toISOString() })
    .eq('id', player.id);
  if (error) {
    // 23505 = tag déjà pris (index unique)
    return interaction.editReply({
      content: error.code === '23505' ? '❌ This account is already registered by someone else. Contact the staff.' : '❌ Registration is not possible right now.',
      components: []
    });
  }
  await member.roles.add(await ensureRole(interaction.guild), 'Inscription /register');
  return interaction.editReply({ content: `✅ Registered! You have the **${ROLE_NAME}** role, type \`!join\` to play your first match. \`!help\` explains the rest.`, components: [] });
}

async function handleInteraction(interaction, deps) {
  const isCommand = interaction.isChatInputCommand() && interaction.commandName === 'register';
  const isButton = interaction.isButton() && interaction.customId.startsWith('athreg:');
  if (!isCommand && !isButton) return false;
  try {
    await (isCommand ? handleCommand(interaction, deps) : handleConfirm(interaction, deps));
  } catch (err) {
    deps.errorLog('/register :', err?.message || err);
    const payload = { content: '❌ Registration failed, try again in a moment.', components: [] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(payload) : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral })).catch(() => null);
  }
  return true;
}

module.exports = { takeAttempt, slashCommands, handleInteraction, hasRole, ensureRole, normalizeTag, ROLE_NAME };
