'use strict';

// /setup tournament : fixe l'heure de début (heure belge) du tournoi quotidien.
// 4 h avant le début, si le nombre d'équipes validées atteint le max de /registration, le bot
// tire le bracket et l'annonce. Sinon il attend : l'admin le fait avec /start bracket.
// Maps à H-30 min, check-in à H-1.

const { findTournamentPingRole } = require('./roles');
const { buildMapsPayload } = require('./maps');
const {
  ApplicationCommandOptionType,
  AttachmentBuilder,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField
} = require('discord.js');

const TIMEZONE = 'Europe/Brussels';
const ANNOUNCE_BEFORE_MS = 4 * 60 * 60 * 1000;
const MAPS_BEFORE_MS = 30 * 60 * 1000;
const CHECKIN_BEFORE_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
const PING_ROLE_NAME = 'tournament ping';

const sandbox = require('./sandbox');
const state = {
  client: null,
  sb: null,
  log: () => {},
  warn: () => {},
  errorLog: () => {}
};

// ─── Fuseau horaire belge ───────────────────────────────────────────────────

function brusselsParts(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const out = {};
  for (const p of parts) out[p.type] = Number(p.value);
  return out;
}

// Décalage (en minutes) entre UTC et l'heure belge à un instant donné.
function brusselsOffsetMinutes(date) {
  const p = brusselsParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// Convertit une date/heure belge (y, mois, jour, heure) en instant UTC.
function brusselsToInstant(year, month, day, hour) {
  const guess = Date.UTC(year, month - 1, day, hour, 0, 0);
  const off1 = brusselsOffsetMinutes(new Date(guess));
  const candidate = guess - off1 * 60000;
  const off2 = brusselsOffsetMinutes(new Date(candidate));
  return new Date(guess - off2 * 60000);
}

// Prochain H:00 belge strictement après « from ».
function nextBrusselsStart(hour, from = new Date()) {
  const p = brusselsParts(from);
  const today = brusselsToInstant(p.year, p.month, p.day, hour);
  if (today.getTime() > from.getTime()) return today;
  const tomorrow = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return brusselsToInstant(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), hour);
}

const unix = (date) => Math.floor(date.getTime() / 1000);

// ─── Base ───────────────────────────────────────────────────────────────────

async function listConfigs() {
  const { data, error } = await state.sb.from('prescup_config').select('*');
  if (error) throw error;
  return data || [];
}

// ─── Annonce ────────────────────────────────────────────────────────────────

// Champs de l'embed bracket : maps à H-30 min, check-in à H-1 (par rapport au début).
function scheduleFields(start) {
  const mapsAt = new Date(start.getTime() - MAPS_BEFORE_MS);
  const checkinAt = new Date(start.getTime() - CHECKIN_BEFORE_MS);
  return [
    { name: '<:map_maker_icon:1584852221642805359> Maps sent', value: `<t:${unix(mapsAt)}:R> (<t:${unix(mapsAt)}:t>)`, inline: true },
    { name: '<:icon_quest:1584856936871108631> Check-in starts', value: `<t:${unix(checkinAt)}:R> (<t:${unix(checkinAt)}:t>)`, inline: true }
  ];
}

// Heure de début du prochain tournoi (d'après /setup tournament), ou dans 4 h si pas configuré.
async function nextStartFor(guildId) {
  const { data, error } = await state.sb.from('prescup_config').select('start_hour').eq('guild_id', guildId).maybeSingle();
  if (error) throw error;
  if (!data) return new Date(Date.now() + 4 * 60 * 60 * 1000);
  return nextBrusselsStart(data.start_hour, new Date());
}

async function announce(cfg, start) {
  const guild = await state.client.guilds.fetch(cfg.guild_id);
  const channel = await state.client.channels.fetch(cfg.channel_id);
  const roles = await guild.roles.fetch();
  const role = roles.find((r) => r.name === PING_ROLE_NAME) ?? null;
  if (!role) state.warn(`Prescup: rôle « ${PING_ROLE_NAME} » introuvable, annonce sans ping.`);

  const embed = new EmbedBuilder()
    .setDescription(`# PRISSCUP <:info:1584843422102065162>\nThe tournament starts <t:${unix(start)}:t> (<t:${unix(start)}:R>).\nThe bracket is drawn at start time, with the teams that checked in.`)
    .setColor(0xffc440)
    .addFields(scheduleFields(start));
  const image = await announcementImage(cfg.guild_id);
  if (image.imageRef) embed.setImage(image.imageRef);

  await channel.send({
    content: role ? `||<@&${role.id}>||` : null, // ping en spoiler
    embeds: [embed],
    files: image.files,
    allowedMentions: { roles: role ? [role.id] : [] }
  });
  state.log(`[Prescup] Annonce envoyée pour ${start.toISOString()} (guild ${cfg.guild_id}).`);
}

