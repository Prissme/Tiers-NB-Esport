'use strict';

// Tournoi officiel : tirage (/start bracket), check-in (S-1h), fermeture (S-5 min) avec remplacement
// des absents, salon Tournament Chat, lancement (round 1), résultats par forfait (/tournoi).
//
// Sécurité : seuls les rôles d'équipe enregistrés (team_roles), « tournament ping » et, pour l'annonce
// des résultats, les rôles « competitive » et « daily prisscup » sont mentionnés.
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
const { renderBracketFromMatches } = require('./bracket/bracket');
const { roundMapsField, FIRST_ROUND } = require('./maps');
const { findTournamentPingRole, onTeamWithdrawn, onTeamValidated } = require('./roles');
const { nextBrusselsStart, bracketSize } = require('./prescup');
const registration = require('./registration');
const { announcementImage } = require('./prescup');

const TICK_MS = 60 * 1000;
const CHECKIN_BEFORE_MS = 60 * 60 * 1000;
const CHECKIN_CLOSE_BEFORE_MS = 5 * 60 * 1000;
const CHECKIN_OPEN_MS = 55 * 60 * 1000;
const CHECK = '✅';
// Rounds numérotés par stade : la finale est toujours 4, la petite finale 5.
// 32 équipes commencent au round 0, 16 au round 1, 8 au round 2, 4 au round 3.
const ROUND_NAMES = { 0: 'round 1', 1: 'round 1', 2: 'quarters', 3: 'semis', 4: 'final', 5: 'third place' };
const ROUND_SIZES = { 0: 16, 1: 8, 2: 4, 3: 2, 4: 1, 5: 1 };

const sizeOf = (matches) => (matches.some((m) => m.round === 0) ? 32 : 16);
const roundName = (round, size) => (size === 32 && round === 1 ? 'round 2' : ROUND_NAMES[round]);
const firstRoundOf = (matches) => Math.min(...matches.map((m) => m.round));

// teams = liste déjà mélangée ({ team_key, team_name }) ; renvoie toutes les lignes de matchs.
function buildMatchRows(scope, teams) {
  // Tableau de 4, 8 ou 16 ; les places manquantes sont des qualifications d'office.
  const size = teams.length <= 4 ? 4 : teams.length <= 8 ? 8 : Math.max(16, teams.length);
  const first = FIRST_ROUND[size];
  const byes = size - teams.length;
  const byeOrder = size === 16 ? [0, 7, 3, 4, 1, 6, 2, 5] : size === 8 ? [0, 3, 1, 2] : [0, 1];
  const byeSlots = new Set(byeOrder.slice(0, byes));
  const queue = [...teams];
  const rows = [];
  for (let round = first; round <= 5; round++) {
    for (let idx = 0; idx < ROUND_SIZES[round]; idx++) {
      const a = round === first ? queue.shift() : null;
      const b = round === first && !byeSlots.has(idx) ? queue.shift() : null;
      rows.push({
        guild_id: scope, round, idx,
        a_key: a?.team_key ?? null, a_name: a?.team_name ?? null,
        b_key: b?.team_key ?? null, b_name: b?.team_name ?? null,
        status: 'pending', pinged: false
      });
    }
  }
  // Qualifié d'office : match déjà gagné, équipe placée au tour suivant.
  for (const m of rows.filter((x) => x.round === first && x.a_key && !x.b_key)) {
    Object.assign(m, { status: 'done', winner_key: m.a_key });
    const next = rows.find((x) => x.round === first + 1 && x.idx === Math.floor(m.idx / 2));
    const side = m.idx % 2 === 0 ? 'a' : 'b';
    next[`${side}_key`] = m.a_key;
    next[`${side}_name`] = m.a_name;
  }
  // Mêmes colonnes sur toutes les lignes pour l'insertion groupée.
  return rows.map((m) => ({ winner_key: null, ...m }));
}

const state = { client: null, sb: null, log: () => {}, warn: () => {}, errorLog: () => {} };

const unix = (d) => Math.floor(new Date(d).getTime() / 1000);

// Tournoi de test : même logique que le vrai, avec un identifiant de serveur dédié (« test:<id> »).
const sandbox = require('./sandbox');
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

