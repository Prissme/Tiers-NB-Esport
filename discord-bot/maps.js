'use strict';

// Annonce des maps (S-2h). Le texte est envoyé tel quel, avec le ping du rôle tournament ping.
const MAPS_LINES = [
  '# PrissCup Maps <:LogoMap:1396507945772253286>',
  '## ROUND 1 (BO3)',
  '- Hard Rock Mine <:EventGemGrab:1401924240218918983>',
  '- Beach Ball <:EventBrawlBall:1401924074828992574>',
  '- Kaboom Canyon <:EventHeist:1401924159264657569>',
  '## QUARTERS (BO3)',
  '- Safe Zone <:EventHeist:1401924159264657569>',
  '- Open Business <:EventHotZone:1401924195612622974>',
  "- Belle's Rock <:EventKnouckout:1401924001198116966>",
  '## SEMIS (BO3)',
  '- Shooting Star <:EventWipeout:1401924118470721627>',
  '- Pinball Dreams <:EventBrawlBall:1401924074828992574>',
  '- Undermine <:EventGemGrab:1401924240218918983>',
  '## FINALS (BO5)',
  '- Out in the Open <:EventKnouckout:1401924001198116966>',
  '- Bridge Too Far <:EventHeist:1401924159264657569>',
  '- Layer Cake <:EventWipeout:1401924118470721627>',
  '- Ring of Fire <:EventHotZone:1401924195612622974>',
  '- Triple Dribble <:EventBrawlBall:1401924074828992574>',
  '## REPORT ANY NO-SHOWS 15 MINUTES AFTER THE ROUND STARTED',
  '# GOOD LUCK :)'
];

function buildMapsMessage(roleId) {
  const ping = roleId ? `-# <@&${roleId}>` : '-# @tournament ping';
  return [ping, ...MAPS_LINES].join('\n');
}

module.exports = { buildMapsMessage, MAPS_LINES };
