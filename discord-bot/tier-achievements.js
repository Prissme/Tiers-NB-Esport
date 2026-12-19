// Achievements affichés dans /tier.
// Source : lfn_player_profiles.description, une ligne = un achievement (même champ qu'avant).
// Le bot ajoute lui-même l'en-tête **Achievements** et les puces "- ", plus besoin de les écrire à la main.
// Commande : /achievement add | edit | remove | list (réservée aux admins, ManageGuild).

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  ApplicationCommandOptionType
} = require('discord.js');

const HEADER = '**Achievements**';
const HEADER_RE = /^\**\s*achievements?\s*\**\s*:?$/i;
const PICKER_PAGE_SIZE = 25;
const MAX_LINE_LENGTH = 200;
const CUSTOM_ID_PREFIX = 'tach:';

// Découpe le texte stocké en lignes d'achievements (ignore l'en-tête, retire les puces).
function parseLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !HEADER_RE.test(line))
    .map((line) => line.replace(/^(?:[-•]\s+|\*\s+)/, '').trim())
    .filter(Boolean);
}

// Forme canonique stockée et affichée : en-tête puis une puce par achievement.
function serializeLines(lines) {
  if (lines.length === 0) return '';
  return [HEADER, ...lines.map((line) => `- ${line}`)].join('\n');
}

// Nettoie une saisie admin : une seule ligne, sans puce en début, longueur bornée.
function cleanLine(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:[-•]\s+|\*\s+)/, '')
    .trim()
    .slice(0, MAX_LINE_LENGTH);
}

// Texte à afficher dans l'embed /tier (fonctionne aussi sur les anciennes fiches).
function formatForDisplay(text) {
  return serializeLines(parseLines(text));
}

// Ajoute une ligne si elle n'existe pas déjà (utilisé par /applyresults pour les TOP X).
function appendLine(text, line) {
  const lines = parseLines(text);
  if (!lines.includes(line)) lines.push(line);
  return serializeLines(lines);
}

// Empreinte de la liste, pour vérifier qu'elle n'a pas changé entre le menu et le clic.
function fingerprint(lines) {
  let hash = 5381;
  for (const ch of lines.join('\n')) {
    hash = ((hash * 33) ^ ch.codePointAt(0)) >>> 0;
  }
  return hash.toString(36);
}