// Crée un tournoi de test : équipes validées réelles d'abord, puis « Team filler » jusqu'au max.
async function createTestTournament(guild, channel) {
  const scope = testScope(guild.id);
  await state.sb.from('tournament_matches').delete().eq('guild_id', scope);
  await state.sb.from('tournament_state').delete().eq('guild_id', scope);

  const size = await bracketSize(guild.id);
  const regChannel = await registrationChannelId(guild.id);
  let real = [];
  if (regChannel) {
    const { data, error } = await state.sb
      .from('registration_entries')
      .select('team_name, team_key')
      .eq('channel_id', regChannel)
      .eq('status', 'validated')
      .order('created_at', { ascending: true })
      .limit(size);
    if (error) throw error;
    real = data || [];
  }
  const teams = [...real];
  for (let i = teams.length; i < size; i++) teams.push({ team_key: `filler-${i}`, team_name: `Team filler ${i + 1}` });
  teams.sort(() => Math.random() - 0.5);

  const rows = buildMatchRows(scope, teams);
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

// Un tournoi terminé est mis de côté (« arch:<serveur>:<début> ») avant le tirage suivant,
// pour que /validatetournament puisse encore le retrouver.
const ARCHIVE_PREFIX = 'arch:';

async function archiveTournament(guildId, st) {
  const scope = `${ARCHIVE_PREFIX}${guildId}:${unix(st.start_at)}`;
  const { error: sErr } = await state.sb.from('tournament_state').upsert({
    guild_id: scope, channel_id: st.channel_id, start_at: st.start_at, status: 'done', cup_name: st.cup_name ?? null
  }, { onConflict: 'guild_id' });
  if (sErr) throw sErr;
  const { error: mErr } = await state.sb.from('tournament_matches').update({ guild_id: scope }).eq('guild_id', guildId);
  if (mErr) throw mErr;
}

// ─── Ouverture du tournoi (check-in) ───────────────────────────────────────

const DEFAULT_CUP_NAME = 'Daily PrissCup';
const MAX_TEAMS = 16; // le rendu du bracket et les inscriptions sont limités à 16
const MIN_TEAMS = 4;

async function configuredCupName(guildId, edition) {
  const { data, error } = await state.sb.from('registration_channels').select('cup_name').eq('guild_id', guildId).limit(1).maybeSingle();
  if (error) throw error;
  return data?.cup_name || `${DEFAULT_CUP_NAME} #${edition || 1}`;
}

// Crée le tournoi (sans bracket) et ouvre le check-in. Renvoie false s'il n'y a rien à faire.
async function prepare(cfg, start) {
  const current = await getState(cfg.guild_id);
  if (current && ['checkin', 'closed', 'live'].includes(current.status)) return false;
  if (current && new Date(current.start_at).getTime() === start.getTime()) {
    // « draft » = le message de check-in n'a pas pu partir : on réessaie.
    if (current.status !== 'draft') return false;
  } else {
    if (!(await registrationChannelId(cfg.guild_id))) throw new Error('Aucun salon d\'inscription configuré (/registration).');
    const cupName = await configuredCupName(cfg.guild_id, cfg.edition);
    if (!sandbox.isSandbox(cfg.guild_id)) {
      const applied = await state.sb.from('lfn_applied_cups').select('cup_name').eq('cup_name', cupName).maybeSingle();
      if (applied.error) throw applied.error;
      if (applied.data) throw new Error(`« ${cupName} » a déjà reçu ses points : change le numéro avec /setup tournament (edition).`);
    }
    if (current?.status === 'done' && (await getMatches(cfg.guild_id)).length) await archiveTournament(cfg.guild_id, current);
    const del = await state.sb.from('tournament_matches').delete().eq('guild_id', cfg.guild_id);
    if (del.error) throw del.error;
    const { error } = await state.sb.from('tournament_state').upsert({
      guild_id: cfg.guild_id, channel_id: cfg.channel_id, start_at: start.toISOString(), status: 'draft',
      cup_name: cupName, checkin_message_id: null, chat_channel_id: null
    }, { onConflict: 'guild_id' });
    if (error) throw error;
  }
  const guild = await state.client.guilds.fetch(cfg.guild_id);
  await openCheckin(guild, await getState(cfg.guild_id));
  return true;
}

const CHECKIN_EMOJI = '<:icon_quest:1584856936871108631>';
const CHECKIN_EMOJI_KEY = 'icon_quest:1584856936871108631';
const CHECKIN_EMOJI_ID = '1584856936871108631';

function checkinEmbed(closeAt) {
  return new EmbedBuilder()
    .setColor(0x2ecc71)
    .setDescription(`# PrissCup Check-In ${CHECKIN_EMOJI}\nReact ${CHECKIN_EMOJI} to this message to check in your team.\nCheck-in closes <t:${unix(closeAt)}:R> (<t:${unix(closeAt)}:t>).\nThe bracket is drawn when check-in closes, with the teams that checked in (waitlist included).`);
}

async function openCheckin(guild, st) {
  const channel = await state.client.channels.fetch(st.channel_id);
  const test = isTestState(st);
  const role = await findTournamentPingRole(guild);
  // Le check-in se ferme 55 min après son ouverture (réel comme test).
  const openedAt = new Date();
  // Réel : le check-in ferme 5 min avant le tournoi.
  const closeAt = test ? new Date(openedAt.getTime() + CHECKIN_OPEN_MS) : new Date(new Date(st.start_at).getTime() - CHECKIN_CLOSE_BEFORE_MS);
  const embed = checkinEmbed(closeAt);
  const image = await announcementImage(guild.id);
  if (image.imageRef) embed.setImage(image.imageRef);
  const msg = await channel.send({
    content: pingLabel(role, test),
    embeds: [embed],
    files: image.files,
    allowedMentions: { roles: !test && role ? [role.id] : [] }
  });
  await setState(st.guild_id, { status: 'checkin', checkin_message_id: msg.id, checkin_opened_at: openedAt.toISOString() });
  await msg.react(CHECKIN_EMOJI_KEY).catch((err) => state.warn('Check-in: réaction impossible:', err?.message || err));
}

// Tous les membres qui ont réagi au message de check-in, quel que soit l'emoji utilisé.
// En cas d'erreur Discord, l'exception remonte : la fermeture est annulée puis retentée.
async function checkedInUserIds(channel, messageId) {
  const msg = await channel.messages.fetch({ message: messageId, force: true });
  const ids = new Set();
  for (const reaction of msg.reactions.cache.values()) {
    let after;
    for (;;) {
      const page = await reaction.users.fetch({ limit: 100, after });
      for (const user of page.values()) if (!user.bot) ids.add(user.id);
      if (page.size < 100) break;
      after = [...page.keys()].pop();
    }
  }
  return ids;
}

// Titulaires, remplaçants, coach et manager : un seul suffit pour valider le check-in.
const teamMemberIds = (entry) => [...(entry.player_ids || []), ...(entry.sub_ids || []), entry.coach_id, entry.manager_id].filter(Boolean);

// Choisit les équipes présentes (validées puis liste d'attente) et tire le bracket.
// Peut être relancé sans dégât après une erreur.
async function drawFromCheckin(guild, st, reactors) {
  if ((await getMatches(st.guild_id)).length) return true; // déjà tiré
  const regChannel = await registrationChannelId(guild.id);
  const { data, error } = await state.sb.from('registration_entries').select('*')
    .eq('channel_id', regChannel).in('status', ['validated', 'waitlist']).order('created_at', { ascending: true });
  if (error) throw error;
  const isHere = (e) => teamMemberIds(e).some((id) => reactors.has(id))
    || (sandbox.isSandbox(guild.id) && sandbox.isBot(e.team_key) && e.team_key !== sandbox.ABSENT);
  const ordered = [...data.filter((e) => e.status === 'validated'), ...data.filter((e) => e.status === 'waitlist')];
  const chosen = [];
  for (const entry of ordered.filter(isHere)) {
    if (chosen.length >= MAX_TEAMS) break;
    if (entry.status === 'waitlist') {
      const issue = (await registration.eligibilityIssue(entry.player_ids, entry.sub_ids, [entry.coach_id, entry.manager_id].filter(Boolean)))
        ?? registration.conflictWith(entry, chosen);
      if (issue) continue;
    }
    chosen.push(entry);
  }
  if (chosen.length < MIN_TEAMS) return false;

  const setEntry = async (entry, status, reason) => {
    const res = await state.sb.from('registration_entries').update({ status, reason }).eq('message_id', entry.message_id);
    if (res.error) throw res.error;
  };
  for (const entry of data.filter((e) => e.status === 'validated' && !isHere(e))) {
    await setEntry(entry, 'invalid', 'no check-in');
    await onTeamWithdrawn(guild, state.sb, entry).catch((err) => state.warn('Check-in: rôle non supprimé:', err?.message || err));
  }
  for (const entry of chosen.filter((e) => e.status === 'waitlist')) {
    await setEntry(entry, 'validated', null);
    await onTeamValidated(guild, state.sb, entry).catch((err) => state.warn('Check-in: rôle non créé:', err?.message || err));
  }

  // Mélange de Fisher-Yates (équitable)
  for (let i = chosen.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
  }
  const res = await state.sb.from('tournament_matches').insert(buildMatchRows(st.guild_id, chosen));
  if (res.error) throw res.error;
  return true;
}

// Ferme le check-in et tire le bracket ; startTournament lance ensuite les matchs.
async function closeCheckin(guild, st) {
  const test = isTestState(st); // les tournois de test ont déjà leur bracket
  if (!test) {
    const channel = await state.client.channels.fetch(st.channel_id);
    const reactors = await checkedInUserIds(channel, st.checkin_message_id);
    if (!(await drawFromCheckin(guild, st, reactors))) {
      await setState(st.guild_id, { status: 'done' });
      await channel.send({ content: `❌ Tournament cancelled: fewer than ${MIN_TEAMS} teams checked in.`, allowedMentions: { parse: [] } });
      return false;
    }
  }
  if (!st.chat_channel_id) {
    const regChannel = await registrationChannelId(guild.id);
    const regChannelObj = regChannel ? await state.client.channels.fetch(regChannel).catch(() => null) : null;
    // Sans salon de chat, les matchs partent dans le salon du tournoi.
    await createChatChannel(guild, st, regChannelObj).catch((err) => state.errorLog('Salon de chat:', err?.message || err));
  }
  await setState(st.guild_id, { status: 'closed' });
  if (!test) await postBracket(guild, { ...st, chat_channel_id: null }).catch((err) => state.errorLog('Annonce du bracket:', err?.message || err));
  return true;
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

const pinging = new Set();
const failures = new Map();
async function pingMatch(guild, st, match) {
  if (pinging.has(match.id)) return;
  pinging.add(match.id);
  try {
    const channel = await tournamentChannel(guild, st);
    const members = await membersFor(guild, [match.a_key, match.b_key]);
    await sendMatchLaunch(channel, guild, match, members, isTestState(st), sizeOf(await getMatches(st.guild_id)));
    await markPinged(match);
  } finally {
    pinging.delete(match.id);
  }
}

// Membres validés par équipe (titulaires, remplaçants, coach, manager).
async function membersFor(guild, teamKeys) {
  const members = new Map();
  // Répétition : les équipes « sim-… » n'existent qu'en mémoire.
  if (teamKeys.some((k) => String(k).startsWith('sim-'))) {
    for (const k of teamKeys) members.set(k, state.sim?.members.get(k) || []);
    return members;
  }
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
async function sendMatchLaunch(channel, guild, match, members, test = false, size = 16) {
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
    ...(bLines.length ? bLines : ['—']),
    '',
    '-# After the match, one team clicks the winner below and the other team confirms.'
  ].join('\n');
  const embed = new EmbedBuilder()
    .setColor(0xfafafa)
    .setDescription(description)
    .addFields(
      { name: 'Report at', value: `<t:${reportBy}:t> (<t:${reportBy}:R>)`, inline: false },
      ...roundMapsField(match.round, size)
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
  if (test) return;
  // Copie en MP à chaque membre ; la version du salon reste si les MP sont fermés.
  for (const id of new Set([...members.values()].flat())) {
    await sendDm(id, { embeds: [embed], components: [row] });
  }
}

async function sendDm(userId, payload) {
  try {
    const user = await state.client.users.fetch(userId);
    await user.send(payload);
    return true;
  } catch (err) {
    state.warn(`MP impossible (${userId}):`, err?.message || err);
    return false;
  }
}

async function markPinged(match) {
  if (String(match.id).startsWith('demo-')) return;
  await state.sb.from('tournament_matches').update({ pinged: true, status: 'live' }).eq('id', match.id);
}

// Lance tous les matchs prêts. Renvoie le nombre de matchs envoyés.
async function startTournament(guild, st, channelOverride = null, { force = false } = {}) {
  await setState(st.guild_id, { status: 'live' });
  const ready = (await getMatches(st.guild_id)).filter((m) => m.status !== 'done' && m.a_key && m.b_key && (force || !m.pinged));
  // Sans chat, dans le salon où le test a été lancé.
  const target = !st.chat_channel_id && channelOverride ? { ...st, chat_channel_id: channelOverride.id } : st;
  for (const match of ready) {
    if (!force && (failures.get(match.id) || 0) >= 3) continue;
    await pingMatch(guild, target, match).catch((err) => {
      failures.set(match.id, (failures.get(match.id) || 0) + 1);
      state.errorLog(`Match ${match.a_name} vs ${match.b_name} non lancé:`, err?.message || err);
    });
  }
  return ready.length;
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
  // La ligne relue après écriture voit aussi l'autre équipe si elle vient d'arriver.
  const { data: updated, error: slotError } = await state.sb.from('tournament_matches')
    .update({ [`${side}_key`]: team.key, [`${side}_name`]: team.name }).eq('id', match.id).select().single();
  if (slotError) throw slotError;
  if (updated.a_key && updated.b_key && !updated.pinged) await pingMatch(guild, st, updated);
}

// Drapeau emoji d'un code pays ; vide si le pays n'est pas renseigné (« ZZ » = non spécifié).
function flagOf(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === 'ZZ') return '';
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

// discord_id -> drapeau du pays enregistré (players + lfn_player_profiles).
async function flagsFor(ids) {
  const flags = new Map();
  if (!ids.length) return flags;
  const { data: players, error } = await state.sb.from('players').select('id, discord_id').in('discord_id', ids);
  if (error) throw error;
  if (!players?.length) return flags;
  const { data: profiles, error: pError } = await state.sb.from('lfn_player_profiles').select('player_id, country_code').in('player_id', players.map((p) => p.id));
  if (pError) throw pError;
  const countries = new Map((profiles || []).map((p) => [p.player_id, p.country_code]));
  for (const p of players) flags.set(p.discord_id, flagOf(countries.get(p.id)));
  return flags;
}

// Joueurs d'une équipe : [{ name, flag }]. Titulaires, puis remplaçants si demandé.
// Ne bloque jamais l'enregistrement du résultat : en cas d'erreur, la liste est vide.
async function playersFor(guild, teamKey, { subs = true } = {}) {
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
    const ids = [...new Set((data || []).flatMap((row) => [...(row.player_ids || []), ...(subs ? row.sub_ids || [] : [])]))];
    const flags = await flagsFor(ids).catch((err) => {
      state.warn('Drapeaux indisponibles:', err?.message || err);
      return new Map();
    });
    const players = await Promise.all(ids.map(async (id) => {
      const member = await guild.members.fetch(id).catch(() => null);
      // Joueur parti du serveur : on retombe sur son nom de compte
      const user = member ? null : await state.client.users.fetch(id).catch(() => null);
      const name = member?.displayName ?? user?.username;
      return name ? { name: escapeMarkdown(name), flag: flags.get(id) || '' } : null;
    }));
    return players.filter(Boolean);
  } catch (err) {
    state.warn('Joueurs de l\'équipe indisponibles:', err?.message || err);
    return [];
  }
}

const withFlag = (p) => (p.flag ? `${p.name} ${p.flag}` : p.name);

// ─── Annonce des résultats ──────────────────────────────────────────────────

const RESULT_PING_ROLES = ['competitive', 'daily prisscup']; // recherchés dans le nom du rôle
const RESULT_EMOJI = '🗳️';

async function resultsMessage(guild, st, winner, loser) {
  const test = isTestState(st);
  const guildId = guild.id;
  const { data: cfg, error } = await state.sb.from('prescup_config').select('*').eq('guild_id', guildId).maybeSingle();
  if (error) throw error;
  // Nom figé au tirage ; à défaut (ancien tournoi ou test), le nom réglé actuellement.
  const fullName = st.cup_name || await configuredCupName(guildId, cfg?.edition);
  // Nom terminé par « #N » : on peut annoncer le suivant. Sinon, pas de numéro inventé.
  const numbered = fullName.match(/^(.*?)\s*#\s*(\d+)$/);
  const nextEdition = numbered ? Number(numbered[2]) + 1 : null;
  const nextName = numbered ? `${numbered[1]} #${nextEdition}` : null;

  const roles = [...(await guild.roles.fetch()).values()];
  const pings = RESULT_PING_ROLES.map((wanted) => {
    const role = roles.find((r) => r.name.toLowerCase().includes(wanted));
    if (!role) state.warn(`Résultats : rôle « ${wanted} » introuvable.`);
    return role;
  }).filter(Boolean);

  const winners = await playersFor(guild, winner.key, { subs: false });
  const seconds = await playersFor(guild, loser.key, { subs: false });
  const regChannel = await registrationChannelId(guildId);

  const lines = [];
  if (pings.length) lines.push(test ? pings.map((r) => `@${r.name}`).join(' ') : pings.map((r) => `<@&${r.id}>`).join(' '));
  lines.push(
    `## ${fullName} RESULTS ${RESULT_EMOJI}`,
    `🏆 **${escapeMarkdown(winner.name)} | ${winners.map(withFlag).join(' ')}**`,
    `🥈 **${escapeMarkdown(loser.name)}** | ${seconds.map(withFlag).join(' ')}`
  );
  if (regChannel) lines.push('', `**Registrations Opened${nextName ? ` for ${nextName}` : ''}** <#${regChannel}>`);

  return {
    pingIds: pings.map((r) => r.id),
    resultsChannelId: cfg?.results_channel_id ?? null,
    nextEdition,
    fullName,
    content: lines.join('\n').slice(0, 2000),
    allowedMentions: { parse: [], roles: test ? [] : pings.map((r) => r.id) },
    reactions: [...new Set(['🇼', '🔥', '✅', ...[...winners, ...seconds].map((p) => p.flag).filter(Boolean)])].slice(0, 20)
  };
}

// Vrai tournoi : publication dans le salon des résultats (/setup tournament results). Sans salon réglé,
// ou si l'envoi échoue, message privé à l'admin (texte à copier). En test : salon du test.
async function announceResults(guild, st, winner, loser, { channelOverride = null, admin = null, interaction = null } = {}) {
  const { nextEdition, fullName, content, reactions, pingIds, resultsChannelId } = await resultsMessage(guild, st, winner, loser);
  const allowedMentions = { parse: [] }; // aucune notification
  const image = await announcementImage(guild.id);
  const files = image.files.length ? image.files : image.imageRef ? [{ attachment: image.imageRef, name: 'prisscup.png' }] : [];
  const withImage = async (send, payload) => send({ ...payload, files }).catch((err) => {
    if (!files.length) throw err;
    state.warn('Résultats : image impossible à envoyer:', err?.message || err);
    return send(payload);
  });

  const publish = async (channel, mentions) => {
    const msg = await withImage((p) => channel.send(p), { content, allowedMentions: mentions });
    for (const emoji of reactions) {
      await msg.react(emoji).catch((err) => state.warn('Résultats : réaction impossible:', err?.message || err));
    }
  };
  let published = false;
  if (channelOverride) {
    await publish(channelOverride, allowedMentions);
    published = true;
  } else if (resultsChannelId && !isTestState(st)) {
    try {
      // Seuls les rôles prévus sont notifiés, jamais ceux glissés dans un nom d'équipe.
      await publish(await state.client.channels.fetch(resultsChannelId), { parse: [], roles: pingIds });
      published = true;
    } catch (err) {
      state.warn('Résultats : publication impossible:', err?.message || err);
    }
  }
  if (!published) {
    const intro = `📋 Annonce ${fullName} : rien n'a été publié. Vérifie le nom, puis copie le texte ci-dessous.`;
    const block = `\`\`\`\n${content}\n\`\`\``;
    const fits = block.length <= 2000;
    const textFile = { attachment: Buffer.from(content, 'utf-8'), name: 'annonce.txt' };
    const deliver = async (send) => {
      await send({ content: intro, allowedMentions });
      await send(fits ? { content: block, allowedMentions } : { files: [textFile], allowedMentions });
      if (files.length) await withImage(send, { content: '🖼️ Image', allowedMentions });
    };
    try {
      await deliver((p) => admin.send(p));
    } catch (err) {
      // MP fermés : réponse visible uniquement par l'admin.
      state.warn('Résultats : MP impossible:', err?.message || err);
      if (!interaction) throw err;
      await deliver((p) => interaction.followUp({ ...p, flags: MessageFlags.Ephemeral }));
    }
  }

  // L'édition suivante : uniquement pour un vrai tournoi.
  if (!isTestState(st) && nextEdition) {
    const { error } = await state.sb.from('prescup_config').update({ edition: nextEdition }).eq('guild_id', guild.id);
    if (error) state.warn('Résultats : numéro d\'édition non sauvegardé:', error.message);
  }
}

// Vainqueur -> round suivant. Perdant des demies -> petite finale.
// Enregistre un résultat (score 2-0 / 2-1, ou forfait) et renvoie le bracket à jour, résultat inclus.
async function recordResult(guild, st, match, winnerSide, { score = null, forfeit = false, interaction = null } = {}) {
  const loserSide = winnerSide === 'a' ? 'b' : 'a';
  const winner = { key: match[`${winnerSide}_key`], name: match[`${winnerSide}_name`] };
  const loser = { key: match[`${loserSide}_key`], name: match[`${loserSide}_name`] };
  const W = winner.name.toUpperCase();
  const L = loser.name.toUpperCase();
  const round = roundName(match.round, sizeOf(await getMatches(st.guild_id))).toUpperCase();
  // Si la base refuse le résultat, on s'arrête : rien n'avance sans trace enregistrée.
  const { data: saved, error: saveError } = await state.sb.from('tournament_matches').update({ winner_key: winner.key, status: 'done', score }).eq('id', match.id).neq('status', 'done').select();
  if (saveError) throw new Error(`Résultat non enregistré : ${saveError.message}`);
  if (!saved?.length) return;

  const players = await playersFor(guild, winner.key);
  const roster = players.length ? `\n\n**Players**\n${players.map((p) => `• ${withFlag(p)}`).join('\n')}` : '';

  if (match.round === 4) {
    await setState(st.guild_id, { status: 'done' });
    await postBracket(guild, st, {
      title: `🏆 ${W} WINS THE PRISSCUP`,
      description: `${score ? `Final: ${score}` : 'Final result'}${roster}`,
      color: 0xf1c40f
    });
    // Un tournoi de test joué à la main publie son annonce dans son propre salon.
    const sim = state.sim?.scope === st.guild_id ? state.sim : null; // répétition : mêmes MP qu'en réel
    const channelOverride = isTestState(st) && !sim ? await state.client.channels.fetch(st.channel_id) : null;
    // Destinataire : l'admin qui a saisi la finale, sinon (finale confirmée par une équipe) l'admin configuré.
    const byAdmin = Boolean(interaction && isAdmin(interaction));
    const admin = sim ? sim.tester : byAdmin ? interaction.user : await adminUser(guild);
    await announceResults(guild, st, winner, loser, { channelOverride, admin, interaction: byAdmin ? interaction : null })
      .catch((err) => state.errorLog('Annonce des résultats:', err?.message || err));
    // Serveur de test : pas d'aperçu des points, rien de faux ne doit pouvoir être appliqué.
    if (!channelOverride && admin && !sandbox.isSandbox(st.guild_id)) {
      await (sim ? sim.onFinal : state.onFinal)?.(guild, st, admin).catch((err) => state.errorLog('Aperçu des points:', err?.message || err));
    }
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

// Menu « exclure » : équipes des matchs non terminés qui ont un adversaire connu.
async function showDodgeMenu(interaction, scope = null) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const matches = (await getMatches(scope ?? interaction.guildId)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
  const options = [];
  for (const m of matches) {
    options.push(new StringSelectMenuOptionBuilder().setLabel(`${m.a_name} (${roundName(m.round, sizeOf(matches))})`).setValue(`${m.id}:a`));
    options.push(new StringSelectMenuOptionBuilder().setLabel(`${m.b_name} (${roundName(m.round, sizeOf(matches))})`).setValue(`${m.id}:b`));
  }
  if (options.length === 0) return interaction.reply({ content: 'Aucun match en cours avec deux équipes connues.', ...ephemeral });

  const rows = [];
  for (let i = 0; i < options.length; i += 25) {
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(i ? `tournament:dodge:${i}` : 'tournament:dodge')
      .setPlaceholder(i ? 'Équipe qui déclare forfait (suite)' : 'Équipe qui déclare forfait')
      .addOptions(options.slice(i, i + 25))));
  }
  await interaction.reply({ content: 'Choisis l\'équipe éliminée (forfait) :', components: rows, ...ephemeral });
}

// Menu de score (testflow) : match en cours -> vainqueur -> 2-0 ou 2-1. Chaque étape est un menu.
async function showScoreMenu(interaction, scope = null) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const matches = (await getMatches(scope ?? interaction.guildId)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
  if (matches.length === 0) return interaction.reply({ content: 'Aucun match en cours avec deux équipes connues.', ...ephemeral });
  const menu = new StringSelectMenuBuilder()
    .setCustomId('tournament:score:match')
    .setPlaceholder('Match à reporter')
    .addOptions(matches.slice(0, 25).map((m) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(`${m.a_name} vs ${m.b_name} (${roundName(m.round, sizeOf(matches))})`.slice(0, 100))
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
  await interaction.update({ content: `**${match.a_name}** vs **${match.b_name}** (${roundName(match.round, sizeOf(await getMatches(match.guild_id)))}) — qui a gagné ?`, components: [new ActionRowBuilder().addComponents(menu)] });
}

async function handleScoreWinner(interaction) {
  const matchId = interaction.customId.split(':')[3];
  const side = interaction.values[0];
  const { data: match, error } = await state.sb.from('tournament_matches').select('round').eq('id', matchId).single();
  if (error) throw error;
  const scores = match.round === 4 ? ['3-0', '3-1', '3-2'] : ['2-0', '2-1'];
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tournament:score:sets:${matchId}:${side}`)
    .setPlaceholder('Score')
    .addOptions(scores.map((sc) => new StringSelectMenuOptionBuilder().setLabel(sc).setValue(sc)));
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
  await recordResult(interaction.guild, st, match, winnerSide, { score, interaction });
  await interaction.editReply({ content: `✅ Résultat enregistré : ${match[`${winnerSide}_name`]} ${score}.`, components: [] });
}

// Boutons admin d'un matchup : « X wins » -> choix du score -> résultat enregistré.
// Message « à confirmer » envoyé à l'équipe adverse.
function postReport(channel, match, side, score, reporterSide, opponents) {
  const loserSide = side === 'a' ? 'b' : 'a';
  const otherSide = reporterSide === 'a' ? 'b' : 'a';
  const button = (act, label, style) => new ButtonBuilder()
    .setCustomId(`tm:${act}:${match.id}:${side}:${score}:${reporterSide}`).setLabel(label).setStyle(style);
  return channel.send({
    content: opponents.map((id) => `<@${id}>`).join(' '),
    embeds: [resultEmbed('📝 Result to confirm', 0xf1c40f, match[`${side}_name`], score, match[`${loserSide}_name`],
      `Reported by **${match[`${reporterSide}_name`]}**\nWaiting for **${match[`${otherSide}_name`]}**`)],
    components: [new ActionRowBuilder().addComponents(
      button('ok', 'Confirm', ButtonStyle.Success),
      button('no', 'Dispute', ButtonStyle.Danger)
    )],
    allowedMentions: { users: opponents }
  });
}

// Même mise en page pour « à confirmer », « confirmé » et « contesté ».
function resultEmbed(title, color, winner, score, loser, footer) {
  return new EmbedBuilder().setColor(color).setTitle(title)
    .setDescription(`🏆 **${winner}**  \`${score.replace('-', ' – ')}\`  ${loser}\n\n${footer}`);
}

async function handleMatchButton(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const [, action, matchId, side, score, reporterSide] = interaction.customId.split(':');
  let admin = isAdmin(interaction);
  const { data: match, error } = await state.sb.from('tournament_matches').select('*').eq('id', matchId).single();
  if (error) throw error;
  if (match.status === 'done') return interaction.reply({ content: 'This match is already over.', ...ephemeral });
  if (!match.a_key || !match.b_key) return interaction.reply({ content: 'This match was changed by an admin.', ...ephemeral });

  // En MP il n'y a pas de serveur sur l'interaction.
  const guild = interaction.guild ?? await state.client.guilds.fetch(match.guild_id);
  // Côté (« a » / « b ») de la personne qui clique, d'après les membres validés des deux équipes.
  const members = await membersFor(guild, [match.a_key, match.b_key].filter(Boolean));
  const mySide = ['a', 'b'].find((s) => (members.get(match[`${s}_key`]) || []).includes(interaction.user.id));
  if (mySide && String(match[`${mySide}_key`]).startsWith('sim-')) admin = Boolean(state.sim?.adminMatches.has(matchId));
  if (!admin && !mySide) return interaction.reply({ content: '❌ Only the two teams of this match can report it.', ...ephemeral });

  const winnerName = match[`${side}_name`];
  const scores = match.round === 4 ? ['3-0', '3-1', '3-2'] : ['2-0', '2-1'];

  if (action === 'win') {
    const row = new ActionRowBuilder().addComponents(
      scores.map((sc) => new ButtonBuilder()
        .setCustomId(`tm:score:${matchId}:${side}:${sc}`)
        .setLabel(sc.replace('-', ' – '))
        .setStyle(ButtonStyle.Primary))
    );
    return interaction.reply({ content: `🏆 Winner: **${winnerName}**\nWhat was the score against **${match[`${side === 'a' ? 'b' : 'a'}_name`]}**?`, components: [row], ...ephemeral });
  }
  if (!scores.includes(score)) return interaction.reply({ content: '❌ Invalid score.', ...ephemeral });

  const record = async () => {
    const st = await getState(match.guild_id);
    if (!st) throw new Error('No tournament in progress.');
    await recordResult(guild, st, match, side, { score, interaction });
  };

  if (action === 'score') {
    await interaction.deferUpdate();
    // Un admin enregistre directement ; une équipe doit être confirmée par l'adversaire.
    if (admin) {
      await record();
      return interaction.editReply({ content: `✅ ${winnerName} ${score}`, components: [] });
    }
    const otherSide = mySide === 'a' ? 'b' : 'a';
    const opponents = members.get(match[`${otherSide}_key`]) || [];
    if (interaction.guild) {
      await postReport(interaction.channel, match, side, score, mySide, opponents);
    } else {
      let delivered = false;
      for (const id of opponents) {
        const user = await state.client.users.fetch(id).catch(() => null);
        if (user) await postReport(user, match, side, score, mySide, [id]).then(() => { delivered = true; })
          .catch((err) => state.warn('Confirmation en MP impossible:', err?.message || err));
      }
      // Personne joignable en MP : la demande part dans le salon du tournoi.
      if (!delivered) {
        const st = await getState(match.guild_id);
        await postReport(await tournamentChannel(guild, st), match, side, score, mySide, opponents);
      }
    }
    await state.sim?.onReport(match, side, score);
    return interaction.editReply({ content: '⏳ Sent. Waiting for the other team to confirm.', components: [] });
  }

  // Confirmation ou contestation : réservée à l'équipe adverse (ou à un admin).
  if (!admin && mySide === reporterSide) return interaction.reply({ content: '❌ The other team has to answer.', ...ephemeral });
  await interaction.deferUpdate();
  if (action === 'ok') {
    await record();
    const loser = match[`${side === 'a' ? 'b' : 'a'}_name`];
    return interaction.editReply({ content: '', embeds: [resultEmbed('✅ Result confirmed', 0x2ecc71, winnerName, score, loser, 'The bracket has been updated.')], components: [], allowedMentions: { parse: [] } });
  }
  if (action === 'no') {
    const loser = match[`${side === 'a' ? 'b' : 'a'}_name`];
    await interaction.editReply({ content: '', embeds: [resultEmbed('⚠️ Result disputed', 0xe74c3c, winnerName, score, loser, 'An admin will decide.')], components: [], allowedMentions: { parse: [] } });
    if (String(match.a_key).startsWith('sim-')) state.sim?.adminMatches.add(matchId);
    const owner = String(match.a_key).startsWith('sim-') ? interaction.user : await adminUser(guild);
    await owner?.send(`⚠️ Score contesté : **${match.a_name}** vs **${match.b_name}**. ${interaction.guild ? `Tranche avec les boutons du match.\n${interaction.message.url}` : 'Tranche avec /tournoi → Scores.'}`)
      .catch((err) => state.warn('Contestation : MP impossible:', err?.message || err));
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
  await recordResult(interaction.guild, st, match, winnerSide, { forfeit: true, interaction });
  await interaction.editReply({ content: '✅ Résultat enregistré.', components: [] });
}

// ─── Tick (planificateur) ───────────────────────────────────────────────────

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const { data: states, error } = await state.sb.from('tournament_state').select('*').in('status', ['checkin', 'closed', 'live']);
    if (error) throw error;
    const now = Date.now();
    for (const st of states || []) {
      if (sandbox.isSandbox(st.guild_id)) continue; // serveur de test : boutons uniquement
      try {
        const test = isTestState(st);
        const guild = await state.client.guilds.fetch(st.guild_id.replace(TEST_PREFIX, ''));
        const openedAt = st.checkin_opened_at ? new Date(st.checkin_opened_at).getTime() : null;
        // Test : seule la fermeture automatique du check-in (55 min) est planifiée.
        if (test) {
          if (st.status === 'checkin' && openedAt && now >= openedAt + CHECKIN_OPEN_MS) await closeCheckin(guild, st);
          continue;
        }
        const startsAt = new Date(st.start_at).getTime();
        if (st.status === 'checkin' && now >= startsAt - CHECKIN_CLOSE_BEFORE_MS) {
          await closeCheckin(guild, st); // tirage ; les matchs partent à l'heure
        } else if ((st.status === 'closed' && now >= startsAt) || st.status === 'live') {
          // Reprise : lance les matchs prêts qui n'ont pas été envoyés (plantage, erreur Discord).
          await startTournament(guild, st);
        }
      } catch (err) {
        state.errorLog('Tournament tick failed:', err?.message || err);
      }
    }
  } finally {
    ticking = false;
  }
}

// ─── « bracket » dans le chat du tournoi ────────────────────────────────────

const bracketCooldown = new Map();
async function handleBracketWord(message) {
  if (!message.guildId || message.author?.bot || message.content?.trim().toLowerCase() !== 'bracket') return;
  const st = await getState(message.guildId);
  if (!st || message.channelId !== (st.chat_channel_id || st.channel_id)) return;
  if (Date.now() - (bracketCooldown.get(message.channelId) || 0) < 20000) return; // anti-spam
  if (!(await getMatches(message.guildId)).length) return;
  bracketCooldown.set(message.channelId, Date.now());
  await postBracket(message.guild, st);
}

// ─── Ajouter une équipe après le tirage (à la place d'un BYE) ───────────────

// Équipes inscrites qui ne sont pas dans le bracket (dont celles sans check-in).
async function addableTeams(guildId) {
  const channelId = await registrationChannelId(guildId);
  const { data, error } = await state.sb.from('registration_entries').select('*')
    .eq('channel_id', channelId).order('created_at', { ascending: true });
  if (error) throw error;
  const taken = new Set((await getMatches(guildId)).flatMap((m) => [m.a_key, m.b_key]));
  const byKey = new Map(data
    .filter((e) => ['validated', 'waitlist'].includes(e.status) || e.reason === 'no check-in')
    .map((e) => [e.team_key, e]));
  return [...byKey.values()].filter((e) => !taken.has(e.team_key)).reverse();
}

// Meilleure place libre : un BYE dont le match suivant n'est pas encore envoyé, sinon pas encore joué.
function freeSlot(matches) {
  if (!matches.length) return null;
  const first = Math.min(...matches.map((m) => m.round));
  return matches
    .filter((m) => m.round === first && m.status === 'done' && m.a_key && !m.b_key)
    .map((bye) => ({ bye, next: matches.find((n) => n.round === first + 1 && n.idx === Math.floor(bye.idx / 2)) }))
    .filter((x) => x.next && x.next.status !== 'done')
    .sort((x, y) => Number(x.next.pinged) - Number(y.next.pinged) || x.bye.idx - y.bye.idx)[0] ?? null;
}

async function addTeam(guild, st, entry) {
  const slot = freeSlot(await getMatches(st.guild_id));
  if (!slot) return null;
  const side = slot.bye.idx % 2 === 0 ? 'a' : 'b';
  const run = async (query) => { const { error } = await query; if (error) throw error; };
  // Le rôle d'abord, pour que le match tague l'équipe.
  await run(state.sb.from('registration_entries').update({ status: 'validated', reason: null }).eq('message_id', entry.message_id));
  await onTeamValidated(guild, state.sb, entry).catch((err) => state.warn('Ajout: rôle non créé:', err?.message || err));
  await run(state.sb.from('tournament_matches').update({ [`${side}_key`]: null, [`${side}_name`]: null, pinged: false }).eq('id', slot.next.id));
  await run(state.sb.from('tournament_matches')
    .update({ b_key: entry.team_key, b_name: entry.team_name, winner_key: null, status: 'pending', pinged: false }).eq('id', slot.bye.id));
  // Avant l'heure du tournoi, le match partira avec les autres.
  if (st.status === 'live') await startTournament(guild, await getState(st.guild_id));
  return slot;
}

async function showAddMenu(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const teams = await addableTeams(interaction.guildId);
  if (!freeSlot(await getMatches(interaction.guildId))) return interaction.editReply('❌ Plus de place libre dans le bracket.');
  if (!teams.length) return interaction.editReply('❌ Aucune équipe inscrite hors du bracket : fais-la s\'inscrire d\'abord.');
  const menu = new StringSelectMenuBuilder().setCustomId('tj:addpick').setPlaceholder('Équipe à ajouter')
    .addOptions(teams.slice(0, 25).map((e) => new StringSelectMenuOptionBuilder().setLabel(e.team_name.slice(0, 100)).setValue(String(e.message_id))));
  return interaction.editReply({ components: [new ActionRowBuilder().addComponents(menu)] });
}

// Choix de l'équipe, puis confirmation si un match déjà envoyé doit être annulé.
async function handleAddChoice(interaction, messageId, confirmed = false) {
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', flags: MessageFlags.Ephemeral });
  await interaction.deferUpdate();
  const st = await getState(interaction.guildId);
  const reply = (content, components = []) => interaction.editReply({ content, components, allowedMentions: { parse: [] } });
  if (!st || !['closed', 'live'].includes(st.status)) return reply('❌ Pas de bracket en cours.');
  const entry = (await addableTeams(st.guild_id)).find((e) => String(e.message_id) === messageId);
  if (!entry) return reply('❌ Cette équipe est déjà dans le bracket ou son inscription a disparu.');
  const slot = freeSlot(await getMatches(st.guild_id));
  if (!slot) return reply('❌ Plus de place libre dans le bracket.');
  if (slot.next.pinged && !confirmed) {
    const { a_name: a, b_name: b } = slot.next;
    return reply(`⚠️ Le match **${a} vs ${b}** a déjà été envoyé. Confirme seulement s'il n'a pas commencé : il sera annulé.`, [
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`tj:addok:${messageId}`).setLabel('Pas commencé, ajouter').setStyle(ButtonStyle.Danger))
    ]);
  }
  const done = await addTeam(interaction.guild, st, entry);
  return reply(done ? `✅ **${entry.team_name}** jouera contre **${done.bye.a_name}**.` : '❌ Plus de place libre dans le bracket.');
}

// ─── /tournoi : panneau admin ───────────────────────────────────────────────

const ACTIVE = ['checkin', 'closed', 'live'];

async function panel(guildId, note = '') {
  const st = await getState(guildId);
  const active = st && ACTIVE.includes(st.status);
  const button = (id, label, style, disabled = false) => new ButtonBuilder().setCustomId(`tj:${id}`).setLabel(label).setStyle(style).setDisabled(disabled);
  const label = { checkin: 'check-in ouvert', closed: 'lancement', live: 'matchs en cours' }[st?.status] || 'aucun tournoi en cours';
  return {
    content: `${note}**Tournoi** · ${label}`,
    components: [new ActionRowBuilder().addComponents(
      st?.status === 'checkin'
        ? button('launch', 'Lancer maintenant', ButtonStyle.Success)
        : button('open', 'Ouvrir le check-in', ButtonStyle.Success, Boolean(active)),
      button('scores', 'Scores', ButtonStyle.Primary, !st),
      button('dodge', 'Exclure une équipe', ButtonStyle.Secondary, st?.status !== 'live'),
      button('cancel', 'Annuler', ButtonStyle.Danger, !active)
    ), new ActionRowBuilder().addComponents(
      button('add', 'Ajouter une équipe', ButtonStyle.Secondary, !['closed', 'live'].includes(st?.status))
    )]
  };
}

async function handleTournoiSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  await interaction.deferReply(ephemeral);
  await interaction.editReply(await panel(interaction.guildId));
}

