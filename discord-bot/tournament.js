'use strict';

// Tournoi officiel : tirage (/start bracket), check-in (S-1h), fermeture (S-5 min) avec remplacement
// des absents, salon Tournament Chat, lancement (round 1), résultats par dodge (/report dodge).
//
// Sécurité : seuls les rôles d'équipe enregistrés (team_roles) et « tournament ping » sont mentionnés.
// Un no-show ne supprime que son rôle d'équipe. Aucun message n'est envoyé à @everyone.

const {
  ActionRowBuilder,
  ApplicationCommandOptionType,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  escapeMarkdown,
  Events,
  MessageFlags,
  PermissionsBitField,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder
} = require('discord.js');
const { renderBracketPng, renderBracketFromMatches } = require('./bracket/bracket');
const { roundMapsField } = require('./maps');
const { findTournamentPingRole, onTeamWithdrawn } = require('./roles');
const { nextBrusselsStart } = require('./prescup');
const registration = require('./registration');
const { announcementImage } = require('./prescup');

const TICK_MS = 60 * 1000;
const CHECKIN_BEFORE_MS = 60 * 60 * 1000;
const CHECKIN_CLOSE_BEFORE_MS = 5 * 60 * 1000;
const CHECKIN_OPEN_MS = 55 * 60 * 1000;
const CHECK = '✅';
const ROUND_NAMES = { 1: 'round 1', 2: 'quarters', 3: 'semis', 4: 'final', 5: 'third place' };
const ROUND_SIZES = { 1: 8, 2: 4, 3: 2, 4: 1, 5: 1 };

const state = { client: null, sb: null, log: () => {}, warn: () => {}, errorLog: () => {} };

const unix = (d) => Math.floor(new Date(d).getTime() / 1000);

// Tournoi de test : même logique que le vrai, avec un identifiant de serveur dédié (« test:<id> »).
const TEST_PREFIX = 'test:';
const testScope = (guildId) => `${TEST_PREFIX}${guildId}`;
const isTestState = (st) => String(st.guild_id).startsWith(TEST_PREFIX);

// En test : « @tournament ping » en texte, aucune notification. En réel : le vrai rôle.
function pingLabel(role, test) {
  if (test) return '@tournament ping';
  return role ? `<@&${role.id}>` : null;
}

// Pour une équipe : rôle réel en réel, nom en texte en test.
function teamLabel(role, name, test) {
  if (test || !role) return `@${name}`;
  return `<@&${role.id}>`;
}

async function stateOfMatch(matchId) {
  const { data, error } = await state.sb.from('tournament_matches').select('guild_id').eq('id', matchId).single();
  if (error) throw error;
  return getState(data.guild_id);
}

async function testExists(guildId) {
  return Boolean(await getState(testScope(guildId)));
}

// Supprime le tournoi de test uniquement (lignes « test:<id> »). Le vrai tournoi n'est jamais touché.
async function resetTestTournament(guildId) {
  const scope = testScope(guildId);
  const { error: mErr } = await state.sb.from('tournament_matches').delete().eq('guild_id', scope);
  if (mErr) throw mErr;
  const { error: sErr } = await state.sb.from('tournament_state').delete().eq('guild_id', scope);
  if (sErr) throw sErr;
}

// Crée un tournoi de test : équipes validées réelles d'abord, puis « Team filler » jusqu'à 16.
async function createTestTournament(guild, channel) {
  const scope = testScope(guild.id);
  await state.sb.from('tournament_matches').delete().eq('guild_id', scope);
  await state.sb.from('tournament_state').delete().eq('guild_id', scope);

  const regChannel = await registrationChannelId(guild.id);
  let real = [];
  if (regChannel) {
    const { data, error } = await state.sb
      .from('registration_entries')
      .select('team_name, team_key')
      .eq('channel_id', regChannel)
      .eq('status', 'validated')
      .order('created_at', { ascending: true })
      .limit(16);
    if (error) throw error;
    real = data || [];
  }
  const teams = real.map((r) => ({ key: r.team_key, name: r.team_name }));
  for (let i = teams.length; i < 16; i++) teams.push({ key: `filler-${i}`, name: `Team filler ${i + 1}` });
  teams.sort(() => Math.random() - 0.5);

  const rows = [];
  for (let round = 1; round <= 5; round++) {
    for (let idx = 0; idx < ROUND_SIZES[round]; idx++) {
      const a = round === 1 ? teams[2 * idx] : null;
      const b = round === 1 ? teams[2 * idx + 1] : null;
      rows.push({
        guild_id: scope, round, idx,
        a_key: a?.key ?? null, a_name: a?.name ?? null,
        b_key: b?.key ?? null, b_name: b?.name ?? null,
        status: 'pending', pinged: false
      });
    }
  }
  const { error: mErr } = await state.sb.from('tournament_matches').insert(rows);
  if (mErr) throw mErr;
  const { error: sErr } = await state.sb.from('tournament_state').insert({
    guild_id: scope,
    channel_id: channel.id,
    start_at: new Date().toISOString(),
    status: 'draft'
  });
  if (sErr) throw sErr;
  return teams;
}

