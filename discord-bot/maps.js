'use strict';

const { EmbedBuilder } = require('discord.js');

// Annonce des maps (S-2h). Le texte est envoyé tel quel, avec le ping du rôle tournament ping.
const MAPS_LINES = [
  '# PrissCup Maps <:map_maker_icon:1584852221642805359>',
  '## ROUND 1 (BO3)',
  '- Hard Rock Mine <:gem_grab_icon:1584742811234861137>',
  '- Beach Ball <:brawl_ball_icon:1584742814275866645>',
  '- Kaboom Canyon <:heist_icon:1584742806579322952>',
  '## QUARTERS (BO3)',
  '- Safe Zone <:heist_icon:1584742806579322952>',
  '- Open Business <:hot_zone_icon:1584742802791604264>',
  "- Belle's Rock <:knock_out_icon:1584742822995689584>",
  '## SEMIS (BO3)',
  '- Shooting Star <:wipeout_icon:1584742818524696608>',
  '- Pinball Dreams <:brawl_ball_icon:1584742814275866645>',
  '- Undermine <:gem_grab_icon:1584742811234861137>',
  '## FINALS (BO5)',
  '- Out in the Open <:knock_out_icon:1584742822995689584>',
  '- Bridge Too Far <:heist_icon:1584742806579322952>',
  '- Layer Cake <:wipeout_icon:1584742818524696608>',
  '- Ring of Fire <:hot_zone_icon:1584742802791604264>',
  '- Triple Dribble <:brawl_ball_icon:1584742814275866645>',
  '## REPORT ANY NO-SHOWS 15 MINUTES AFTER THE ROUND STARTED',
  '# GOOD LUCK :)'
];

function buildMapsMessage(roleId) {
  const ping = roleId ? `-# <@&${roleId}>` : '-# @tournament ping';
  return [ping, ...MAPS_LINES].join('\n');
}

// Tout le message des maps est dans un embed (texte + image). Le ping reste dans le contenu,
// pour que la notification parte.
function buildMapsPayload(roleId, imageRef = null, sentAt = new Date()) {
  const sentUnix = Math.floor(sentAt.getTime() / 1000);
  const embed = new EmbedBuilder()
    .setColor(0xffffff)
    .setDescription(`${MAPS_LINES.join('\n')}\n\n-# Maps sent <t:${sentUnix}:t>`);
  if (imageRef) embed.setImage(imageRef);
  // Ping en spoiler, pour l'esthétique (il notifie quand même).
  return { content: roleId ? `||<@&${roleId}>||` : '', embeds: [embed] };
}

module.exports = { buildMapsMessage, buildMapsPayload, MAPS_LINES };
