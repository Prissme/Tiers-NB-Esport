'use strict';

// Système d'inscription des équipes par salon (/registration).
// Chaque message du salon activé est analysé ; l'état est stocké dans Supabase
// (tables registration_channels et registration_entries) pour gérer les désistements.

const roles = require('./roles');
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
const TEMP_MESSAGE_TTL_MS = 30_000;

const EMOJI = { validated: '✅', invalid: '❌', waitlist: '⏳' };
const ALL_STATUS_EMOJIS = Object.values(EMOJI);
const COLORS = { validated: 0x2ecc71, waitlist: 0xf1c40f, invalid: 0xe74c3c, withdrawn: 0x95a5a6 };

const PING_ONLY_RE = /^(?:-\s+)?<@!?(\d{15,25})>$/;
const SUB_RE = /^sub\s*:/i;
const ROLE_RE = /^(?:-\s+)?(coach|manager|c|m)\s*:\s*(.*)$/i;

async function applyTeamValidated(guild, row) {
  if (!guild) return;
  try {
    await roles.onTeamValidated(guild, state.sb, row);
  } catch (err) {
    state.warn('Registration: rôles équipe impossibles:', err?.message || err);
  }
}

async function applyTeamWithdrawn(guild, row) {
  if (!guild) return;
  try {
    await roles.onTeamWithdrawn(guild, state.sb, row);
  } catch (err) {
    state.warn('Registration: suppression du rôle équipe impossible:', err?.message || err);
  }
}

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
    return fail("expected a team name line, then 3 or 4 players, one per line.");
  }

  const nameLine = lines[0];
  if (nameLine.includes('@') || mentionIds(nameLine).length > 0) {
    return fail("the team name (first line) must not contain a ping.");
  }
  const teamName = nameLine.replace(/\s+/g, ' ');
  if (teamName.length > TEAM_NAME_MAX) {
    return fail(`team name too long (max ${TEAM_NAME_MAX} characters).`);
  }

  const playerIds = [];
  const subLines = [];
  let inSub = false;
  let coachId = null;
  let managerId = null;
  for (const line of lines.slice(1)) {
    const roleMatch = line.match(ROLE_RE);
    if (roleMatch) {
      const ping = roleMatch[2].trim().match(/^<@!?(\d{15,25})>$/);
      if (!ping) return fail(`line « ${line.slice(0, 50)} »: a coach/manager line must contain exactly one ping, e.g. « Coach: @name ».`);
      if (/^(coach|c)$/i.test(roleMatch[1])) {
        if (coachId) return fail('two coaches are listed.');
        coachId = ping[1];
      } else {
        if (managerId) return fail('two managers are listed.');
        managerId = ping[1];
      }
      continue;
    }
    if (inSub || SUB_RE.test(line)) {
      inSub = true;
      subLines.push(line.replace(SUB_RE, ''));
      continue;
    }
    const match = line.match(PING_ONLY_RE);
    if (!match) {
      return fail(`line « ${line.slice(0, 50)} »: one player per line, format @ping or - @ping.`);
    }
    playerIds.push(match[1]);
  }

  if (playerIds.length < MAIN_MIN || playerIds.length > MAIN_MAX) {
    return fail(`${playerIds.length} player(s) before « sub », ${MAIN_MIN} or ${MAIN_MAX} required.`);
  }
  if (new Set(playerIds).size !== playerIds.length) {
    return fail('a player is listed twice in the team.');
  }

  const subIds = [...new Set(subLines.flatMap(mentionIds))];
  if (subIds.some((id) => playerIds.includes(id))) {
    return fail('a substitute is also a starter.');
  }
  if (coachId && coachId === managerId) return fail('the same player is coach and manager.');
  const staffIds = [coachId, managerId].filter(Boolean);
  if (staffIds.some((id) => playerIds.includes(id) || subIds.includes(id))) {
    return fail('a coach or manager is also a player of the team.');
  }

  return { ok: true, teamName, teamKey: teamName.toLowerCase(), playerIds, subIds, coachId, managerId };
}

