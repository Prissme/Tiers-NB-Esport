'use strict';

// Répétition d'un jour de tournoi, en solo : même code que le vrai (boutons, bracket, annonce),
// sur le tournoi de test. Le testeur est capitaine d'une équipe, des robots jouent les autres.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionsBitField } = require('discord.js');
const tournament = require('./tournament');
const tournamentPoints = require('./tournament-points');

const { live } = tournament;
const STEP_MS = 8000;        // un résultat robot toutes les 8 s
const CHECKIN_MS = 45000;    // durée du check-in de répétition
const ME = 'sim-me';
const MY_NAME = 'Ton équipe';

// Comportement de l'adversaire selon le tour : chaque cas est vu une fois.
const SCENARIOS = {
  1: { mode: 'confirm', tip: 'Déclare ton équipe gagnante : le robot **confirme**.' },
  2: { mode: 'reports', tip: 'Ne clique rien : le robot va déclarer **un faux résultat**. Clique **Dispute**, puis tranche avec les boutons du match.' },
  3: { mode: 'dispute', tip: 'Déclare ta victoire : le robot **conteste**. Tranche ensuite avec les boutons du match.' },
  4: { mode: 'silent', tip: 'Déclare ta victoire : le robot **ne répond pas**. Reclique ensuite sur le match pour trancher en admin.' }
};

let session = null;

function stop() {
  if (!session) return;
  clearTimeout(session.timer);
  session = null;
  live.setSim(null);
}

const say = (content, extra = {}) => session.channel.send({ content, allowedMentions: { parse: [] }, ...extra });
const later = (s, fn, ms) => {
  s.timer = setTimeout(() => {
    if (session !== s) return;
    fn(s).catch((err) => {
      s.channel.send(`❌ **Bug pendant la répétition :** ${err?.message || err}`).catch(() => {});
      stop();
    });
  }, ms);
};

async function start(guild, user, parentId) {
  stop();
  // Salon privé : seuls le testeur et le bot le voient.
  const channel = await guild.channels.create({
    name: 'repetition-tournoi',
    type: ChannelType.GuildText,
    parent: parentId ?? null,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] },
      { id: user.id, allow: [PermissionsBitField.Flags.ViewChannel] },
      { id: guild.client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageMessages] }
    ],
    reason: 'Prissme: répétition du tournoi'
  });
  const teams = [{ team_key: ME, team_name: MY_NAME }];
  for (let i = 1; i < 16; i++) teams.push({ team_key: `sim-${i}`, team_name: `Robot ${i}` });

  const s = {
    guild, channel, tester: user, scope: tournament.testScope(guild.id),
    members: new Map([[ME, [user.id]]]),
    adminMatches: new Set(),   // matchs où le testeur arbitre
    announced: new Set(),      // consignes déjà affichées
    timer: null
  };
  s.onReport = (match, side, score) => onReport(s, match, side, score);
  s.onFinal = (g, st, admin) => onFinal(s, st, admin);
  session = s;
  live.setSim(s);

  const st = await live.create(guild.id, channel.id, teams);
  await say(`🧪 **Répétition** (rien de réel n'est écrit).\nÉtape 1 : réagis au check-in ci-dessous, tu as ${CHECKIN_MS / 1000} secondes.`);
  await live.openCheckin(guild, st);
  await live.setState(s.scope, { status: 'live' }); // le planificateur ne doit pas y toucher
  later(s, begin, CHECKIN_MS);
  return channel;
}

// Vérifie le check-in avec la vraie détection, puis lance le round 1.
async function begin(s) {
  const st = await live.getState(s.scope);
  const ids = await live.checkedInUserIds(s.channel, st.checkin_message_id);
  await say(ids.has(s.tester.id) ? '✅ Check-in détecté.' : '❌ Check-in **non détecté** : en réel, ton équipe aurait été retirée.');
  await live.startTournament(s.guild, st, s.channel);
  later(s, step, STEP_MS);
}

async function step(s) {
  const st = await live.getState(s.scope);
  if (!st || st.status === 'done') return;
  const open = (await live.getMatches(s.scope)).filter((m) => m.status !== 'done' && m.a_key && m.b_key);
  const mine = open.find((m) => m.a_key === ME || m.b_key === ME);
  if (mine && !s.announced.has(mine.id)) {
    s.announced.add(mine.id);
    const scenario = SCENARIOS[Math.min(mine.round, 4)] || SCENARIOS[1];
    await say(`👉 **À toi** : ${scenario.tip}`);
    if (scenario.mode === 'reports') {
      // Le robot se déclare vainqueur
      const botSide = mine.a_key === ME ? 'b' : 'a';
      await live.postReport(s.channel, mine, botSide, '2-0', botSide, [s.tester.id]);
    }
  }
  // Les robots jouent le reste ; la petite finale passe avant la finale.
  const next = open.filter((m) => m !== mine).sort((a, b) => (b.round === 5) - (a.round === 5) || a.round - b.round)[0];
  const finalWaits = next?.round === 4 && mine?.round === 5;
  if (next && !finalWaits) {
    await live.recordResult(s.guild, st, next, Math.random() < 0.5 ? 'a' : 'b', { score: next.round === 4 ? '3-2' : '2-1' });
  }
  later(s, step, STEP_MS);
}

// Réaction du robot quand le testeur déclare un résultat.
async function onReport(s, match, side, score) {
  const scenario = SCENARIOS[Math.min(match.round, 4)] || SCENARIOS[1];
  if (scenario.mode === 'silent') {
    s.adminMatches.add(match.id);
    await say('🤖 (le robot ne répond pas : reclique sur le match pour enregistrer toi-même)');
    return;
  }
  if (scenario.mode === 'dispute') {
    s.adminMatches.add(match.id);
    await say(`🤖 L'adversaire **conteste** (${match.a_name} vs ${match.b_name}). En réel tu recevrais un MP : tranche avec les boutons du match.`);
    return;
  }
  const st = await live.getState(s.scope);
  await say(`🤖 L'adversaire confirme.`);
  await live.recordResult(s.guild, st, match, side, { score });
}

// Aperçu des points calculé par le vrai module ; le bouton n'écrit rien.
async function onFinal(s, st, admin) {
  const matches = (await live.getMatches(s.scope))
    .filter((m) => m.status === 'done' && m.a_key && m.b_key)
    .map((m) => {
      const aWon = m.winner_key === m.a_key;
      const [won, lost] = m.score ? m.score.split('-').map(Number) : [0, 0];
      return { round: m.round, team1: m.a_name, team2: m.b_name, sets: aWon ? [won, lost] : [lost, won], winner: aWon ? m.a_name : m.b_name };
    });
  const names = new Set(matches.flatMap((m) => [m.team1, m.team2]));
  const rows = tournamentPoints.computeTournament({ matches, tierValues: new Map([...names].map((n) => [n, 3])) });
  const lines = rows.map((r) => `${r.place}. ${r.team} : ${r.total} pts`).join('\n');
  const button = new ButtonBuilder().setCustomId('sim:apply').setLabel('Appliquer les points (test)').setStyle(ButtonStyle.Success);
  const msg = await admin.send({ content: `🧪 Aperçu des points\n${lines}`.slice(0, 2000), components: [new ActionRowBuilder().addComponents(button)] });
  msg.awaitMessageComponent?.({ time: 10 * 60 * 1000 })
    .then((click) => click.update({ content: '🧪 Test : rien n\'a été écrit.', components: [] }))
    .catch(() => {});
  await say('🏁 Terminé : regarde tes MP. « Reset tournoi de test » nettoie la base, supprime ensuite ce salon.');
}

module.exports = { start, stop };
