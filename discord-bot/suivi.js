'use strict';

// /suivi : suivre le bracket et corriger le gagnant ou le score de n'importe quel match (admins).
const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags,
  PermissionsBitField, StringSelectMenuBuilder
} = require('discord.js');
const { renderBracketFromMatches } = require('./bracket/bracket');

const state = { sb: null, errorLog: () => {} };
const isAdmin = (i) => i.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ?? false;
const ROUNDS = { 1: 'R1', 2: 'Quart', 3: 'Demie', 4: 'FINALE', 5: '3e place' };
const api = () => require('./tournament').live; // require tardif : tournament.js charge ce module
const check = ({ data, error }) => { if (error) throw error; return data; };

const winnerSide = (m) => (m.winner_key ? (m.winner_key === m.a_key ? 'a' : 'b') : null);
const label = (m) => {
  const side = winnerSide(m);
  const result = side ? `${m[`${side}_name`]} ${m.score ?? 'forfait'}` : 'à jouer';
  return { text: `${ROUNDS[m.round]} · ${m.a_name} vs ${m.b_name}`.slice(0, 100), result: result.slice(0, 100) };
};

// Emplacements alimentés par un match (vainqueur, et perdant pour les demies).
function targetsOf(m) {
  if (m.round >= 4) return [];
  const side = m.idx % 2 === 0 ? 'a' : 'b';
  const list = [{ round: m.round + 1, idx: Math.floor(m.idx / 2), side }];
  if (m.round === 3) list.push({ round: 5, idx: 0, side });
  return list;
}
const find = (matches, t) => matches.find((m) => m.round === t.round && m.idx === t.idx);

// Matchs déjà joués qui seront annulés si le résultat de « m » change.
function affected(matches, m) {
  return targetsOf(m).flatMap((t) => {
    const next = find(matches, t);
    return next?.status === 'done' ? [next, ...affected(matches, next)] : [];
  });
}

async function view(guildId, note = '') {
  const st = await api().getState(guildId);
  if (!st) return { content: 'Aucun tournoi sur ce serveur.', components: [], files: [], attachments: [] };
  const matches = await api().getMatches(guildId);
  const playable = matches.filter((m) => m.a_key && m.b_key);
  const done = playable.filter((m) => m.status === 'done').length;
  const png = await renderBracketFromMatches(matches, 'PRISSCUP BRACKET');
  const components = [];
  if (['live', 'done'].includes(st.status) && playable.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('sv:match').setPlaceholder('Choisis un match à corriger ou remplir')
      .addOptions(playable.slice(0, 25).map((m) => ({ label: label(m).text, description: label(m).result, value: String(m.id) })))));
  }
  const waiting = components.length ? '' : '\nLe tournoi n\'est pas encore lancé.';
  return {
    content: `${note}**${st.cup_name || 'Tournoi'}** · ${done} match(s) joué(s)${waiting}`,
    components, files: [new AttachmentBuilder(png, { name: 'bracket.png' })], attachments: []
  };
}

// Menu « gagnant et score » d'un match.
function resultMenu(m) {
  const scores = m.round === 4 ? ['3-0', '3-1', '3-2'] : ['2-0', '2-1'];
  const options = ['a', 'b'].flatMap((side) => [...scores, 'ff'].map((score) => ({
    label: `${m[`${side}_name`]} gagne ${score === 'ff' ? 'par forfait' : score}`.slice(0, 100),
    value: `${side}:${score}`
  })));
  if (m.status === 'done') options.push({ label: 'Annuler le résultat (match à rejouer)', value: 'clear' });
  return [
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`sv:set:${m.id}`).setPlaceholder('Gagnant et score').addOptions(options)),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('sv:back').setLabel('Retour').setStyle(ButtonStyle.Secondary))
  ];
}

// Supprime les anciens messages à boutons d'un match, pour qu'aucun clic périmé ne compte.
async function removeMatchMessages(guild, st, matchId) {
  try {
    const channel = await guild.client.channels.fetch(st.chat_channel_id || st.channel_id);
    const recent = await channel.messages.fetch({ limit: 100 });
    const pinned = await channel.messages.fetchPinned().catch(() => new Map());
    for (const msg of new Map([...recent, ...pinned]).values()) {
      const stale = msg.components?.some((row) => row.components.some((c) => String(c.customId).startsWith('tm:') && c.customId.split(':')[2] === String(matchId)));
      if (stale) await msg.delete().catch(() => {});
    }
  } catch (err) {
    state.errorLog('/suivi : anciens messages non supprimés:', err?.message || err);
  }
}

const update = async (id, patch) => check(await state.sb.from('tournament_matches').update(patch).eq('id', id));