// ─── Conflits ───────────────────────────────────────────────────────────────

// candidate : { team_name, team_key, player_ids, sub_ids }
// Renvoie la raison du refus, ou null si l'équipe peut être validée.
function staffOf(entry) {
  return [entry.coach_id, entry.manager_id].filter(Boolean);
}

function conflictWith(candidate, validated) {
  if (validated.some((e) => e.team_key === candidate.team_key)) {
    return `team name « ${candidate.team_name} » is already taken.`;
  }
  const used = new Set(validated.flatMap((e) => [...e.player_ids, ...e.sub_ids, ...staffOf(e)]));
  const mine = [...candidate.player_ids, ...candidate.sub_ids, ...staffOf(candidate)];
  const dup = mine.find((id) => used.has(id));
  if (dup) return `player <@${dup}> is already in a validated team.`;
  return null;
}

// ─── Supabase ───────────────────────────────────────────────────────────────

async function loadActiveChannels() {
  const { data, error } = await state.sb.from('registration_channels').select('channel_id, image_url, counts_message_id');
  if (error) throw error;
  state.activeChannels = new Map((data || []).map((row) => [row.channel_id, { image_url: row.image_url, counts_message_id: row.counts_message_id }]));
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

function buildEmbed({ title, status, lines, image }) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(lines.join('\n'))
    .setColor(COLORS[status] ?? COLORS.withdrawn);
  if (image) embed.setImage(image);
  return embed;
}

function buildCountsEmbed(counts, image) {
  const embed = new EmbedBuilder()
    .setTitle('📊 Registrations')
    .setColor(0x5865f2)
    .addFields(
      { name: '✅ Registered', value: `${counts.validated}/${TEAM_CAP}`, inline: true },
      { name: '❌ Invalid', value: String(counts.invalid), inline: true },
      { name: '⏳ Waitlist', value: String(counts.waitlist), inline: true }
    );
  if (image) embed.setImage(image);
  return embed;
}

// Message temporaire : supprimé automatiquement après 30 secondes.
async function sendTemporary(channel, embed) {
  try {
    const msg = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    setTimeout(async () => {
      try {
        await msg.delete();
      } catch (err) {
        state.warn(`Registration: suppression du message temporaire ${msg.id} échouée:`, err?.code || err?.message || err);
      }
    }, TEMP_MESSAGE_TTL_MS);
  } catch (err) {
    state.warn('Registration: message temporaire impossible:', err?.message || err);
  }
}

// Embed de compteurs : toujours le dernier message du bot, en bas du salon.
async function refreshCounts(channel, channelId) {
  const config = state.activeChannels.get(channelId);
  if (!config) return;

  const counts = countsOf(await listEntries(channelId));
  const oldId = config.counts_message_id;
  config.counts_message_id = null; // avant la suppression, pour ignorer son événement MessageDelete
  if (oldId) {
    const old = await fetchMessage(channel, oldId);
    if (old) await old.delete().catch(() => {});
  }

  const msg = await channel.send({
    embeds: [buildCountsEmbed(counts, config.image_url)],
    allowedMentions: { parse: [] }
  });
  config.counts_message_id = msg.id;

  const { error } = await state.sb
    .from('registration_channels')
    .update({ counts_message_id: msg.id })
    .eq('channel_id', channelId);
  if (error) state.warn('Registration: counts_message_id non sauvegardé:', error.message);
}

