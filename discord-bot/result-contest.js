'use strict';
// Délai de contestation : une capture validée est appliquée après 15 minutes,
// ou tout de suite si un perdant la confirme.
// state.claim est sauvegardé avec le match, donc il survit à un redéploiement.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

const CONTEST_MS = 15 * 60 * 1000;
const RETRY_MS = 30 * 1000;

function createContest({ getMatch, persist, apply, isStaff, log, onError, delayMs = CONTEST_MS, retryMs = RETRY_MS }) {
  const timers = new Map();

  const stop = (matchId) => {
    clearTimeout(timers.get(matchId));
    timers.delete(matchId);
  };

  function arm(state, { restored = false } = {}) {
    stop(state.matchId);
    if (!state.claim || state.claim.disputedBy) return;
    // Après un redémarrage, l'équipe perdante garde au moins 1 minute pour contester
    if (restored) state.claim.applyAt = Math.max(state.claim.applyAt, Date.now() + 60_000);
    const wait = Math.max(0, state.claim.applyAt - Date.now());
    timers.set(state.matchId, setTimeout(() => finish(state.matchId), wait));
  }

  async function finish(matchId) {
    timers.delete(matchId);
    const state = getMatch(matchId);
    if (!state || state.resolved || !state.claim || state.claim.disputedBy) return;
    try {
      await apply(state, state.claim);
    } catch (err) {
      onError('Unable to apply a verified result, retrying:', err?.message || err);
    }
    // Résultat non appliqué (base indisponible, verrou occupé) : on réessaie
    if (getMatch(matchId) === state && !state.resolved && !state.claim.disputedBy) {
      timers.set(matchId, setTimeout(() => finish(matchId), retryMs));
    }
  }

  // Renvoie le message à publier dans le fil du match
  async function open(state, claim) {
    state.claim = { ...claim, applyAt: Date.now() + delayMs, disputedBy: null };
    await persist(state);
    arm(state);
    const losers = claim.winner === 'blue' ? 'red' : 'blue';
    const mentions = state.teams[losers].map((p) => `<@${p.discordId}>`).join(' ');
    return {
      content: [
        `✅ Screenshot verified: ${claim.winner === 'blue' ? '🔵 Blue' : '🔴 Red'} wins.`,
        `${mentions}: confirm to apply it now, or contest it if it is wrong. It applies <t:${Math.floor(state.claim.applyAt / 1000)}:R>. Everyone can \`!join\` again already.`
      ].join('\n'),
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`accept:${state.matchId}`).setLabel('Confirm result').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`contest:${state.matchId}`).setLabel('Contest result').setStyle(ButtonStyle.Danger))],
      allowedMentions: { users: state.teams[losers].map((p) => p.discordId) }
    };
  }

  async function handleInteraction(interaction) {
    if (!interaction.isButton() || !/^(contest|accept):/.test(interaction.customId)) return false;
    const accepting = interaction.customId.startsWith('accept:');
    const deny = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    const state = getMatch(Number(interaction.customId.split(':')[1]));
    if (!state?.claim || state.resolved) {
      await deny('This result is already closed.');
      return true;
    }
    if (state.claim.disputedBy) {
      await deny('Already contested: the staff will decide.');
      return true;
    }
    const losers = state.claim.winner === 'blue' ? 'red' : 'blue';
    if (!state.teams[losers].some((p) => p.discordId === interaction.user.id)) {
      await deny('Only the losing team can confirm or contest.');
      return true;
    }
    if (Date.now() >= state.claim.applyAt) {
      await deny('The contest window is over.');
      return true;
    }
    if (accepting) {
      // Synchrone : la contestation est fermée dès maintenant
      state.claim.applyAt = Date.now();
      stop(state.matchId);
      await interaction.deferUpdate();
      await persist(state);
      await interaction.editReply({
        content: `✅ Result of match #${state.matchId} confirmed by <@${interaction.user.id}>.`,
        components: [],
        allowedMentions: { parse: [] }
      });
      await finish(state.matchId);
      return true;
    }
    // Synchrone avant tout await : le minuteur ne peut plus appliquer le résultat
    state.claim.disputedBy = interaction.user.id;
    stop(state.matchId);
    await interaction.deferUpdate();
    await persist(state);
    await interaction.editReply({
      content: `⚠️ Result of match #${state.matchId} contested by <@${interaction.user.id}>. Nothing is applied yet, but everyone can \`!join\` again. A staff member who did not play decides with \`!forceresult ${state.matchId} blue|red [abusive]\` or \`/cancelmatch\`.`,
      components: [],
      allowedMentions: { parse: [] }
    });
    await log(`⚠️ Match #${state.matchId} contested by <@${interaction.user.id}>: staff decision needed.`);
    return true;
  }

  return { open, arm, stop, handleInteraction };
}

module.exports = { createContest, CONTEST_MS };