// Image du bracket de test, à partir du round 1 du tournoi de test.
async function testBracketPng(guildId) {
  return renderBracketFromMatches(await getMatches(testScope(guildId)), 'PRISSCUP BRACKET');
}

// Renvoie le bracket à jour dans le salon du tournoi (après chaque résultat).
// Bracket à jour. Si un résultat vient d'être enregistré, il est dans le même embed.
async function postBracket(guild, st, result = null) {
  const channel = await tournamentChannel(guild, st);
  const png = await renderBracketFromMatches(await getMatches(st.guild_id), 'PRISSCUP BRACKET');
  const header = '# PRISSCUP BRACKET <:info:1584843422102065162>';
  const embed = new EmbedBuilder()
    .setColor(result?.color ?? 0x2b5cff)
    .setDescription(result ? `${header}\n**${result.title}**\n${result.description}` : header)
    .setImage('attachment://bracket.png');
  await channel.send({
    embeds: [embed],
    files: [new AttachmentBuilder(png, { name: 'bracket.png' })],
    allowedMentions: { parse: [] }
  });
}
const isAdmin = (i) => i.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ?? false;

// ─── Données ────────────────────────────────────────────────────────────────

async function getState(guildId) {
  const { data, error } = await state.sb.from('tournament_state').select('*').eq('guild_id', guildId).maybeSingle();
  if (error) throw error;
  return data;
}

async function getMatches(guildId) {
  const { data, error } = await state.sb.from('tournament_matches').select('*').eq('guild_id', guildId).order('round').order('idx');
  if (error) throw error;
  return data || [];
}

async function setState(guildId, patch) {
  const { error } = await state.sb.from('tournament_state').update(patch).eq('guild_id', guildId);
  if (error) throw error;
}

async function registrationChannelId(guildId) {
  const { data, error } = await state.sb.from('registration_channels').select('channel_id').eq('guild_id', guildId).limit(1).maybeSingle();
  if (error) throw error;
  return data?.channel_id ?? null;
}

async function roleFor(guild, teamKey) {
  const { data, error } = await state.sb.from('team_roles').select('role_id').eq('guild_id', guild.id).eq('team_key', teamKey).maybeSingle();
  if (error) throw error;
  return data ? guild.roles.fetch(data.role_id).catch(() => null) : null;
}

function mention(role, fallbackName) {
  return role ? `<@&${role.id}>` : `**${fallbackName}**`;
}

async function tournamentChannel(guild, st) {
  const id = st.chat_channel_id || st.channel_id;
  return state.client.channels.fetch(id);
}

// ─── Tirage : /start bracket ────────────────────────────────────────────────

async function drawBracket(guild, channelId) {
  const current = await getState(guild.id);
  if (current && ['checkin', 'closed', 'live'].includes(current.status)) {
    throw new Error('Un tournoi est déjà en cours sur ce serveur : pas de nouveau tirage.');
  }
  const regChannel = await registrationChannelId(guild.id);
  if (!regChannel) throw new Error('Aucun salon d\'inscription configuré (/registration).');
  const { data: entries, error } = await state.sb
    .from('registration_entries')
    .select('team_name, team_key')
    .eq('channel_id', regChannel)
    .eq('status', 'validated');
  if (error) throw error;
  if ((entries || []).length !== 16) throw new Error(`16 équipes validées nécessaires (${(entries || []).length} trouvées).`);

  const teams = [...entries].sort(() => Math.random() - 0.5);
  const png = await renderBracketPng(teams.map((t) => t.team_name), 'PRISSCUP');

  const { error: bErr } = await state.sb.from('prescup_brackets').insert({
    guild_id: guild.id,
    image_base64: png.toString('base64'),
    teams: teams.map((t) => t.team_name)
  });
  if (bErr) throw bErr;

  // Matchs : round 1 rempli, les suivants vides (remplis au fil des résultats).
  await state.sb.from('tournament_matches').delete().eq('guild_id', guild.id);
  const rows = [];
  for (let round = 1; round <= 5; round++) {
    for (let idx = 0; idx < ROUND_SIZES[round]; idx++) {
      const a = round === 1 ? teams[2 * idx] : null;
      const b = round === 1 ? teams[2 * idx + 1] : null;
      rows.push({
        guild_id: guild.id, round, idx,
        a_key: a?.team_key ?? null, a_name: a?.team_name ?? null,
        b_key: b?.team_key ?? null, b_name: b?.team_name ?? null,
        status: 'pending', pinged: false
      });
    }
  }
  const { error: mErr } = await state.sb.from('tournament_matches').insert(rows);
  if (mErr) throw mErr;

  const prescup = await state.sb.from('prescup_config').select('start_hour').eq('guild_id', guild.id).maybeSingle();
  if (prescup.error) throw prescup.error;
  if (!prescup.data) throw new Error('Pas de /setup prescup : impossible de connaître l\'heure du tournoi.');
  const start = nextBrusselsStart(prescup.data.start_hour, new Date());

  const { error: sErr } = await state.sb.from('tournament_state').upsert({
    guild_id: guild.id,
    channel_id: channelId,
    start_at: start.toISOString(),
    status: 'draft',
    checkin_message_id: null,
    chat_channel_id: null
  }, { onConflict: 'guild_id' });
  if (sErr) throw sErr;
  return { start, png };
}