function teamLines(row) {
  const lines = [`**${row.team_name}**`, `Players: ${pingLine(row.player_ids)}`];
  if (row.coach_id) lines.push(`Coach: <@${row.coach_id}>`);
  if (row.manager_id) lines.push(`Manager: <@${row.manager_id}>`);
  if (row.sub_ids?.length) lines.push(`Subs: ${pingLine(row.sub_ids)}`);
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
      team_name: firstLine || '(no name)',
      team_key: '',
      player_ids: [],
      sub_ids: [],
      status: 'invalid',
      reason: parsed.reason
    };
  } else {
    const entries = await listEntries(message.channelId);
    const validated = entries.filter((e) => e.status === 'validated');
    const candidate = { ...parsed, team_name: parsed.teamName, team_key: parsed.teamKey, player_ids: parsed.playerIds, sub_ids: parsed.subIds, coach_id: parsed.coachId, manager_id: parsed.managerId };
    const conflict = (await eligibilityIssue(parsed.playerIds, parsed.subIds, [parsed.coachId, parsed.managerId].filter(Boolean))) ?? conflictWith(candidate, validated);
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
      coach_id: parsed.coachId ?? null,
      manager_id: parsed.managerId ?? null,
      status,
      reason: conflict
    };
  }

  const { error } = await state.sb.from('registration_entries').insert(row);
  if (error) throw error;
  if (row.status === 'validated') await applyTeamValidated(message.guild, row);

  await setStatusReaction(message, row.status);

  const titles = {
    validated: '✅ Team validated',
    waitlist: '⏳ Team waitlisted',
    invalid: '❌ Invalid format'
  };
  const lines = [...teamLines(row)];
  if (row.status === 'invalid') {
    lines.push(`Reason: ${row.reason ?? 'invalid format'}`);
  } else if (row.status === 'waitlist') {
    lines.push(`The channel is full (${TEAM_CAP}/${TEAM_CAP}).`);
  }
  await sendTemporary(channel, buildEmbed({
    title: titles[row.status],
    status: row.status,
    lines,
    image: config.image_url
  }));
  await refreshCounts(channel, message.channelId);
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
    const conflict = (await eligibilityIssue(candidate.player_ids, candidate.sub_ids, staffOf(candidate))) ?? conflictWith(candidate, validated);
    if (conflict) {
      await setEntryStatus(candidate.message_id, 'invalid', conflict);
      const msg = await fetchMessage(channel, candidate.message_id);
      if (msg) await setStatusReaction(msg, 'invalid');
      continue;
    }
    await setEntryStatus(candidate.message_id, 'validated', null);
    await applyTeamValidated(channel.guild, candidate);
    const msg = await fetchMessage(channel, candidate.message_id);
    if (msg) await setStatusReaction(msg, 'validated');
    return candidate;
  }
  return null;
}

async function handleRegistrationDelete(message) {
  const config = state.activeChannels.get(message.channelId);
  if (!config) return;

  if (config.counts_message_id === message.id) {
    // Embed de compteurs supprimé à la main : on le reposte en bas du salon.
    const channel = message.channel ?? (await state.client.channels.fetch(message.channelId).catch(() => null));
    if (channel) await refreshCounts(channel, message.channelId);
    return;
  }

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

  if (data.status === 'validated') await applyTeamWithdrawn(channel.guild, data);

  let promoted = null;
  if (data.status === 'validated') {
    promoted = await promoteFromWaitlist(channel, message.channelId);
  }

  const withdrawn = data.status === 'validated';
  const lines = [...teamLines(data)];
  if (withdrawn) lines.unshift(`Team **${data.team_name}** has withdrawn.`);
  else lines.unshift(`The registration of **${data.team_name}** was removed.`);
  if (promoted) {
    lines.push(`⬆️ **${promoted.team_name}** moves up from the waitlist to validated: ${pingLine(promoted.player_ids)}`);
  }

  await sendTemporary(channel, buildEmbed({
    title: withdrawn ? '🚪 Withdrawal' : '🗑️ Registration removed',
    status: withdrawn ? 'withdrawn' : data.status,
    lines,
    image: config.image_url
  }));
  await refreshCounts(channel, message.channelId);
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

    const previous = state.activeChannels.get(interaction.channelId);
    state.activeChannels.set(interaction.channelId, {
      image_url: attachment.url,
      counts_message_id: previous?.counts_message_id ?? null
    });
    await refreshCounts(interaction.channel, interaction.channelId);
    await interaction.editReply({ content: '✅ Inscriptions activées dans ce salon. (Image mise à jour si déjà active.)' });
  } catch (err) {
    state.errorLog('/registration failed:', err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
  }
}