// Image des annonces check-in et maps : celle de /setup tournament si fournie,
// sinon l'image du salon d'inscription (/registration).
async function announcementImage(guildId) {
  const { data: cfg, error } = await state.sb.from('prescup_config').select('image_base64').eq('guild_id', guildId).maybeSingle();
  if (error) throw error;
  if (cfg?.image_base64) {
    const file = new AttachmentBuilder(Buffer.from(cfg.image_base64, 'base64'), { name: 'setup.png' });
    return { files: [file], imageRef: 'attachment://setup.png' };
  }
  const { data: reg, error: regError } = await state.sb.from('registration_channels').select('image_url').eq('guild_id', guildId).limit(1).maybeSingle();
  if (regError) throw regError;
  if (reg?.image_url) return { files: [], imageRef: reg.image_url };
  return { files: [], imageRef: null };
}

// Max d'équipes choisi avec /registration (16 par défaut).
async function bracketSize(guildId) {
  const { data, error } = await state.sb.from('registration_channels').select('*').eq('guild_id', guildId).limit(1).maybeSingle();
  if (error) throw error;
  return data?.max_teams || 16;
}

async function postMaps(cfg) {
  const guild = await state.client.guilds.fetch(cfg.guild_id);
  const channel = await state.client.channels.fetch(cfg.channel_id);
  const role = await findTournamentPingRole(guild);
  if (!role) state.warn(`Prescup: rôle « ${PING_ROLE_NAME} » introuvable, maps sans ping.`);
  const image = await announcementImage(cfg.guild_id);
  const payload = buildMapsPayload(role?.id, image.imageRef, new Date(), await bracketSize(cfg.guild_id));
  const reminder = `# ⚠️ N'OUBLIE PAS LE CHECK-IN !\n`;
  const msg = await channel.send({
    content: reminder + (payload.content || ''),
    embeds: payload.embeds,
    files: image.files,
    allowedMentions: { roles: role ? [role.id] : [] }
  });
  await msg.react('✅').catch((err) => state.warn('Prescup: réaction ✅ impossible:', err?.message || err));
  state.log(`[Prescup] Maps envoyées (guild ${cfg.guild_id}).`);
}

// Un tick par minute. Chaque étape ne part qu'une fois par tournoi :
//   S-4h : bracket + ping, S-1h : check-in, S-30min : maps + ping.
async function tick() {
  // PRESCUP_AUTO=off : ni annonce, ni check-in, ni maps automatiques (le panneau /tournoi reste utilisable)
  if (String(process.env.PRESCUP_AUTO || '').toLowerCase() === 'off') return;
  const now = new Date();
  for (const cfg of await listConfigs()) {
    if (sandbox.isSandbox(cfg.guild_id)) continue; // serveur de test : boutons uniquement
    const start = nextBrusselsStart(cfg.start_hour, now);
    const sameStart = (value) => value && new Date(value).getTime() === start.getTime();
    // Chaque étape a son propre try : une erreur (ex. annonce impossible) ne bloque pas les suivantes.
    const step = async (name, fn) => {
      try {
        await fn();
      } catch (err) {
        state.errorLog(`Prescup ${name} failed:`, err?.message || err);
      }
    };

    await step('annonce', async () => {
      const announceAt = new Date(start.getTime() - ANNOUNCE_BEFORE_MS);
      if (now >= announceAt && new Date(cfg.setup_at) <= announceAt && !sameStart(cfg.last_announced_start)) {
        await announce(cfg, start);
        const { error } = await state.sb.from('prescup_config').update({ last_announced_start: start.toISOString() }).eq('guild_id', cfg.guild_id);
        if (error) throw error;
      }
    });

    // H-1 : ouverture du check-in (le bracket est tiré à l'heure du tournoi).
    await step('check-in', async () => {
      if (now >= new Date(start.getTime() - CHECKIN_BEFORE_MS)) {
        // require ici : tournament.js charge déjà ce module
        await require('./tournament').prepare(cfg, start);
      }
    });

    await step('maps', async () => {
      const mapsAt = new Date(start.getTime() - MAPS_BEFORE_MS);
      if (now >= mapsAt && new Date(cfg.setup_at) <= mapsAt && !sameStart(cfg.last_maps_start)) {
        await postMaps(cfg);
        const { error } = await state.sb.from('prescup_config').update({ last_maps_start: start.toISOString() }).eq('guild_id', cfg.guild_id);
        if (error) throw error;
      }
    });
  }
}

// ─── Commande /setup tournament ────────────────────────────────────────────────

