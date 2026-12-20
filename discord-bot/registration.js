'use strict';

// Système d'inscription des équipes par salon (/registration).
// Chaque message du salon activé est analysé ; l'état est stocké dans Supabase
// (tables registration_channels et registration_entries) pour gérer les désistements.

const {
  ApplicationCommandOptionType,
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionsBitField
} = require('discord.js');

const TEAM_CAP = 16;
const MAIN_MIN = 3;
const MAIN_MAX = 4;
const TEAM_NAME_MAX = 40;

const EMOJI = { validated: '✅', invalid: '❌', waitlist: '⏳' };
const ALL_STATUS_EMOJIS = Object.values(EMOJI);
const COLORS = { validated: 0x2ecc71, waitlist: 0xf1c40f, invalid: 0xe74c3c, withdrawn: 0x95a5a6 };

const PING_ONLY_RE = /^(?:-\s+)?<@!?(\d{15,25})>$/;
const SUB_RE = /^sub\s*:/i;

const state = {
  client: null,
  sb: null,
  log: () => {},
  warn: () => {},
  errorLog: () => {},
  activeChannels: new Map(), // channel_id -> { image_url }
  queues: new Map()          // channel_id -> Promise (traitement séquentiel par salon)
};

// ─── Parsing ────────────────────────────────────────────────────────────────

function mentionIds(text) {
  return [...String(text ?? '').matchAll(/<@!?(\d{15,25})>/g)].map((m) => m[1]);
}

function fail(reason) {
  return { ok: false, reason };
}

// Format attendu :
//   Nom d'équipe
//   @j1 (ou - @j1)
//   @j2
//   @j3
//   @j4 (facultatif)
//   sub : @r1 @r2 ... (lignes suivantes : remplaçants, tout texte ignoré)
function parseRegistrationContent(content) {
  const lines = String(content ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 1 + MAIN_MIN) {
    return fail("il faut le nom de l'équipe puis 3 ou 4 joueurs, un par ligne.");
  }

  const nameLine = lines[0];
  if (nameLine.includes('@') || mentionIds(nameLine).length > 0) {
    return fail("le nom d'équipe (1re ligne) ne doit pas contenir de ping.");
  }
  const teamName = nameLine.replace(/\s+/g, ' ');
  if (teamName.length > TEAM_NAME_MAX) {
    return fail(`nom d'équipe trop long (${TEAM_NAME_MAX} caractères max).`);
  }

  const playerIds = [];
  const subLines = [];
  let inSub = false;
  for (const line of lines.slice(1)) {
    if (inSub || SUB_RE.test(line)) {
      inSub = true;
      subLines.push(line.replace(SUB_RE, ''));
      continue;
    }
    const match = line.match(PING_ONLY_RE);
    if (!match) {
      return fail(`ligne « ${line.slice(0, 50)} » : un joueur par ligne, au format @ping ou - @ping.`);
    }
    playerIds.push(match[1]);
  }

  if (playerIds.length < MAIN_MIN || playerIds.length > MAIN_MAX) {
    return fail(`${playerIds.length} joueur(s) avant « sub », il en faut ${MAIN_MIN} ou ${MAIN_MAX}.`);
  }
  if (new Set(playerIds).size !== playerIds.length) {
    return fail('un joueur est en double dans l\'équipe.');
  }

  const subIds = [...new Set(subLines.flatMap(mentionIds))];
  if (subIds.some((id) => playerIds.includes(id))) {
    return fail('un remplaçant est aussi titulaire.');
  }

  return { ok: true, teamName, teamKey: teamName.toLowerCase(), playerIds, subIds };
}

// ─── Conflits ───────────────────────────────────────────────────────────────

// candidate : { team_name, team_key, player_ids, sub_ids }
// Renvoie la raison du refus, ou null si l'équipe peut être validée.
function conflictWith(candidate, validated) {
  if (validated.some((e) => e.team_key === candidate.team_key)) {
    return `le nom d'équipe « ${candidate.team_name} » est déjà pris.`;
  }
  const used = new Set(validated.flatMap((e) => [...e.player_ids, ...e.sub_ids]));
  const mine = [...candidate.player_ids, ...candidate.sub_ids];
  const dup = mine.find((id) => used.has(id));
  if (dup) return `le joueur <@${dup}> est déjà dans une équipe validée.`;
  return null;
}

// ─── Supabase ───────────────────────────────────────────────────────────────

async function loadActiveChannels() {
  const { data, error } = await state.sb.from('registration_channels').select('channel_id, image_url');
  if (error) throw error;
  state.activeChannels = new Map((data || []).map((row) => [row.channel_id, { image_url: row.image_url }]));
}

async function listEntries(channelId) {
  const { data, error } = await state.sb
    .from('registration_entries')
    .select('*')
    .eq('channel_id', channelId)
    .order('created_at', { ascending: true })
    .order('message_id', { ascending: true });
  if (error) throw error;
  return data || [];
}

