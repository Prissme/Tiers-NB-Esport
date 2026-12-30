'use strict';
// Partie Discord : draft des capitaines, vote 👑 et couronnes enregistrées en base.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  MessageFlags, ComponentType
} = require('discord.js');
const { RULES, balancedSplits } = require('./ascension');
const { idList } = require('./anti-wintrade');
const { renderBanner } = require('./queue-card');

// Présence et draft tiennent dans un seul message : texte dans l'embed, bannière en dessous
const lobbyEmbed = (title, lines, hasBanner) => ({
  color: 0xf5a623, title, description: lines.join('\n'), ...(hasBanner ? { image: { url: 'attachment://lobby.png' } } : {})
});

// Confirmation de présence : 6 joueurs, 1 minute. Renvoie ceux qui n'ont pas répondu.
async function runReadyCheck(channel, players) {
  const ready = new Set();
  const deadline = Math.floor((Date.now() + RULES.readyMs) / 1000);
  const mentions = players.map((p) => `<@${p.discordId}>`).join(' ');
  let banner = false;
  const view = (status) => ({
    content: mentions,
    embeds: [lobbyEmbed('Match found', [
      status || `Confirm you're here <t:${deadline}:R>. No answer = match cancelled and ${RULES.honorNoShow} Honor.`,
      players.map((p) => `${ready.has(p.discordId) ? '✅' : '⏳'} ${p.displayName}`).join('\n')
    ], banner)],
    components: status ? [] : [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ascready').setLabel("I'm ready").setStyle(ButtonStyle.Success))]
  });

  const message = await channel.send(view());
  // Ajoutée sans bloquer le bouton « I'm ready »
  const attached = renderBanner().then((image) => {
    banner = true;
    return message.edit({ embeds: view().embeds, files: [{ attachment: image, name: 'lobby.png' }] });
  }).catch((err) => console.error('[ATH] bannière :', err.message));
  await new Promise((resolve) => {
    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: RULES.readyMs });
    collector.on('collect', async (i) => {
      if (!players.some((p) => p.discordId === i.user.id)) {
        await i.reply({ content: "You're not in this match.", flags: MessageFlags.Ephemeral }).catch(() => null);
        return;
      }
      ready.add(i.user.id);
      await i.update(view()).catch(() => null);
      if (ready.size === players.length) collector.stop('all');
    });
    collector.on('end', resolve);
  });

  const missing = players.filter((p) => !ready.has(p.discordId));
  const status = missing.length
    ? `❌ Match cancelled. Did not confirm: ${missing.map((p) => p.displayName).join(', ')} (${RULES.honorNoShow} Honor).`
    : '✅ Everyone is ready.';
  await attached;
  await message.edit(view(status)).catch(() => null);
  return { message, banner, missing, confirmed: players.filter((p) => ready.has(p.discordId)) };
}

// Vote des équipes dans le salon ; sans réponse en 30 s, le meilleur joueur restant est pris
// Vote entre les 3 compositions les plus équilibrées. Sans majorité, la plus équilibrée est prise.
async function runDraft(channel, players, lobby = {}) {
  const options = balancedSplits(players, 3);
  const majority = Math.floor(players.length / 2) + 1;
  const ids = new Set(players.map((p) => p.discordId));
  const votes = new Map();
  const count = (i) => [...votes.values()].filter((v) => v === i).length;
  const line = (team) => team.map((p) => `<@${p.discordId}>`).join(', ');
  const view = (chosen) => ({
    embeds: [lobbyEmbed(chosen ? 'Teams are ready' : 'Vote for the teams', chosen
      ? [`🔵 ${line(chosen.blue)}`, `🔴 ${line(chosen.red)}`]
      : [
          ...options.map((o, i) => `**Option ${i + 1}** (${count(i)} vote${count(i) === 1 ? '' : 's'})\n🔵 ${line(o.blue)}\n🔴 ${line(o.red)}`),
          `${majority} votes needed within ${RULES.voteMs / 1000} s, otherwise option 1 (most balanced).`
        ], lobby.banner)],
    components: chosen ? [] : [new ActionRowBuilder().addComponents(...options.map((o, i) => new ButtonBuilder()
      .setCustomId(`ascteam:${i}`).setLabel(`Option ${i + 1}`).setStyle(ButtonStyle.Primary)))]
  });

  const message = lobby.message || await channel.send(view());
  if (lobby.message) await message.edit(view());

  await new Promise((resolve) => {
    const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: RULES.voteMs });
    collector.on('collect', async (i) => {
      if (!ids.has(i.user.id)) {
        await i.reply({ content: 'Only the players of this match can vote.', flags: MessageFlags.Ephemeral }).catch(() => null);
        return;
      }
      votes.set(i.user.id, Number(i.customId.split(':')[1]));
      await i.update(view()).catch(() => null);
      if (votes.size === players.length || options.some((_, n) => count(n) >= majority)) collector.stop();
    });
    collector.on('end', resolve);
  });

  const winner = options.findIndex((_, n) => count(n) >= majority);
  const teams = options[Math.max(0, winner)];
  await message.edit(view(teams)).catch(() => null);
  return teams;
}

