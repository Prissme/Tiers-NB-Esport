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

// Bouton posté après un match ; l'identifiant du match suffit, donc il survit aux redémarrages
function crownPrompt(matchId) {
  return {
    content: `Match #${matchId} is over: give your 👑 to the teammate who led the team best.`,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`asc:crown:${matchId}`).setLabel('Give my 👑').setStyle(ButtonStyle.Success))]
  };
}

async function handleCrown(interaction, supabase, onHonorChange) {
  if (!interaction.customId?.startsWith('asc:')) return false;
  const [, action, matchId] = interaction.customId.split(':');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const { data: match, error } = await supabase
    .from('matches').select('team1_ids,team2_ids,status').eq('id', matchId).single();
  if (error || match?.status !== 'completed') {
    await interaction.editReply('Match not found.');
    return true;
  }
  const team = [match.team1_ids, match.team2_ids].find((ids) => ids?.includes(interaction.user.id));
  if (!team) {
    await interaction.editReply("You didn't play this match.");
    return true;
  }

  if (action === 'crown') {
    const mates = team.filter((id) => id !== interaction.user.id);
    const members = await Promise.all(mates.map((id) => interaction.guild.members.fetch(id).catch(() => null)));
    await interaction.editReply({
      content: 'Who deserves your 👑?',
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`asc:give:${matchId}`)
        .addOptions(mates.map((id, i) => ({ label: (members[i]?.displayName || id).slice(0, 100), value: id }))))]
    });
    return true;
  }

  const { data: points, error: rpcError } = await supabase.rpc('give_crown', {
    p_match_id: Number(matchId), p_giver: interaction.user.id, p_receiver: interaction.values[0]
  });
  if (!rpcError && points >= 0) onHonorChange?.(interaction.values[0]);
  await interaction.editReply(rpcError
    ? '❌ Unable to save your 👑.'
    : points < 0 ? 'You already gave your 👑 for this match.' : '👑 Sent! Your teammate gets +1 Honor.');
  return true;
}

module.exports = { runReadyCheck, runDraft, crownPrompt, handleCrown };