async function setEntryStatus(messageId, status, reason) {
  const { error } = await state.sb
    .from('registration_entries')
    .update({ status, reason: reason ?? null, updated_at: new Date().toISOString() })
    .eq('message_id', messageId);
  if (error) throw error;
}

function countsOf(entries) {
  return {
    validated: entries.filter((e) => e.status === 'validated').length,
    invalid: entries.filter((e) => e.status === 'invalid').length,
    waitlist: entries.filter((e) => e.status === 'waitlist').length
  };
}

// ─── Réactions ──────────────────────────────────────────────────────────────

// Retire les autres réactions de statut du bot, puis ajoute celle du nouveau statut.
async function setStatusReaction(message, status) {
  const emoji = EMOJI[status];
  try {
    for (const other of ALL_STATUS_EMOJIS) {
      if (other === emoji) continue;
      const reaction = message.reactions?.cache?.get(other);
      if (reaction && state.client.user) await reaction.users.remove(state.client.user.id).catch(() => {});
    }
    if (emoji) await message.react(emoji);
  } catch (err) {
    state.warn('Registration: réaction impossible:', err?.message || err);
  }
}

async function fetchMessage(channel, messageId) {
  try {
    return await channel.messages.fetch(messageId);
  } catch {
    return null;
  }
}

// ─── Embeds ─────────────────────────────────────────────────────────────────

function pingLine(ids) {
  return ids.length ? ids.map((id) => `<@${id}>`).join(' ') : '—';
}

function buildEmbed({ title, status, lines, counts, image }) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(lines.join('\n'))
    .setColor(COLORS[status] ?? COLORS.withdrawn)
    .addFields(
      { name: '✅ Validées', value: `${counts.validated}/${TEAM_CAP}`, inline: true },
      { name: '❌ Format non validé', value: String(counts.invalid), inline: true },
      { name: '⏳ Waitlist', value: String(counts.waitlist), inline: true }
    );
  if (image) embed.setImage(image);
  return embed;
}

function teamLines(row) {
  const lines = [`**${row.team_name}**`, `Joueurs : ${pingLine(row.player_ids)}`];
  if (row.sub_ids?.length) lines.push(`Remplaçants : ${pingLine(row.sub_ids)}`);
  return lines;
}