async function handleSetupSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  const sub = interaction.options.getSubcommand();
  if (sub !== 'tournament') {
    await interaction.reply({ content: '❌ Sous-commande inconnue.', ...ephemeral });
    return;
  }

  const hour = interaction.options.getInteger('hour', true);
  const image = interaction.options.getAttachment('image');
  const edition = interaction.options.getInteger('edition');
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    await interaction.reply({ content: '❌ L\'heure doit être un entier entre 0 et 23 (heure belge).', ...ephemeral });
    return;
  }

  let imageBase64 = null;
  if (image) {
    if (!image.contentType?.startsWith('image/')) {
      await interaction.reply({ content: '❌ Le fichier doit être une image.', ...ephemeral });
      return;
    }
    if (image.size > 5 * 1024 * 1024) {
      await interaction.reply({ content: '❌ Image trop lourde (5 Mo max).', ...ephemeral });
      return;
    }
  }

  await interaction.deferReply(ephemeral);
  try {
    if (image) {
      const res = await fetch(image.url);
      if (!res.ok) throw new Error(`téléchargement de l'image impossible (HTTP ${res.status}).`);
      imageBase64 = Buffer.from(await res.arrayBuffer()).toString('base64');
    }
    const results = interaction.options.getChannel('results');
    const row = {
      guild_id: interaction.guildId,
      channel_id: interaction.channelId,
      start_hour: hour,
      setup_at: new Date().toISOString(),
      last_announced_start: null,
      last_maps_start: null
    };
    // Sans nouvelle image, on garde celle déjà enregistrée (colonne non envoyée).
    if (imageBase64) row.image_base64 = imageBase64;
    if (edition !== null) row.edition = edition;
    // Sans choix, on garde le salon de résultats déjà enregistré.
    if (results) row.results_channel_id = results.id;
    const { error } = await state.sb.from('prescup_config').upsert(
      row,
      { onConflict: 'guild_id' }
    );
    if (error) throw error;

    const start = nextBrusselsStart(hour, new Date());
    const announceAt = new Date(start.getTime() - ANNOUNCE_BEFORE_MS);
    // Relecture du numéro réellement enregistré, pour repérer une erreur avant le tournoi.
    const saved = await state.sb.from('prescup_config').select('edition').eq('guild_id', interaction.guildId).maybeSingle();
    if (saved.error) throw saved.error;

    await interaction.editReply({
      content:
        `✅ Tournoi réglé sur ${String(hour).padStart(2, '0')}:00 (heure belge) dans ce salon.\n` +
        `Prochain tournoi : <t:${unix(start)}:F>\n` +
        `Numéro de l'édition : #${saved.data?.edition || 1}\n` +
        `Annonce du tournoi : <t:${unix(announceAt)}:F>`
    });
  } catch (err) {
    state.errorLog('/setup tournament failed:', err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}` });
  }
}

// ─── Branchement ────────────────────────────────────────────────────────────

function attach({ client, supabase, log, warn, errorLog }) {
  state.client = client;
  state.sb = supabase;
  state.log = log || state.log;
  state.warn = warn || state.warn;
  state.errorLog = errorLog || state.errorLog;

  const timer = setInterval(() => { tick().catch((err) => state.errorLog('Prescup tick:', err?.message || err)); }, TICK_MS);
  if (timer.unref) timer.unref();
  state.log('[Prescup] Planificateur démarré.');
}

const slashCommands = [
  {
    name: 'setup',
    description: 'Configure les paramètres du tournoi',
    dm_permission: false,
    default_member_permissions: String(PermissionsBitField.Flags.ManageGuild),
    options: [
      {
        name: 'tournament',
        description: 'Règle l\'heure du Daily PrissCup dans ce salon (heure belge)',
        type: ApplicationCommandOptionType.Subcommand,
        options: [
          {
            name: 'hour',
            description: 'Heure de début en heure belge, entre 0 et 23 (ex. 20 pour 20h)',
            type: ApplicationCommandOptionType.Integer,
            required: true,
            min_value: 0,
            max_value: 23
          },
          {
            name: 'results',
            description: 'Salon où publier l\'annonce du vainqueur',
            type: ApplicationCommandOptionType.Channel,
            channel_types: [0, 5], // texte ou annonces
            required: false
          },
          {
            name: 'image',
            description: 'Image des annonces (facultatif, sinon celle de /registration)',
            type: ApplicationCommandOptionType.Attachment,
            required: false
          },
          {
            name: 'edition',
            description: 'Numéro du prochain Daily PrissCup (ex. 5)',
            type: ApplicationCommandOptionType.Integer,
            required: false,
            min_value: 1
          }
        ]
      }
    ]
  }
];

module.exports = {
  postMaps,
  slashCommands,
  attach,
  handleSetupSlash,
  nextBrusselsStart,
  brusselsToInstant,
  announcementImage,
  scheduleFields,
  nextStartFor,
  announce,
  bracketSize
};