async function handleStartSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  if (interaction.options.getSubcommand() !== 'bracket') return interaction.reply({ content: '❌ Sous-commande inconnue.', ...ephemeral });

  await interaction.deferReply(ephemeral);
  try {
    const { start } = await drawBracket(interaction.guild, interaction.channelId);
    await interaction.editReply({ content: `✅ Bracket tiré. Tournoi : <t:${unix(start)}:F>. Check-in à <t:${unix(new Date(start.getTime() - CHECKIN_BEFORE_MS))}:t>.` });
  } catch (err) {
    state.errorLog('/start bracket failed:', err?.message || err);
    await interaction.editReply({ content: `❌ ${err?.message || err}` });
  }
}

// ─── Check-in ───────────────────────────────────────────────────────────────

// Emoji de check-in : réaction et titre. Dans les réactions, un emoji perso est identifié par son id.
const CHECKIN_EMOJI = '<:icon_quest:1584856936871108631>';
const CHECKIN_EMOJI_KEY = 'icon_quest:1584856936871108631';
const CHECKIN_EMOJI_ID = '1584856936871108631';

function checkinEmbed(closeAt) {
  return new EmbedBuilder()
    .setColor(0x2ecc71)
    .setDescription(`# PrissCup Check-In ${CHECKIN_EMOJI}\nReact ${CHECKIN_EMOJI} to this message to check in your team.\nCheck-in closes <t:${unix(closeAt)}:R> (<t:${unix(closeAt)}:t>).\nTeams with no check-in are removed and replaced by the waitlist.`);
}

async function openCheckin(guild, st) {
  const channel = await state.client.channels.fetch(st.channel_id);
  const test = isTestState(st);
  const role = await findTournamentPingRole(guild);
  // Le check-in se ferme 55 min après son ouverture (réel comme test).
  const openedAt = new Date();
  const closeAt = new Date(openedAt.getTime() + CHECKIN_OPEN_MS);
  const embed = checkinEmbed(closeAt);
  const image = await announcementImage(guild.id);
  if (image.imageRef) embed.setImage(image.imageRef);
  const msg = await channel.send({
    content: pingLabel(role, test),
    embeds: [embed],
    files: image.files,
    allowedMentions: { roles: !test && role ? [role.id] : [] }
  });
  await msg.react(CHECKIN_EMOJI_KEY);
  await setState(st.guild_id, { status: 'checkin', checkin_message_id: msg.id, checkin_opened_at: openedAt.toISOString() });
}

async function checkedInUserIds(channel, messageId) {
  const msg = await channel.messages.fetch(messageId);
  const users = await msg.reactions.cache.get(CHECKIN_EMOJI_ID)?.users.fetch({ limit: 100 });
  return new Set(users ? [...users.values()].filter((u) => !u.bot).map((u) => u.id) : []);
}

// Ferme le check-in : retire les équipes sans joueur présent et les remplace par la waitlist.
async function closeCheckin(guild, st) {
  const channel = await state.client.channels.fetch(st.channel_id);
  const reactors = await checkedInUserIds(channel, st.checkin_message_id).catch(() => new Set());
  const regChannel = await registrationChannelId(guild.id);
  const regChannelObj = regChannel ? await state.client.channels.fetch(regChannel) : null;
  const report = [];

  // Tournoi de test : jamais de retrait ni de remplacement sur de vraies équipes.
  const isTest = st.guild_id.startsWith(TEST_PREFIX);
  const matches = isTest ? [] : (await getMatches(st.guild_id)).filter((m) => m.round === 1);
  for (const match of matches) {
    for (const side of ['a', 'b']) {
      const key = match[`${side}_key`];
      if (!key) continue;
      const { data: entry } = await state.sb.from('registration_entries').select('*').eq('channel_id', regChannel).eq('team_key', key).eq('status', 'validated').maybeSingle();
      if (!entry) continue;
      if (entry.player_ids.some((id) => reactors.has(id))) continue;

      // Absent : rôle d'équipe supprimé, entrée marquée invalide, puis remplacement par la waitlist.
      const oldName = match[`${side}_name`];
      await state.sb.from('registration_entries').update({ status: 'invalid', reason: 'no check-in' }).eq('message_id', entry.message_id);
      await onTeamWithdrawn(guild, state.sb, entry).catch((err) => state.warn('Check-in: rôle non supprimé:', err?.message || err));

      const replacement = regChannelObj ? await registration.promoteFromWaitlist(regChannelObj, regChannel) : null;
      const patch = replacement
        ? { [`${side}_key`]: replacement.team_key, [`${side}_name`]: replacement.team_name }
        : { [`${side}_key`]: null, [`${side}_name`]: null };
      await state.sb.from('tournament_matches').update(patch).eq('id', match.id);
      report.push(replacement ? `**${oldName}** removed (no check-in) → replaced by **${replacement.team_name}**` : `**${oldName}** removed (no check-in), **no replacement** in the waitlist`);
    }
  }

  // Salon Tournament Chat (même catégorie que le salon d'inscription)
  await createChatChannel(guild, st, regChannelObj);
  await setState(st.guild_id, { status: 'closed' });
  await channel.send({
    embeds: [new EmbedBuilder().setTitle('🔒 Check-in closed').setColor(0x95a5a6).setDescription(report.length ? report.join('\n') : 'Every team checked in.')],
    allowedMentions: { parse: [] }
  });
}