async function handlePanelButton(interaction) {
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', flags: MessageFlags.Ephemeral });
  const action = interaction.customId.slice(3);
  const guildId = interaction.guildId;
  if (action === 'scores') return require('./suivi').handleSlash(interaction);
  if (action === 'dodge') return showDodgeMenu(interaction);
  if (action === 'add') return showAddMenu(interaction);
  if (action.startsWith('addok:')) return handleAddChoice(interaction, action.slice(6), true);
  await interaction.deferUpdate();
  if (action === 'cancel') {
    return interaction.editReply({
      content: '⚠️ Annuler le tournoi ? Le bracket et les résultats seront effacés.',
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('tj:cancelok').setLabel('Oui, annuler').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('tj:back').setLabel('Retour').setStyle(ButtonStyle.Secondary)
      )]
    });
  }
  let note = '';
  const st = await getState(guildId);
  if (action === 'cancelok' && st && ACTIVE.includes(st.status)) {
    const del = await state.sb.from('tournament_matches').delete().eq('guild_id', guildId);
    if (del.error) throw del.error;
    await setState(guildId, { status: 'done' });
    note = '✅ Tournoi annulé.\n';
  }
  if (action === 'open') {
    const { data: cfg, error } = await state.sb.from('prescup_config').select('*').eq('guild_id', guildId).maybeSingle();
    if (error) throw error;
    if (!cfg) throw new Error('Fais d\'abord /setup tournament.');
    // Heure prévue si elle est à moins d'une heure, sinon départ dans une heure.
    const next = nextBrusselsStart(cfg.start_hour, new Date());
    const start = next.getTime() - Date.now() <= CHECKIN_BEFORE_MS && next.getTime() - Date.now() > 2 * CHECKIN_CLOSE_BEFORE_MS ? next : new Date(Date.now() + CHECKIN_BEFORE_MS);
    note = (await prepare(cfg, start)) ? `✅ Check-in ouvert, départ <t:${unix(start)}:t>.\n` : '❌ Impossible d\'ouvrir le check-in.\n';
  }
  if (action === 'launch' && st?.status === 'checkin') {
    const ok = await closeCheckin(interaction.guild, st);
    if (ok) await startTournament(interaction.guild, await getState(guildId));
    note = ok ? '✅ Tournoi lancé.\n' : `❌ Moins de ${MIN_TEAMS} équipes présentes : tournoi annulé.\n`;
  }
  await interaction.editReply(await panel(guildId, note));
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
    .setDescription([
      '<:info:1584843422102065162> Starting soon!',
      '',
      '**How to play**',
      '1. Find your match embed (in your DMs, also pinned here).',
      '2. Send a room code to your opponents.',
      '3. Play your match.',
      '4. Click the winner on your match embed and pick the score. The other team then confirms in the message that appears.',
      '',
      '-# Type `bracket` in this chat to see the bracket.'
    ].join('\n'))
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

