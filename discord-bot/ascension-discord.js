'use strict';
// Partie Discord : draft des capitaines, vote 👑 et couronnes enregistrées en base.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags, ComponentType } = require('discord.js');
const { RULES, pickCaptains, PICK_ORDER } = require('./ascension');

// Confirmation de présence : 6 joueurs, 1 minute. Renvoie ceux qui n'ont pas répondu.
async function runReadyCheck(channel, players) {
  const ready = new Set();
  const deadline = Math.floor((Date.now() + RULES.readyMs) / 1000);
  const mentions = players.map((p) => `<@${p.discordId}>`).join(' ');
  const view = (status) => ({
    content: [
      '**Ascension To Heaven: match found**',
      mentions,
      status || `Confirm you're here <t:${deadline}:R>. No answer = match cancelled and ${RULES.honorNoShow} Honor.`,
      players.map((p) => `${ready.has(p.discordId) ? '✅' : '⏳'} ${p.displayName}`).join('\n')
    ].join('\n'),
    components: status ? [] : [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ascready').setLabel("I'm ready").setStyle(ButtonStyle.Success))]
  });

  const message = await channel.send(view());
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
  await message.edit(view(status)).catch(() => null);
  return { missing, confirmed: players.filter((p) => ready.has(p.discordId)) };
}

// Draft 1-2-1 dans le salon ; sans réponse en 30 s, le meilleur joueur restant est pris
async function runDraft(channel, players) {
  const { best, first, pool } = pickCaptains(players);
  const teams = { blue: [best], red: [first] };
  const captains = { blue: best, red: first };
  const remaining = [...pool];

  const view = (side) => {
    const line = (color) => teams[color].map((p) => `<@${p.discordId}>`).join(', ');
    return {
      content: [
        '**Ascension To Heaven Draft**',
        `🔵 ${line('blue')}`,
        `🔴 ${line('red')}`,
        side ? `👑 <@${captains[side].discordId}>, your pick (30 s)` : '✅ Teams are ready'
      ].join('\n'),
      components: side
        ? [new ActionRowBuilder().addComponents(...remaining.map((p) => new ButtonBuilder()
            .setCustomId(`ascdraft:${p.discordId}`)
            .setLabel(p.displayName.slice(0, 80))
            .setStyle(ButtonStyle.Primary)))]
        : []
    };
  };

  const message = await channel.send(view(PICK_ORDER[0]));

  for (const side of PICK_ORDER) {
    let chosen = remaining[0];
    // Le dernier joueur est attribué directement
    if (remaining.length > 1) {
      await message.edit(view(side));
      const click = await message.awaitMessageComponent({
        componentType: ComponentType.Button,
        time: RULES.pickMs,
        filter: (i) => {
          if (i.user.id === captains[side].discordId) return true;
          i.reply({ content: "It's not your turn to pick.", flags: MessageFlags.Ephemeral }).catch(() => null);
          return false;
        }
      }).catch(() => null);
      if (click) {
        chosen = remaining.find((p) => `ascdraft:${p.discordId}` === click.customId) || chosen;
        await click.deferUpdate().catch(() => null);
      }
    }
    teams[side].push(chosen);
    remaining.splice(remaining.indexOf(chosen), 1);
  }

  await message.edit(view(null)).catch(() => null);
  return teams;
}

const REASONS = { toxic: 'Insults or toxicity', quit: 'Left or stopped playing', sabotage: 'Played to lose', cheat: 'Cheating' };
const DAY_MS = 24 * 60 * 60 * 1000;
const CROWN_PAIR_DAYS = 14;
const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const menu = (id, options) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).addOptions(options));

// Boutons postés après un match ; l'identifiant du match suffit, donc ils survivent aux redémarrages
function crownPrompt(matchId) {
  return {
    content: `Match #${matchId} is over. Give your 👑 to whoever led best or played fairest, teammate or opponent. Two 👑 in the same match = +3 Honor.`,
    components: [new ActionRowBuilder().addComponents(
      button(`asc:crown:${matchId}`, 'Give my 👑', ButtonStyle.Success),
      button(`asc:report:${matchId}`, 'Report a player', ButtonStyle.Secondary))]
  };
}

async function handleStaffDecision(interaction, supabase, { isStaff, onHonorChange }, action, reportId) {
  const say = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  if (!isStaff(interaction)) return say('Staff only.');
  await interaction.deferUpdate();
  const { data: result, error } = await supabase.rpc('resolve_report', {
    p_id: Number(reportId), p_staff: interaction.user.id, p_confirm: action === 'ok'
  });
  const private_ = (content) => interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  if (error) return private_('❌ Unable to save the decision.');
  if (result === 'own_match') return private_('You played this match: ask another staff member.');
  if (result === 'closed') return private_('This report is already closed.');
  if (result === 'confirmed') onHonorChange?.();
  const label = { confirmed: '✅ Confirmed: -15 Honor', rejected: '❌ Rejected', duplicate: '✅ Confirmed (already sanctioned for this match)' }[result];
  return interaction.editReply({ content: `${interaction.message.content}\n${label} by <@${interaction.user.id}>`, components: [], allowedMentions: { parse: [] } });
}

