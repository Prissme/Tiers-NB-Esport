'use strict';

// Serveur de test privé (TEST_GUILD_ID) : le VRAI code du tournoi, avec des équipes robots
// et des boutons pour passer d'une étape à la suivante sans attendre l'heure.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } = require('discord.js');

// Garde-fou : le serveur de test ne peut jamais être le vrai serveur.
const isSandbox = (guildId) => Boolean(process.env.TEST_GUILD_ID)
  && process.env.TEST_GUILD_ID !== process.env.DISCORD_GUILD_ID
  && guildId === process.env.TEST_GUILD_ID;
const isBot = (key) => String(key).startsWith('bot ');
const ABSENT = 'bot 01'; // ne fait pas son check-in : teste le remplacement et Restore

const STEPS = [
  ['fill', '1. Remplir (robots)'], ['maps', '2. Maps'], ['bracket', '3. Bracket'], ['checkin', '4. Check-in'],
  ['close', '5. Fermer check-in'], ['start', '6. Lancer'], ['bots', '7. Jouer les robots'], ['reset', 'Tout effacer']
];

const state = { sb: null, errorLog: () => {} };

function panel() {
  const buttons = STEPS.map(([id, label]) => new ButtonBuilder()
    .setCustomId(`sandbox:${id}`).setLabel(label)
    .setStyle(id === 'reset' ? ButtonStyle.Danger : ButtonStyle.Primary));
  return {
    content: '🧪 **Serveur de test**. Avant : `/setup tournament` (heure dans plus de 4 h) et `/registration` dans un salon. '
      + 'Après « Remplir », inscris ton équipe par un vrai message.',
    components: [new ActionRowBuilder().addComponents(buttons.slice(0, 4)), new ActionRowBuilder().addComponents(buttons.slice(4))]
  };
}

const check = ({ data, error }) => { if (error) throw error; return data; };

async function regChannelId(guildId) {
  const row = check(await state.sb.from('registration_channels').select('channel_id').eq('guild_id', guildId).limit(1).maybeSingle());
  if (!row) throw new Error('Fais d\'abord /registration dans un salon de ce serveur.');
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

async function run(step, guild) {
  // require ici : tournament.js charge déjà ce module
  const tournament = require('./tournament');
  const prescup = require('./prescup');
  const { live } = tournament;
  if (step === 'fill') return fill(guild, await prescup.bracketSize(guild.id));
  if (step === 'reset') return reset(guild);

  const cfg = check(await state.sb.from('prescup_config').select('*').eq('guild_id', guild.id).maybeSingle());
  if (!cfg) throw new Error('Fais d\'abord /setup tournament.');
  if (step === 'maps') { await prescup.postMaps(cfg); return 'Maps envoyées.'; }
  if (step === 'bracket') {
    const done = await tournament.autoDraw(cfg, prescup.nextBrusselsStart(cfg.start_hour, new Date()));
    return done ? 'Bracket tiré.' : 'Pas de tirage : il manque des équipes, ou il est déjà fait.';
  }

  const st = await live.getState(guild.id);
  const need = (status) => { if (st?.status !== status) throw new Error('Pas le bon moment : suis les boutons dans l\'ordre.'); };
  if (step === 'checkin') { need('draft'); await live.openCheckin(guild, st); return 'Check-in ouvert : réagis avant de le fermer.'; }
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
    await interaction.editReply(`✅ ${await run(interaction.customId.slice('sandbox:'.length), interaction.guild)}`);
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

module.exports = { isSandbox, isBot, ABSENT, panel, attach };