async function createChatChannel(guild, st, regChannelObj) {
  const tp = await findTournamentPingRole(guild);
  const everyone = guild.roles.everyone;
  const overwrites = [
    { id: everyone.id, allow: [PermissionsBitField.Flags.ViewChannel], deny: [PermissionsBitField.Flags.SendMessages] },
    { id: state.client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageMessages] }
  ];
  if (tp) overwrites.push({ id: tp.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] });

  const chat = await guild.channels.create({
    name: isTestState(st) ? 'tournament-chat-test' : 'tournament-chat',
    type: ChannelType.GuildText,
    parent: regChannelObj?.parentId ?? null,
    permissionOverwrites: overwrites,
    reason: 'Prissme: tournoi'
  });
  await sendChatWelcome(chat, guild, { ping: !isTestState(st) });
  await setState(st.guild_id, { chat_channel_id: chat.id });
  return chat;
}

async function sendChatWelcome(chat, guild, { ping = true } = {}) {
  const tp = await findTournamentPingRole(guild);
  const image = await announcementImage(guild.id);
  const embed = chatWelcomeEmbed();
  if (image.imageRef) embed.setImage(image.imageRef);
  const msg = await chat.send({
    content: pingLabel(tp, !ping),
    embeds: [embed],
    files: image.files,
    allowedMentions: { roles: ping && tp ? [tp.id] : [] }
  });
  await msg.react(CHECK);
  return msg;
}

// ─── Lancement et matchs ────────────────────────────────────────────────────

async function pingMatch(guild, st, match) {
  const channel = await tournamentChannel(guild, st);
  const test = isTestState(st);
  const members = await membersFor(guild, [match.a_key, match.b_key]);
  await sendMatchLaunch(channel, guild, match, members, test);
  await state.sb.from('tournament_matches').update({ pinged: true, status: 'live' }).eq('id', match.id);
}

// Membres validés par équipe (titulaires, remplaçants, coach, manager).
async function membersFor(guild, teamKeys) {
  const members = new Map();
  if (teamKeys.length === 0) return members;
  const { data: channels, error: chError } = await state.sb.from('registration_channels').select('channel_id').eq('guild_id', guild.id);
  if (chError) throw chError;
  const channelIds = (channels || []).map((c) => c.channel_id);
  if (channelIds.length === 0) return members;
  const { data, error } = await state.sb
    .from('registration_entries')
    .select('team_key, player_ids, sub_ids, coach_id, manager_id')
    .in('channel_id', channelIds)
    .eq('status', 'validated')
    .in('team_key', teamKeys);
  if (error) throw error;
  for (const row of data || []) {
    members.set(row.team_key, [...new Set([...row.player_ids, ...(row.sub_ids || []), row.coach_id, row.manager_id].filter(Boolean))]);
  }
  return members;
}

// Lancement d'un match du round 1 : message des pings, puis embed avec les membres et l'heure du report.
async function sendMatchLaunch(channel, guild, match, members, test = false) {
  const roleA = test ? null : await roleFor(guild, match.a_key);
  const roleB = test ? null : await roleFor(guild, match.b_key);
  const roles = [roleA, roleB].filter(Boolean).map((r) => r.id);
  await channel.send({
    content: `${teamLabel(roleA, match.a_name, test)} ${teamLabel(roleB, match.b_name, test)}`,
    allowedMentions: { roles }
  });

  const reportBy = Math.floor(Date.now() / 1000) + 15 * 60;
  const linesOf = (key) => (members.get(key) || []).map((id) => `<@${id}>`);
  const aLines = linesOf(match.a_key);
  const bLines = linesOf(match.b_key);
  const description = [
    `**${match.a_name}**`,
    ...(aLines.length ? aLines : ['—']),
    '',
    '# VS',
    '',
    `**${match.b_name}**`,
    ...(bLines.length ? bLines : ['—'])
  ].join('\n');
  const embed = new EmbedBuilder()
    .setColor(0xfafafa)
    .setDescription(description)
    .addFields(
      { name: 'Report at', value: `<t:${reportBy}:t> (<t:${reportBy}:R>)`, inline: false },
      ...roundMapsField(match.round)
    );
  // Boutons admin : qui a gagné. Le message est épinglé pour le retrouver facilement.
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`tm:win:${match.id}:a`)
      .setLabel(`${match.a_name} wins`.slice(0, 80))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`tm:win:${match.id}:b`)
      .setLabel(`${match.b_name} wins`.slice(0, 80))
      .setStyle(ButtonStyle.Primary)
  );
  const msg = await channel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } });
  await msg.pin().catch((err) => state.warn('Matchup non épinglé:', err?.message || err));
}