const REASONS = { toxic: 'Insults or toxicity', quit: 'Left or stopped playing', sabotage: 'Played to lose', cheat: 'Cheating' };
const REASON_HINTS = { cheat: 'Cheating or wintrading' };
// Ce que coûte chaque motif, affiché au staff avant de confirmer
const PENALTIES = {
  [REASONS.toxic]: '-15 Honor (-30 if repeated)',
  [REASONS.quit]: '-30 Honor, 24 h lock',
  [REASONS.sabotage]: '-30 Honor, 24 h lock',
  [REASONS.cheat]: 'season AP and Honor to 0 (ban if repeated)'
};
const DAY_MS = 24 * 60 * 60 * 1000;
const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const menu = (id, options) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).addOptions(options));
const field = (id, label, style, placeholder) => new ActionRowBuilder().addComponents(
  new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setPlaceholder(placeholder).setRequired(true).setMaxLength(500));

// Boutons postés après un match ; l'identifiant du match suffit, donc ils survivent aux redémarrages
function crownPrompt(matchId) {
  return {
    content: `Match #${matchId} is over. Give your 👑 to whoever led best or played fairest, teammate or opponent. First 👑 = +1 Honor, two or more = +3.`,
    components: [new ActionRowBuilder().addComponents(
      button(`asc:crown:${matchId}`, 'Give my 👑', ButtonStyle.Success),
      button(`asc:report:${matchId}`, 'Report a player', ButtonStyle.Secondary))]
  };
}

// Match annulé : pas de 👑, seulement le signalement
function cancelledPrompt(matchId) {
  return {
    content: `Match #${matchId} was cancelled. If a player caused it (no room, left, insults), players of this match can report them for 24 h.`,
    components: [new ActionRowBuilder().addComponents(button(`asc:report:${matchId}`, 'Report a player', ButtonStyle.Secondary))]
  };
}

// Les autres joueurs du match, avec leur camp vu par `userId`
async function playerOptions(guild, teams, userId) {
  const team = teams.find((ids) => ids.includes(userId));
  const others = teams.flat().filter((id) => id !== userId);
  const members = await Promise.all(others.map((id) => guild?.members.fetch(id).catch(() => null)));
  return others.map((id, i) => ({
    label: (members[i]?.displayName || id).slice(0, 100),
    description: team?.includes(id) ? 'Your team' : 'Opponent',
    value: id
  }));
}

// Le choix de la 👑 arrive en MP ; les MP fermés gardent les boutons du salon
async function sendCrownDMs(guild, matchId, ids) {
  const teams = [ids.slice(0, ids.length / 2), ids.slice(ids.length / 2)];
  await Promise.all(ids.map(async (id) => {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) return;
    await member.send({
      content: `Match #${matchId} is over. Who led best or played fairest? Pick your 👑 (24 h).`,
      components: [
        menu(`asc:give:${matchId}`, await playerOptions(guild, teams, id)),
        new ActionRowBuilder().addComponents(button(`asc:report:${matchId}`, 'Report a player', ButtonStyle.Secondary))
      ]
    }).catch(() => null);
  }));
}

function describeSanction(s) {
  if (s.category === 'cheat') return `season cancelled (AP and Honor reset to 0)${s.repeat ? ', permanent ban' : ''}`;
  if (s.category === 'abandon') return `-${s.honor_lost} Honor and queue locked for 24 h`;
  if (s.category === 'false_report') return `-${s.honor_lost} Honor (false report)`;
  return `-${s.honor_lost} Honor (insults or toxicity)`;
}

// Les effets secondaires ne doivent jamais annuler la réponse au staff
const safely = (task) => Promise.resolve().then(task).catch((err) => console.error('[ATH]', err?.message || err));

const closeStaffMessage = (interaction, line) => interaction.editReply({
  content: `${interaction.message.content}\n${line} by <@${interaction.user.id}>`, components: [], allowedMentions: { parse: [] }
});

