'use strict';

// Exemples d'apprentissage : un portrait découpé par joueur et par match, validé par ✅ / ❌.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');

// boxes = [ymin, xmin, ymax, xmax] sur 1000, une par colonne
const CROP = `
import sys, json, io, base64
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
out = []
for box in json.loads(sys.argv[2]):
    try:
        y0, x0, y1, x1 = [v / 1000 for v in box]
        crop = im.crop((int(x0 * im.width), int(y0 * im.height), int(x1 * im.width), int(y1 * im.height)))
        assert crop.width > 20 and crop.height > 20
        crop.thumbnail((224, 224))
        buf = io.BytesIO()
        crop.save(buf, 'JPEG', quality=90)
        out.append(base64.b64encode(buf.getvalue()).decode())
    except Exception:
        out.append(None)
print(json.dumps(out))
`;

async function crop(image, boxes) {
  const file = path.join(os.tmpdir(), `ath-screen-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await fs.promises.writeFile(file, image);
  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile('python3', ['-c', CROP, file, JSON.stringify(boxes)], { timeout: 30_000, maxBuffer: 4e6 },
        (err, out) => (err ? reject(err) : resolve(out)));
    });
    return JSON.parse(stdout);
  } finally {
    await fs.promises.unlink(file).catch(() => {});
  }
}

// players = [{ discordId, brawler }] dans l'ordre des colonnes. Renvoie les boutons, ou [] si rien n'est enregistré.
async function save(supabase, matchId, image, boxes, players) {
  // Le découpage est facultatif : sans lui, les boutons restent et on note pourquoi
  let crops = [];
  if (image && boxes?.length === players.length) {
    crops = await crop(image, boxes).catch((err) => { console.warn(`[portraits] match #${matchId}: découpe impossible :`, err.message); return []; });
  } else {
    console.warn(`[portraits] match #${matchId}: pas de découpe (image ${image ? 'ok' : 'absente'}, ${boxes?.length || 0} cadres)`);
  }
  const rows = players.map((p, i) => ({ match_id: matchId, discord_id: p.discordId, brawler: p.brawler, image_base64: crops[i] || null }));
  const { error } = await supabase.from('ath_portraits').upsert(rows, { onConflict: 'match_id,discord_id' });
  if (error) throw error;
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`athp:ok:${matchId}`).setLabel('Brawlers correct').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`athp:no:${matchId}`).setLabel('Wrong brawler').setEmoji('❌').setStyle(ButtonStyle.Danger)
  )];
}

const modal = (matchId, discordId) => new ModalBuilder().setCustomId(`athp:fix:${matchId}:${discordId}`).setTitle('Fix the brawler')
  .addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('brawler').setLabel('Correct brawler name').setStyle(TextInputStyle.Short).setMaxLength(30).setRequired(true)));

// Les joueurs du match valident et corrigent leur propre brawler ; le staff peut corriger tout le monde
async function handleInteraction(interaction, { supabase, isStaff, correct }) {
  if (!interaction.customId?.startsWith('athp:')) return false;
  const [, action, matchId, target] = interaction.customId.split(':');
  const userId = interaction.user.id;
  const answer = (content, components = []) => interaction.reply({ content, components, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const { data: rows, error } = await supabase.from('ath_portraits').select('discord_id,brawler').eq('match_id', matchId);
  if (error || !rows?.length) { await answer('❌ Unable to read this match.'); return true; }
  const staff = isStaff(interaction);
  const own = rows.some((r) => r.discord_id === userId);
  if (!staff && !own) { await answer('Only the players of this match can answer.'); return true; }

  if (action === 'ok') {
    // Une correction déjà faite n'est pas écrasée
    const res = await supabase.from('ath_portraits').update({ verified_by: userId }).eq('match_id', matchId).is('verified_by', null);
    await answer(res.error ? '❌ Unable to save.' : '✅ Thanks!');
  } else if (action === 'no' && !staff) {
    await interaction.showModal(modal(matchId, userId));
  } else if (action === 'no') {
    const options = await Promise.all(rows.map(async (r) => {
      const member = await interaction.guild.members.fetch(r.discord_id).catch(() => null);
      return { label: `${member?.displayName || r.discord_id} (${r.brawler})`.slice(0, 100), value: r.discord_id };
    }));
    await answer('Which player is wrong?', [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`athp:pick:${matchId}`).addOptions(options))]);
  } else if (action === 'pick' && staff) {
    await interaction.showModal(modal(matchId, interaction.values[0]));
  } else if (action === 'fix' && (staff || target === userId)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await correct(Number(matchId), target, interaction.fields.getTextInputValue('brawler'), userId);
    await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
  }
  return true;
}

module.exports = { save, handleInteraction, crop };