async function markPinged(match) {
  if (String(match.id).startsWith('demo-')) return;
  await state.sb.from('tournament_matches').update({ pinged: true, status: 'live' }).eq('id', match.id);
}

// Lance le round 1. En test, on peut le relancer autant de fois qu'on veut (force).
// Renvoie le nombre de matchs envoyés.
async function startTournament(guild, st, channelOverride = null, { force = false } = {}) {
  await setState(st.guild_id, { status: 'live' });
  const round1 = (await getMatches(st.guild_id)).filter((m) => m.round === 1 && m.a_key && m.b_key && (force || !m.pinged));
  if (round1.length === 0) return 0;
  const members = await membersFor(guild, round1.flatMap((m) => [m.a_key, m.b_key]));
  // Matchups dans le Tournament Chat ; sans chat, dans le salon où le test a été lancé.
  const channel = st.chat_channel_id ? await state.client.channels.fetch(st.chat_channel_id) : (channelOverride ?? (await tournamentChannel(guild, st)));
  for (const match of round1) {
    await sendMatchLaunch(channel, guild, match, members, isTestState(st));
    await markPinged(match);
  }
  return round1.length;
}

// Test du round 1 sans tournoi : matchs fictifs, même format que le vrai lancement.
async function testRound1Demo(channel) {
  for (const match of demoMatches(channel.guild.id)) {
    await sendMatchLaunch(channel, channel.guild, { ...match, round: 1 }, new Map());
  }
}

// Place une équipe dans un match. Un match de round 2+ est lancé dès que ses deux côtés sont connus.
async function placeInSlot(guild, st, round, idx, side, team) {
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('guild_id', st.guild_id).eq('round', round).eq('idx', idx).single();
  if (error) throw error;
  await state.sb.from('tournament_matches').update({ [`${side}_key`]: team.key, [`${side}_name`]: team.name }).eq('id', match.id);
  const updated = { ...match, [`${side}_key`]: team.key, [`${side}_name`]: team.name };
  if (updated.a_key && updated.b_key && !updated.pinged && round >= 2) await pingMatch(guild, st, updated);
}

// Pseudos des joueurs d'une équipe (titulaires puis remplaçants), pour l'embed de victoire.
// Ne bloque jamais l'enregistrement du résultat : en cas d'erreur, la liste est vide.
async function playerNamesFor(guild, teamKey) {
  try {
    const { data: channels, error: chError } = await state.sb.from('registration_channels').select('channel_id').eq('guild_id', guild.id);
    if (chError) throw chError;
    const channelIds = (channels || []).map((c) => c.channel_id);
    if (channelIds.length === 0) return [];
    const { data, error } = await state.sb
      .from('registration_entries')
      .select('player_ids, sub_ids')
      .in('channel_id', channelIds)
      .eq('status', 'validated')
      .eq('team_key', teamKey);
    if (error) throw error;
    const ids = [...new Set((data || []).flatMap((row) => [...(row.player_ids || []), ...(row.sub_ids || [])]))];
    const names = await Promise.all(ids.map(async (id) => {
      const member = await guild.members.fetch(id).catch(() => null);
      // Joueur parti du serveur : on retombe sur son nom de compte
      const user = member ? null : await state.client.users.fetch(id).catch(() => null);
      const name = member?.displayName ?? user?.username;
      return name ? escapeMarkdown(name) : null;
    }));
    return names.filter(Boolean);
  } catch (err) {
    state.warn('Pseudos de l\'équipe gagnante indisponibles:', err?.message || err);
    return [];
  }
}

// Vainqueur -> round suivant. Perdant des demies -> petite finale.
// Enregistre un résultat (score 2-0 / 2-1, ou forfait) et renvoie le bracket à jour, résultat inclus.
async function recordResult(guild, st, match, winnerSide, { score = null, forfeit = false } = {}) {
  const loserSide = winnerSide === 'a' ? 'b' : 'a';
  const winner = { key: match[`${winnerSide}_key`], name: match[`${winnerSide}_name`] };
  const loser = { key: match[`${loserSide}_key`], name: match[`${loserSide}_name`] };
  const W = winner.name.toUpperCase();
  const L = loser.name.toUpperCase();
  const round = ROUND_NAMES[match.round].toUpperCase();
  await state.sb.from('tournament_matches').update({ winner_key: winner.key, status: 'done', score }).eq('id', match.id);

  const names = await playerNamesFor(guild, winner.key);
  const roster = names.length ? `\n\n**Players**\n${names.map((n) => `• ${n}`).join('\n')}` : '';

  if (match.round === 4) {
    await setState(st.guild_id, { status: 'done' });
    await postBracket(guild, st, {
      title: `🏆 ${W} WINS THE PRISSCUP`,
      description: `${score ? `Final: ${score}` : 'Final result'}${roster}`,
      color: 0xf1c40f
    });
    return;
  }

  // Petite finale : aucun round suivant, on affiche seulement le résultat.
  if (match.round === 5) {
    await postBracket(guild, st, {
      title: `🥉 ${W} TAKES THIRD PLACE`,
      description: `${score ? `${score} vs ${L}` : `${L} forfeits`}${roster}`,
      color: 0xcd7f32
    });
    return;
  }

  const sideNext = match.idx % 2 === 0 ? 'a' : 'b';
  await placeInSlot(guild, st, match.round + 1, Math.floor(match.idx / 2), sideNext, winner);
  if (match.round === 3) await placeInSlot(guild, st, 5, 0, sideNext, loser);

  const result = forfeit
    ? { title: `FORFEIT · ${round}`, description: `# ${L} FORFEITS\n## ${W} ADVANCES${roster}`, color: 0xe74c3c }
    : { title: `RESULT · ${round}`, description: `# ${W} WINS ${score}\n## vs ${L}${roster}`, color: 0x2ecc71 };
  await postBracket(guild, st, result);
}