async function handleStaffDecision(interaction, supabase, hooks, action, reportId) {
  const say = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  if (!hooks.isStaff(interaction)) return say('Staff only.');
  await interaction.deferUpdate();
  const { data: result, error } = await supabase.rpc('ath_review_report', {
    p_id: Number(reportId), p_staff: interaction.user.id,
    p_decision: { ok: 'confirm', no: 'reject', false: 'abusive' }[action]
  });
  const private_ = (content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  if (error) {
    console.error('[ATH] ath_review_report :', error.message);
    return private_('❌ Unable to save the decision.');
  }
  if (result.status === 'own_match') return private_('You played this match: ask another staff member.');
  if (result.status === 'closed') return private_('This report is already closed.');
  if (result.status === 'rejected') return closeStaffMessage(interaction, '❌ Rejected');
  if (result.status === 'duplicate') return closeStaffMessage(interaction, '✅ Confirmed (already sanctioned for this match)');

  await safely(() => hooks.onSanction(result));
  await safely(() => hooks.sendDM(result.discord_id, {
    content: `⚖️ Sanction for match #${result.match_id}: ${describeSanction(result)}. You can appeal once, within 7 days.`,
    components: [new ActionRowBuilder().addComponents(button(`asc:appeal:${result.sanction_id}:${interaction.user.id}`, 'Appeal', ButtonStyle.Secondary))]
  }));
  return closeStaffMessage(interaction, `✅ <@${result.discord_id}>: ${describeSanction(result)}, decided`);
}

async function handleAppealDecision(interaction, supabase, hooks, action, sanctionId, deciderId) {
  const say = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  if (!hooks.isStaff(interaction)) return say('Staff only.');
  await interaction.deferUpdate();
  const private_ = (content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral });

  // Annuler sa propre sanction reste permis, la maintenir non
  if (action === 'uphold' && deciderId === interaction.user.id) {
    return private_('You gave this sanction: another staff member must uphold it.');
  }

  const { data: sanction } = await supabase.from('ath_sanctions').select('match_id').eq('id', Number(sanctionId)).maybeSingle();
  if (!sanction) return private_('Sanction not found.');
  const { data: match } = await supabase.from('matches').select('team1_ids::text,team2_ids::text').eq('id', sanction.match_id).maybeSingle();
  if ([...idList(match?.team1_ids), ...idList(match?.team2_ids)].includes(interaction.user.id)) {
    return private_('You played this match: ask another staff member.');
  }

  const { data: result, error } = await supabase.rpc('ath_resolve_appeal', { p_id: Number(sanctionId), p_accept: action === 'lift' });
  if (error) return private_('❌ Unable to save the decision.');
  if (result.status === 'closed') return private_('This appeal is already closed.');
  const lifted = result.status === 'lifted';
  if (lifted) await safely(() => hooks.onSanction(result));
  await safely(() => hooks.sendDM(result.discord_id, {
    content: lifted ? '✅ Appeal accepted: your sanction has been cancelled.' : '❌ Appeal rejected: your sanction stands.'
  }));
  return closeStaffMessage(interaction, lifted ? '✅ Sanction cancelled' : '❌ Sanction upheld');
}

async function handleAppealText(interaction, supabase, hooks, sanctionId, deciderId = '') {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const text = interaction.fields.getTextInputValue('text').trim();
  const { data: status, error } = await supabase.rpc('ath_open_appeal', {
    p_id: Number(sanctionId), p_discord_id: interaction.user.id, p_text: text
  });
  const replies = {
    already: 'You already appealed this sanction.',
    expired: 'The 7-day appeal window is over.',
    not_found: 'Sanction not found.'
  };
  if (error || status !== 'ok') return interaction.editReply(replies[status] || '❌ Unable to save your appeal.');
  await hooks.postToStaff({
    content: `📨 Appeal on sanction #${sanctionId} by <@${interaction.user.id}>${deciderId ? ` (sanctioned by <@${deciderId}>)` : ''}:\n> ${text.replace(/\n/g, '\n> ')}`,
    components: [new ActionRowBuilder().addComponents(
      button(`asc:lift:${sanctionId}:${deciderId}`, 'Cancel the sanction', ButtonStyle.Success),
      button(`asc:uphold:${sanctionId}:${deciderId}`, 'Uphold', ButtonStyle.Secondary))],
    allowedMentions: { parse: [] }
  });
  return interaction.editReply('📨 Appeal sent to the staff.');
}

