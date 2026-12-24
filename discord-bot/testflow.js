'use strict';

// /testflow : panel des étapes du flow, sur un tournoi de test isolé (jamais le vrai tournoi).
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionsBitField
} = require('discord.js');
const { buildMapsPayload } = require('./maps');
const { announcementImage, scheduleFields, nextStartFor, bracketSize } = require('./prescup');
const tournament = require('./tournament');
const rehearsal = require('./rehearsal');
const sandbox = require('./sandbox');

const state = { client: null, sb: null, log: () => {}, warn: () => {}, errorLog: () => {} };

const MAP_ICON = '<:map_maker_icon:1584852221642805359>';

const STEPS = [
  { id: 'live', label: 'Répétition live (solo)', detail: 'Faux tournoi complet dans un salon privé : tu es capitaine, des robots jouent les autres équipes' },
  { id: 'bracket', label: 'Bracket (tournoi de test)', detail: 'Crée le tournoi de test (équipes inscrites + filler) et affiche le bracket' },
  { id: 'maps', label: 'Maps (S-2h)', detail: 'Annonce des maps, texte seul (pas de ping réel)' },
  { id: 'checkin', label: 'Check-in (S-1h)', detail: 'Ouvre le check-in avec ping du rôle tournament ping' },
  { id: 'close', label: 'Fermer le check-in', detail: 'Ferme le check-in (aucune équipe retirée en test)' },
  { id: 'chat', label: 'Tournament Chat (S-5 min)', detail: 'Crée le salon tournament-chat' },
  { id: 'round1', label: 'Lancement du round 1', detail: 'Pings et embeds des matchs du premier round' },
  { id: 'dodge', label: '/report dodge', detail: 'Forfait sur le tournoi de test : fait avancer le bracket' },
  { id: 'score', label: '/report score', detail: 'Résultat 2-0 / 2-1 sur le tournoi de test : fait avancer le bracket' },
  { id: 'results', label: 'Annonce des résultats', detail: 'Poste l\'annonce 🏆 / 🥈 ici, sans ping réel et sans changer le numéro d\'édition' },
  { id: 'reset', label: 'Reset tournoi de test', detail: 'Supprime le tournoi de test (le vrai tournoi n\'est jamais touché)' }
];

function buildPanel() {
  const embed = new EmbedBuilder()
    .setTitle('🧪 Test flow tournoi')
    .setColor(0x5865f2)
    .setDescription(STEPS.map((s, i) => `**${i + 1}. ${s.label}**\n${s.detail}`).join('\n\n'));
  const buttons = STEPS.map((s, i) =>
    new ButtonBuilder()
      .setCustomId(`testflow:${s.id}`)
      .setLabel(`${i + 1}. ${s.label}`.slice(0, 80))
      .setStyle(ButtonStyle.Primary)
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  return { embeds: [embed], components: rows };
}

const isAdmin = (i) => i.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ?? false;

async function handleTestflowSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  await interaction.channel.send(sandbox.isSandbox(interaction.guildId) ? sandbox.panel() : buildPanel());
  await interaction.reply({ content: '✅ Panel de test posté dans ce salon.', ...ephemeral });
}

async function runBracket(channel) {
  const guild = channel.guild;
  if (!(await tournament.testExists(guild.id))) await tournament.createTestTournament(guild, channel);
  const png = await tournament.testBracketPng(guild.id);
  const start = await nextStartFor(guild.id);
  const startUnix = Math.floor(start.getTime() / 1000);
  const embed = new EmbedBuilder()
    .setColor(0x2b5cff)
    .setDescription(`# PRISSCUP BRACKET <:info:1584843422102065162>\nThe tournament starts <t:${startUnix}:t> (<t:${startUnix}:R>).`)
    .addFields(scheduleFields(start))
    .setImage('attachment://bracket.png');
  await channel.send({
    content: '||@tournament ping||', // texte seul en test
    embeds: [embed],
    files: [new AttachmentBuilder(png, { name: 'bracket.png' })],
    allowedMentions: { parse: [] }
  });
}

async function runMaps(channel) {
  const image = await announcementImage(channel.guild.id);
  const payload = buildMapsPayload(null, image.imageRef, new Date(), await bracketSize(channel.guild.id));
  const msg = await channel.send({
    content: '||@tournament ping||', // texte seulement : pas de vrai ping en test
    embeds: payload.embeds,
    files: image.files,
    allowedMentions: { parse: [] }
  });
  await msg.react('✅');
}

async function handleButton(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', ...ephemeral });
  const step = interaction.customId.slice('testflow:'.length);
  const def = STEPS.find((s) => s.id === step);
  if (!def) return interaction.reply({ content: '❌ Étape inconnue.', ...ephemeral });

  // Menus : ils répondent eux-mêmes, donc pas de deferReply.
  if (step === 'dodge' || step === 'score') {
    if (!(await tournament.testExists(interaction.guildId))) {
      return interaction.reply({ content: '❌ Crée d\'abord le tournoi de test (étape 1).', ...ephemeral });
    }
    const scope = tournament.testScope(interaction.guildId);
    if (step === 'dodge') return tournament.showDodgeMenu(interaction, scope);
    return tournament.showScoreMenu(interaction, scope);
  }

  await interaction.deferReply(ephemeral);
  try {
    if (step === 'live') {
      const channel = await rehearsal.start(interaction.guild, interaction.user, interaction.channel.parentId);
      await interaction.editReply({ content: `✅ Répétition lancée : ${channel}` });
      return;
    }
    if (step === 'reset') {
      rehearsal.stop();
      await tournament.resetTestTournament(interaction.guildId);
      await interaction.editReply({ content: '✅ Tournoi de test supprimé. Relance « Bracket » pour en créer un nouveau.' });
      return;
    }
    if (step === 'bracket') await runBracket(interaction.channel);
    else if (step === 'maps') await runMaps(interaction.channel);
    else {
      const sent = await tournament.testStep(step, interaction.channel);
      if (step === 'round1' && sent === 0) {
        await interaction.editReply({ content: '⚠️ Aucun match à lancer : le tournoi de test n\'est pas complet ou n\'a pas été créé.' });
        return;
      }
    }
    await interaction.editReply({ content: `✅ Étape « ${def.label} » testée.` });
  } catch (err) {
    state.errorLog(`/testflow ${step} failed:`, err);
    await interaction.editReply({ content: `❌ ${err?.message || err}` });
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

module.exports = { slashCommands, attach, handleTestflowSlash };
