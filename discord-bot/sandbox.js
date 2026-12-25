'use strict';

// Serveur de test privé (TEST_GUILD_ID) : le VRAI code du tournoi, avec des équipes robots
// et des boutons pour passer d'une étape à la suivante sans attendre l'heure.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } = require('discord.js');

// Garde-fou : le serveur de test ne peut jamais être le vrai serveur.
const isSandbox = (guildId) => Boolean(process.env.TEST_GUILD_ID)
  && process.env.TEST_GUILD_ID !== process.env.DISCORD_GUILD_ID
  && guildId === process.env.TEST_GUILD_ID;
const isBot = (key) => String(key).startsWith('bot ');
const ABSENT = 'bot 01'; // ne fait pas son check-in : teste l'absence

const STEPS = [
  ['fill', '1. Remplir (robots)'], ['maps', '2. Maps'], ['checkin', '3. Check-in'],
  ['close', '4. Tirer le bracket'], ['start', '5. Lancer'], ['bots', '6. Jouer les robots'], ['reset', 'Tout effacer']
];

const state = { sb: null, errorLog: () => {} };

function panel() {
  const buttons = STEPS.map(([id, label]) => new ButtonBuilder()
    .setCustomId(`sandbox:${id}`).setLabel(label)
    .setStyle(id === 'reset' ? ButtonStyle.Danger : ButtonStyle.Primary));
  return {
    content: '🧪 **Serveur de test** : clique les boutons dans l\'ordre, rien ne part tout seul. '
      + 'Après « Remplir », tu peux inscrire ton équipe par un vrai message dans ce salon (sinon elle est ajoutée au tirage).',
    components: [new ActionRowBuilder().addComponents(buttons.slice(0, 4)), new ActionRowBuilder().addComponents(buttons.slice(4))]
  };
}

const check = ({ data, error }) => { if (error) throw error; return data; };

// « !test #résultats » : configure le serveur de test et joue un tournoi complet tout seul.
let running = false;
async function setup(message) {
  if (!message.member?.permissions.has('ManageGuild')) return;
  if (running) { await message.channel.send('⏳ Un test est déjà en cours.'); return; }
  running = true;
  try {
    await autoTest(message);
  } finally {
    running = false;
  }
}