async function sendEmbed(channel, embed) {
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ─── Traitement d'un message ────────────────────────────────────────────────

async function handleRegistrationMessage(message) {
  const config = state.activeChannels.get(message.channelId);
  if (!config || message.author?.bot) return;

  const channel = message.channel;
  const base = { message_id: message.id, channel_id: message.channelId, author_id: message.author.id };
  const parsed = parseRegistrationContent(message.content);

  let row;
  if (!parsed.ok) {
    const firstLine = String(message.content ?? '').split(/\r?\n/)[0].trim().slice(0, TEAM_NAME_MAX);
    row = {
      ...base,
      team_name: firstLine || '(sans nom)',
      team_key: '',
      player_ids: [],
      sub_ids: [],
      status: 'invalid',
      reason: parsed.reason
    };
  } else {
    const entries = await listEntries(message.channelId);
    const validated = entries.filter((e) => e.status === 'validated');
    const candidate = { ...parsed, team_name: parsed.teamName, team_key: parsed.teamKey, player_ids: parsed.playerIds, sub_ids: parsed.subIds };
    const conflict = conflictWith(candidate, validated);
    let status;
    if (conflict) status = 'invalid';
    else if (validated.length < TEAM_CAP) status = 'validated';
    else status = 'waitlist';

    row = {
      ...base,
      team_name: parsed.teamName,
      team_key: parsed.teamKey,
      player_ids: parsed.playerIds,
      sub_ids: parsed.subIds,
      status,
      reason: conflict
    };
  }

  const { error } = await state.sb.from('registration_entries').insert(row);
  if (error) throw error;

  await setStatusReaction(message, row.status);

  const counts = countsOf(await listEntries(message.channelId));
  const titles = {
    validated: '✅ Équipe validée',
    waitlist: '⏳ Équipe en waitlist',
    invalid: '❌ Format non validé'
  };
  const lines = [...teamLines(row)];
  if (row.status === 'invalid') {
    lines.push(`Raison : ${row.reason ?? 'format non respecté'}`);
  } else if (row.status === 'waitlist') {
    lines.push(`Le salon est complet (${TEAM_CAP}/${TEAM_CAP}).`);
  }
  await sendEmbed(channel, buildEmbed({
    title: titles[row.status],
    status: row.status,
    lines,
    counts,
    image: config.image_url
  }));
}

// ─── Suppression d'un message ───────────────────────────────────────────────

// Passe la première équipe de la waitlist (ordre d'arrivée) en validée.
// Une équipe en conflit est marquée invalide et ignorée.
async function promoteFromWaitlist(channel, channelId) {
  const entries = await listEntries(channelId);
  const validated = entries.filter((e) => e.status === 'validated');
  const waitlist = entries.filter((e) => e.status === 'waitlist');

  for (const candidate of waitlist) {
    if (validated.length >= TEAM_CAP) break;
    const conflict = conflictWith(candidate, validated);
    if (conflict) {
      await setEntryStatus(candidate.message_id, 'invalid', conflict);
      const msg = await fetchMessage(channel, candidate.message_id);
      if (msg) await setStatusReaction(msg, 'invalid');
      continue;
    }
    await setEntryStatus(candidate.message_id, 'validated', null);
    const msg = await fetchMessage(channel, candidate.message_id);
    if (msg) await setStatusReaction(msg, 'validated');
    return candidate;
  }
  return null;
}

async function handleRegistrationDelete(message) {
  const config = state.activeChannels.get(message.channelId);
  if (!config) return;

  const { data, error } = await state.sb
    .from('registration_entries')
    .select('*')
    .eq('message_id', message.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return;

  const { error: deleteError } = await state.sb
    .from('registration_entries')
    .delete()
    .eq('message_id', message.id);
  if (deleteError) throw deleteError;

  const channel = message.channel ?? (await state.client.channels.fetch(message.channelId).catch(() => null));
  if (!channel) return;

  let promoted = null;
  if (data.status === 'validated') {
    promoted = await promoteFromWaitlist(channel, message.channelId);
  }

  const counts = countsOf(await listEntries(message.channelId));
  const withdrawn = data.status === 'validated';
  const lines = [...teamLines(data)];
  if (withdrawn) lines.unshift(`L'équipe **${data.team_name}** s'est désistée.`);
  else lines.unshift(`L'inscription de **${data.team_name}** a été supprimée.`);
  if (promoted) {
    lines.push(`⬆️ **${promoted.team_name}** passe en validée (depuis la waitlist) : ${pingLine(promoted.player_ids)}`);
  }

  await sendEmbed(channel, buildEmbed({
    title: withdrawn ? '🚪 Désistement' : '🗑️ Inscription supprimée',
    status: withdrawn ? 'withdrawn' : data.status,
    lines,
    counts,
    image: config.image_url
  }));
}

// ─── File séquentielle par salon ────────────────────────────────────────────

function enqueue(channelId, task) {
  const previous = state.queues.get(channelId) || Promise.resolve();
  const next = previous
    .then(task)
    .catch((err) => state.errorLog('Registration error:', err?.message || err));
  state.queues.set(channelId, next);
  return next;
}

// ─── Commande /registration ─────────────────────────────────────────────────

async function handleRegistrationSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  const attachment = interaction.options.getAttachment('image', true);
  if (!attachment.contentType?.startsWith('image/')) {
    await interaction.reply({ content: '❌ Le fichier doit être une image.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  try {
    const { error } = await state.sb.from('registration_channels').upsert(
      {
        channel_id: interaction.channelId,
        guild_id: interaction.guildId,
        image_url: attachment.url,
        created_by: interaction.user.id
      },
      { onConflict: 'channel_id' }
    );
    if (error) throw error;

    state.activeChannels.set(interaction.channelId, { image_url: attachment.url });
    await interaction.editReply({ content: '✅ Inscriptions activées dans ce salon. (Image mise à jour si déjà active.)' });
  } catch (err) {
    state.errorLog('/registration failed:', err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
  }
}

// ─── Branchement ────────────────────────────────────────────────────────────

function attach({ client, supabase, log, warn, errorLog }) {
  state.client = client;
  state.sb = supabase;
  state.log = log || state.log;
  state.warn = warn || state.warn;
  state.errorLog = errorLog || state.errorLog;

  loadActiveChannels()
    .then(() => state.log(`[Registration] ${state.activeChannels.size} salon(s) actif(s).`))
    .catch((err) => state.warn('[Registration] chargement impossible:', err?.message || err));

  client.on(Events.MessageCreate, (message) => {
    if (!message.guildId || message.author?.bot || !state.activeChannels.has(message.channelId)) return;
    enqueue(message.channelId, () => handleRegistrationMessage(message));
  });

  client.on(Events.MessageDelete, (message) => {
    if (!message.guildId || !state.activeChannels.has(message.channelId)) return;
    enqueue(message.channelId, () => handleRegistrationDelete(message));
  });
}

const slashCommands = [
  {
    name: 'registration',
    description: 'Active les inscriptions d\'équipes dans ce salon',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild),
    options: [
      {
        name: 'image',
        description: 'Image affichée en grand dans les embeds',
        type: ApplicationCommandOptionType.Attachment,
        required: true
      }
    ]
  }
];

module.exports = {
  slashCommands,
  attach,
  handleRegistrationSlash,
  parseRegistrationContent,
  conflictWith,
  TEAM_CAP
};
