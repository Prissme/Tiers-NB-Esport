'use strict';
// Transcription du fil d'un match, envoyée au staff avant la suppression du fil.

const MAX_MESSAGES = 1000;
const MAX_FILES = 9;                        // Discord : 10 pièces jointes, dont la transcription
const MAX_FILE_BYTES = 8 * 1024 * 1024;     // total des images recopiées

// Tous les messages du fil, du plus ancien au plus récent
async function fetchMessages(thread) {
  const all = [];
  let before;
  while (all.length < MAX_MESSAGES) {
    const batch = await thread.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    all.push(...batch.values());
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  return all.reverse();
}

const formatLine = (m) => {
  const files = [...m.attachments.values()].map((a) => ` [file: ${a.name}]`).join('');
  return `[${m.createdAt.toISOString()}] ${m.author.username} (${m.author.id})${m.editedAt ? ' (edited)' : ''}: ${m.content}${files}`;
};

/**
 * Renvoie true si le fil peut être supprimé (archivé, ou aucun message de joueur).
 * En cas d'erreur l'appelant garde le fil : mieux vaut un fil en trop qu'une preuve perdue.
 */
async function archiveThread({ thread, matchId, channel, supabase }) {
  const messages = await fetchMessages(thread);
  if (!messages.some((m) => !m.author.bot)) return true;
  if (!channel?.isTextBased()) throw new Error('salon staff introuvable');

  // Les images sont recopiées : leurs liens meurent avec le fil
  let size = 0;
  const images = messages
    .filter((m) => !m.author.bot)
    .flatMap((m) => [...m.attachments.values()])
    .filter((a) => (size + a.size <= MAX_FILE_BYTES ? Boolean(size += a.size) : false))
    .slice(0, MAX_FILES)
    .map((a) => ({ attachment: a.url, name: `${a.id}-${a.name}` }));

  const transcript = {
    attachment: Buffer.from(messages.map(formatLine).join('\n'), 'utf-8'),
    name: `match-${matchId}.txt`
  };
  const payload = (files) => ({ content: `🗂️ Transcript of match #${matchId}`, files, allowedMentions: { parse: [] } });
  // Une image refusée ne doit pas faire perdre le texte
  const sent = await channel.send(payload([transcript, ...images])).catch(() => channel.send(payload([transcript])));

  const { error } = await supabase.from('ath_match_transcripts')
    .upsert({ match_id: Number(matchId), url: sent.url }, { onConflict: 'match_id' });
  if (error) console.error('[ATH] lien de transcription non enregistré :', error.message);
  return true;
}

module.exports = { archiveThread };