async function handleCrown(interaction, supabase, hooks) {
  if (!interaction.customId?.startsWith('asc:')) return false;
  const [, action, matchId, targetId] = interaction.customId.split(':');
  if (action === 'ok' || action === 'no') {
    await handleStaffDecision(interaction, supabase, hooks, action, matchId);
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const answer = async (content, components = []) => {
    await interaction.editReply({ content, components, allowedMentions: { parse: [] } });
    return true;
  };

  const { data: match, error } = await supabase
    .from('matches').select('team1_ids,team2_ids,status,completed_at').eq('id', matchId).single();
  if (error || match?.status !== 'completed') return answer('Match not found.');
  const team = [match.team1_ids, match.team2_ids].find((ids) => ids?.includes(interaction.user.id));
  if (!team) return answer("You didn't play this match.");
  if (Date.now() - Date.parse(match.completed_at) > DAY_MS) return answer('This match is more than 24 hours old.');

  if (action === 'crown' || action === 'report') {
    const others = [...match.team1_ids, ...match.team2_ids].filter((id) => id !== interaction.user.id);
    const members = await Promise.all(others.map((id) => interaction.guild.members.fetch(id).catch(() => null)));
    const options = others.map((id, i) => ({
      label: (members[i]?.displayName || id).slice(0, 100),
      description: team.includes(id) ? 'Your team' : 'Opponent',
      value: id
    }));
    return action === 'crown'
      ? answer('Who deserves your 👑?', [menu(`asc:give:${matchId}`, options)])
      : answer('Who do you want to report? False reports are sanctioned.', [menu(`asc:who:${matchId}`, options)]);
  }

  if (action === 'who') {
    return answer('What happened?', [menu(`asc:why:${matchId}:${interaction.values[0]}`,
      Object.entries(REASONS).map(([value, label]) => ({ value, label })))]);
  }

  if (action === 'why') {
    const reason = REASONS[interaction.values[0]];
    const players = [...match.team1_ids, ...match.team2_ids];
    if (!reason || !players.includes(targetId) || targetId === interaction.user.id) return answer('Invalid report.');
    const { data: report, error: insertError } = await supabase.from('ascension_reports')
      .insert({ match_id: Number(matchId), reporter_id: interaction.user.id, reported_id: targetId, reason })
      .select('id').single();
    if (insertError) return answer(insertError.code === '23505' ? 'You already reported someone for this match.' : '❌ Unable to save your report.');
    await hooks.postToStaff({
      content: `🚩 Report #${report.id}, match #${matchId}: <@${targetId}> (${reason}), reported by <@${interaction.user.id}>. Ask for proof before confirming.`,
      components: [new ActionRowBuilder().addComponents(
        button(`asc:ok:${report.id}`, 'Confirm (-15 Honor)', ButtonStyle.Danger),
        button(`asc:no:${report.id}`, 'Reject', ButtonStyle.Secondary))],
      allowedMentions: { parse: [] }
    });
    return answer('🚩 Sent to the staff. Keep your proof ready.');
  }

  if (action !== 'give') return answer('Unknown action.');
  const receiverId = interaction.values[0];
  const { data: recent, error: logError } = await supabase.from('ath_crown_log')
    .select('id').eq('giver_id', interaction.user.id).eq('receiver_id', receiverId)
    .gte('created_at', new Date(Date.now() - CROWN_PAIR_DAYS * DAY_MS).toISOString()).limit(1);
  if (logError) {
    console.error('[ATH] ath_crown_log illisible (migration appliquée ?) :', logError.message);
    return answer('❌ Unable to save your 👑.');
  }
  // La couronne du match n'est pas consommée : le joueur peut choisir quelqu'un d'autre
  if (recent?.length) {
    return answer(`You already gave a 👑 to this player in the last ${CROWN_PAIR_DAYS} days. Press "Give my 👑" again and pick someone else.`);
  }

  const { data: points, error: rpcError } = await supabase.rpc('give_crown', {
    p_match_id: Number(matchId), p_giver: interaction.user.id, p_receiver: receiverId
  });
  if (rpcError) return answer('❌ Unable to save your 👑.');
  if (points === -1) return answer('You already gave your 👑 for this match.');
  if (points < 0) return answer('This 👑 cannot be given.');
  const { error: saveError } = await supabase.from('ath_crown_log')
    .insert({ match_id: Number(matchId), giver_id: interaction.user.id, receiver_id: receiverId });
  if (saveError) console.error('[ATH] couronne non journalisée :', saveError.message);
  if (points > 0) hooks.onHonorChange?.(receiverId);
  return answer('👑 Sent!');
}

module.exports = { runReadyCheck, runDraft, crownPrompt, handleCrown };