async function autoTest(message) {
  const { guild, channel } = message;
  const guildId = guild.id;
  // require ici : ces modules chargent déjà sandbox.js
  const tournament = require('./tournament');
  const prescup = require('./prescup');
  const { live } = tournament;
  const readCfg = async () => check(await state.sb.from('prescup_config').select('*').eq('guild_id', guildId).maybeSingle());
  const startedAt = Date.now();
  const warnings = [];
  let step = 'configuration';
  try {
    const results = message.mentions?.channels?.first()?.id ?? (await readCfg())?.results_channel_id;
    if (!results) throw new Error('indique le salon des résultats une première fois : `!test #résultats`.');
    if (results === channel.id) throw new Error('tape `!test` dans un autre salon que celui des résultats.');
    check(await state.sb.from('registration_channels').delete().eq('guild_id', guildId));
    check(await state.sb.from('registration_channels').upsert(
      { channel_id: channel.id, guild_id: guildId, image_url: message.attachments?.first()?.url ?? '', created_by: message.author.id },
      { onConflict: 'channel_id' }
    ));
    check(await state.sb.from('prescup_config').upsert(
      { guild_id: guildId, channel_id: channel.id, results_channel_id: results, start_hour: 20, setup_at: new Date().toISOString(), last_announced_start: null, last_maps_start: null },
      { onConflict: 'guild_id' }
    ));
    await reset(guild);
    await channel.send('🧪 Test automatique en cours…');

    step = 'inscriptions';
    // 11 robots dont un absent au check-in : 10 équipes jouent, donc des BYE.
    check(await state.sb.from('registration_entries').insert(Array.from({ length: 11 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      return {
        message_id: `9000000000000000${n}`, channel_id: channel.id, author_id: '100000000000000000',
        team_name: `Bot ${n}`, team_key: `bot ${n}`,
        player_ids: [1, 2, 3].map((p) => `1000000000000${n}00${p}`), sub_ids: [], status: 'validated', reason: null
      };
    })));

    const cfg = await readCfg();
    const start = prescup.nextBrusselsStart(cfg.start_hour, new Date());
    step = 'annonce';
    await prescup.announce(cfg, start);
    step = 'maps';
    await prescup.postMaps(cfg);
    step = 'check-in';
    if (!(await tournament.prepare(cfg, start))) throw new Error('le check-in ne s\'est pas ouvert.');
    step = 'tirage';
    if (!(await live.closeCheckin(guild, await live.getState(guildId)))) throw new Error('pas assez d\'équipes.');
    if (!(await live.getState(guildId)).chat_channel_id) warnings.push('salon de chat non créé (permission « Gérer les salons » ?)');
    step = 'lancement des matchs';
    await live.startTournament(guild, await live.getState(guildId));

    step = 'résultats';
    for (let played = 0; played < 20; played++) {
      const open = (await live.getMatches(guildId)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
      if (!open.length) break;
      const missed = open.find((m) => !m.pinged);
      if (missed) throw new Error(`match ${missed.a_name} vs ${missed.b_name} jamais envoyé.`);
      // Petite finale avant la finale
      const match = open.sort((a, b) => (b.round === 5) - (a.round === 5) || a.round - b.round)[0];
      await live.recordResult(guild, await live.getState(guildId), match, 'a', { score: match.round === 4 ? '3-1' : '2-0' });
    }
    if ((await live.getState(guildId)).status !== 'done') throw new Error('le tournoi n\'est pas allé jusqu\'au bout.');

    step = 'annonce du vainqueur';
    const target = await message.client.channels.fetch(results);
    const recent = await target.messages.fetch({ limit: 20 });
    const found = [...recent.values()].some((m) => m.author?.id === message.client.user.id && m.createdTimestamp >= startedAt - 5000 && m.content.includes('RESULTS'));
    if (!found) throw new Error(`rien n'est arrivé dans <#${results}> (permissions du bot ?).`);

    await channel.send(warnings.length ? `⚠️ Tournoi terminé, avec : ${warnings.join(', ')}.` : '✅ Tout est passé.');
  } catch (err) {
    state.errorLog('!test:', err);
    await channel.send(`❌ Échec à l'étape « ${step} » : ${err?.message || err}`);
  }

  // Nettoyage (les messages restent, pour pouvoir les relire)
  try {
    const st = await live.getState(guildId);
    if (st?.chat_channel_id) await (await message.client.channels.fetch(st.chat_channel_id)).delete();
    await reset(guild);
  } catch (err) {
    state.errorLog('!test (nettoyage):', err);
  }
}

// Ajoute l'équipe du testeur si aucune vraie équipe n'est inscrite.
async function addMyTeam(guildId, userId) {
  const channelId = await regChannelId(guildId);
  const entries = check(await state.sb.from('registration_entries').select('*').eq('channel_id', channelId)) || [];
  if (entries.some((e) => e.status === 'validated' && !isBot(e.team_key))) return;
  check(await state.sb.from('registration_entries').insert({
    message_id: '900000000000000000', channel_id: channelId, author_id: userId, team_name: 'Mon equipe', team_key: 'mon equipe',
    player_ids: [userId, '100000000000000001', '100000000000000002'], sub_ids: [], status: 'validated', reason: null
  }));
}

async function regChannelId(guildId) {
  const row = check(await state.sb.from('registration_channels').select('channel_id').eq('guild_id', guildId).limit(1).maybeSingle());
  if (!row) throw new Error('Tape d\'abord !test dans un salon de ce serveur.');
  return row.channel_id;
}

// Équipes robots avec de faux identifiants : personne ne peut être pingé.
async function fill(guild, size) {
  const channelId = await regChannelId(guild.id);
  const entries = check(await state.sb.from('registration_entries').select('*').eq('channel_id', channelId)) || [];
  const real = entries.filter((e) => e.status === 'validated' && !isBot(e.team_key)).length;
  const bots = entries.filter((e) => isBot(e.team_key)).length;
  if (bots) return 'Les robots sont déjà inscrits (« Tout effacer » pour recommencer).';
  const places = size - Math.max(real, 1); // une place reste pour ton équipe
  const rows = Array.from({ length: places + 1 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      message_id: `9000000000000000${n}`, channel_id: channelId, author_id: '100000000000000000',
      team_name: `Bot ${n}`, team_key: `bot ${n}`,
      player_ids: [1, 2, 3].map((p) => `1000000000000${n}00${p}`), sub_ids: [],
      status: i < places ? 'validated' : 'waitlist', reason: null
    };
  });
  check(await state.sb.from('registration_entries').insert(rows));
  return `${places} équipes robots inscrites + 1 en waitlist.${real ? '' : ' Inscris maintenant la tienne.'}`;
}

