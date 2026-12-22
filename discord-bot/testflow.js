'use strict';

// /testflow : panel avec chaque étape du flow. Chaque bouton lance l'étape dans le salon.
const {
  ActionRowBuilder,
  ApplicationCommandOptionType,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionsBitField
} = require('discord.js');
const { renderBracketPng } = require('./bracket/bracket');
const { buildMapsPayload } = require('./maps');
const { findTournamentPingRole } = require('./roles');
const tournament = require('./tournament');
const { announcementImage } = require('./prescup');

const state = { client: null, sb: null, log: () => {}, warn: () => {}, errorLog: () => {} };

const STEPS = [
  { id: 'bracket', label: 'Bracket (test)', ready: true, detail: 'Bracket aléatoire en image, ping du rôle tournament ping' },
  { id: 'maps', label: 'Maps (S-2h)', ready: true, detail: 'Annonce des maps, ping du rôle, réaction ✅' },
  { id: 'checkin', label: 'Check-in (S-1h)', ready: true, detail: 'Ouvre le check-in (ping + ✅) dans le salon de setup' },
  { id: 'chat', label: 'Tournament Chat (S-5 min)', ready: true, detail: 'Crée le salon tournament-chat (lecture seule sauf tournament ping)' },
  { id: 'round1', label: 'Lancement du round 1', ready: true, detail: 'Ping 2 à 2 les rôles d\'équipe du round 1' },
  { id: 'dodge', label: '/report dodge (menu)', ready: true, detail: 'Ouvre le menu de forfait (démo si pas de tournoi)' },
  { id: 'score', label: '/report score (menu)', ready: true, detail: 'Ouvre le menu de résultat 2-0 / 2-1 (démo si pas de tournoi)' }
];

function buildPanel() {
  const embed = new EmbedBuilder()
    .setTitle('🧪 Test flow tournoi')
    .setColor(0x5865f2)
    .setDescription(
      STEPS.map((s, i) => `**${i + 1}. ${s.label}** — ${s.ready ? '✅ prêt' : '🚧 à venir'}\n${s.detail}`).join('\n\n')
    );
  const buttons = STEPS.map((s, i) =>
    new ButtonBuilder()
      .setCustomId(`testflow:${s.id}`)
      .setLabel(`${i + 1}. ${s.label}`.slice(0, 80))
      .setStyle(s.ready ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(!s.ready)
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  }
  return { embeds: [embed], components: rows };
}

function isAdmin(interaction) {
  return interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ?? false;
}

// Équipes de test : vraies équipes validées du serveur si 16 existent, sinon noms de test.
async function bracketTeams(guild) {
  const { data: channels, error: chError } = await state.sb
    .from('registration_channels')
    .select('channel_id')
    .eq('guild_id', guild.id);
  if (chError) throw chError;
  const channelIds = (channels || []).map((c) => c.channel_id);

  let names = [];
  if (channelIds.length) {
    const { data, error } = await state.sb
      .from('registration_entries')
      .select('team_name')
      .in('channel_id', channelIds)
      .eq('status', 'validated');
    if (error) throw error;
    names = (data || []).map((r) => r.team_name);
  }
  const teams = names.length >= 16 ? names : [...names, ...Array.from({ length: 16 - names.length }, (_, i) => `Test team ${names.length + i + 1}`)];
  return teams.sort(() => Math.random() - 0.5).slice(0, 16);
}

async function runBracketStep(channel) {
  const guild = channel.guild;
  const role = await findTournamentPingRole(guild);
  const teams = await bracketTeams(guild);
  // Le round 1 de démo reprend exactement ces appariements.
  tournament.setDemoDraw(guild.id, teams);
  const png = await renderBracketPng(teams, 'PRISSCUP');
  await channel.send({
    content: `${role ? `<@&${role.id}>` : ''} **Tournament bracket**`.trim(),
    files: [new AttachmentBuilder(png, { name: 'bracket.png' })],
    allowedMentions: { roles: role ? [role.id] : [] }
  });
}

async function runMapsStep(channel) {
  const role = await findTournamentPingRole(channel.guild);
  const image = await announcementImage(channel.guild.id);
  const payload = buildMapsPayload(role?.id, image.imageRef);
  const msg = await channel.send({
    content: payload.content || null,
    embeds: payload.embeds,
    files: image.files,
    allowedMentions: { roles: role ? [role.id] : [] }
  });
  await msg.react('✅');
}

async function handleTestflowSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }
  await interaction.channel.send(buildPanel());
  await interaction.reply({ content: '✅ Panel de test posté dans ce salon.', ...ephemeral });
}

async function handleButton(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) {
    await interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
    return;
  }
  const step = interaction.customId.slice('testflow:'.length);
  const def = STEPS.find((s) => s.id === step);
  if (!def || !def.ready) {
    await interaction.reply({ content: '🚧 Cette étape n\'est pas encore disponible.', ...ephemeral });
    return;
  }

  // Dodge et score répondent eux-mêmes (menu) : pas de deferReply avant.
  if (step === 'dodge' || step === 'score') {
    try {
      const real = await tournament.hasTournament(interaction.guildId);
      const override = real ? null : tournament.demoMatches(interaction.guildId);
      if (step === 'dodge') await tournament.showDodgeMenu(interaction, override);
      else await tournament.showScoreMenu(interaction, override);
    } catch (err) {
      state.errorLog(`/testflow ${step} failed:`, err);
      if (interaction.replied || interaction.deferred) await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
      else await interaction.reply({ content: `❌ Erreur : ${err?.message || err}`, ...ephemeral });
    }
    return;
  }

  await interaction.deferReply(ephemeral);
  try {
    if (step === 'bracket') {
      await runBracketStep(interaction.channel);
      await interaction.editReply({ content: `✅ Étape « ${def.label} » testée.` });
    } else if (step === 'maps') {
      await runMapsStep(interaction.channel);
      await interaction.editReply({ content: `✅ Étape « ${def.label} » testée.` });
    } else {
      await tournament.testStep(step, interaction.channel);
      await interaction.editReply({ content: `✅ Étape « ${def.label} » testée.` });
    }
  } catch (err) {
    state.errorLog(`/testflow ${step} failed:`, err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
  }
}

function attach({ client, supabase, log, warn, errorLog }) {
  state.client = client;
  state.sb = supabase;
  state.log = log || state.log;
  state.warn = warn || state.warn;
  state.errorLog = errorLog || state.errorLog;

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('testflow:')) return;
    handleButton(interaction).catch((err) => state.errorLog('testflow button:', err?.message || err));
  });
}

const slashCommands = [
  {
    name: 'testflow',
    description: 'Affiche le panel de test du flow tournoi',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild)
  }
];

module.exports = { slashCommands, attach, handleTestflowSlash, STEPS };