// Menu /report dodge : équipes des matchs non terminés qui ont un adversaire connu.
async function handleReportSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  if (interaction.options.getSubcommand() !== 'dodge') return interaction.reply({ content: '❌ Sous-commande inconnue.', ...ephemeral });
  return showDodgeMenu(interaction);
}

async function handleReportSlashAny(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub === 'dodge') return showDodgeMenu(interaction);
  if (sub === 'score') return showScoreMenu(interaction);
  return interaction.reply({ content: '❌ Sous-commande inconnue.', ...ephemeral });
}

async function showDodgeMenu(interaction, scope = null) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const matches = (await getMatches(scope ?? interaction.guildId)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
  const options = [];
  for (const m of matches) {
    options.push(new StringSelectMenuOptionBuilder().setLabel(`${m.a_name} (${ROUND_NAMES[m.round]})`).setValue(`${m.id}:a`));
    options.push(new StringSelectMenuOptionBuilder().setLabel(`${m.b_name} (${ROUND_NAMES[m.round]})`).setValue(`${m.id}:b`));
  }
  if (options.length === 0) return interaction.reply({ content: 'Aucun match en cours avec deux équipes connues.', ...ephemeral });

  const menu = new StringSelectMenuBuilder()
    .setCustomId('tournament:dodge')
    .setPlaceholder('Équipe qui déclare forfait')
    .addOptions(options.slice(0, 25));
  await interaction.reply({ content: 'Choisis l\'équipe éliminée (forfait) :', components: [new ActionRowBuilder().addComponents(menu)], ...ephemeral });
}

// /report score : match en cours -> vainqueur -> 2-0 ou 2-1. Chaque étape est un menu.
async function showScoreMenu(interaction, scope = null) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const matches = (await getMatches(scope ?? interaction.guildId)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
  if (matches.length === 0) return interaction.reply({ content: 'Aucun match en cours avec deux équipes connues.', ...ephemeral });
  const menu = new StringSelectMenuBuilder()
    .setCustomId('tournament:score:match')
    .setPlaceholder('Match à reporter')
    .addOptions(matches.slice(0, 25).map((m) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(`${m.a_name} vs ${m.b_name} (${ROUND_NAMES[m.round]})`.slice(0, 100))
        .setValue(m.id)
    ));
  await interaction.reply({ content: 'Quel match ?', components: [new ActionRowBuilder().addComponents(menu)], ...ephemeral });
}

async function handleScoreMatch(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const matchId = interaction.values[0];
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('id', matchId).single();
  if (error) throw error;
  if (match.status === 'done') return interaction.update({ content: 'Ce match est déjà terminé.', components: [] });
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tournament:score:winner:${matchId}`)
    .setPlaceholder('Vainqueur')
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel(match.a_name).setValue('a'),
      new StringSelectMenuOptionBuilder().setLabel(match.b_name).setValue('b')
    );
  await interaction.update({ content: `**${match.a_name}** vs **${match.b_name}** (${ROUND_NAMES[match.round]}) — qui a gagné ?`, components: [new ActionRowBuilder().addComponents(menu)] });
}

async function handleScoreWinner(interaction) {
  const matchId = interaction.customId.split(':')[3];
  const side = interaction.values[0];
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tournament:score:sets:${matchId}:${side}`)
    .setPlaceholder('Score')
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel('2-0').setValue('2-0'),
      new StringSelectMenuOptionBuilder().setLabel('2-1').setValue('2-1')
    );
  await interaction.update({ content: 'Score du match ?', components: [new ActionRowBuilder().addComponents(menu)] });
}