async function reset(guild) {
  const channelId = await regChannelId(guild.id);
  check(await state.sb.from('registration_entries').delete().eq('channel_id', channelId));
  check(await state.sb.from('prescup_brackets').delete().eq('guild_id', guild.id));
  for (const table of ['tournament_matches', 'tournament_state']) {
    check(await state.sb.from(table).delete().eq('guild_id', guild.id));
    check(await state.sb.from(table).delete().like('guild_id', `arch:${guild.id}:%`));
  }
  return 'Tournoi de test effacé. Les salons et rôles créés restent : supprime-les à la main si tu veux.';
}

async function run(step, guild, userId) {
  // require ici : tournament.js charge déjà ce module
  const tournament = require('./tournament');
  const prescup = require('./prescup');
  const { live } = tournament;
  if (step === 'fill') return fill(guild, await prescup.bracketSize(guild.id));
  if (step === 'reset') return reset(guild);

  const cfg = check(await state.sb.from('prescup_config').select('*').eq('guild_id', guild.id).maybeSingle());
  if (!cfg) throw new Error('Tape d\'abord !test.');
  if (step === 'maps') { await prescup.postMaps(cfg); return 'Maps envoyées.'; }
  if (step === 'checkin') {
    await addMyTeam(guild.id, userId);
    const opened = await tournament.prepare(cfg, prescup.nextBrusselsStart(cfg.start_hour, new Date()));
    return opened ? 'Check-in ouvert : réagis avant de tirer le bracket.' : 'Déjà fait : utilise « Tout effacer ».';
  }

  const st = await live.getState(guild.id);
  const need = (status) => { if (st?.status !== status) throw new Error('Pas le bon moment : suis les boutons dans l\'ordre.'); };
  if (step === 'close') { need('checkin'); await live.closeCheckin(guild, st); return 'Check-in fermé.'; }
  if (step === 'start') { need('closed'); await live.startTournament(guild, st); return 'Round 1 lancé.'; }

  // Robots : un résultat pour chaque match ouvert entre deux robots
  need('live');
  const open = (await live.getMatches(guild.id)).filter((m) => m.status !== 'done' && isBot(m.a_key) && isBot(m.b_key));
  let played = 0;
  for (const match of open.sort((a, b) => (b.round === 5) - (a.round === 5) || a.round - b.round)) {
    const current = await live.getState(guild.id);
    if (current.status === 'done') break;
    await live.recordResult(guild, current, match, 'a', { score: match.round === 4 ? '3-1' : '2-0' });
    played += 1;
  }
  return played ? `${played} match(s) robots joués.` : 'Aucun match entre robots : à toi de jouer.';
}

async function handleButton(interaction) {
  if (!isSandbox(interaction.guildId) || !interaction.memberPermissions?.has('ManageGuild')) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await interaction.editReply(`✅ ${await run(interaction.customId.slice('sandbox:'.length), interaction.guild, interaction.user.id)}`);
  } catch (err) {
    state.errorLog('Sandbox:', err);
    await interaction.editReply(`❌ ${err?.message || err}`);
  }
}

function attach({ client, supabase, errorLog }) {
  state.sb = supabase;
  state.errorLog = errorLog || state.errorLog;
  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('sandbox:')) return;
    handleButton(interaction).catch((err) => state.errorLog('Sandbox:', err));
  });
}

module.exports = { isSandbox, isBot, ABSENT, panel, attach, setup };
