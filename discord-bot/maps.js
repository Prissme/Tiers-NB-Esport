'use strict';

// Maps par round + annonce complète. Les emojis de modes sont ceux du serveur.
const { EmbedBuilder } = require('discord.js');

const MODE = {
  gem_grab: '<:gem_grab_icon:1584742811234861137>',
  brawl_ball: '<:brawl_ball_icon:1584742814275866645>',
  heist: '<:heist_icon:1584742806579322952>',
  hot_zone: '<:hot_zone_icon:1584742802791604264>',
  knock_out: '<:knock_out_icon:1584742822995689584>',
  wipeout: '<:wipeout_icon:1584742818524696608>',
  bounty: '<:Bounty:1436473727519948962>'
};

const SECTIONS = {
  1: { title: 'ROUND 1 (BO3)', maps: [['Hard Rock Mine', 'gem_grab'], ['Beach Ball', 'brawl_ball'], ['Kaboom Canyon', 'heist']] },
  2: { title: 'QUARTERS (BO3)', maps: [['Safe Zone', 'heist'], ['Open Business', 'hot_zone'], ["Belle's Rock", 'knock_out']] },
  3: { title: 'SEMIS (BO3)', maps: [['Shooting Star', 'wipeout'], ['Pinball Dreams', 'brawl_ball'], ['Undermine', 'gem_grab']] },
  4: { title: 'FINALS (BO5)', maps: [['Out in the Open', 'knock_out'], ['Bridge Too Far', 'heist'], ['Layer Cake', 'wipeout'], ['Ring of Fire', 'hot_zone'], ['Triple Dribble', 'brawl_ball']] }
};
// La petite finale se joue avec les maps des demies.
SECTIONS[5] = SECTIONS[3];

const sectionLines = (round) => {
  const sec = SECTIONS[round];
  return [`## ${sec.title}`, ...sec.maps.map(([name, mode]) => `- ${name} ${MODE[mode]}`)];
};

const MAPS_LINES = [
  '# PrissCup Maps <:map_maker_icon:1584852221642805359>',
  ...sectionLines(1),
  ...sectionLines(2),
  ...sectionLines(3),
  ...sectionLines(4),
  '## REPORT ANY NO-SHOWS 15 MINUTES AFTER THE ROUND STARTED',
  '# GOOD LUCK :)'
];

// Champ d'embed « Maps » pour un round donné (ex. ROUND 1 pour un match de round 1).
function roundMapsField(round) {
  const sec = SECTIONS[round];
  if (!sec) return [];
  const value = sec.maps.map(([name, mode]) => `${MODE[mode]} ${name}`).join('\n');
  return [{ name: `🗺️ ${sec.title}`, value, inline: false }];
}

function buildMapsPayload(roleId, imageRef = null, sentAt = new Date()) {
  const sentUnix = Math.floor(sentAt.getTime() / 1000);
  const embed = new EmbedBuilder()
    .setColor(0xfafafa)
    .setDescription(`${MAPS_LINES.join('\n')}\n\n-# Maps sent <t:${sentUnix}:t>`);
  if (imageRef) embed.setImage(imageRef);
  // Ping en spoiler, pour l'esthétique (il notifie quand même).
  return { content: roleId ? `||<@&${roleId}>||` : '', embeds: [embed] };
}

// Premier round du bracket selon le nombre d'équipes (la finale est toujours le round 4).
const FIRST_ROUND = { 32: 0, 16: 1, 8: 2, 4: 3 };

// Mappool des tournois (sans doublons), utilisé aussi par Ascension To Heaven
const MODE_NAMES = { gem_grab: 'Gem Grab', brawl_ball: 'Brawl Ball', heist: 'Heist', hot_zone: 'Hot Zone', knock_out: 'Knockout', wipeout: 'Wipeout', bounty: 'Bounty' };

// Maps jouables en plus de celles des rounds (absentes des annonces PrissCup)
const EXTRA_MAPS = [['Goldarm Gulch', 'knock_out'], ['Backyard Bowl', 'brawl_ball'], ['Snake Prairie', 'bounty']];
const MAP_POOL = [...new Map([...Object.values(SECTIONS).flatMap((sec) => sec.maps), ...EXTRA_MAPS]).entries()]
  .map(([map, mode]) => ({ map, mode: MODE_NAMES[mode], emoji: MODE[mode] }));

module.exports = { MAP_POOL, buildMapsPayload, MAPS_LINES, roundMapsField, FIRST_ROUND };
