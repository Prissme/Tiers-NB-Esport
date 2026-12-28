'use strict';
// Vote dodge : les votes annulent le match, mais seul un membre du staff qui n'a pas joué pénalise.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

function dodgeRequest({ matchId, targetId, voters, penaltyAp, penaltyHonor }) {
  const button = (action, label, style) => new ButtonBuilder()
    .setCustomId(`dodge:${action}:${matchId}:${targetId}`).setLabel(label).setStyle(style);
  return {
    content: `🚩 Dodge report, match #${matchId}: <@${targetId}>.\nVotes: ${voters.map((id) => `<@${id}>`).join(' ')}\nIf confirmed: -${penaltyAp} AP, -${penaltyHonor} Honor, 1 h lock.`,
    components: [new ActionRowBuilder().addComponents(
      button('ok', 'Confirm', ButtonStyle.Danger), button('no', 'Reject', ButtonStyle.Secondary))],
    allowedMentions: { parse: [] }
  };
}

function createDodgeReview({ isStaff, getPlayersOfMatch, penalize, onError }) {
  const busy = new Set(); // deux clics simultanés ne pénalisent qu'une fois

  return async function handle(interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith('dodge:')) return false;
    const [, action, matchId, targetId] = interaction.customId.split(':');
    const deny = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!isStaff(interaction)) {
      await deny('Staff only.');
      return true;
    }
    const key = `${matchId}:${targetId}`;
    if (busy.has(key)) {
      await deny('Another staff member is already handling this report.');
      return true;
    }
    busy.add(key);
    try {
      await interaction.deferUpdate();
      const players = await getPlayersOfMatch(Number(matchId));
      if (players.includes(interaction.user.id)) {
        await interaction.followUp({ content: 'You played this match: ask another staff member.', flags: MessageFlags.Ephemeral });
        return true;
      }
      if (action === 'ok') await penalize(targetId);
      await interaction.editReply({
        content: `${interaction.message.content}\n${action === 'ok' ? '✅ Penalty applied' : '❌ Rejected'} by <@${interaction.user.id}>`,
        components: [],
        allowedMentions: { parse: [] }
      });
    } catch (err) {
      onError('Dodge review failed:', err?.message || err);
      await interaction.followUp({ content: '❌ Unable to save the decision, try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
    } finally {
      busy.delete(key);
    }
    return true;
  };
}

module.exports = { dodgeRequest, createDodgeReview };