// ─── Blacklist & règle des 50 % ─────────────────────────────────────────────

const TIER_RANK = { E: 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
const TIER_B_RANK = TIER_RANK.B;

async function activeSeasonId() {
  const { data, error } = await state.sb
    .from('lfn_seasons')
    .select('id')
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

async function blacklistedDiscordIds(discordIds) {
  if (!discordIds.length) return new Set();
  const { data, error } = await state.sb
    .from('registration_blacklist')
    .select('discord_id')
    .in('discord_id', discordIds);
  if (error) throw error;
  return new Set((data || []).map((row) => row.discord_id));
}

// Points et rang de tier de chaque joueur (discord_id) pour la saison active.
async function seasonStatsByDiscordId(discordIds) {
  const stats = new Map(discordIds.map((id) => [id, { points: 0, tierRank: 0 }]));
  const seasonId = await activeSeasonId();
  if (!seasonId || discordIds.length === 0) return { seasonId, stats };

  const { data: players, error: playersError } = await state.sb
    .from('players')
    .select('id, discord_id')
    .in('discord_id', discordIds);
  if (playersError) throw playersError;

  const playerToDiscord = new Map((players || []).map((p) => [p.id, p.discord_id]));
  if (playerToDiscord.size === 0) return { seasonId, stats };

  const { data: rows, error: rowsError } = await state.sb
    .from('lfn_player_tier_points')
    .select('player_id, points, tier')
    .eq('season_id', seasonId)
    .in('player_id', [...playerToDiscord.keys()]);
  if (rowsError) throw rowsError;

  for (const row of rows || []) {
    const discordId = playerToDiscord.get(row.player_id);
    if (!discordId) continue;
    const letter = String(row.tier || '').replace(/^tier\s*/i, '').trim().toUpperCase();
    stats.set(discordId, { points: Number(row.points) || 0, tierRank: TIER_RANK[letter] ?? 0 });
  }
  return { seasonId, stats };
}

// Renvoie la raison du refus, ou null si l'équipe est éligible.
// playerIds = titulaires (règle des 50 %), subIds = remplaçants (blacklist seulement).
async function eligibilityIssue(playerIds, subIds, staffIds = []) {
  const everyone = [...playerIds, ...subIds, ...staffIds];
  const blacklisted = await blacklistedDiscordIds(everyone);
  const hit = everyone.find((id) => blacklisted.has(id));
  if (hit) return `player <@${hit}> is blacklisted.`;

  const { seasonId, stats } = await seasonStatsByDiscordId(playerIds);
  if (!seasonId) {
    state.warn('Registration: aucune saison active, règle des 50 % ignorée.');
    return null;
  }

  // Joueur le plus haut : plus de points, à égalité le tier le plus élevé.
  const top = playerIds.reduce((best, id) => {
    const s = stats.get(id);
    const b = stats.get(best);
    if (s.points > b.points || (s.points === b.points && s.tierRank > b.tierRank)) return id;
    return best;
  }, playerIds[0]);
  const topStats = stats.get(top);

  // La règle ne s'applique que si le joueur le plus haut est Tier B ou plus.
  if (topStats.tierRank < TIER_B_RANK) return null;

  const low = playerIds.find((id) => id !== top && stats.get(id).points * 2 < topStats.points);
  if (low) {
    return `<@${low}> has less than 50% of the points of the top player <@${top}> (Tier B+).`;
  }
  return null;
}

// ─── Commande /blacklist ────────────────────────────────────────────────────

async function handleBlacklistSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  try {
    const sub = interaction.options.getSubcommand();

    if (sub === 'add') {
      const user = interaction.options.getUser('player', true);
      const reason = interaction.options.getString('reason');
      const { error } = await state.sb.from('registration_blacklist').upsert(
        { discord_id: user.id, added_by: interaction.user.id, reason: reason ?? null },
        { onConflict: 'discord_id' }
      );
      if (error) throw error;
      await interaction.editReply({ content: `✅ <@${user.id}> ajouté à la blacklist.`, allowedMentions: { parse: [] } });
      return;
    }

    if (sub === 'remove') {
      const user = interaction.options.getUser('player', true);
      const { error } = await state.sb.from('registration_blacklist').delete().eq('discord_id', user.id);
      if (error) throw error;
      await interaction.editReply({ content: `✅ <@${user.id}> retiré de la blacklist.`, allowedMentions: { parse: [] } });
      return;
    }

    const { data, error } = await state.sb
      .from('registration_blacklist')
      .select('discord_id, reason')
      .order('created_at', { ascending: true });
    if (error) throw error;
    const lines = (data || []).map((row) => `• <@${row.discord_id}>${row.reason ? ` — ${row.reason}` : ''}`);
    const content = lines.length ? lines.join('\n').slice(0, 1900) : 'La blacklist est vide.';
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  } catch (err) {
    state.errorLog('/blacklist failed:', err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
  }
}

// ─── Suppression en masse (purge / clear du salon) ──────────────────────────

async function handleRegistrationBulkDelete(channel, messageIds) {
  const config = state.activeChannels.get(channel.id);
  if (!config) return;

  const { data, error } = await state.sb
    .from('registration_entries')
    .select('*')
    .in('message_id', messageIds);
  if (error) throw error;

  const counterDeleted = config.counts_message_id && messageIds.includes(config.counts_message_id);
  if (counterDeleted) config.counts_message_id = null;
  if ((data || []).length === 0 && !counterDeleted) return;

  const { error: deleteError } = await state.sb
    .from('registration_entries')
    .delete()
    .in('message_id', messageIds);
  if (deleteError) throw deleteError;

  // Chaque équipe validée supprimée libère une place : on promeut la waitlist en conséquence.
  for (const row of (data || []).filter((e) => e.status === 'validated')) {
    await applyTeamWithdrawn(channel.guild, row);
  }
  const freedSlots = (data || []).filter((e) => e.status === 'validated').length;
  for (let i = 0; i < freedSlots; i++) {
    const promoted = await promoteFromWaitlist(channel, channel.id);
    if (!promoted) break;
  }

  await refreshCounts(channel, channel.id);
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
    if (/^!test\b/i.test(message.content || '')) return;
    enqueue(message.channelId, () => handleRegistrationMessage(message));
  });

  client.on(Events.MessageBulkDelete, (messages, channel) => {
    if (!state.activeChannels.has(channel.id)) return;
    enqueue(channel.id, () => handleRegistrationBulkDelete(channel, [...messages.keys()]));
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
  },
  {
    name: 'blacklist',
    description: 'Gère la blacklist des inscriptions (joueurs interdits dans les équipes)',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild),
    options: [
      {
        name: 'add',
        description: 'Ajoute un joueur à la blacklist',
        type: ApplicationCommandOptionType.Subcommand,
        options: [
          { name: 'player', description: 'Joueur à blacklister', type: ApplicationCommandOptionType.User, required: true },
          { name: 'reason', description: 'Raison (facultatif)', type: ApplicationCommandOptionType.String, required: false }
        ]
      },
      {
        name: 'remove',
        description: 'Retire un joueur de la blacklist',
        type: ApplicationCommandOptionType.Subcommand,
        options: [
          { name: 'player', description: 'Joueur à retirer', type: ApplicationCommandOptionType.User, required: true }
        ]
      },
      {
        name: 'list',
        description: 'Affiche la blacklist',
        type: ApplicationCommandOptionType.Subcommand
      }
    ]
  }
];

// Active un salon d'inscription sans passer par /registration (serveur de test).
const activate = (channelId, imageUrl) => state.activeChannels.set(channelId, { image_url: imageUrl, counts_message_id: null });

module.exports = {
  activate,
  slashCommands,
  attach,
  handleRegistrationSlash,
  handleBlacklistSlash,
  eligibilityIssue,
  parseRegistrationContent,
  conflictWith,
  sendTemporary,
  staffOf,
  promoteFromWaitlist,
  listEntries,
  handleRegistrationBulkDelete,
  TEAM_CAP,
  eligibilityIssue,
  conflictWith
};