function createTierAchievements({ supabase }) {
  const isAdmin = (interaction) => Boolean(interaction.memberPermissions?.has('ManageGuild'));
  const denyPayload = { content: '❌ Commande réservée aux admins.', flags: MessageFlags.Ephemeral };

  async function findPlayerId(discordId) {
    const { data, error } = await supabase
      .from('players')
      .select('id')
      .eq('discord_id', discordId)
      .maybeSingle();
    if (error) throw error;
    return data?.id || null;
  }

  async function loadLines(playerId) {
    const { data, error } = await supabase
      .from('lfn_player_profiles')
      .select('description')
      .eq('player_id', playerId)
      .maybeSingle();
    if (error) throw error;
    return parseLines(data?.description || '');
  }

  async function saveLines(playerId, lines) {
    const { error } = await supabase
      .from('lfn_player_profiles')
      .upsert(
        { player_id: playerId, description: serializeLines(lines) },
        { onConflict: 'player_id' }
      );
    if (error) throw error;
  }

  // Menu de suppression paginé, sur le modèle d'eternal (/remove achievements)
  function buildPicker(discordId, lines, page) {
    const pages = Math.max(1, Math.ceil(lines.length / PICKER_PAGE_SIZE));
    const current = Math.min(Math.max(page, 0), pages - 1);
    const fp = fingerprint(lines);
    const start = current * PICKER_PAGE_SIZE;
    const slice = lines.slice(start, start + PICKER_PAGE_SIZE);

    const select = new StringSelectMenuBuilder()
      .setCustomId(`${CUSTOM_ID_PREFIX}pick:${discordId}:${fp}`)
      .setPlaceholder("Choisis l'achievement à supprimer")
      .addOptions(
        slice.map((line, i) => ({
          label: `${start + i + 1}. ${line}`.slice(0, 100),
          value: String(start + i)
        }))
      );

    const components = [new ActionRowBuilder().addComponents(select)];
    if (pages > 1) {
      components.push(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`${CUSTOM_ID_PREFIX}page:${discordId}:${fp}:${current - 1}`)
            .setLabel('◀ Précédent')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(current === 0),
          new ButtonBuilder()
            .setCustomId(`${CUSTOM_ID_PREFIX}page:${discordId}:${fp}:${current + 1}`)
            .setLabel('Suivant ▶')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(current === pages - 1)
        )
      );
    }

    return {
      content: `Achievements de <@${discordId}> (page ${current + 1}/${pages}, ${lines.length} au total) : choisis celui à supprimer.`,
      components
    };
  }

  async function handleSlash(interaction) {
    if (!isAdmin(interaction)) {
      await interaction.reply(denyPayload);
      return;
    }

    const sub = interaction.options.getSubcommand();
    const user = interaction.options.getUser('joueur');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const playerId = await findPlayerId(user.id);
    if (!playerId) {
      await interaction.editReply(`❌ ${user.username} n'a pas de profil joueur (il doit être inscrit).`);
      return;
    }
    const lines = await loadLines(playerId);

    if (sub === 'list') {
      if (lines.length === 0) {
        await interaction.editReply(`<@${user.id}> n'a aucun achievement.`);
        return;
      }
      const listing = lines.map((line, i) => `${i + 1}. ${line}`).join('\n');
      await interaction.editReply(`Achievements de <@${user.id}> :\n${listing}`.slice(0, 1900));
      return;
    }

    if (sub === 'add') {
      const text = cleanLine(interaction.options.getString('texte'));
      if (!text) {
        await interaction.editReply('❌ Texte vide.');
        return;
      }
      lines.push(text);
      await saveLines(playerId, lines);
      await interaction.editReply(`✅ Achievement ajouté à ${user.username} (n° ${lines.length}).`);
      return;
    }

    if (sub === 'edit') {
      const number = interaction.options.getInteger('numero');
      const text = cleanLine(interaction.options.getString('texte'));
      if (number < 1 || number > lines.length) {
        await interaction.editReply(`❌ Numéro invalide : ${user.username} a ${lines.length} achievement(s). Vérifie avec \`/achievement list\`.`);
        return;
      }
      if (!text) {
        await interaction.editReply('❌ Texte vide.');
        return;
      }
      lines[number - 1] = text;
      await saveLines(playerId, lines);
      await interaction.editReply(`✅ Achievement n° ${number} de ${user.username} modifié.`);
      return;
    }

    if (sub === 'remove') {
      if (lines.length === 0) {
        await interaction.editReply(`<@${user.id}> n'a aucun achievement.`);
        return;
      }
      const picker = buildPicker(user.id, lines, 0);
      await interaction.editReply(picker);
      return;
    }
  }

  async function handleComponent(interaction) {
    if (!isAdmin(interaction)) {
      await interaction.reply(denyPayload);
      return;
    }

    const [, action, discordId, fp, pageArg] = interaction.customId.split(':');
    await interaction.deferUpdate();

    const playerId = await findPlayerId(discordId);
    if (!playerId) {
      await interaction.editReply({ content: '❌ Joueur introuvable.', components: [] });
      return;
    }
    const lines = await loadLines(playerId);

    if (fingerprint(lines) !== fp) {
      await interaction.editReply({
        content: '⚠️ Les achievements de ce joueur ont changé entre-temps. Relance `/achievement remove`.',
        components: []
      });
      return;
    }

    if (action === 'page') {
      await interaction.editReply(buildPicker(discordId, lines, Number(pageArg)));
      return;
    }

    if (action === 'pick') {
      const index = Number(interaction.values[0]);
      const removed = lines[index];
      if (removed === undefined) {
        await interaction.editReply({ content: '❌ Achievement introuvable.', components: [] });
        return;
      }
      lines.splice(index, 1);
      await saveLines(playerId, lines);
      await interaction.editReply({ content: `✅ Achievement supprimé : ${removed}`, components: [] });
    }
  }

  // Renvoie true si l'interaction a été prise en charge ici.
  async function handleInteraction(interaction) {
    if (interaction.isChatInputCommand() && interaction.commandName === 'achievement') {
      try {
        await handleSlash(interaction);
      } catch (err) {
        console.error('[tier-achievements] /achievement failed:', err);
        const content = `❌ Erreur : ${err?.message || err}`;
        if (interaction.deferred || interaction.replied) await interaction.editReply(content);
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
      return true;
    }

    if (
      (interaction.isStringSelectMenu() || interaction.isButton()) &&
      interaction.customId?.startsWith(CUSTOM_ID_PREFIX)
    ) {
      try {
        await handleComponent(interaction);
      } catch (err) {
        console.error('[tier-achievements] component failed:', err);
        await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}`, components: [] }).catch(() => {});
      }
      return true;
    }

    return false;
  }

  function buildSlashCommands() {
    const user = { name: 'joueur', description: 'Joueur', type: ApplicationCommandOptionType.User, required: true };
    return [
      {
        name: 'achievement',
        description: 'Gérer les achievements affichés dans /tier',
        dm_permission: false,
        default_member_permissions: String(PermissionFlagsBits.ManageGuild),
        options: [
          {
            name: 'add',
            description: 'Ajouter un achievement à un joueur',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
              user,
              {
                name: 'texte',
                description: 'Ex. **TOP 1** LFN Saison 3',
                type: ApplicationCommandOptionType.String,
                required: true,
                max_length: MAX_LINE_LENGTH
              }
            ]
          },
          {
            name: 'edit',
            description: 'Modifier un achievement (numéro visible avec /achievement list)',
            type: ApplicationCommandOptionType.Subcommand,
            options: [
              user,
              { name: 'numero', description: 'Numéro de l’achievement', type: ApplicationCommandOptionType.Integer, required: true, min_value: 1 },
              {
                name: 'texte',
                description: 'Nouveau texte',
                type: ApplicationCommandOptionType.String,
                required: true,
                max_length: MAX_LINE_LENGTH
              }
            ]
          },
          {
            name: 'remove',
            description: 'Supprimer un achievement (menu de choix)',
            type: ApplicationCommandOptionType.Subcommand,
            options: [user]
          },
          {
            name: 'list',
            description: 'Lister les achievements d’un joueur',
            type: ApplicationCommandOptionType.Subcommand,
            options: [user]
          }
        ]
      }
    ];
  }

  return {
    handleInteraction,
    buildSlashCommands,
    formatForDisplay,
    appendLine
  };
}

module.exports = {
  createTierAchievements,
  parseLines,
  serializeLines,
  formatForDisplay,
  appendLine
};