async function handleCrown(interaction, supabase, hooks) {
  if (!interaction.customId?.startsWith('asc:')) return false;
  const [, action, matchId, targetId, reasonKey] = interaction.customId.split(':');
  if (action === 'ok' || action === 'no' || action === 'false') {
    await handleStaffDecision(interaction, supabase, hooks, action, matchId);
    return true;
  }
  // Pour le recours, `matchId` contient l'identifiant de la sanction
  if (action === 'lift' || action === 'uphold') {
    await handleAppealDecision(interaction, supabase, hooks, action, matchId, targetId);
    return true;
  }
  if (action === 'appeal') {
    await interaction.showModal(new ModalBuilder().setCustomId(`asc:appealtext:${matchId}:${targetId || ''}`).setTitle('Appeal')
      .addComponents(field('text', 'Why is this sanction wrong?', TextInputStyle.Paragraph, 'Explain and add links')));
    return true;
  }
  if (action === 'appealtext') {
    await handleAppealText(interaction, supabase, hooks, matchId, targetId);
    return true;
  }
  // La preuve se saisit dans un formulaire, qui doit être la première réponse
  if (action === 'why') {
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`asc:proof:${matchId}:${targetId}:${interaction.values[0]}`)
      .setTitle('Proof required')
      .addComponents(field('proof', 'Link, or type "chat" (match thread)', TextInputStyle.Short, 'https://... or chat')));
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const answer = async (content, components = []) => {
    await interaction.editReply({ content, components, allowedMentions: { parse: [] } });
    return true;
  };

  const { data: match, error } = await supabase
    .from('matches').select('team1_ids::text,team2_ids::text,status,completed_at').eq('id', matchId).single();
  // Un match annulé se signale, mais ne donne pas de 👑
  const allowed = action === 'crown' || action === 'give' ? ['completed'] : ['completed', 'cancelled'];
  if (error || !allowed.includes(match?.status)) return answer('Match not found.');
  const teams = [idList(match.team1_ids), idList(match.team2_ids)];
  const players = teams.flat();
  if (!players.includes(interaction.user.id)) return answer("You didn't play this match.");
  if (Date.now() - Date.parse(match.completed_at) > DAY_MS) return answer('This match is more than 24 hours old.');

  if (action === 'crown' || action === 'report') {
    // En MP, il n'y a pas de serveur dans l'interaction
    const options = await playerOptions(interaction.guild || hooks.getGuild(), teams, interaction.user.id);
    return action === 'crown'
      ? answer('Who deserves your 👑?', [menu(`asc:give:${matchId}`, options)])
      : answer('Who do you want to report? You need proof. False reports cost 15 Honor.', [menu(`asc:who:${matchId}`, options)]);
  }

  if (action === 'who') {
    return answer('What happened?', [menu(`asc:why:${matchId}:${interaction.values[0]}`,
      Object.entries(REASONS).map(([value, label]) => ({ value, label: REASON_HINTS[value] || label })))]);
  }

  if (action === 'proof') {
    const reason = REASONS[reasonKey];
    let proof = interaction.fields.getTextInputValue('proof').trim();
    if (!reason || !players.includes(targetId) || targetId === interaction.user.id) return answer('Invalid report.');
    if (/^chat$/i.test(proof)) {
      const { data: saved } = await supabase.from('ath_match_transcripts').select('url').eq('match_id', Number(matchId)).maybeSingle();
      if (!saved) return answer('No chat was saved for this match yet. Try again in a minute, or add a link.');
      proof = saved.url;
    }
    if (!/^https:\/\/\S+\.\S+$/.test(proof)) return answer('Proof must be a link starting with https://, or "chat".');
    const { data: report, error: insertError } = await supabase.from('ascension_reports')
      .insert({ match_id: Number(matchId), reporter_id: interaction.user.id, reported_id: targetId, reason, proof })
      .select('id').single();
    if (insertError) return answer(insertError.code === '23505' ? 'You already reported someone for this match.' : '❌ Unable to save your report.');
    await hooks.postToStaff({
      content: `🚩 Report #${report.id}, match #${matchId}: <@${targetId}> (${reason}), reported by <@${interaction.user.id}>.\nProof: ${proof}\nIf confirmed: ${PENALTIES[reason]}.`,
      components: [new ActionRowBuilder().addComponents(
        button(`asc:ok:${report.id}`, 'Confirm', ButtonStyle.Danger),
        button(`asc:no:${report.id}`, 'Reject', ButtonStyle.Secondary),
        button(`asc:false:${report.id}`, 'False report (-15 reporter)', ButtonStyle.Secondary))],
      allowedMentions: { parse: [] }
    });
    return answer('🚩 Sent to the staff.');
  }

  if (action !== 'give') return answer('Unknown action.');
  const receiverId = interaction.values[0];
  const { data: points, error: rpcError } = await supabase.rpc('ath_give_crown', {
    p_match_id: Number(matchId), p_giver: interaction.user.id, p_receiver: receiverId
  });
  if (rpcError) {
    console.error('[ATH] ath_give_crown (migrations appliquées ?) :', rpcError.message);
    return answer('❌ Unable to save your 👑.');
  }
  // La couronne du match n'est pas consommée : le joueur peut choisir quelqu'un d'autre
  if (points === -3) return answer('You already gave a 👑 to this player in the last 12 hours. Pick someone else.');
  if (points === -1) return answer('You already gave your 👑 for this match.');
  if (points < 0) return answer('This 👑 cannot be given.');
  if (points > 0) hooks.onHonorChange?.(receiverId);
  return answer('👑 Sent!');
}

module.exports = { runReadyCheck, runDraft, crownPrompt, cancelledPrompt, sendCrownDMs, handleCrown };