// Efface le résultat d'un match et tout ce qui en découlait.
async function reset(guild, st, match) {
  const matches = await api().getMatches(st.guild_id);
  for (const t of targetsOf(match)) {
    let next = find(matches, t);
    if (!next?.[`${t.side}_key`]) continue;
    if (next.status === 'done') await reset(guild, st, next);
    await update(next.id, { [`${t.side}_key`]: null, [`${t.side}_name`]: null, status: 'pending', pinged: false });
    await removeMatchMessages(guild, st, next.id);
  }
  await update(match.id, { winner_key: null, score: null, status: 'pending', pinged: false });
  if (match.round === 4) await api().setState(st.guild_id, { status: 'live' });
}

async function apply(interaction, match, value) {
  const st = await api().getState(interaction.guildId);
  if (st.cup_name) {
    const applied = check(await state.sb.from('lfn_applied_cups').select('cup_name').eq('cup_name', st.cup_name).maybeSingle());
    if (applied) throw new Error('Les points de ce tournoi sont déjà appliqués : le bracket ne peut plus être modifié.');
  }
  const [side, score] = value.split(':');
  if (value === 'clear') {
    await reset(interaction.guild, st, match);
    await removeMatchMessages(interaction.guild, st, match.id);
    await api().pingMatch(interaction.guild, await api().getState(st.guild_id), match);
    await api().postBracket(interaction.guild, st);
    return 'Résultat annulé, le match est relancé.';
  }
  const saved = score === 'ff' ? null : score;
  // Même gagnant : seul le score change, le bracket ne bouge pas.
  if (match.status === 'done' && match.winner_key === match[`${side}_key`]) {
    await update(match.id, { score: saved });
    await api().postBracket(interaction.guild, st);
    return 'Score modifié.';
  }
  if (match.status === 'done') await reset(interaction.guild, st, match);
  const fresh = (await api().getMatches(st.guild_id)).find((m) => String(m.id) === String(match.id));
  await api().recordResult(interaction.guild, await api().getState(st.guild_id), fresh, side, { score: saved, forfeit: score === 'ff', interaction });
  return 'Résultat enregistré.';
}

async function handleComponent(interaction) {
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Réservé aux admins.', flags: MessageFlags.Ephemeral });
  const [, action, matchId, side, score] = interaction.customId.split(':');
  await interaction.deferUpdate();
  if (action === 'back') return interaction.editReply(await view(interaction.guildId));

  const id = action === 'match' ? interaction.values[0] : matchId;
  const matches = await api().getMatches(interaction.guildId);
  const match = matches.find((m) => String(m.id) === String(id));
  if (!match) return interaction.editReply(await view(interaction.guildId, '❌ Ce match n\'existe plus.\n'));
  if (action === 'match') {
    return interaction.editReply({ content: `**${label(match).text}**\nActuellement : ${label(match).result}`, components: resultMenu(match), files: [], attachments: [] });
  }

  const value = action === 'ok' ? (side === 'clear' ? 'clear' : `${side}:${score}`) : interaction.values[0];
  const newWinner = value === 'clear' ? null : match[`${value.split(':')[0]}_key`];
  const lost = match.status === 'done' && match.winner_key !== newWinner ? affected(matches, match) : [];
  // Confirmation avant d'effacer des matchs déjà joués.
  if (action === 'set' && lost.length) {
    return interaction.editReply({
      content: `⚠️ Ce changement annule aussi :\n${lost.map((m) => `• ${label(m).text} (${label(m).result})`).join('\n')}`,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`sv:ok:${match.id}:${value}`).setLabel('Confirmer').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('sv:back').setLabel('Retour').setStyle(ButtonStyle.Secondary)
      )],
      files: [], attachments: []
    });
  }
  const note = await apply(interaction, match, value);
  return interaction.editReply(await view(interaction.guildId, `✅ ${note}\n`));
}

async function handleSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!isAdmin(interaction)) return interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
  await interaction.deferReply(ephemeral);
  try {
    await interaction.editReply(await view(interaction.guildId));
  } catch (err) {
    state.errorLog('/suivi failed:', err);
    await interaction.editReply(`❌ ${err?.message || err}`);
  }
}

function attach({ client, supabase, errorLog }) {
  state.sb = supabase;
  state.errorLog = errorLog || state.errorLog;
  client.on(Events.InteractionCreate, (interaction) => {
    if (!(interaction.isButton() || interaction.isStringSelectMenu()) || !interaction.customId.startsWith('sv:')) return;
    handleComponent(interaction).catch((err) => {
      state.errorLog('/suivi:', err);
      interaction.followUp({ content: `❌ ${err?.message || err}`, flags: MessageFlags.Ephemeral }).catch(() => {});
    });
  });
}

module.exports = { handleSlash, attach };