// Test de l'annonce : la finale du tournoi de test si elle est jouée, sinon deux équipes
// (les vraies inscrites d'abord, pour voir pseudos et drapeaux).
async function testResults(guild, st, channel) {
  const matches = await getMatches(st.guild_id);
  const final = matches.find((m) => m.round === 4);
  const side = (m, s) => ({ key: m[`${s}_key`], name: m[`${s}_name`] });
  let winner;
  let loser;
  if (final?.winner_key) {
    const winnerSide = final.winner_key === final.a_key ? 'a' : 'b';
    winner = side(final, winnerSide);
    loser = side(final, winnerSide === 'a' ? 'b' : 'a');
  } else {
    const teams = matches
      .filter((m) => m.round === firstRoundOf(matches))
      .flatMap((m) => [side(m, 'a'), side(m, 'b')]);
    teams.sort((x, y) => Number(x.key.startsWith('filler-')) - Number(y.key.startsWith('filler-')));
    [winner, loser] = teams;
  }
  await announceResults(guild, st, winner, loser, { channelOverride: channel });
}

async function testStep(step, channel) {
  const guild = channel.guild;
  const st = await getState(testScope(guild.id));
  if (!st) throw new Error('Crée d\'abord le tournoi de test (bouton Bracket).');
  if (step === 'results') return testResults(guild, st, channel);
  if (step === 'checkin') return openCheckin(guild, st);
  if (step === 'close') return closeCheckin(guild, st);
  if (step === 'chat') return createChatChannel(guild, st, await state.client.channels.fetch(await registrationChannelId(guild.id)).catch(() => null));
  if (step === 'round1') return startTournament(guild, st, channel, { force: isTestState(st) });
  throw new Error('Étape inconnue.');
}