async function handleScoreSets(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const [, , , matchId, winnerSide] = interaction.customId.split(':');
  if (!['a', 'b'].includes(winnerSide)) return interaction.reply({ content: '❌ Choix invalide.', ...ephemeral });
  const score = interaction.values[0];
  const st = await stateOfMatch(matchId);
  if (!st) return interaction.reply({ content: '❌ Pas de tournoi en cours.', ...ephemeral });

  await interaction.deferUpdate();
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('id', matchId).single();
  if (error) throw error;
  if (match.status === 'done') return interaction.editReply({ content: 'Ce match est déjà terminé.', components: [] });

  const loserSide = winnerSide === 'a' ? 'b' : 'a';
  await recordResult(interaction.guild, st, match, winnerSide, { score });
  await interaction.editReply({ content: `✅ Résultat enregistré : ${match[`${winnerSide}_name`]} ${score}.`, components: [] });
}

// Boutons admin d'un matchup : « X wins » -> choix du score -> résultat enregistré.
async function handleMatchButton(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const [, action, matchId, side, score] = interaction.customId.split(':');
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('id', matchId).single();
  if (error) throw error;
  if (match.status === 'done') return interaction.reply({ content: 'Ce match est déjà terminé.', ...ephemeral });
  const winnerName = match[`${side}_name`];

  if (action === 'win') {
    const scores = match.round === 4 ? ['3-0', '3-1', '3-2'] : ['2-0', '2-1'];
    const row = new ActionRowBuilder().addComponents(
      scores.map((sc) => new ButtonBuilder()
        .setCustomId(`tm:score:${matchId}:${side}:${sc}`)
        .setLabel(sc)
        .setStyle(ButtonStyle.Primary))
    );
    return interaction.reply({ content: `**${winnerName}** wins — choisis le score :`, components: [row], ...ephemeral });
  }

  if (action === 'score') {
    await interaction.deferUpdate();
    const st = await getState(match.guild_id);
    if (!st) return interaction.editReply({ content: '❌ Pas de tournoi en cours.', components: [] });
    await recordResult(interaction.guild, st, match, side, { score });
    return interaction.editReply({ content: `✅ ${winnerName} ${score}`, components: [] });
  }
}

async function handleDodgeSelect(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const [matchId, side] = interaction.values[0].split(':');
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('id', matchId).single();
  if (error) throw error;
  const st = await stateOfMatch(matchId);
  if (!st) return interaction.reply({ content: '❌ Pas de tournoi en cours.', ...ephemeral });

  await interaction.deferUpdate();
  const winnerSide = side === 'a' ? 'b' : 'a';
  await recordResult(interaction.guild, st, match, winnerSide, { forfeit: true });
  await interaction.editReply({ content: '✅ Résultat enregistré.', components: [] });
}

// ─── Tick (planificateur) ───────────────────────────────────────────────────

async function tick() {
  const { data: states, error } = await state.sb.from('tournament_state').select('*').in('status', ['draft', 'checkin', 'closed']);
  if (error) throw error;
  const now = Date.now();
  for (const st of states || []) {
    try {
      const test = isTestState(st);
      const guild = await state.client.guilds.fetch(st.guild_id.replace(TEST_PREFIX, ''));
      const start = new Date(st.start_at).getTime();
      const openedAt = st.checkin_opened_at ? new Date(st.checkin_opened_at).getTime() : null;
      // Test : seule la fermeture automatique du check-in (55 min) est planifiée.
      if (test) {
        if (st.status === 'checkin' && openedAt && now >= openedAt + CHECKIN_OPEN_MS) await closeCheckin(guild, st);
        continue;
      }
      if (st.status === 'draft' && now >= start - CHECKIN_BEFORE_MS) await openCheckin(guild, st);
      else if (st.status === 'checkin' && openedAt && now >= openedAt + CHECKIN_OPEN_MS) await closeCheckin(guild, st);
      else if (st.status === 'closed' && now >= start) await startTournament(guild, await getState(st.guild_id));
    } catch (err) {
      state.errorLog('Tournament tick failed:', err?.message || err);
    }
  }
}

// ─── Testflow ───────────────────────────────────────────────────────────────

// Matchs fictifs (16 équipes tirées au hasard) pour tester sans tournoi.
// Rien n'est écrit en base : les menus de démo répondent « démo ».
// Tirage de démo par serveur : le bracket de test et les matchs de démo utilisent le même tirage.
const demoDraws = new Map();

function setDemoDraw(guildId, names) {
  demoDraws.set(guildId, names.slice(0, 16));
}

function demoDraw(guildId) {
  if (!demoDraws.has(guildId)) {
    setDemoDraw(guildId, Array.from({ length: 16 }, (_, i) => `Demo team ${i + 1}`).sort(() => Math.random() - 0.5));
  }
  return demoDraws.get(guildId);
}

function demoMatches(guildId) {
  const names = demoDraw(guildId);
  return Array.from({ length: 8 }, (_, i) => ({
    id: `demo-${i}`, round: 1, idx: i, status: 'pending',
    a_key: `demo-${2 * i}`, a_name: names[2 * i],
    b_key: `demo-${2 * i + 1}`, b_name: names[2 * i + 1]
  }));
}

// Message du salon Tournament Chat : embed avec image, « Are you ready? » puis « Starting soon! ».
function chatWelcomeEmbed() {
  return new EmbedBuilder()
    .setTitle('ARE YOU READY?')
    .setDescription('<:info:1584843422102065162> Starting soon!')
    .setColor(0xe74c3c);
}