// Admin prévenu en MP : variable TOURNAMENT_ADMIN_ID, sinon le propriétaire du serveur.
async function adminUser(guild) {
  const id = process.env.TOURNAMENT_ADMIN_ID || guild.ownerId;
  return id ? state.client.users.fetch(id).catch(() => null) : null;
}

// Affiche l'erreur à l'admin (message visible par lui seul).
function reportFailure(interaction, label, err) {
  state.errorLog(label, err?.message || err);
  const payload = { content: `❌ ${err?.message || err}`, flags: MessageFlags.Ephemeral };
  const send = interaction.deferred || interaction.replied ? interaction.followUp(payload) : interaction.reply(payload);
  send.catch(() => {});
}

function attach({ client, supabase, log, warn, errorLog, onFinal }) {
  state.onFinal = onFinal;
  state.client = client;
  state.sb = supabase;
  state.log = log || state.log;
  state.warn = warn || state.warn;
  state.errorLog = errorLog || state.errorLog;
  require('./suivi').attach({ client, supabase, errorLog });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isStringSelectMenu() || !interaction.customId.startsWith('tournament:')) return;
    const id = interaction.customId;
    const values = interaction.values || [];
    if (id.includes('demo-') || values.some((v) => String(v).startsWith('demo-'))) {
      interaction.update({ content: '🧪 Test: nothing was recorded.', components: [] }).catch(() => {});
      return;
    }
    let handler = null;
    if (id.startsWith('tournament:dodge')) handler = handleDodgeSelect;
    else if (id === 'tournament:score:match') handler = handleScoreMatch;
    else if (id.startsWith('tournament:score:winner:')) handler = handleScoreWinner;
    else if (id.startsWith('tournament:score:sets:')) handler = handleScoreSets;
    if (!handler) return;
    handler(interaction).catch((err) => reportFailure(interaction, 'tournament menu:', err));
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('tm:')) return;
    handleMatchButton(interaction).catch((err) => reportFailure(interaction, 'match button:', err));
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('tj:')) return;
    handlePanelButton(interaction).catch((err) => reportFailure(interaction, 'tournoi:', err));
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isStringSelectMenu() || interaction.customId !== 'tj:addpick') return;
    handleAddChoice(interaction, interaction.values[0]).catch((err) => reportFailure(interaction, 'tournoi ajout:', err));
  });
  client.on(Events.MessageCreate, (message) => {
    handleBracketWord(message).catch((err) => state.errorLog('bracket:', err?.message || err));
  });

  const timer = setInterval(() => { tick().catch((err) => state.errorLog('Tournament tick:', err?.message || err)); }, TICK_MS);
  if (timer.unref) timer.unref();
  state.log('[Tournament] Planificateur démarré.');
}

const slashCommands = [
  {
    name: 'tournoi',
    description: 'Gère le tournoi : check-in, lancement, scores, annulation',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild)
  }
];

// Outils de la répétition : toujours sur le tournoi de test, jamais sur le vrai.
const live = {
  pingMatch, postBracket,
  closeCheckin,
  setSim: (sim) => { state.sim = sim; },
  async create(guildId, channelId, teams) {
    const scope = testScope(guildId);
    await resetTestTournament(guildId);
    const { error: mErr } = await state.sb.from('tournament_matches').insert(buildMatchRows(scope, teams));
    if (mErr) throw mErr;
    const { error: sErr } = await state.sb.from('tournament_state').insert({ guild_id: scope, channel_id: channelId, start_at: new Date().toISOString(), status: 'live' });
    if (sErr) throw sErr;
    await setState(scope, { chat_channel_id: channelId });
    return getState(scope);
  },
  getState, getMatches, setState, openCheckin, checkedInUserIds, startTournament, recordResult, postReport
};

module.exports = {
  live,
  slashCommands,
  attach,
  handleTournoiSlash,
  prepare,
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