async function hasTournament(guildId) {
  return Boolean(await getState(guildId));
}

async function testDemo(step, channel) {
  const guild = channel.guild;
  if (step === 'checkin') {
    // Même message que le vrai check-in : ping du rôle tournament ping, image, réaction ✅.
    const role = await findTournamentPingRole(guild);
    const image = await announcementImage(guild.id);
    const embed = checkinEmbed(new Date(Date.now() + 55 * 60 * 1000));
    if (image.imageRef) embed.setImage(image.imageRef);
    const msg = await channel.send({
      content: role ? `<@&${role.id}>` : null,
      embeds: [embed],
      files: image.files,
      allowedMentions: { roles: role ? [role.id] : [] }
    });
    await msg.react(CHECKIN_EMOJI_KEY);
    return;
  }
  if (step === 'chat') {
    const tp = await findTournamentPingRole(guild);
    const chat = await guild.channels.create({
      name: 'tournament-chat-test',
      type: ChannelType.GuildText,
      parent: channel.parentId ?? null,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, allow: [PermissionsBitField.Flags.ViewChannel], deny: [PermissionsBitField.Flags.SendMessages] },
        { id: state.client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] },
        ...(tp ? [{ id: tp.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }] : [])
      ],
      reason: 'Prissme: test du flow'
    });
    await sendChatWelcome(chat, guild, { ping: false });
    await channel.send({ content: `Test channel: ${chat}. Delete it when you are done.`, allowedMentions: { parse: [] } });
    return;
  }
  if (step === 'round1') {
    await testRound1Demo(channel);
    return;
  }
  throw new Error('Étape inconnue.');
}

async function testStep(step, channel) {
  const guild = channel.guild;
  const st = await getState(testScope(guild.id));
  if (!st) throw new Error('Crée d\'abord le tournoi de test (bouton Bracket).');
  if (step === 'checkin') return openCheckin(guild, st);
  if (step === 'close') return closeCheckin(guild, st);
  if (step === 'chat') return createChatChannel(guild, st, await state.client.channels.fetch(await registrationChannelId(guild.id)).catch(() => null));
  if (step === 'round1') return startTournament(guild, st, channel, { force: isTestState(st) });
  throw new Error('Étape inconnue.');
}

function attach({ client, supabase, log, warn, errorLog }) {
  state.client = client;
  state.sb = supabase;
  state.log = log || state.log;
  state.warn = warn || state.warn;
  state.errorLog = errorLog || state.errorLog;

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isStringSelectMenu() || !interaction.customId.startsWith('tournament:')) return;
    const id = interaction.customId;
    const values = interaction.values || [];
    if (id.includes('demo-') || values.some((v) => String(v).startsWith('demo-'))) {
      interaction.update({ content: '🧪 Test: nothing was recorded.', components: [] }).catch(() => {});
      return;
    }
    let handler = null;
    if (id === 'tournament:dodge') handler = handleDodgeSelect;
    else if (id === 'tournament:score:match') handler = handleScoreMatch;
    else if (id.startsWith('tournament:score:winner:')) handler = handleScoreWinner;
    else if (id.startsWith('tournament:score:sets:')) handler = handleScoreSets;
    if (!handler) return;
    handler(interaction).catch((err) => state.errorLog('tournament menu:', err?.message || err));
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('tm:')) return;
    handleMatchButton(interaction).catch((err) => state.errorLog('match button:', err?.message || err));
  });

  const timer = setInterval(() => { tick().catch((err) => state.errorLog('Tournament tick:', err?.message || err)); }, TICK_MS);
  if (timer.unref) timer.unref();
  state.log('[Tournament] Planificateur démarré.');
}

const slashCommands = [
  {
    name: 'start',
    description: 'Lance le tournoi',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild),
    options: [
      { name: 'bracket', description: 'Tire le bracket des 16 équipes validées', type: ApplicationCommandOptionType.Subcommand }
    ]
  },
  {
    name: 'report',
    description: 'Enregistre un résultat du tournoi',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild),
    options: [
      { name: 'dodge', description: 'Déclare une équipe forfait (elle est éliminée, son adversaire passe)', type: ApplicationCommandOptionType.Subcommand },
      { name: 'score', description: 'Enregistre le résultat d\'un match (2-0 ou 2-1)', type: ApplicationCommandOptionType.Subcommand }
    ]
  }
];

module.exports = {
  slashCommands,
  attach,
  handleStartSlash,
  handleReportSlash: handleReportSlashAny,
  showDodgeMenu,
  showScoreMenu,
  testScope,
  testExists,
  resetTestTournament,
  createTestTournament,
  testBracketPng,
  testStep,
  nextSlotFor: (round, idx) => ({ winner: round === 4 ? null : { round: round + 1, idx: Math.floor(idx / 2), side: idx % 2 === 0 ? 'a' : 'b' }, loser: round === 3 ? { round: 5, idx: 0, side: idx % 2 === 0 ? 'a' : 'b' } : null })
};
