'use strict';

require('../ensure-fetch');
const ws = require('ws');
global.WebSocket = ws;
const {
  ActionRowBuilder,
  ApplicationCommandOptionType,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  ModalBuilder,
  Partials,
  PermissionsBitField,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const { createClient } = require('@supabase/supabase-js');
const predictions = require('./predictions');
const draft = require('./draft');
const { analyzeEndScreen } = require('./gemini-endscreen');
const screentest = require('./screentest');
const pltest = require('./pltest');
const { createPerformanceStores } = require('./performance-store');
const seasonSystem = require('./season-system');
const bracketPredictions = require('./bracket-predictions');
const { slashCommandsData, handleTournamentInteractions } = require('./tournamentSystem');
const {
  isStaffKind,
  fetchStaffRanking,
  fetchStaffDescription,
  buildStaffEmbed,
  buildStaffTierEmbed,
  buildStaffSlashCommands
} = require('./staff-leaderboard');
const tournamentPredictions = require('./tournament-predictions');
const prissPredictions = require('./priss-predictions');
const {
  initTierLeaderboard,
  refreshDiscordNames,
  sendOrUpdateTierLeaderboardEmbed,
  TOP100_BUTTON_IDS
} = require('./tier-leaderboard');
const {
  initWorldCountryLeaderboard,
  sendOrUpdateWorldLeaderboardEmbed,
  setFetchSiteTierLeaderboard
} = require('./world-country-leaderboard');
const { initCountryRoles } = require('./country-roles');
const { buildAdminSlashCommands } = require('./commands/admin-slash-commands');
const { createTierAchievements } = require('./tier-achievements');
const tournamentPoints = require('./tournament-points');
const registration = require('./registration');
const prescup = require('./prescup');
const testflow = require('./testflow');
const tournament = require('./tournament');
const sandbox = require('./sandbox');
const roles = require('./roles');
const { sendWelcomeDM } = require('./welcome');
const {
  buildSeasonStartEmbed,
  buildSeasonLeaderboardEmbed,
  buildSeasonPlayerProfileEmbed
} = require('./season-embeds');
const fs = require('fs/promises');
const path = require('path');

const {
  LOG_PREFIX,
  DRAFT_RESULTS_PATH,
  TEAM_SIZE,
  MATCH_SIZE,
  DEFAULT_ELO,
  ELO_DIVISOR,
  TIER_SYNC_INTERVAL_MS,
  MIN_VOTES_TO_RESOLVE,
  MAP_CHOICES_COUNT,
  DODGE_VOTES_REQUIRED,
  DODGE_ELO_PENALTY,
  DODGE_QUEUE_LOCK_MS,
  ROOM_TIER_ORDER,
  BEST_OF_VALUES,
  DEFAULT_MATCH_BEST_OF,
  MAX_MATCHMAKING_MAJOR_RANK_GAP,
  PL_QUEUE_CHANNEL_ID,
  PL_MATCH_TIMEOUT_MS,
  SIMPLE_LOBBY_CHANNEL_ID,
  SIMPLE_LOBBY_SIZE,
  SIMPLE_LOBBY_TEAM_SIZE,
  PRISSCUP_ANNOUNCE_CHANNEL_ID,
  PRISSCUP_EVENT_URL,
  PRISSCUP_EVENT_NAME,
  RANK_UP_CHANNEL_ID,
  PRISSCUP_TEAM_BADGES,
  DISCORD_BOT_TOKEN,
  DISCORD_GUILD_ID,
  SUPABASE_URL,
  SUPABASE_KEY,
  SITE_BASE_URL,
  TROPHY_EMOJI,
  MATCH_CHANNEL_ID,
  LOG_CHANNEL_ID,
  PING_ROLE_ID,
  UNKNOWN_PING_ROLE_NAME,
  PL_ADMIN_ROLE_ID,
  SECONDARY_PL_ADMIN_ROLE_ID,
  PL_PLAYER_ROLE_ID,
  PL_ROLE_CHANNEL_ID,
  PL_LEADERBOARD_PAGE_SIZE,
  ROLE_TIER_S,
  ROLE_TIER_A,
  ROLE_TIER_B,
  ROLE_TIER_C,
  ROLE_TIER_D,
  ROLE_TIER_E,
  ELO_RANK_ROLE_IDS,
  PUBLIC_TIER_COLORS,
  VOLATILITY_MULTIPLIERS,
  MAX_STREAK_K_BONUS,
  MAX_WINSTREAK_ELO_BONUS,
  RANK_THRESHOLDS,
  ELO_RANKS,
  TEAMS,
} = require('./config/constants');
const {
  computeTierBoundaries,
  getTierByRank,
  normalizeRating,
  getEloRankByRating,
  getTierLabelByRank,
  formatTierEmoji,
  formatEloRankLabel,
  formatEloRankEmoji,
  getNextEloRank,
  getEloMajorRankLevel,
  getRankRoleKeyByRating,
  setHeavenCutoff
} = require('./utils/ranking');
const { createLogger } = require('./utils/logger');
const { isMissingShieldColumnError, pickRandomMaps } = require('./utils/maps');
const { parseDurationToMs, formatDurationMinutes, formatDiscordTimestamp } = require('./utils/time');
const { resolveCountry } = require('./utils/countries');

const { log, warn, errorLog } = createLogger(LOG_PREFIX);
const queueStatusMessages = new Map();
const prisscupData = {
  messageIdByGuild: {}
};
// Clé = userId (et non plus channelId) : chaque joueur a sa propre draft,
// envoyée en DM, ce qui permet à plusieurs personnes de drafter en simultané
// sans se marcher dessus.
const draftSessions = new Map();
// Sessions de draft en attente de sélection de map (avant la création réelle
// de la session de draft / phase de bans). Clé = userId.
const draftMapPending = new Map();

// Récupère (ou crée) le canal DM de l'utilisateur. Tout le flow de draft
// (sélection de map, bans, picks, résultats) se déroule désormais en privé.
async function getDraftDMChannel(user) {
  return user.dmChannel || (await user.createDM());
}

const GAME_MODES = [
  {
    key: 'gemgrab',
    label: 'Gem Grab',
    emoji: '<:GemGrab:1436473738765008976>',
    maps: ['Hard Rock Mine', 'Undermine', 'Double swoosh', 'Gem fort']
  },
  {
    key: 'brawlball',
    label: 'Brawlball',
    emoji: '<:Brawlball:1436473735573143562>',
    maps: ['Triple dribble', 'Sneaky Fields', 'Pinball Dreams', 'Center Stage', 'Backyard Bowl']
  },
  {
    key: 'bounty',
    label: 'Bounty',
    emoji: '<:Bounty:1436473727519948962>',
    maps: ['Shooting Star', 'Hideout', 'Dry Season', 'Layer Cake', 'Snake Prairie']
  },
  {
    key: 'heist',
    label: 'Heist',
    emoji: '<:Heist:1436473730812481546>',
    maps: ['Bridge Too Far', 'Safe Zone', 'Pit Stop', 'Kaboom Canyon', 'Hot Potato']
  },
  {
    key: 'hotzone',
    label: 'Hot Zone',
    emoji: '<:HotZone:1436473698491175137>',
    maps: ['Open Business', 'Ring of fire', 'Dueling beetles', 'Parallel Plays']
  },
  {
    key: 'knockout',
    label: 'Knock Out',
    emoji: '<:KnockOut:1436473703083937914>',
    maps: ["Belle's Rock", 'Goldarm Gulch', 'Out in the open', 'Flaring Phoenix']
  }
];

function getGameMode(modeKey) {
  return GAME_MODES.find((m) => m.key === modeKey) || null;
}

function buildModeSelectRow(userId) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`draft_mode_select:${userId}`)
    .setPlaceholder('Pick a game mode')
    .addOptions(
      GAME_MODES.map((mode) => ({
        label: mode.label,
        value: mode.key
      }))
    );
  return new ActionRowBuilder().addComponents(select);
}

function buildMapSelectRow(userId, modeKey) {
  const mode = getGameMode(modeKey);
  if (!mode) return null;
  const select = new StringSelectMenuBuilder()
    .setCustomId(`draft_map_select:${userId}:${modeKey}`)
    .setPlaceholder(`Pick a map (${mode.label})`)
    .addOptions(
      mode.maps.map((mapName) => ({
        label: mapName,
        value: mapName
      }))
    );
  return new ActionRowBuilder().addComponents(select);
}

function formatModeAndMap(session) {
  const mode = session?.map ? getGameMode(session.map.mode) : null;
  if (!mode || !session.map?.name) return null;
  return `${mode.emoji} **${mode.label}** — ${session.map.name}`;
}

// Recherche une map par nom approximatif (insensible à la casse/ponctuation) à travers
// tous les modes de jeu. Utilisé par !meta pour laisser taper juste un bout du nom.
function normalizeMapQuery(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findMapEntry(query) {
  const normalizedQuery = normalizeMapQuery(query);
  if (!normalizedQuery) return null;

  for (const mode of GAME_MODES) {
    for (const mapName of mode.maps) {
      if (normalizeMapQuery(mapName) === normalizedQuery) {
        return { mode, mapName };
      }
    }
  }
  // Repli : correspondance partielle si aucune correspondance exacte.
  for (const mode of GAME_MODES) {
    for (const mapName of mode.maps) {
      if (normalizeMapQuery(mapName).includes(normalizedQuery) || normalizedQuery.includes(normalizeMapQuery(mapName))) {
        return { mode, mapName };
      }
    }
  }
  return null;
}

function listAllMapsText() {
  return GAME_MODES
    .map((mode) => `${mode.emoji} **${mode.label}**: ${mode.maps.join(', ')}`)
    .join('\n');
}

const simpleLobbyQueues = new Map();

function isSimpleLobbyChannel(message) {
  return Boolean(SIMPLE_LOBBY_CHANNEL_ID && message.channelId === SIMPLE_LOBBY_CHANNEL_ID);
}

function isSimpleLobbyEnabled() {
  return Boolean(SIMPLE_LOBBY_CHANNEL_ID || !PL_QUEUE_CHANNEL_ID);
}

function shouldUseSimpleLobby(message) {
  if (!message?.guild || message.guild.id !== DISCORD_GUILD_ID) {
    return false;
  }

  if (isSimpleLobbyChannel(message)) {
    return true;
  }

  if (SIMPLE_LOBBY_CHANNEL_ID) {
    return false;
  }

  return !PL_QUEUE_CHANNEL_ID;
}

function getSimpleLobbyTeamSize() {
  if (SIMPLE_LOBBY_TEAM_SIZE * 2 === SIMPLE_LOBBY_SIZE) {
    return SIMPLE_LOBBY_TEAM_SIZE;
  }

  return Math.floor(SIMPLE_LOBBY_SIZE / 2);
}

function getSimpleLobbyQueue(guildId) {
  if (!guildId) {
    return [];
  }

  if (!simpleLobbyQueues.has(guildId)) {
    simpleLobbyQueues.set(guildId, []);
  }

  return simpleLobbyQueues.get(guildId);
}

function shufflePlayers(players) {
  const shuffled = [...players];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }

  return shuffled;
}

// Annulation et dodge : au moins 2 voix dans CHAQUE équipe, pour qu'un trio et un complice ne suffisent pas
const VOTES_PER_TEAM = 2;
function hasVotesFromBothTeams(state, voteSet) {
  return [state.teams.blue, state.teams.red].every((team) =>
    team.filter((player) => voteSet.has(player.discordId.toString())).length >= Math.min(VOTES_PER_TEAM, team.length)
  );
}

function getVotesRequired(state = null) {
  const participantCount = state?.participants?.size;
  if (!participantCount || Number.isNaN(participantCount)) {
    return MIN_VOTES_TO_RESOLVE;
  }

  return Math.max(1, Math.min(participantCount, MIN_VOTES_TO_RESOLVE));
}

if (!DISCORD_BOT_TOKEN) {
  throw new Error('DISCORD_BOT_TOKEN is not set.');
}

if (!DISCORD_GUILD_ID) {
  throw new Error('DISCORD_GUILD_ID is not set.');
}

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error('Supabase configuration is incomplete. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false }
});
global.supabase = supabase;
const tierAchievements = createTierAchievements({ supabase });
const performanceStores = createPerformanceStores({
  supabase,
  logger: {
    info: (...args) => log(...args),
    warn: (...args) => warn(...args),
    error: (...args) => errorLog(...args)
  }
});

function createSupabaseClient() {
  return supabase;
}

async function verifySupabaseConnection() {
  try {
    log('Testing Supabase connectivity...');
    const { error } = await supabase.from('players').select('id').limit(1);
    if (error) {
      throw error;
    }
    log('Supabase connection verified.');
  } catch (err) {
    errorLog('Supabase connection check failed:', err);
    throw err;
  }
}

const tierRoleMap = {
  S: ROLE_TIER_S,
  A: ROLE_TIER_A,
  B: ROLE_TIER_B,
  C: ROLE_TIER_C,
  D: ROLE_TIER_D,
  E: ROLE_TIER_E
};

function getMemberTier(member) {
  const roleCache = member?.roles?.cache;
  if (!roleCache) {
    return null;
  }

  for (let index = ROOM_TIER_ORDER.length - 1; index >= 0; index -= 1) {
    const tier = ROOM_TIER_ORDER[index];
    const roleId = tierRoleMap[tier];
    if (roleId && roleCache.has(roleId)) {
      return tier;
    }
  }

  return null;
}

const missingRoles = Object.entries(tierRoleMap)
  .filter(([, roleId]) => !roleId)
  .map(([tier]) => tier);

if (missingRoles.length) {
  console.warn(`${LOG_PREFIX} Missing role IDs for tiers: ${missingRoles.join(', ')}.`);
}

let client = null;
let guild = null;
let matchChannel = null;
let logChannel = null;
let plQueueChannel = null;
let tierSyncInterval = null;
let heavenSyncInterval = null;
let queueExpiryInterval = null;
let disputeReminderInterval = null;
let botStarted = false;
let supportsShieldColumns = true;

const QUEUE_CONFIGS = [{ maxEloDifference: null }];
const QUEUE_COUNT = QUEUE_CONFIGS.length;
const matchQueues = Array.from({ length: QUEUE_COUNT }, () => []);
const queueEntries = new Map();
const { renderQueueCard, renderQueueStill, cachedQueueCard, renderMatchCard, renderProfileCard, renderResultsCard } = require('./queue-card');
const athPortraits = require('./ath-portraits');
const { renderRanksPathPng } = require('./ranks-path');
const ascension = require('./ascension');
const ascensionUi = require('./ascension-discord');
const { verifyScreen } = require('./match-result');
const antiWintrade = require('./anti-wintrade');
const { archiveThread } = require('./match-transcript');
const { createContest } = require('./result-contest');
const { dodgeRequest, createDodgeReview } = require('./dodge-review');
const { currentStats } = require('./player-stats');
const resultContest = createContest({
  getMatch: (matchId) => activeMatches.get(matchId),
  persist: (state) => persistMatch(state),
  apply: (state, claim) => applyClaim(state, claim),
  log: (content) => sendLogMessage(content),
  onError: (...args) => errorLog(...args)
});
const { serializeMatch, reviveMatch } = require('./match-persistence');
const { createHash } = require('crypto');
const { MAP_POOL } = require('./maps');
const athRegister = require('./ath-register');
const athRating = require('./ath-rating');
const draftingPlayers = new Set(); // joueurs en cours de draft
const activeMatches = new Map();
const pendingRoomForms = new Map();
const customRooms = new Map();
const pendingPrisscupTeams = new Map();
const dodgeQueueLocks = new Map();
const plJoinBanLocks = new Map();
const plQueueJoinLocks = new Set();
const matchResolutionLocks = new Set();

// ===== PL Queue System START =====
const DEFAULT_PL_DATA = {
  queueMessageIdByGuild: {}
};

let plData = { ...DEFAULT_PL_DATA };

// === RUNTIME PL QUEUE (Supabase) ===
const plQueueCache = new Map();
const plSecondaryQueueCache = new Map();
// Table runtime_pl_queue expected columns:
// guild_id (text), user_id (text), joined_at (timestamptz)

// === RUNTIME ACTIVE MATCHES (Supabase) ===
const runtimeActiveMatchesCache = new Map();
const plMatchTimers = new Map();
// Table runtime_active_matches expected columns:
// message_id (text, PK), guild_id (text), players (jsonb), is_pl (boolean), status (text), created_at (timestamptz), timeout_at (timestamptz)

async function ensurePLQueueChannel(guildContext) {
  if (plQueueChannel && plQueueChannel.id === PL_QUEUE_CHANNEL_ID) {
    return plQueueChannel;
  }

  if (!guildContext?.channels?.fetch) {
    return plQueueChannel;
  }

  try {
    const fetched = await guildContext.channels.fetch(PL_QUEUE_CHANNEL_ID);
    if (fetched?.isTextBased()) {
      plQueueChannel = fetched;
    }
  } catch (err) {
    warn('Unable to fetch PL queue channel dynamically:', err?.message || err);
  }

  return plQueueChannel;
}

function getPLQueue(guildId) {
  if (!plQueueCache.has(guildId)) {
    plQueueCache.set(guildId, []);
  }
  return plQueueCache.get(guildId);
}

function getSecondaryPLQueue(guildId) {
  if (!plSecondaryQueueCache.has(guildId)) {
    plSecondaryQueueCache.set(guildId, []);
  }
  return plSecondaryQueueCache.get(guildId);
}

function getPLQueueByIndex(guildId, queueIndex = 1) {
  return queueIndex === 2 ? getSecondaryPLQueue(guildId) : getPLQueue(guildId);
}

async function ensureRuntimePlQueueLoaded(guildId) {
  if (!guildId) {
    return [];
  }

  if (!plQueueCache.has(guildId)) {
    await loadRuntimePlQueue(guildId);
  }

  return getPLQueue(guildId);
}

function isInPLQueue(guildId, userId) {
  const primaryQueue = getPLQueue(guildId);
  const secondaryQueue = getSecondaryPLQueue(guildId);
  return primaryQueue.includes(userId) || secondaryQueue.includes(userId);
}

function addToSecondaryPlQueue(guildId, userId) {
  const queue = getSecondaryPLQueue(guildId);
  if (queue.includes(userId)) {
    return { added: false, reason: 'already' };
  }

  queue.push(userId);
  plSecondaryQueueCache.set(guildId, queue);
  return { added: true, queueIndex: 2 };
}

function removeFromSecondaryPlQueue(guildId, userId) {
  const queue = getSecondaryPLQueue(guildId);
  const index = queue.indexOf(userId);

  if (index === -1) {
    return { removed: false };
  }

  queue.splice(index, 1);
  plSecondaryQueueCache.set(guildId, queue);
  return { removed: true, queueIndex: 2 };
}

async function loadRuntimePlQueue(guildId) {
  const { data, error } = await supabase
    .from('runtime_pl_queue')
    .select('user_id')
    .eq('guild_id', guildId)
    .order('joined_at', { ascending: true });

  if (error) {
    warn('Unable to load runtime PL queue:', error.message);
    plQueueCache.set(guildId, getPLQueue(guildId));
    return getPLQueue(guildId);
  }

  const queue = (data || []).map((row) => row.user_id);
  plQueueCache.set(guildId, queue);
  return queue;
}

async function addToRuntimePlQueue(guildId, userId) {
  const queue = getPLQueue(guildId);
  if (queue.includes(userId)) {
    return { added: false, reason: 'already' };
  }

  const { error } = await supabase
    .from('runtime_pl_queue')
    .insert({ guild_id: guildId, user_id: userId, joined_at: new Date().toISOString() });

  if (error) {
    errorLog('Unable to add player to runtime PL queue:', error.message);
    return { added: false, reason: 'error' };
  }

  queue.push(userId);
  plQueueCache.set(guildId, queue);
  return { added: true };
}

async function removeFromRuntimePlQueue(guildId, userId) {
  const queue = getPLQueue(guildId);
  const index = queue.indexOf(userId);

  if (index === -1) {
    return { removed: false };
  }

  const { error } = await supabase
    .from('runtime_pl_queue')
    .delete()
    .eq('guild_id', guildId)
    .eq('user_id', userId);

  if (error) {
    errorLog('Unable to remove player from runtime PL queue:', error.message);
    return { removed: false, reason: 'error' };
  }

  queue.splice(index, 1);
  plQueueCache.set(guildId, queue);
  return { removed: true };
}

async function removePlayersFromRuntimePlQueue(guildId, userIds = []) {
  const queue = getPLQueue(guildId);
  const remaining = queue.filter((id) => !userIds.includes(id));

  // Le cache mémoire est déjà considéré comme "vrai" par l'appelant (queue.splice
  // a lieu avant cet appel dans processSinglePLQueue) : ces joueurs sont déjà
  // engagés dans un match. On DOIT donc réussir à les retirer de la table
  // runtime_pl_queue, sinon ils réapparaîtront comme "en file" au prochain
  // redémarrage alors qu'ils jouent déjà. On retry une fois avant d'abandonner.
  const attemptDelete = () =>
    supabase.from('runtime_pl_queue').delete().eq('guild_id', guildId).in('user_id', userIds);

  let { error } = await attemptDelete();

  if (error) {
    warn('Échec suppression PL queue (tentative 1), retry:', error.message);
    ({ error } = await attemptDelete());
  }

  if (error) {
    // Échec persistant : on log en critique avec tout le contexte nécessaire
    // pour un nettoyage manuel de la table runtime_pl_queue, plutôt que de
    // masquer le problème en mettant simplement à jour le cache.
    errorLog(
      `[PL QUEUE DESYNC] Impossible de retirer ${userIds.join(', ')} (guild ${guildId}) de runtime_pl_queue après 2 tentatives. ` +
        `Ces joueurs sont déjà en match mais restent en base — nettoyage manuel requis. Erreur:`,
      error.message
    );
  }

  plQueueCache.set(guildId, remaining);
  return { remaining, dbSynced: !error };
}

async function clearRuntimePlQueue(guildId) {
  await ensureRuntimePlQueueLoaded(guildId);
  const { error } = await supabase.from('runtime_pl_queue').delete().eq('guild_id', guildId);
  if (error) {
    errorLog('Unable to clear runtime PL queue:', error.message);
    return false;
  }

  plQueueCache.set(guildId, []);
  plSecondaryQueueCache.set(guildId, []);
  return true;
}

async function requeueRuntimePlPlayers(guildId, userIds = []) {
  if (!guildId || !userIds?.length) {
    return getPLQueue(guildId);
  }

  const queue = getPLQueue(guildId);
  const toRequeue = userIds.filter((id) => !queue.includes(id));

  if (!toRequeue.length) {
    return queue;
  }

  const rows = toRequeue.map((id) => ({
    guild_id: guildId,
    user_id: id,
    joined_at: new Date().toISOString()
  }));

  // FIX : On utilise UPSERT au lieu de INSERT pour éviter les doublons
  const { error } = await supabase
    .from('runtime_pl_queue')
    .upsert(rows, {
      onConflict: 'guild_id,user_id',
      ignoreDuplicates: false
    });

  if (error) {
    errorLog('Unable to requeue runtime PL players:', error.message);
    return queue;
  }

  const updated = [...queue, ...toRequeue];
  plQueueCache.set(guildId, updated);
  return updated;
}

async function getRuntimeMatchRecord(messageId) {
  if (runtimeActiveMatchesCache.has(messageId)) {
    return runtimeActiveMatchesCache.get(messageId);
  }

  const { data, error } = await supabase
    .from('runtime_active_matches')
    .select('*')
    .eq('message_id', messageId)
    .single();

  if (error) {
    warn('Unable to fetch runtime match record:', error.message);
    return null;
  }

  runtimeActiveMatchesCache.set(messageId, data);
  return data;
}

async function saveRuntimeActiveMatch(record) {
  const payload = {
    message_id: record.message_id,
    guild_id: record.guild_id,
    players: record.players,
    is_pl: record.is_pl,
    status: record.status || 'pending',
    created_at: record.created_at || new Date().toISOString(),
    timeout_at: record.timeout_at || null
  };

  const { error } = await supabase.from('runtime_active_matches').upsert(payload);

  if (error) {
    errorLog('Unable to persist runtime active match:', error.message);
    return null;
  }

  runtimeActiveMatchesCache.set(record.message_id, payload);
  return payload;
}

async function updateRuntimeActiveMatchStatus(messageId, status, extras = {}) {
  const attemptUpdate = () =>
    supabase.from('runtime_active_matches').update({ status, ...extras }).eq('message_id', messageId);

  let { error } = await attemptUpdate();

  if (error) {
    warn(`Échec update statut match ${messageId} -> ${status} (tentative 1), retry:`, error.message);
    ({ error } = await attemptUpdate());
  }

  if (error) {
    // Échec persistant : la ligne reste "pending" en base alors que le match
    // est déjà terminé côté Discord (thread/rôle nettoyés, message envoyé).
    // Au redémarrage, loadPendingRuntimeMatches rechargerait ce match comme
    // actif et retenterait un traitement sur des ressources déjà supprimées.
    // On log en critique pour correction manuelle de la table
    // runtime_active_matches, et on met quand même à jour le cache local
    // pour que LE PROCESS EN COURS ne retraite pas ce match deux fois.
    errorLog(
      `[MATCH STATUS DESYNC] Impossible de passer le match ${messageId} à "${status}" en base après 2 tentatives. ` +
        `La ligne runtime_active_matches reste "pending" — correction manuelle requise. Erreur:`,
      error.message
    );
  }

  if (status === 'resolved' || status === 'timeout') {
    runtimeActiveMatchesCache.delete(messageId);
  } else {
    const cached = runtimeActiveMatchesCache.get(messageId) || {};
    runtimeActiveMatchesCache.set(messageId, { ...cached, status, ...extras });
  }

  return true;
}

async function loadPendingRuntimeMatches(guildId) {
  if (!guildId) {
    return [];
  }

  const { data, error } = await supabase
    .from('runtime_active_matches')
    .select('*')
    .eq('guild_id', guildId)
    .eq('status', 'pending');

  if (error) {
    warn('Unable to load pending runtime matches:', error.message);
    return [];
  }

  (data || []).forEach((record) => {
    runtimeActiveMatchesCache.set(record.message_id, record);
  });

  return data || [];
}

async function formatPLQueueDetails(queue) {
  let rankingByDiscordId = new Map();
  let totalPlayers = null;
  let playersByDiscordId = new Map();

  // Les deux lookups sont indépendants (l'un ne dépend pas du résultat de
  // l'autre) : on les lance en parallèle plutôt qu'en séquence pour ne pas
  // payer deux allers-retours l'un après l'autre en cas de cache froid.
  const [rankingResult, playersResult] = await Promise.allSettled([
    Promise.resolve().then(() => getSiteRankingMap()),
    Promise.resolve().then(() =>
      queue.length
        ? performanceStores.playerStore.getPlayersByDiscordIds(queue.map((id) => id.toString()))
        : new Map()
    )
  ]);

  if (rankingResult.status === 'fulfilled') {
    rankingByDiscordId = rankingResult.value.rankingByDiscordId;
    totalPlayers = rankingResult.value.totalPlayers;
  } else {
    warn('Unable to load PL rankings:', rankingResult.reason?.message || rankingResult.reason);
  }

  if (playersResult.status === 'fulfilled') {
    playersByDiscordId = playersResult.value;
  } else {
    warn('Unable to load player profiles for PL queue:', playersResult.reason?.message || playersResult.reason);
  }

  const formatLine = (id, index, language) => {
    const profile = playersByDiscordId.get(id?.toString());
    const eloRankInfo = getEloRankByRating(profile?.solo_elo, profile?.honor_gate);
    const eloRankLabel = formatEloRankLabel(eloRankInfo) || (language === LANGUAGE_EN ? 'Unranked' : 'Unranked');
    const rankInfo = rankingByDiscordId.get(id?.toString());
    const rankLabel = rankInfo
      ? language === LANGUAGE_EN
        ? `Rank #${rankInfo.rank}${totalPlayers ? `/${totalPlayers}` : ''}`
        : `Rang #${rankInfo.rank}${totalPlayers ? `/${totalPlayers}` : ''}`
      : language === LANGUAGE_EN
        ? 'Unranked'
        : 'Unranked';

    return `${index + 1}. <@${id}> — ${eloRankLabel} • ${rankLabel}`;
  };

  const buildList = (language) => {
    if (!queue.length) {
      return language === LANGUAGE_EN ? 'No players in queue.' : 'Aucun joueur en file.';
    }

    return queue.map((id, index) => formatLine(id, index, language)).join('\n');
  };

  return {
    fr: buildList(LANGUAGE_FR),
    en: buildList(LANGUAGE_EN)
  };
}

const PL_QUEUE_MSG_CLEANUP_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes
const lastQueueMsgCleanupAtByGuild = new Map();

// Mise à jour de l'embed de file : rendu lourd (Python) faite en arrière-plan.
// Les appels s'enchaînent sans bloquer l'interaction ; plusieurs demandes rapprochées
// se regroupent en un seul rendu, avec l'état le plus récent de la file.
let queueUpdateScheduled = false;
let queueUpdateArgs = null;
let queueUpdateChain = Promise.resolve();

function sendOrUpdateQueueMessage(guildContext, channel) {
  if (!guildContext) return Promise.resolve(null);
  queueUpdateArgs = { guildContext, channel };
  if (!queueUpdateScheduled) {
    queueUpdateScheduled = true;
    queueUpdateChain = queueUpdateChain
      .then(async () => {
        queueUpdateScheduled = false;
        const { guildContext: g, channel: c } = queueUpdateArgs;
        await sendOrUpdateQueueMessageNow(g, c);
      })
      .catch((err) => errorLog('Queue message update failed:', err?.message || err));
  }
  return Promise.resolve(null);
}

async function sendOrUpdateQueueMessageNow(guildContext, channel) {
  if (!guildContext) {
    return null;
  }

  const targetChannel = channel?.isTextBased() ? channel : await ensurePLQueueChannel(guildContext);
  if (!targetChannel?.isTextBased()) {
    return null;
  }

  const primaryQueue = getPLQueueByIndex(guildContext.id, 1);
  const profiles = primaryQueue.length
    ? await performanceStores.playerStore.getPlayersByDiscordIds(primaryQueue.map((id) => id.toString()))
    : new Map();
  const players = await Promise.all(primaryQueue.map((id) => buildCardPlayer(guildContext, id, profiles)));
  const file = { attachment: await renderQueueStill(players, MATCH_SIZE), name: 'queue.png' };

  // Seule l'image de !queue est affichée, couleur ambrée
  const embed = new EmbedBuilder()
    .setColor(0xf5a623)
    .setImage('attachment://queue.png');

  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('pl_queue_join')
        .setLabel('Join queue')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('pl_queue_leave')
        .setLabel('Leave queue')
        .setStyle(ButtonStyle.Secondary)
    )
  ];

  const storedMessageId = plData.queueMessageIdByGuild[guildContext.id];
  let queueMessage = null;

  if (storedMessageId) {
    try {
      queueMessage = await targetChannel.messages.fetch(storedMessageId);
      await queueMessage.edit({ embeds: [embed], components, files: [file], attachments: [] });
    } catch (err) {
      warn('Unable to edit existing PL queue message, creating a new one:', err?.message || err);
      queueMessage = null;
    }
  }

    if (!queueMessage) {
      const botId = client?.user?.id;
      // Le scan des 50 derniers messages + suppression est coûteux en appels
      // Discord. Si l'edit échoue en boucle (message stocké introuvable de
      // façon persistante), on ne le refait pas à CHAQUE appel — sinon un
      // salon actif (beaucoup de join/leave) peut spammer cette opération.
      // On le limite à une fois par fenêtre de cooldown ; les messages
      // périmés seront nettoyés au prochain cycle si ce n'est pas déjà fait.
      const lastCleanupAt = lastQueueMsgCleanupAtByGuild.get(guildContext.id) || 0;
      const cleanupDue = Date.now() - lastCleanupAt > PL_QUEUE_MSG_CLEANUP_COOLDOWN_MS;

    if (botId && cleanupDue) {
      lastQueueMsgCleanupAtByGuild.set(guildContext.id, Date.now());
      try {
        const recentMessages = await targetChannel.messages.fetch({ limit: 50 });
        const staleMessages = recentMessages.filter(
          (message) =>
            message.author.id === botId &&
            message.components?.[0]?.components?.some((c) => c.customId === 'pl_queue_join') &&
            message.id !== storedMessageId
        );

        await Promise.all(Array.from(staleMessages.values()).map((message) => message.delete().catch(() => null)));
      } catch (err) {
        warn('Unable to clean up old PL queue messages:', err?.message || err);
      }
    }

      queueMessage = await targetChannel.send({ embeds: [embed], components, files: [file] });
      plData.queueMessageIdByGuild[guildContext.id] = queueMessage.id;
    }

  return queueMessage;
}


async function getMajorRankLevelForUserInGuild(guildContext, userId) {
  let profile = await fetchPlayerByDiscordId(userId).catch(() => null);

  if (!profile && guildContext) {
    const member = await guildContext.members.fetch(userId).catch(() => null);
    if (member) {
      profile = await getOrCreatePlayer(userId, member.displayName || member.user.username).catch(() => null);
    }
  }

  return getEloMajorRankLevel(profile?.solo_elo);
}

function buildRankGapErrorEmbed() {
  return new EmbedBuilder().setColor(0xef4444).setDescription('Rank gap too high');
}


function buildMissingPLRoleEmbed() {
  return new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle('Registration required')
    .setDescription('Register with `/register` and a screenshot of your profile to play Ascension To Heaven.');
}

async function addWhiteCheckmarkReaction(message) {
  if (!message?.react) {
    return;
  }

  await message.react('✅').catch(() => null);
}

function buildPLJoinReplyContent(joinResult) {
  if (joinResult.reason === 'disabled') {
    return '⛔ The Ascension To Heaven system is currently disabled.';
  }

  if (joinResult.blockedByMissingPLRole) {
    return 'Register with `/register` and a screenshot of your profile before joining the queue.';
  }

  if (joinResult.blockedByDodgeLock) {
    // Au-delà d'un an, c'est un bannissement définitif
    return joinResult.lockRemainingMs > 365 * 24 * 60 * 60 * 1000
      ? 'You are permanently banned from the Ascension To Heaven queue.'
      : `You are locked out of the queue (no-show, dodge or sanction). Try again in ${formatDurationMinutes(joinResult.lockRemainingMs)}.`;
  }

  if (joinResult.blockedByPendingMatch) {
    return 'You are already in a pending match. Wait for validation before joining the queue.';
  }

  if (joinResult.blockedByPLBan) {
    return `🚫 You are banned from !join for ${formatDurationMinutes(joinResult.banRemainingMs)}.`;
  }

  if (joinResult.reason === 'pending') {
    return 'A request is already in progress, wait 1-2 seconds before trying again.';
  }

  if (joinResult.fallbackToQueue2) {
    return '⚡ Rank gap in queue 1: you were automatically moved to queue 2.';
  }

  if (joinResult.added) {
    return joinResult.queueIndex === 2
      ? '✅ You joined queue 2.'
      : '✅ You joined the Ascension To Heaven queue.';
  }

  return 'You are already in an Ascension To Heaven queue.';
}

async function addPlayerToPLQueue(userId, guildContext, options = {}) {
  const queueIndex = 1; // une seule file
  if (!plRolesEnabled) {
    return { added: false, reason: 'disabled', queueIndex };
  }
  // Verrou par JOUEUR (pas par file) : un joueur ne peut avoir qu'une seule
  // tentative de join en cours, quelle que soit la file visée. Avant, le lock
  // incluait "q1"/"q2" dans sa clé, donc un `!join` et un `!join 2` presque
  // simultanés obtenaient chacun leur propre clé et passaient tous les deux,
  // avec le risque de finir dans les deux files en même temps (plusieurs
  // await — fetch du membre, calcul des rangs — séparent le check
  // isInPLQueue de l'écriture réelle).
  const lockKey = `${guildContext.id}:${userId}`;
  // Le fallback rang (ligne "fallbackResult" plus bas) rappelle cette même
  // fonction pour CE MEME joueur pendant que le verrou est déjà tenu : on le
  // marque comme appel interne pour ne pas se bloquer lui-même.
  const isInternalFallback = options._internalFallback === true;

  if (!isInternalFallback) {
    if (plQueueJoinLocks.has(lockKey)) {
      return { added: false, reason: 'pending', queueIndex };
    }
    plQueueJoinLocks.add(lockKey);
  }

  try {
    await ensureRuntimePlQueueLoaded(guildContext.id);
    await loadPendingRuntimeMatches(guildContext.id);

    const lockRemainingMs = getQueueLockRemainingMs(userId);
    if (lockRemainingMs > 0) {
      return { added: false, blockedByDodgeLock: true, lockRemainingMs, queueIndex };
    }

    const banRemainingMs = getPLBanRemainingMs(userId);
    if (banRemainingMs > 0) {
      return { added: false, blockedByPLBan: true, banRemainingMs, queueIndex };
    }

    if (getPendingMatchForUser(userId)) {
      return { added: false, blockedByPendingMatch: true, queueIndex };
    }

    if (isInPLQueue(guildContext.id, userId) || draftingPlayers.has(userId)) {
      return { added: false, reason: 'already', queueIndex };
    }

    const member = await guildContext.members.fetch(userId).catch(() => null);
    const hasPlPlayerRole = Boolean(athRegister.hasRole(member));
    if (!hasPlPlayerRole) {
      return { added: false, blockedByMissingPLRole: true, queueIndex };
    }

    const result = await addToRuntimePlQueue(guildContext.id, userId);
    try {
      await sendOrUpdateQueueMessage(guildContext, plQueueChannel);
    } catch (err) {
      errorLog('Unable to refresh PL queue embed after join:', err?.message || err);
    }
    return { ...result, queueIndex: 1 };
  } finally {
    if (!isInternalFallback) {
      plQueueJoinLocks.delete(lockKey);
    }
  }
}

async function removePlayerFromPLQueue(userId, guildContext, options = {}) {
  const requestedQueueIndex = options.queueIndex === 2 ? 2 : options.queueIndex === 1 ? 1 : null;

  await ensureRuntimePlQueueLoaded(guildContext.id);

  let result = { removed: false };
  if (requestedQueueIndex == null || requestedQueueIndex === 1) {
    result = await removeFromRuntimePlQueue(guildContext.id, userId);
    if (result.removed) {
      result.queueIndex = 1;
    }
  }

  if (!result.removed && (requestedQueueIndex == null || requestedQueueIndex === 2)) {
    const secondaryResult = removeFromSecondaryPlQueue(guildContext.id, userId);
    if (secondaryResult.removed) {
      result = secondaryResult;
    }
  }

  await sendOrUpdateQueueMessage(guildContext, plQueueChannel);
  return result;
}

function schedulePLTimeout(messageId, remainingMs) {
  if (plMatchTimers.has(messageId)) {
    clearTimeout(plMatchTimers.get(messageId));
  }

  const timer = setTimeout(() => {
    handlePLMatchTimeout(messageId).catch((err) => errorLog('PL timeout failed:', err));
  }, remainingMs);

  plMatchTimers.set(messageId, timer);
}

async function handlePLMatchTimeout(messageId) {
  // Check-puis-add DOIT rester synchrone (pas d'await entre les deux) pour être
  // atomique face à la résolution manuelle, qui pose le même verrou avant de
  // finaliser un résultat. Sans ça, le timeout peut annuler un match qui vient
  // d'être validé manuellement (ou l'inverse).
  if (matchResolutionLocks.has(messageId)) {
    return;
  }
  matchResolutionLocks.add(messageId);

  try {
    const matchInfo = await getRuntimeMatchRecord(messageId);
    if (!matchInfo || matchInfo.status !== 'pending' || !matchInfo.is_pl) {
      return;
    }

    if (plMatchTimers.has(messageId)) {
      clearTimeout(plMatchTimers.get(messageId));
      plMatchTimers.delete(messageId);
    }

    const guildContext = guild && guild.id === matchInfo.guild_id ? guild : null;
    let channel = matchChannel?.isTextBased()
      ? matchChannel
      : plQueueChannel?.guild?.id === matchInfo.guild_id
        ? plQueueChannel
        : null;
    if (!channel && guildContext) {
      channel = await ensurePLQueueChannel(guildContext);
    }

    const matchState = [...activeMatches.values()].find((state) => state.messageId === messageId);
    if (matchState?.claim) {
      return;
    }
    const runtimeState =
      !matchState && matchInfo?.players
        ? {
            threadId: matchInfo.players.threadId || null,
            lobbyRoleId: matchInfo.players.lobbyRoleId || null,
            matchId: matchInfo.players.matchId || null,
            channelId: matchInfo.players.channelId || null,
            isPl: true
          }
        : null;

    if (channel?.isTextBased()) {
      await channel.send({
        embeds: [
          new EmbedBuilder()
            .setColor(0xf59e0b)
            .setTitle('⏰ Ascension To Heaven match cancelled')
            .setDescription(
              '1 hour passed without a result: players were removed from the match.'
            )
        ]
      });
    }

    const timedOutMatchId = matchState?.matchId || runtimeState?.matchId;
    if (timedOutMatchId) {
      await updateMatchRecord(timedOutMatchId, {
        status: 'cancelled',
        winner: null,
        completed_at: new Date().toISOString()
      }).catch((err) => warn('Unable to cancel timed out match record:', err?.message || err));
    }

    if (matchState) {
      await cleanupMatchResources(matchState);
    } else if (runtimeState?.threadId || runtimeState?.lobbyRoleId) {
      await cleanupMatchResources(runtimeState);
    }

    await updateRuntimeActiveMatchStatus(messageId, 'timeout');
    for (const [id, state] of activeMatches.entries()) {
      if (state.messageId === messageId) {
        activeMatches.delete(id);
      }
    }
    await sendOrUpdateQueueMessage(guildContext || guild, plQueueChannel);
    runInBackground('PL queue', processPLQueue); // la draft ne doit pas bloquer la réponse
  } finally {
    matchResolutionLocks.delete(messageId);
  }
}


async function handlePLMatchResolved(messageId) {
  if (plMatchTimers.has(messageId)) {
    clearTimeout(plMatchTimers.get(messageId));
    plMatchTimers.delete(messageId);
  }

  await updateRuntimeActiveMatchStatus(messageId, 'resolved');
  for (const [id, state] of activeMatches.entries()) {
    if (state.messageId === messageId) {
      activeMatches.delete(id);
    }
  }
}

async function buildParticipantsForPLQueue(participantsIds = []) {
  if (!guild || !participantsIds.length) {
    return [];
  }

  const participants = [];
  const membersById = await performanceStores.memberStore.fetchMembers(guild, participantsIds);

  const missingMemberIds = participantsIds.filter((id) => !membersById.get(id));
  for (const missingId of missingMemberIds) {
    warn(`Unable to fetch member ${missingId} for PL match.`);
  }

  const members = participantsIds
    .map((id) => membersById.get(id))
    .filter(Boolean);

  const playerProfilesById = await performanceStores.playerStore.getPlayersByDiscordIds(
    members.map((member) => member.id)
  );

  for (const member of members) {
    const cachedProfile = playerProfilesById.get(member.id);

    let profile = cachedProfile;
    if (!profile) {
      try {
        profile = await getOrCreatePlayer(member.id, member.displayName || member.user.username);
      } catch (err) {
        warn('Unable to create missing player record for PL queue:', err?.message || err);
        continue;
      }
    }

    if (!profile) {
      continue;
    }

    if ((member.displayName || member.user.username) !== profile.name) {
      profile = await getOrCreatePlayer(member.id, member.displayName || member.user.username);
    }

    participants.push(buildQueueEntry(member, profile));
  }

  return participants;
}

async function processSinglePLQueue(queueIndex, sourceLabel = 'main') {
  while (getPLQueueByIndex(guild.id, queueIndex).length >= MATCH_SIZE) {
    const queue = getPLQueueByIndex(guild.id, queueIndex);
    const participantsIds = queue.splice(0, MATCH_SIZE);
    const participants = await buildParticipantsForPLQueue(participantsIds);

    if (participants.length < MATCH_SIZE) {
      if (queueIndex === 1) {
        await requeueRuntimePlPlayers(guild.id, participantsIds);
      } else {
        queue.unshift(...participantsIds);
      }
      await sendOrUpdateQueueMessage(guild, plQueueChannel);
      break;
    }

    try {
      participantsIds.forEach((id) => draftingPlayers.add(id));
      const draftChannel = matchChannel || plQueueChannel;
      const check = await ascensionUi.runReadyCheck(draftChannel, participants);
      if (check.missing.length) {
        await handleNoShow(guild.id, queue, check);
        continue;
      }
      const teams = await ascensionUi.runDraft(draftChannel, participants, check);
      const state = await startMatch(participants, draftChannel, true, teams);
      await removePlayersFromRuntimePlQueue(guild.id, participantsIds);
      if (state?.messageId) {
        const timeoutAt = state.timeoutAt || new Date(Date.now() + PL_MATCH_TIMEOUT_MS).toISOString();
        const timeoutDelay = Math.max(1, new Date(timeoutAt).getTime() - Date.now());
        await saveRuntimeActiveMatch({
          message_id: state.messageId,
          guild_id: guild.id,
          players: {
            ids: participantsIds,
            queueIndex,
            sourceLabel,
            matchId: state.matchId,
            threadId: state.threadId,
            lobbyRoleId: state.lobbyRoleId,
            channelId: state.channelId,
            state: serializeMatch(state)
          },
          is_pl: true,
          status: 'pending',
          created_at: new Date().toISOString(),
          timeout_at: timeoutAt
        });
        schedulePLTimeout(state.messageId, timeoutDelay);
      }
    } catch (err) {
      errorLog(`Failed to create PL match from queue ${queueIndex}:`, err);
      if (queueIndex === 1) {
        await requeueRuntimePlPlayers(guild.id, participantsIds);
      } else {
        queue.unshift(...participantsIds);
      }
      await sendOrUpdateQueueMessage(guild, plQueueChannel);
      break;
    } finally {
      participantsIds.forEach((id) => draftingPlayers.delete(id));
    }
  }
}

const QUEUE_MAX_WAIT_MS = 30 * 60 * 1000;
const ABUSIVE_CONTEST_HONOR = 15;
const DISPUTE_REMINDER_MS = 30 * 60 * 1000;

// Les joueurs qui attendent depuis 30 minutes sont retirés : moins d'absents au ready check
async function expireQueue() {
  if (!guild) return;
  await ensureRuntimePlQueueLoaded(guild.id);
  const { data, error } = await supabase
    .from('runtime_pl_queue').select('user_id').eq('guild_id', guild.id)
    .lt('joined_at', new Date(Date.now() - QUEUE_MAX_WAIT_MS).toISOString());
  if (error) throw new Error(error.message);
  const queue = getPLQueue(guild.id);
  const expired = (data || []).map((row) => row.user_id).filter((id) => queue.includes(id));
  if (!expired.length) return;
  await removePlayersFromRuntimePlQueue(guild.id, expired);
  await sendOrUpdateQueueMessage(guild, plQueueChannel);
  // Avis envoyé en MP : le salon de matchmaking reste propre
  await Promise.allSettled(expired.map(async (id) => {
    const user = await client.users.fetch(id);
    await user.send('⌛ You were removed from the Ascension To Heaven queue after 30 minutes. Type `!join` in the server to come back.');
  }));
}

async function remindDisputes() {
  const open = [...activeMatches.values()].filter((state) => state.claim?.disputedBy);
  if (!open.length) return;
  const channel = await client.channels.fetch(process.env.REPORT_CHANNEL_ID || LOG_CHANNEL_ID);
  await channel.send({
    content: `<@&${PL_ADMIN_ROLE_ID}> contested results waiting: ${open.map((state) => `#${state.matchId}`).join(', ')}. Use \`!forceresult <id> blue|red [abusive]\` or \`/cancelmatch\`.`,
    allowedMentions: { roles: [PL_ADMIN_ROLE_ID] }
  });
}

// Absents : retirés de la file et pénalisés. Présents : ils gardent leur place en tête.
async function handleNoShow(guildId, queue, { missing, confirmed }) {
  await removePlayersFromRuntimePlQueue(guildId, missing.map((p) => p.discordId));
  // removePlayersFromRuntimePlQueue remplace le tableau en cache : on repart du tableau courant
  getPLQueue(guildId).unshift(...confirmed.map((p) => p.discordId));
  if (confirmed.length) {
    const { error: refreshError } = await supabase.from('runtime_pl_queue')
      .update({ joined_at: new Date().toISOString() })
      .eq('guild_id', guildId).in('user_id', confirmed.map((p) => p.discordId));
    if (refreshError) warn('Unable to refresh queue time:', refreshError.message);
  }

  for (const player of missing) {
    const { error } = await supabase.rpc('adjust_honor', {
      p_discord_id: player.discordId,
      p_delta: ascension.RULES.honorNoShow,
      p_lock_minutes: ascension.RULES.noShowLockMin
    });
    dodgeQueueLocks.set(player.discordId, Math.max(dodgeQueueLocks.get(player.discordId) || 0, Date.now() + ascension.RULES.noShowLockMin * 60 * 1000));
    if (error) warn(`Unable to apply no-show penalty to ${player.discordId}:`, error.message);
    performanceStores.playerStore.invalidatePlayer(player.discordId);
  }
  await sendOrUpdateQueueMessage(guild, plQueueChannel);
}

// Sauvegarde votes et capture d'un match en cours (sans jamais rouvrir un match terminé)
async function persistMatch(state) {
  if (!state?.isPl || state.resolved) return;
  const record = await getRuntimeMatchRecord(state.messageId);
  if (!record) return;
  const players = { ...record.players, screenHash: state.screenHash || null, state: serializeMatch(state) };
  const { error } = await supabase
    .from('runtime_active_matches')
    .update({ players })
    .eq('message_id', state.messageId)
    .eq('status', 'pending');
  if (error) {
    warn('Unable to persist match state:', error.message);
    return;
  }
  runtimeActiveMatchesCache.set(state.messageId, { ...record, players });
}

async function processPLQueue() {
  // /disablepl : aucune nouvelle draft, même si la file est déjà pleine
  if (!guild || !plRolesEnabled) {
    return;
  }

  const channel = await ensurePLQueueChannel(guild);
  if (!channel?.isTextBased()) {
    return;
  }
  plQueueChannel = channel;

  await processSinglePLQueue(1, 'primary');

  await sendOrUpdateQueueMessage(guild, plQueueChannel);
}

async function restorePLState() {
  await loadRuntimePlBans();
  await refreshHeavenCutoff();

  // Verrous de dodge encore actifs
  const { data: locked } = await supabase
    .from('players').select('discord_id,locked_until').gt('locked_until', new Date().toISOString());
  for (const row of locked || []) {
    dodgeQueueLocks.set(row.discord_id, new Date(row.locked_until).getTime());
  }

  if (guild?.id) {
    await loadRuntimePlQueue(guild.id);
  }

  if (guild && plQueueChannel?.isTextBased()) {
    await sendOrUpdateQueueMessage(guild, plQueueChannel);
  }

  const activeEntries = await loadPendingRuntimeMatches(guild?.id);
  for (const matchInfo of activeEntries) {
    const timeoutAt = matchInfo.timeout_at ? new Date(matchInfo.timeout_at).getTime() : null;
    const remaining = timeoutAt ? timeoutAt - Date.now() : null;

    if (matchInfo.is_pl) {
      const saved = matchInfo.players?.state;
      if (saved) {
        const state = reviveMatch(saved);
        state.screenHash = matchInfo.players.screenHash || null;
        activeMatches.set(state.matchId, state);
        resultContest.arm(state, { restored: true });
      }
      if (remaining != null && remaining > 0) {
        schedulePLTimeout(matchInfo.message_id, remaining);
      } else if (matchInfo.is_pl) {
        await handlePLMatchTimeout(matchInfo.message_id);
      }
    }
  }
}
// ===== PL Queue System END =====

const LANGUAGE_FR = 'fr';
const LANGUAGE_EN = 'en';
const DEFAULT_LANGUAGE = LANGUAGE_EN;

let currentLanguage = LANGUAGE_EN;

function formatTemplate(template, variables = {}) {
  if (typeof template !== 'string') {
    return template ?? '';
  }

  return template.replace(/\{(\w+)\}/g, (_, key) => (variables[key] ?? `{${key}}`));
}

function localizeText(template, variables = {}) {
  if (template == null) {
    return '';
  }

  if (typeof template === 'string') {
    return formatTemplate(template, variables);
  }

  const selected =
    currentLanguage === LANGUAGE_EN
      ? template.en ?? template.fr ?? ''
      : template.fr ?? template.en ?? '';

  return formatTemplate(selected, variables);
}

function findRoomByMember(userId) {
  for (const room of customRooms.values()) {
    if (room.members?.has(userId)) {
      return room;
    }
  }
  return null;
}

function findActiveMatchByParticipant(userId) {
  return getPendingMatchForUser(userId);
}

function findRoleIdByName(guildContext, roleName) {
  if (!guildContext?.roles?.cache || !roleName) {
    return null;
  }

  const targetName = roleName.toLowerCase();
  const role = guildContext.roles.cache.find((entry) => entry.name.toLowerCase() === targetName);
  return role?.id || null;
}

async function updateMatchMessage(clientRef, matchState, summary) {
  const channel = await clientRef.channels.fetch(matchState.channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    return;
  }

  const message = await channel.messages.fetch(matchState.messageId).catch(() => null);
  if (!message) {
    return;
  }

  await message.edit({
    embeds: [buildMatchEmbed(matchState, summary)],
    components: [buildResultButtons(true)]
  });
}

async function finalizeMatchOutcome(matchState, outcome, userId, clientRef, options = {}) {
  const summary = await applyMatchOutcome(matchState, outcome, userId);
  if (!summary) {
    return null;
  }

  if (typeof options.summaryText === 'string' && options.summaryText.trim()) {
    summary.text = options.summaryText;
  }

  matchState.resolved = true;
  activeMatches.delete(matchState.matchId);

  if (matchState.isPl) {
    await handlePLMatchResolved(matchState.messageId);
  }

  await updateMatchMessage(clientRef, matchState, summary);
  runInBackground('Match resource cleanup', () => cleanupMatchResources(matchState));
  return summary;
}

// ─── !teamtiers : tier moyen de chaque équipe inscrite ──────────────────────
// Pour chaque message du salon : seuls les 3 premiers pings comptent (joueurs ; coachs, managers
// et subs sont mentionnés après). Les tiers viennent de la saison active.
const TEAM_TIER_PING_LIMIT = 3;

function parseOrderedMentionIds(content) {
  const ids = [];
  const regex = /<@!?(\d{15,25})>/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    if (!ids.includes(match[1])) {
      ids.push(match[1]);
    }
  }
  return ids;
}

async function fetchAllChannelMessagesChronological(channel) {
  const collected = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (batch.size === 0) break;
    collected.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return collected.reverse();
}

function teamLabelFromContent(content) {
  const cleaned = String(content || '')
    .replace(/<@!?\d+>/g, '')
    .trim()
    .split('\n')[0]
    .trim();
  return cleaned ? cleaned.slice(0, 60) : 'Sans nom';
}

async function handleTeamTiersCommand(message) {
  const noMentions = { allowedMentions: { parse: [], repliedUser: false } };

  if (!message.member?.permissions.has('ManageGuild')) {
    await message.reply({ content: '❌ Commande réservée aux admins.', ...noMentions });
    return;
  }

  const status = await message.reply({ content: '🔎 Analyse des inscriptions en cours...', ...noMentions });

  try {
    const messages = await fetchAllChannelMessagesChronological(message.channel);
    const teams = [];

    // messages est en ordre chronologique : on ignore le tout premier message du salon
    for (const msg of messages) {
      if (msg.id === status.id || msg.id === message.id || msg.author.bot) continue;
      const pingIds = parseOrderedMentionIds(msg.content)
        .filter((id) => !msg.mentions.users.get(id)?.bot)
        .slice(0, TEAM_TIER_PING_LIMIT);
      if (pingIds.length === 0) continue;
      teams.push({ url: msg.url, label: teamLabelFromContent(msg.content), pingIds });
    }

    const allDiscordIds = [...new Set(teams.flatMap((team) => team.pingIds))];
    const tierByDiscordId = new Map();

    if (allDiscordIds.length > 0) {
      const seasonId = await getActiveSeasonId();
      const { data: players, error: playersError } = await supabase
        .from('players')
        .select('id, discord_id')
        .in('discord_id', allDiscordIds);
      if (playersError) throw playersError;

      const playerIdToDiscord = new Map((players || []).map((row) => [row.id, row.discord_id]));
      if (seasonId && playerIdToDiscord.size > 0) {
        const { data: tierRows, error: tierError } = await supabase
          .from('lfn_player_tier_points')
          .select('player_id, tier')
          .eq('season_id', seasonId)
          .in('player_id', [...playerIdToDiscord.keys()]);
        if (tierError) throw tierError;

        for (const row of tierRows || []) {
          const letter = tierLabelToLetter(row.tier);
          if (letter) {
            tierByDiscordId.set(playerIdToDiscord.get(row.player_id), letter);
          }
        }
      }
    }

    const lines = teams.map((team, index) => {
      // Joueur sans tier = tier E (score 1). Tous les pings comptent.
      const scores = [];
      const unranked = [];
      for (const discordId of team.pingIds) {
        const letter = tierByDiscordId.get(discordId);
        if (letter) {
          scores.push(ROOM_TIER_ORDER.indexOf(letter) + 1); // E=1 … S=6
        } else {
          scores.push(1);
          unranked.push(`<@${discordId}>`);
        }
      }
      const average = scores.reduce((sum, value) => sum + value, 0) / scores.length;
      const tierLetter = ROOM_TIER_ORDER[Math.min(ROOM_TIER_ORDER.length, Math.max(1, Math.round(average))) - 1];
      const extra = unranked.length ? ` — sans tier (comptés E) : ${unranked.join(' ')}` : '';
      return `**${index + 1}.** [${team.label}](${team.url}) — **Tier ${tierLetter}** (moyenne ${average.toFixed(2)}, ${team.pingIds.length} joueur(s))${extra}`;
    });

    await status.edit({ content: `✅ ${teams.length} équipe(s) analysée(s).`, ...noMentions });

    if (lines.length === 0) {
      await message.channel.send({ content: 'Aucune inscription trouvée dans ce salon.', ...noMentions });
      return;
    }

    let chunk = '';
    for (const line of lines) {
      if ((chunk + '\n' + line).length > 1800) {
        await message.channel.send({ content: chunk.trim(), ...noMentions });
        chunk = '';
      }
      chunk += `\n${line}`;
    }
    if (chunk.trim()) {
      await message.channel.send({ content: chunk.trim(), ...noMentions });
    }
  } catch (err) {
    errorLog('!teamtiers failed:', err);
    await status.edit({ content: '❌ Impossible d’analyser les inscriptions (voir les logs).', ...noMentions });
  }
}

// ─── !applyresults / /applyresults : applique les résultats d'un tournoi aux joueurs ──
// Points : le total d'équipe s'ajoute directement (joueur à 0 → repart de 11, sans fiche → 1, plancher 1).
// Win streak : +4 pour le gagnant, 0 pour les autres participants.
// Victoires / défaites du profil : setsW / setsL de l'équipe ajoutés (c'est la base du winrate).
// Achievement : ligne TOP 1 (gagnant) ou TOP 2 (finaliste) dans la description.
const RESULT_START_POINTS = 11;
const RESULT_MIN_POINTS = 1;
const RESULT_WINNER_WINSTREAK = 4;
const NEW_PLAYER_START_POINTS = 1;
const UNSPECIFIED_COUNTRY_CODE = 'ZZ';
const RESULT_CHUNK_LIMIT = 1800;

function parseResultsJson(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) {
    throw new Error('JSON introuvable (attendu un tableau).');
  }
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Le JSON est vide.');
  }
  return parsed.map((row) => {
    if (typeof row?.team !== 'string' || !Number.isInteger(row.place) || !Number.isInteger(row.total)) {
      throw new Error(`Entrée invalide : ${JSON.stringify(row)}`);
    }
    return {
      team: row.team.trim(),
      place: row.place,
      total: row.total,
      setsW: Number.isInteger(row.setsW) ? row.setsW : 0,
      setsL: Number.isInteger(row.setsL) ? row.setsL : 0
    };
  });
}

// Pings qui reçoivent les points de l'équipe : les 3 premiers joueurs + les lignes coach / manager.
// Les lignes « Coach : » / « Manager : » (ou « C : » / « M : ») ne comptent pas dans les 3 joueurs.
function teamPingIdsForPoints(msg) {
  const isHuman = (id) => !msg.mentions.users.get(id)?.bot;
  const lines = String(msg.content || '').split('\n');
  const staffRe = /^\s*(?:-\s+)?(coach|manager|c|m)\s*:/i;
  const mainText = lines.filter((line, i) => i === 0 || !staffRe.test(line)).join('\n');
  const players = parseOrderedMentionIds(mainText).filter(isHuman).slice(0, TEAM_TIER_PING_LIMIT);
  const staff = lines
    .filter((line, i) => i > 0 && staffRe.test(line))
    .flatMap((line) => parseOrderedMentionIds(line).filter(isHuman).slice(0, 1));
  return [...players, ...staff.filter((id) => !players.includes(id))];
}

async function buildRegistrationTeamMap(channel, ignoreMessageId) {
  const messages = await fetchAllChannelMessagesChronological(channel);
  const map = new Map();
  for (const msg of messages) {
    if (msg.author.bot || msg.id === ignoreMessageId) continue;
    const pingIds = teamPingIdsForPoints(msg);
    if (pingIds.length === 0) continue;
    map.set(teamLabelFromContent(msg.content).toLowerCase(), pingIds);
  }
  return map;
}

async function sendResultLines(lines, send) {
  let chunk = '';
  for (const line of lines) {
    if ((chunk + '\n' + line).length > RESULT_CHUNK_LIMIT) {
      await send(chunk.trim());
      chunk = '';
    }
    chunk += `\n${line}`;
  }
  if (chunk.trim()) {
    await send(chunk.trim());
  }
}

async function runApplyResults({ channel, guild, cupName, raw, rows, confirm, ignoreMessageId, reply, send, registrations: knownRegistrations = null }) {
  if (confirm && sandbox.isSandbox(guild?.id)) {
    return reply('🧪 Serveur de test : aucun point n\'est écrit.');
  }
  if (!cupName) {
    return reply('Usage : `!applyresults <nom du tournoi> [confirm]` avec le JSON (ou `/applyresults`).');
  }
  if (cupName.length > 80 || /[\[\]{}"`]/.test(cupName)) {
    return reply("❌ Nom de tournoi invalide (80 caractères max, sans crochets, accolades ni guillemets). Rien n'a été modifié.");
  }

  const results = rows ?? parseResultsJson(raw);

  const { data: alreadyApplied, error: appliedError } = await supabase
    .from('lfn_applied_cups')
    .select('cup_name')
    .eq('cup_name', cupName)
    .maybeSingle();
  if (appliedError) throw appliedError;
  if (alreadyApplied) {
    return reply(`❌ « ${cupName} » a déjà été appliqué. Rien n'a été modifié.`);
  }

  const seasonId = await getActiveSeasonId();
  if (!seasonId) {
    return reply('❌ Aucune saison active.');
  }

  const registrations = knownRegistrations ?? (await buildRegistrationTeamMap(channel, ignoreMessageId));
  const unmatched = [];
  const plan = [];
  for (const row of results) {
    const pingIds = registrations.get(row.team.toLowerCase());
    if (pingIds) {
      plan.push({ ...row, pingIds });
    } else {
      unmatched.push(row.team);
    }
  }
  if (unmatched.length > 0) {
    return reply(`❌ Équipe(s) introuvable(s) dans le salon : ${unmatched.join(', ')}. Rien n'a été modifié.`);
  }

  const allDiscordIds = [...new Set(plan.flatMap((team) => team.pingIds))];
  const { data: players, error: playersError } = await supabase
    .from('players')
    .select('id, discord_id, name')
    .in('discord_id', allDiscordIds);
  if (playersError) throw playersError;

  const playerByDiscord = new Map((players || []).map((row) => [row.discord_id, row]));
  const missingPlayers = allDiscordIds.filter((id) => !playerByDiscord.has(id));
  const memberNames = new Map();
  for (const discordId of missingPlayers) {
    const member = await guild?.members.fetch(discordId).catch(() => null);
    memberNames.set(discordId, member?.displayName || `Joueur ${discordId}`);
  }
  const playerIds = [...playerByDiscord.values()].map((row) => row.id);

  const { data: pointRows, error: pointsError } = await supabase
    .from('lfn_player_tier_points')
    .select('player_id, points')
    .eq('season_id', seasonId)
    .in('player_id', playerIds.length ? playerIds : ['00000000-0000-0000-0000-000000000000']);
  if (pointsError) throw pointsError;

  const { data: profileRows, error: profilesError } = await supabase
    .from('lfn_player_profiles')
    .select('player_id, win_streak, description, wins, losses')
    .in('player_id', playerIds.length ? playerIds : ['00000000-0000-0000-0000-000000000000']);
  if (profilesError) throw profilesError;

  const pointsByPlayer = new Map((pointRows || []).map((row) => [row.player_id, Number(row.points) || 0]));
  const profileByPlayer = new Map((profileRows || []).map((row) => [row.player_id, row]));

  const changes = [];
  for (const team of plan) {
    for (const discordId of team.pingIds) {
      const player = playerByDiscord.get(discordId) || {
        id: `new:${discordId}`,
        discord_id: discordId,
        name: memberNames.get(discordId) || `Joueur ${discordId}`,
        isNew: true
      };

      const before = pointsByPlayer.get(player.id) ?? (player.isNew ? NEW_PLAYER_START_POINTS : 0);
      const base = before <= 0 ? RESULT_START_POINTS : before;
      const after = Math.max(RESULT_MIN_POINTS, base + team.total);

      const profile = profileByPlayer.get(player.id) || {};
      // Winstreak : +4 pour le vainqueur du tournoi, 0 pour tous les autres
      const winstreak = team.place === 1 ? Number(profile.win_streak || 0) + RESULT_WINNER_WINSTREAK : 0;
      // wins / losses du profil = sets gagnés / perdus (c'est sur eux que se calcule le winrate)
      const wins = Number(profile.wins || 0) + team.setsW;
      const losses = Number(profile.losses || 0) + team.setsL;

      const currentDescription = (profile.description || '').trim();
      // Égalités : demi-finalistes = TOP 3-4, quarts = TOP 5-8
      const achievementLabel = { 1: 'TOP 1', 2: 'TOP 2', 3: 'TOP 3-4', 5: 'TOP 5-8' }[team.place];
      const description = achievementLabel
        ? tierAchievements.appendLine(currentDescription, `**${achievementLabel}** ${cupName}`)
        : currentDescription;

      changes.push({
        playerId: player.id,
        discordId,
        isNew: Boolean(player.isNew),
        name: player.name,
        team: team.team,
        place: team.place,
        delta: team.total,
        setsW: team.setsW,
        setsL: team.setsL,
        before,
        after,
        tier: resolveTierByPoints(after),
        winstreak,
        wins,
        losses,
        description,
        descriptionChanged: description !== currentDescription
      });
    }
  }

  const summaryLines = plan.map((team) => {
    const members = changes
      .filter((change) => change.team === team.team)
      .map((change) => `${change.name}: ${change.before} → ${change.after}`)
      .join(' · ');
    const sign = team.total >= 0 ? '+' : '';
    return `**${team.place}. ${team.team}** (${sign}${team.total}, ${team.setsW}-${team.setsL} en sets) — ${members || 'aucun joueur trouvé'}`;
  });
  const warnings = missingPlayers.length
    ? [`➕ ${missingPlayers.length} fiche(s) à créer (${NEW_PLAYER_START_POINTS} pt de départ) : ${missingPlayers.map((id) => `${memberNames.get(id)} <@${id}>`).join(' · ')}`]
    : [];

  if (!confirm) {
    await reply(`**Aperçu « ${cupName} »** — ${changes.length} joueur(s) concerné(s). ${knownRegistrations ? 'Valide avec le bouton ci-dessous.' : 'Relance avec `confirm` pour appliquer.'}`);
    await sendResultLines([...summaryLines, ...warnings], send);
    return 'preview';
  }

  const newChanges = changes.filter((change) => change.isNew);
  const newDiscordIds = [...new Set(newChanges.map((change) => change.discordId))];
  if (newDiscordIds.length > 0) {
    const { data: createdRows, error: createError } = await supabase
      .from('players')
      .insert(newDiscordIds.map((discordId) => ({
        name: String(memberNames.get(discordId) || `Joueur ${discordId}`).slice(0, 64),
        discord_id: discordId,
        active: true
      })))
      .select('id, discord_id');
    if (createError) throw createError;

    const idByDiscord = new Map((createdRows || []).map((row) => [row.discord_id, row.id]));
    for (const change of newChanges) {
      change.playerId = idByDiscord.get(change.discordId);
    }
    if (newChanges.some((change) => !change.playerId)) {
      throw new Error("Création des fiches incomplète : rien n'a été marqué comme appliqué.");
    }
    const { error: countryError } = await supabase
      .from('lfn_player_profiles')
      .upsert(
        newDiscordIds.map((discordId) => ({ player_id: idByDiscord.get(discordId), country_code: UNSPECIFIED_COUNTRY_CODE })),
        { onConflict: 'player_id' }
      );
    if (countryError) throw countryError;
  }

  let failures = 0;
  for (const change of changes) {
    const { error: pointsWriteError } = await supabase
      .from('lfn_player_tier_points')
      .upsert(
        { season_id: seasonId, player_id: change.playerId, points: change.after, tier: change.tier },
        { onConflict: 'season_id,player_id' }
      );
    const profilePayload = {
      player_id: change.playerId,
      win_streak: change.winstreak,
      wins: change.wins,
      losses: change.losses
    };
    if (change.descriptionChanged) {
      profilePayload.description = change.description;
    }
    const { error: profileWriteError } = await supabase
      .from('lfn_player_profiles')
      .upsert(profilePayload, { onConflict: 'player_id' });
    if (pointsWriteError || profileWriteError) {
      failures += 1;
      errorLog('applyresults write failed:', pointsWriteError || profileWriteError);
    }
  }

  if (failures === 0) {
    const { error: recordError } = await supabase.from('lfn_applied_cups').insert({ cup_name: cupName });
    if (recordError) throw recordError;
  }

  await reply(
    failures === 0
      ? `✅ « ${cupName} » appliqué : ${changes.length} joueur(s) mis à jour.`
      : `⚠️ « ${cupName} » appliqué avec ${failures} échec(s) (voir les logs). Le tournoi n'est PAS marqué comme appliqué : vérifie avant de relancer.`
  );
}

// Commande préfixée : !applyresults <nom> [confirm] + JSON (dans le message ou en pièce jointe)
async function handleApplyResultsCommand(message, args) {
  const noMentions = { allowedMentions: { parse: [], repliedUser: false } };
  const reply = (content) => message.reply({ content, ...noMentions });

  if (!message.member?.permissions.has('ManageGuild')) {
    return reply('❌ Commande réservée aux admins.');
  }

  const jsonStart = args.findIndex((arg) => /^(\[|\{|```)/.test(arg));
  const nameArgs = jsonStart === -1 ? args : args.slice(0, jsonStart);
  const confirm = args.some((arg) => arg.toLowerCase() === 'confirm');
  const cupName = nameArgs.filter((arg) => arg.toLowerCase() !== 'confirm').join(' ').trim();

  try {
    let raw = message.content;
    const attachment = message.attachments.first();
    if (attachment) {
      raw = await (await fetch(attachment.url)).text();
    }
    await runApplyResults({
      channel: message.channel,
      guild: message.guild,
      cupName,
      raw,
      confirm,
      ignoreMessageId: message.id,
      reply,
      send: (content) => message.channel.send({ content, ...noMentions })
    });
  } catch (err) {
    errorLog('!applyresults failed:', err);
    await reply(`❌ Erreur : ${err?.message || err}. Rien n'a été marqué comme appliqué.`);
  }
}

// Commande slash : /applyresults tournoi json [confirm]
async function handleApplyResultsSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has('ManageGuild')) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  const noMentions = { allowedMentions: { parse: [] } };
  const reply = (content) => interaction.editReply({ content, ...noMentions });

  try {
    await runApplyResults({
      channel: interaction.channel,
      guild: interaction.guild,
      cupName: interaction.options.getString('tournoi', true).trim(),
      raw: interaction.options.getString('json', true),
      confirm: interaction.options.getBoolean('confirm') === true,
      ignoreMessageId: null,
      reply,
      send: (content) => interaction.followUp({ content, ...ephemeral, ...noMentions })
    });
  } catch (err) {
    errorLog('/applyresults failed:', err);
    await reply(`❌ Erreur : ${err?.message || err}. Rien n'a été marqué comme appliqué.`);
  }
}

// ─── /checkteams & /validatetournament : points calculés par le bot ──────────
const tierLetterOf = (value) => tournamentPoints.TIER_LETTERS[value - 1];
const formatSigned = (n) => (n > 0 ? `+${n}` : `${n}`);

// Équipes inscrites du salon, avec leur tier moyen (joueur sans tier = E, moyenne arrondie au plus proche).
async function loadRegistrationTeams(channel, ignoreMessageId) {
  const messages = await fetchAllChannelMessagesChronological(channel);
  const teams = [];
  // messages est en ordre chronologique : on ignore le tout premier message du salon
  for (const msg of messages) {
    if (msg.id === ignoreMessageId || msg.author.bot) continue;
    const pingIds = parseOrderedMentionIds(msg.content)
      .filter((id) => !msg.mentions.users.get(id)?.bot)
      .slice(0, TEAM_TIER_PING_LIMIT);
    if (pingIds.length === 0) continue;
    teams.push({ url: msg.url, label: teamLabelFromContent(msg.content), pingIds });
  }

  return attachTeamTiers(teams);
}

// Ajoute à chaque équipe { label, pingIds } son tier moyen et la liste des joueurs sans tier.
async function attachTeamTiers(teams) {
  const allDiscordIds = [...new Set(teams.flatMap((team) => team.pingIds))];
  const tierByDiscordId = new Map();
  if (allDiscordIds.length > 0) {
    const seasonId = await getActiveSeasonId();
    const { data: players, error: playersError } = await supabase
      .from('players')
      .select('id, discord_id')
      .in('discord_id', allDiscordIds);
    if (playersError) throw playersError;

    const playerIdToDiscord = new Map((players || []).map((row) => [row.id, row.discord_id]));
    if (seasonId && playerIdToDiscord.size > 0) {
      const { data: tierRows, error: tierError } = await supabase
        .from('lfn_player_tier_points')
        .select('player_id, tier')
        .eq('season_id', seasonId)
        .in('player_id', [...playerIdToDiscord.keys()]);
      if (tierError) throw tierError;
      for (const row of tierRows || []) {
        const letter = tierLabelToLetter(row.tier);
        if (letter) tierByDiscordId.set(playerIdToDiscord.get(row.player_id), letter);
      }
    }
  }

  return teams.map((team) => {
    const values = [];
    const unranked = [];
    for (const discordId of team.pingIds) {
      const letter = tierByDiscordId.get(discordId);
      if (letter) {
        values.push(ROOM_TIER_ORDER.indexOf(letter) + 1);
      } else {
        values.push(1);
        unranked.push(discordId);
      }
    }
    return {
      ...team,
      unranked,
      average: values.reduce((sum, value) => sum + value, 0) / values.length,
      tierValue: tournamentPoints.teamTierValue(values)
    };
  });
}

function buildCheckTeamsPrompt(teams, tournamentName) {
  const teamLines = teams.map((team) => `- ${team.label} : Tier ${tierLetterOf(team.tierValue)}`);
  return [
    `Tournoi : ${tournamentName || '(nom du tournoi)'}`,
    'Équipes et tier d\'équipe (moyenne des joueurs, arrondie au plus proche) :',
    ...teamLines,
    '',
    'Envoie-moi le bracket (image) et donne-moi UNIQUEMENT le JSON ci-dessous, sans calculer les points (le bot les calcule) :',
    '{"matches":[{"round":1,"team1":"Équipe A","team2":"Équipe B","sets":[2,0],"winner":"Équipe A"}]}',
    '',
    'Règles :',
    '- Il faut exactement 16 matchs, avec ce nombre par round :',
    '  round 1 = Round 1 (8 matchs), round 2 = Quarts (4), round 3 = Demies (2), round 4 = Finale (1), round 5 = Petite finale / 3e place (1).',
    '- Le round 5 est obligatoire : les deux équipes de la petite finale sont les deux perdants des demies.',
    '- 16 équipes distinctes au total, chacune présente au round 1. Une seule équipe ne perd jamais (le vainqueur de la finale).',
    '- sets : [sets gagnés par team1, sets gagnés par team2], ex. [2, 1]. Une équipe sans score affiché a 0 set.',
    '- winner doit être exactement team1 ou team2, et avoir strictement plus de sets que l\'autre.',
    '- team1, team2 et winner : copie EXACTE des noms de la liste ci-dessus (mêmes espaces, majuscules et emojis).',
    '- Si un nom du bracket ne figure pas dans la liste, ne l\'invente pas : demande-moi quel nom utiliser avant de répondre.',
    '- Ne demande aucun score de rounds : il n\'est pas utilisé.',
    '- Réponds uniquement avec l\'objet JSON, sans texte ni balise Markdown autour.'
  ].join('\n');
}

async function runCheckTeams({ channel, tournamentName, ignoreMessageId, send }) {
  const teams = await loadRegistrationTeams(channel, ignoreMessageId);
  if (teams.length === 0) {
    return send('Aucune inscription trouvée dans ce salon.');
  }

  const lines = teams.map((team, index) => {
    const extra = team.unranked.length
      ? ` — sans tier (comptés E) : ${team.unranked.map((id) => `<@${id}>`).join(' ')}`
      : '';
    return `**${index + 1}.** [${team.label}](${team.url}) — **Tier ${tierLetterOf(team.tierValue)}** (moyenne ${team.average.toFixed(2)}, ${team.pingIds.length} joueur(s))${extra}`;
  });
  await sendResultLines(lines, send);
  await send(`Prompt à me donner :\n\`\`\`\n${buildCheckTeamsPrompt(teams, tournamentName)}\n\`\`\``);
}

// Extrait l'objet JSON { "matches": [...] } du texte (message ou pièce jointe).
function parseTournamentJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('JSON introuvable (attendu un objet avec une clé "matches").');
  }
  const parsed = JSON.parse(text.slice(start, end + 1));
  return parsed.matches;
}

async function runValidateTournament({ channel, guild, cupName, raw, confirm, ignoreMessageId, reply, send }) {
  if (!cupName) {
    return reply('Usage : `!validatetournament <nom du tournoi> [confirm]` avec le JSON des matchs (ou `/validatetournament`).');
  }

  const normalized = tournamentPoints.normalizeMatches(parseTournamentJson(raw));
  const teams = await loadRegistrationTeams(channel, ignoreMessageId);

  // Les noms du bracket doivent correspondre aux inscriptions (insensible à la casse)
  const { cleanName } = tournamentPoints;
  const teamByName = new Map(teams.map((team) => [cleanName(team.label).toLowerCase(), team]));
  const resolve = (name) => {
    const team = teamByName.get(cleanName(name).toLowerCase());
    if (!team) {
      const expected = teams.map((t) => `« ${t.label} »`).join(', ');
      throw new Error(`Équipe introuvable : « ${cleanName(name)} ». Noms attendus : ${expected}. Rien n'a été modifié.`);
    }
    return team.label;
  };
  const matches = normalized.map((match) => ({
    ...match,
    team1: resolve(match.team1),
    team2: resolve(match.team2),
    winner: resolve(match.winner)
  }));
  const tierValues = new Map(teams.map((team) => [team.label, team.tierValue]));

  const rows = tournamentPoints.computeTournament({ matches, tierValues });

  const breakdown = rows.map((row) =>
    `**${row.place}. ${row.team}** (Tier ${row.tier}) — matchs ${formatSigned(row.matchPts)} · élimination ${formatSigned(row.elimPts)} · bonus top ${formatSigned(row.bonus)} = **${formatSigned(row.total)} pts** · ${row.setsW}-${row.setsL} sets`
  );
  await sendResultLines(breakdown, send);

  return runApplyResults({ channel, guild, cupName, raw: null, rows, confirm, ignoreMessageId, reply, send });
}

async function handleCheckTeamsCommand(message, args) {
  const noMentions = { allowedMentions: { parse: [], repliedUser: false } };
  if (!message.member?.permissions.has('ManageGuild')) {
    return message.reply({ content: '❌ Commande réservée aux admins.', ...noMentions });
  }
  try {
    await runCheckTeams({
      channel: message.channel,
      tournamentName: args.join(' ').trim(),
      ignoreMessageId: message.id,
      send: (content) => message.channel.send({ content, ...noMentions })
    });
  } catch (err) {
    errorLog('!checkteams failed:', err);
    await message.reply({ content: `❌ Erreur : ${err?.message || err}`, ...noMentions });
  }
}

async function handleValidateTournamentCommand(message, args) {
  const noMentions = { allowedMentions: { parse: [], repliedUser: false } };
  const reply = (content) => message.reply({ content, ...noMentions });

  if (!message.member?.permissions.has('ManageGuild')) {
    return reply('❌ Commande réservée aux admins.');
  }

  const jsonStart = args.findIndex((arg) => /^(\[|\{|```)/.test(arg));
  const nameArgs = jsonStart === -1 ? args : args.slice(0, jsonStart);
  const confirm = args.some((arg) => arg.toLowerCase() === 'confirm');
  const cupName = nameArgs.filter((arg) => arg.toLowerCase() !== 'confirm').join(' ').trim();

  try {
    let raw = message.content;
    const attachment = message.attachments.first();
    if (attachment) {
      raw = await (await fetch(attachment.url)).text();
    }
    await runValidateTournament({
      channel: message.channel,
      guild: message.guild,
      cupName,
      raw,
      confirm,
      ignoreMessageId: message.id,
      reply,
      send: (content) => message.channel.send({ content, ...noMentions })
    });
  } catch (err) {
    errorLog('!validatetournament failed:', err);
    await reply(`❌ Erreur : ${err?.message || err}. Rien n'a été marqué comme appliqué.`);
  }
}

async function handleCheckTeamsSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has('ManageGuild')) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  const noMentions = { allowedMentions: { parse: [] } };
  try {
    await runCheckTeams({
      channel: interaction.channel,
      tournamentName: (interaction.options.getString('tournoi') || '').trim(),
      ignoreMessageId: null,
      send: (content) => interaction.followUp({ content, ...ephemeral, ...noMentions })
    });
    await interaction.editReply({ content: '✅ Analyse terminée.', ...noMentions });
  } catch (err) {
    errorLog('/checkteams failed:', err);
    await interaction.editReply({ content: `❌ Erreur : ${err?.message || err}`, ...noMentions });
  }
}

// ─── /validatetournament : choix parmi les tournois actifs (aucun JSON à fournir) ──
const VALIDATE_TIMEOUT_MS = 5 * 60 * 1000;

// Nom unique du tournoi, dérivé de sa date de début (heure belge).
const tournamentCupName = (startAt) =>
  `PrissCup ${new Date(startAt).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' })}`;

// Tournois du serveur pas encore appliqués : le tournoi en cours et les tournois archivés
// (le tournoi de test « test:<id> » est exclu).
async function loadActiveTournaments(guildId) {
  const current = await supabase.from('tournament_state').select('*').eq('guild_id', guildId);
  if (current.error) throw current.error;
  const archived = await supabase.from('tournament_state').select('*').like('guild_id', `arch:${guildId}:%`);
  if (archived.error) throw archived.error;
  const states = [...(current.data || []), ...(archived.data || [])]
    .sort((a, b) => new Date(b.start_at) - new Date(a.start_at));

  const list = [];
  const alreadyApplied = [];
  for (const st of states) {
    const cupName = st.cup_name || tournamentCupName(st.start_at);
    const { data: applied, error: appliedError } = await supabase
      .from('lfn_applied_cups')
      .select('cup_name')
      .eq('cup_name', cupName)
      .maybeSingle();
    if (appliedError) throw appliedError;
    if (applied) {
      alreadyApplied.push(cupName);
      continue;
    }

    const { data: matches, error: matchError } = await supabase
      .from('tournament_matches')
      .select('*')
      .eq('guild_id', st.guild_id)
      .order('round')
      .order('idx');
    if (matchError) throw matchError;
    // Petite finale non jouée : on l'ignore (les deux demi-finalistes perdants sont 3es).
    const played = (matches || []).filter((m) => m.round !== 5 || (m.status === 'done' && m.winner_key));
    const done = played.filter((m) => m.status === 'done' && m.winner_key).length;
    if (!played.length) continue; // tournoi annulé
    list.push({ id: st.guild_id, start: Math.floor(new Date(st.start_at).getTime() / 1000), cupName, matches: played, done });
  }
  return { list, alreadyApplied };
}

// Reconstruit les matchs et les équipes à partir de la base, au format attendu par le calcul des points.
async function buildTournamentData(guildId, tournamentEntry) {
  const teamNames = new Map(); // team_key -> nom
  const matches = tournamentEntry.matches.filter((m) => m.a_key && m.b_key).map((m) => {
    teamNames.set(m.a_key, m.a_name);
    teamNames.set(m.b_key, m.b_name);
    const aWon = m.winner_key === m.a_key;
    // Score « 2-1 » = sets du vainqueur puis du perdant ; forfait (pas de score) = 0-0
    const [won, lost] = m.score ? m.score.split('-').map(Number) : [0, 0];
    return {
      round: m.round,
      team1: m.a_name,
      team2: m.b_name,
      sets: aWon ? [won, lost] : [lost, won],
      winner: aWon ? m.a_name : m.b_name
    };
  });

  const { data: channels, error: chError } = await supabase.from('registration_channels').select('channel_id').eq('guild_id', guildId);
  if (chError) throw chError;
  const { data: entries, error } = await supabase
    .from('registration_entries')
    .select('team_key, player_ids, coach_id, manager_id')
    .in('channel_id', (channels || []).map((c) => c.channel_id))
    .eq('status', 'validated')
    .in('team_key', [...teamNames.keys()]);
  if (error) throw error;
  const entryByKey = new Map((entries || []).map((row) => [row.team_key, row]));

  const missing = [...teamNames].filter(([key]) => !entryByKey.get(key)?.player_ids?.length).map(([, name]) => name);
  if (missing.length) {
    throw new Error(`Inscription validée introuvable pour : ${missing.join(', ')}`);
  }

  const registrations = new Map(); // nom en minuscules -> joueurs qui reçoivent les points
  const teams = [];
  for (const [key, label] of teamNames) {
    const entry = entryByKey.get(key);
    const players = entry.player_ids.slice(0, TEAM_TIER_PING_LIMIT);
    teams.push({ label, pingIds: players });
    registrations.set(label.toLowerCase(), [...new Set([...players, entry.coach_id, entry.manager_id].filter(Boolean))]);
  }

  return { matches, registrations, teams: await attachTeamTiers(teams) };
}

// Points d'un tournoi terminé, prêts pour runApplyResults (null si déjà appliqué ou introuvable).
async function preparePoints(guild, start) {
  const { list } = await loadActiveTournaments(guild.id);
  const chosen = list.find((t) => t.start === Number(start));
  if (!chosen) return null;
  if (!chosen.matches.length || chosen.done < chosen.matches.length) {
    throw new Error(`Tournoi incomplet : ${chosen.done}/${chosen.matches.length} matchs.`);
  }
  const { matches, registrations, teams } = await buildTournamentData(guild.id, chosen);
  const tierValues = new Map(teams.map((team) => [team.label, team.tierValue]));
  const rows = tournamentPoints.computeTournament({ matches, tierValues });
  return { channel: null, guild, cupName: chosen.cupName, raw: null, rows, registrations, ignoreMessageId: null };
}

// Après la finale : aperçu des points en MP avec le bouton « Appliquer ».
async function sendPointsPreview(guild, st, admin) {
  const cupName = st.cup_name || tournamentCupName(st.start_at);
  const send = (content) => admin.send({ content, allowedMentions: { parse: [] } });
  try {
    const args = await preparePoints(guild, Math.floor(new Date(st.start_at).getTime() / 1000));
    if (!args) return;
    const status = await runApplyResults({ ...args, confirm: false, reply: send, send });
    if (status !== 'preview') return;
    const button = new ButtonBuilder()
      .setCustomId(`vp:apply:${guild.id}:${Math.floor(new Date(st.start_at).getTime() / 1000)}`)
      .setLabel('Appliquer les points')
      .setStyle(ButtonStyle.Success);
    await admin.send({
      content: `Appliquer « ${cupName} » ? Si une petite finale se joue, enregistre-la avant de cliquer.`,
      components: [new ActionRowBuilder().addComponents(button)]
    });
  } catch (err) {
    await send(`❌ Aperçu des points impossible : ${err?.message || err}. Utilise /validatetournament.`);
  }
}

const applyingCups = new Set(); // évite un double clic pendant l'écriture

async function handleApplyPointsButton(interaction) {
  const [, , guildId, start] = interaction.customId.split(':');
  const key = `${guildId}:${start}`;
  await interaction.deferReply();
  if (applyingCups.has(key)) return interaction.editReply('⏳ Application déjà en cours.');
  applyingCups.add(key);
  try {
    const guild = await interaction.client.guilds.fetch(guildId);
    // Le bouton vit dans un MP : on revérifie les droits sur le serveur.
    const member = await guild.members.fetch(interaction.user.id);
    if (!member.permissions.has('ManageGuild')) return await interaction.editReply('❌ Réservé aux admins.');
    const args = await preparePoints(guild, start);
    if (!args) return await interaction.editReply('Ce tournoi est déjà appliqué ou introuvable.');
    await runApplyResults({
      ...args,
      confirm: true,
      reply: (content) => interaction.editReply({ content, allowedMentions: { parse: [] } }),
      send: (content) => interaction.followUp({ content, allowedMentions: { parse: [] } })
    });
  } catch (err) {
    await interaction.editReply(`❌ Erreur : ${err?.message || err}`);
    throw err;
  } finally {
    applyingCups.delete(key);
  }
}

async function handleValidateTournamentSlash(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.memberPermissions?.has('ManageGuild')) {
    await interaction.reply({ content: '❌ Commande réservée aux admins.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  const noMentions = { allowedMentions: { parse: [] } };
  const reply = (content) => interaction.editReply({ content, components: [], ...noMentions });

  try {
    const { list: active, alreadyApplied } = await loadActiveTournaments(interaction.guildId);
    if (active.length === 0) {
      await reply(alreadyApplied.length
        ? `Rien à valider : déjà appliqué pour ${alreadyApplied.slice(0, 5).join(', ')}.`
        : 'Aucun tournoi trouvé sur ce serveur.');
      return;
    }

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`vt:select:${interaction.id}`)
      .setPlaceholder('Tournoi à valider')
      .addOptions(active.slice(0, 25).map((t) => ({
        label: t.cupName,
        value: t.id,
        description: `${t.done}/${t.matches.length} matchs terminés`
      })));
    const message = await interaction.editReply({
      content: 'Quel tournoi veux-tu valider ?',
      components: [new ActionRowBuilder().addComponents(menu)]
    });

    const selection = await message.awaitMessageComponent({ time: VALIDATE_TIMEOUT_MS }).catch(() => null);
    if (!selection) {
      await reply('⌛ Temps écoulé, relance `/validatetournament`.');
      return;
    }
    await selection.update({ content: '⏳ Calcul des points…', components: [] });

    const chosen = active.find((t) => t.id === selection.values[0]);
    if (!chosen.matches.length || chosen.done < chosen.matches.length) {
      await reply(`❌ « ${chosen.cupName} » n'est pas terminé : ${chosen.done}/${chosen.matches.length} matchs enregistrés. Utilise \`/tournoi\` (Scores).`);
      return;
    }

    const { matches, registrations, teams } = await buildTournamentData(interaction.guildId, chosen);
    const tierValues = new Map(teams.map((team) => [team.label, team.tierValue]));
    const rows = tournamentPoints.computeTournament({ matches, tierValues });
    const send = (content) => interaction.followUp({ content, ...ephemeral, ...noMentions });
    const applyArgs = {
      channel: interaction.channel,
      guild: interaction.guild,
      cupName: chosen.cupName,
      raw: null,
      rows,
      registrations,
      ignoreMessageId: null,
      send
    };

    await sendResultLines(rows.map((row) =>
      `**${row.place}. ${row.team}** (Tier ${row.tier}) — matchs ${formatSigned(row.matchPts)} · élimination ${formatSigned(row.elimPts)} · bonus top ${formatSigned(row.bonus)} · tier ${formatSigned(row.tierPts)} = **${formatSigned(row.total)} pts** · ${row.setsW}-${row.setsL} sets`
    ), send);

    // Aperçu : rien n'est écrit tant que le bouton n'est pas cliqué
    const status = await runApplyResults({ ...applyArgs, confirm: false, reply });
    if (status !== 'preview') return;

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`vt:ok:${interaction.id}`).setLabel('Appliquer').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`vt:no:${interaction.id}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary)
    );
    const prompt = await interaction.followUp({ content: `Appliquer « ${chosen.cupName} » ?`, components: [buttons], ...ephemeral });
    const click = await prompt.awaitMessageComponent({ time: VALIDATE_TIMEOUT_MS }).catch(() => null);
    if (!click) return;
    if (click.customId.startsWith('vt:no:')) {
      await click.update({ content: 'Annulé, rien n\'a été modifié.', components: [] });
      return;
    }
    await click.update({ content: '⏳ Application en cours…', components: [] });
    await runApplyResults({
      ...applyArgs,
      confirm: true,
      reply: (content) => click.editReply({ content, components: [], ...noMentions })
    });
  } catch (err) {
    errorLog('/validatetournament failed:', err);
    await interaction.followUp({ content: `❌ Erreur : ${err?.message || err}. Rien n'a été marqué comme appliqué.`, ...ephemeral, ...noMentions });
  }
}

// ─── !promo on / off : message promo toutes les 50 messages dans un salon ─────
const PROMO_INTERVAL = 50;
const PROMO_DELETE_AFTER_MS = 7_000; // le message promo disparaît après 7 secondes
const PROMO_LINK = 'https://www.exitlag.com/refer/10385273';
const promoChannels = new Map(); // channelId -> { guildId, count }

async function loadPromoChannels() {
  try {
    const { data, error } = await supabase
      .from('lfn_channel_promos')
      .select('channel_id, guild_id')
      .eq('enabled', true);
    if (error) {
      warn('Unable to load promo channels:', error.message || error);
      return;
    }
    promoChannels.clear();
    for (const row of data || []) {
      promoChannels.set(row.channel_id, { guildId: row.guild_id, count: 0 });
    }
  } catch (err) {
    warn('Unable to load promo channels:', err?.message || err);
  }
}

function buildPromoEmbed() {
  const tierS = formatTierEmoji('S');
  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(`${tierS} 𝗪𝗔𝗡𝗡𝗔 𝗛𝗔𝗩𝗘 𝗔 𝗕𝗘𝗧𝗧𝗘𝗥 𝗣𝗜𝗡𝗚 𝗜𝗡-𝗚𝗔𝗠𝗘 ? ${tierS}`)
    .setDescription(`𝗚𝗢 𝗖𝗛𝗘𝗖𝗞 ${PROMO_LINK} !!!`);
}

async function handlePromoCommand(message, args) {
  const noMentions = { allowedMentions: { parse: [], repliedUser: false } };
  const reply = (content) => message.reply({ content, ...noMentions });

  if (!message.member?.permissions.has('ManageGuild')) {
    return reply('❌ Commande réservée aux admins.');
  }

  const action = (args[0] || '').toLowerCase();
  const channelId = message.channel.id;

  if (action === 'on') {
    const { error } = await supabase
      .from('lfn_channel_promos')
      .upsert(
        { channel_id: channelId, guild_id: message.guild.id, enabled: true, updated_at: new Date().toISOString() },
        { onConflict: 'channel_id' }
      );
    if (error) {
      errorLog('!promo on failed:', error);
      return reply('❌ Impossible d’activer la promo (voir les logs).');
    }
    promoChannels.set(channelId, { guildId: message.guild.id, count: 0 });
    return reply(`✅ Promo activée dans ce salon : un message toutes les ${PROMO_INTERVAL} messages.`);
  }

  if (action === 'off') {
    const { error } = await supabase
      .from('lfn_channel_promos')
      .upsert(
        { channel_id: channelId, guild_id: message.guild.id, enabled: false, updated_at: new Date().toISOString() },
        { onConflict: 'channel_id' }
      );
    if (error) {
      errorLog('!promo off failed:', error);
      return reply('❌ Impossible de désactiver la promo (voir les logs).');
    }
    promoChannels.delete(channelId);
    return reply('✅ Promo désactivée dans ce salon.');
  }

  return reply('Usage : `!promo on` ou `!promo off` (dans le salon concerné).');
}

async function handlePromoMessage(message) {
  const state = promoChannels.get(message.channel.id);
  if (!state) return;
  state.count += 1;
  if (state.count < PROMO_INTERVAL) return;
  state.count = 0;
  const promoMessage = await message.channel.send({ embeds: [buildPromoEmbed()] }).catch((err) => {
    errorLog('Promo send failed:', err?.message || err);
    return null;
  });
  if (promoMessage) {
    setTimeout(() => {
      promoMessage.delete().catch(() => null);
    }, PROMO_DELETE_AFTER_MS);
  }
}

// ─── /hidetier et /showtier : masque ou réaffiche le rôle tier Discord ───────
// Sans option : rôle tier joueur. Option coach|manager : rôle coach ou manager.
const TIER_VISIBILITY_COLUMNS = {
  player: 'hide_tier_role',
  coach: 'hide_coach_tier_role',
  manager: 'hide_manager_tier_role'
};

function setHiddenTierState(kind, discordId, hidden) {
  const set = kind === 'player' ? hiddenTierDiscordIds : hiddenStaffTierDiscordIds[kind];
  if (hidden) {
    set.add(discordId);
  } else {
    set.delete(discordId);
  }
}

async function handleTierVisibilityCommand(interaction, hidden) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (content) => interaction.editReply({ content, allowedMentions: { parse: [] } });

  const roleOption = interaction.options.getString('role');
  const kind = isStaffKind(roleOption) ? roleOption : 'player';
  const discordId = interaction.user.id;

  try {
    const { data: player, error: playerError } = await supabase
      .from('players')
      .select('id')
      .eq('discord_id', discordId)
      .maybeSingle();

    if (playerError) {
      throw playerError;
    }
    if (!player) {
      await reply(localizeText({
        fr: "❌ Ton compte Discord n'est lié à aucun joueur.",
        en: '❌ Your Discord account is not linked to any player.'
      }));
      return true;
    }

    const { error: updateError } = await supabase
      .from('players')
      .update({ [TIER_VISIBILITY_COLUMNS[kind]]: hidden })
      .eq('id', player.id);
    if (updateError) {
      throw updateError;
    }
    setHiddenTierState(kind, discordId, hidden);

    const seasonId = await getActiveSeasonId();
    const selectColumns = kind === 'player' ? 'tier' : `${kind}_tier`;
    const { data: pointsRow } = seasonId
      ? await supabase
          .from('lfn_player_tier_points')
          .select(selectColumns)
          .eq('season_id', seasonId)
          .eq('player_id', player.id)
          .maybeSingle()
      : { data: null };

    if (kind === 'player') {
      await syncSingleMemberTierRole(interaction.guild, discordId, hidden ? null : pointsRow?.tier || null);
    } else {
      const staffTier = hidden ? null : pointsRow?.[`${kind}_tier`] || null;
      await syncSingleMemberStaffRoles(interaction.guild, discordId, { [kind]: staffTier });
    }

    const messages = {
      player: {
        hidden: { fr: '✅ Ton rôle tier est masqué. Tu restes présent dans les classements.', en: '✅ Your tier role is hidden. You stay in the rankings.' },
        shown: { fr: '✅ Ton rôle tier est de nouveau affiché.', en: '✅ Your tier role is shown again.' }
      },
      coach: {
        hidden: { fr: '✅ Ton rôle Coach Tier est masqué. Tu restes dans le classement coach.', en: '✅ Your Coach Tier role is hidden. You stay in the coach ranking.' },
        shown: { fr: '✅ Ton rôle Coach Tier est de nouveau affiché.', en: '✅ Your Coach Tier role is shown again.' }
      },
      manager: {
        hidden: { fr: '✅ Ton rôle Manager Tier est masqué. Tu restes dans le classement manager.', en: '✅ Your Manager Tier role is hidden. You stay in the manager ranking.' },
        shown: { fr: '✅ Ton rôle Manager Tier est de nouveau affiché.', en: '✅ Your Manager Tier role is shown again.' }
      }
    };
    await reply(localizeText(messages[kind][hidden ? 'hidden' : 'shown']));
  } catch (err) {
    errorLog('Failed to update tier role visibility:', err);
    await reply(localizeText({
      fr: '❌ Impossible de modifier la visibilité de ton rôle tier.',
      en: '❌ Could not update your tier role visibility.'
    }));
  }
  return true;
}

// ─── Commandes slash publiques : /tier, /countrylb, /coachlb, /managerlb ─────
async function handlePublicSlashCommand(interaction) {
  if (!interaction.isChatInputCommand()) {
    return false;
  }
  const name = interaction.commandName;
  if (name === 'hidetier' || name === 'showtier') {
    return handleTierVisibilityCommand(interaction, name === 'hidetier');
  }
  if (!['tier', 'countrylb', 'coachlb', 'managerlb'].includes(name)) {
    return false;
  }

  await interaction.deferReply();
  const staffKindOption = interaction.options.getString('role');
  const staffKind = isStaffKind(staffKindOption) ? staffKindOption : null;
  const staffError = (err) =>
    err?.code === '42703'
      ? localizeText({
          fr: 'Classements coach/manager indisponibles : la migration SQL 202610120001 n’a pas encore été exécutée.',
          en: 'Coach/manager rankings are unavailable: the 202610120001 SQL migration has not been run yet.'
        })
      : localizeText({ fr: '❌ Erreur lors de la récupération du classement.', en: '❌ Failed to load the ranking.' });

  try {
    // /coachlb et /managerlb : top général
    if (name === 'coachlb' || name === 'managerlb') {
      const kind = name === 'coachlb' ? 'coach' : 'manager';
      const entries = await fetchStaffRanking(supabase, kind);
      await interaction.editReply({
        embeds: [
          buildStaffEmbed({
            kind,
            entries,
            title: kind === 'coach' ? '🎯 TOP COACHS' : '📋 TOP MANAGERS',
            limit: 25,
            footer: localizeText(
              { fr: '{count} classé(s)', en: '{count} ranked' },
              { count: entries.length }
            ),
            emptyText: localizeText({ fr: 'Aucun classé pour le moment.', en: 'Nobody ranked yet.' })
          })
        ]
      });
      return true;
    }

    // /countrylb <pays> [coach|manager]
    if (name === 'countrylb') {
      const query = interaction.options.getString('country', true);
      if (!staffKind) {
        // Même rendu que !countrylb
        await handleCountryLeaderboardCommand(
          { reply: (payload) => interaction.editReply(payload) },
          query.split(/\s+/)
        );
        return true;
      }

      const country = resolveCountry(query);
      if (!country) {
        await interaction.editReply({
          content: localizeText({
            fr: `❌ Pays introuvable : "${query}". Essaie avec le nom en anglais (ex: "France") ou le code à 2 lettres (ex: "FR").`,
            en: `❌ Country not found: "${query}". Try the English name (e.g. "France") or the 2-letter code (e.g. "FR").`
          })
        });
        return true;
      }

      const entries = await fetchStaffRanking(supabase, staffKind, { countryCode: country.code });
      const flag = toCountryFlag(country.code);
      await interaction.editReply({
        embeds: [
          buildStaffEmbed({
            kind: staffKind,
            entries,
            title: `${flag} ${staffKind === 'coach' ? 'Top Coachs' : 'Top Managers'} — ${country.name}`,
            limit: 30,
            footer: localizeText(
              { fr: '{count} classé(s) pour {country}', en: '{count} ranked for {country}' },
              { count: entries.length, country: country.name }
            ),
            emptyText: localizeText(
              {
                fr: `Aucun classé pour ${flag} ${country.name} pour le moment.`,
                en: `Nobody ranked for ${flag} ${country.name} yet.`
              }
            )
          })
        ]
      });
      return true;
    }

    // /tier [user] [coach|manager]
    const targetUser = interaction.options.getUser('user') || interaction.user;
    if (!staffKind) {
      // Même rendu que !tier
      await handleTierCommand({
        mentions: { users: { first: () => targetUser } },
        author: targetUser,
        reply: (payload) => interaction.editReply(payload)
      });
      return true;
    }

    const ranking = await fetchStaffRanking(supabase, staffKind);
    const index = ranking.findIndex((entry) => String(entry.discordId || '') === String(targetUser.id));
    if (index === -1) {
      await interaction.editReply({
        content: localizeText(
          {
            fr: '<@{userId}> n’a pas de points de {role} pour le moment.',
            en: '<@{userId}> has no {role} points yet.'
          },
          { userId: targetUser.id, role: staffKind },
        ),
        allowedMentions: { parse: [] }
      });
      return true;
    }

    const staffDescription = await fetchStaffDescription(supabase, ranking[index].id, staffKind);
    await interaction.editReply({
      embeds: [
        buildStaffTierEmbed({
          kind: staffKind,
          entry: ranking[index],
          rank: index + 1,
          rankLabel: localizeText({ fr: 'Rang', en: 'Rank' }),
          pointsLabel: 'Points',
          countryLabel: localizeText({ fr: 'Pays', en: 'Country' }),
          user: targetUser,
          description: staffDescription
        })
      ]
    });
    return true;
  } catch (err) {
    errorLog(`Slash command /${name} failed:`, err);
    await interaction.editReply({ content: staffError(err), embeds: [] }).catch(() => null);
    return true;
  }
}

// ─── Message de bienvenue en privé ───────────────────────────────────────────
const WELCOME_COOLDOWN_MS = 60 * 60 * 1000; // évite le spam si quelqu'un quitte/rejoint en boucle
const welcomeSentAt = new Map();

/** Contexte du message de bienvenue (nom du serveur et pseudo). */
function buildWelcomeContext(guildContext, user) {
  return {
    guildName: guildContext?.name,
    username: user?.displayName || user?.username || ''
  };
}

/** Envoie le DM de bienvenue quand un membre rejoint le serveur. */
async function handleGuildMemberAdd(member) {
  try {
    if (!member?.user || member.user.bot) {
      return;
    }
    if (DISCORD_GUILD_ID && member.guild?.id !== DISCORD_GUILD_ID) {
      return;
    }

    const now = Date.now();
    if (now - (welcomeSentAt.get(member.id) || 0) < WELCOME_COOLDOWN_MS) {
      return;
    }
    welcomeSentAt.set(member.id, now);
    if (welcomeSentAt.size > 1000) {
      for (const [id, sentAt] of welcomeSentAt) {
        if (now - sentAt >= WELCOME_COOLDOWN_MS) welcomeSentAt.delete(id);
      }
    }

    const result = await sendWelcomeDM(member.user, buildWelcomeContext(member.guild, member.user));
    if (result.ok) {
      log(`[Welcome] DM de bienvenue envoyé à ${member.user.tag} (${member.id}).`);
    } else {
      // 50007 = l'utilisateur a fermé ses DM : cas normal, pas une erreur
      warn(`[Welcome] DM impossible pour ${member.user.tag} (${member.id}) :`, result.error?.code || result.error?.message || result.error);
    }
  } catch (err) {
    errorLog('[Welcome] Erreur dans handleGuildMemberAdd:', err);
  }
}

async function handleAdminSlashCommand(interaction) {
  if (!interaction.isChatInputCommand()) {
    return false;
  }

  const command = interaction.commandName;
  if (
    ![
      'addelo',
      'removeelo',
      'addpoints',
      'removepoints',
      'setws',
      'setls',
      'banpl',
      'unbanpl',
      'addhonor',
      'simulatematch',
      'clearqueue',
      'cancelmatch',
      'sync',
      'addplayer',
      'removeplayer',
      'resetelo',
      'counters',
      'addearnings',
      'changecountry',
      'addgn',
      'welcometest',
      'disablepl',
      'enablepl',
      'applyresults',
      'checkteams',
      'validatetournament',
      'registration',
      'blacklist',
      'setup',
      'testflow',
      'tournoi'
    ].includes(command)
  ) {
    return false;
  }

  // Rôle dédié : accès à /changecountry uniquement (les autres commandes restent réservées aux admins)
  const COUNTRY_ONLY_ROLE_IDS = ['1236738451018223768', '1571988073124856018'];
  const canChangeCountry =
    command === 'changecountry' && COUNTRY_ONLY_ROLE_IDS.some((id) => interaction.member?.roles?.cache?.has(id));
  const hasPermission = hasPLAdminAccess(interaction) || canChangeCountry;
  if (!hasPermission && command !== 'counters') {
    await interaction.reply({
      content: localizeText({
        fr: "❌ Vous n'avez pas la permission d'utiliser cette commande.",
        en: "❌ You don't have permission to use this command."
      }),
      flags: MessageFlags.Ephemeral
    });
    return true;
  }

  // /welcometest : t'envoie le message de bienvenue en privé pour le prévisualiser
  if (command === 'welcometest') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await sendWelcomeDM(
      interaction.user,
      buildWelcomeContext(interaction.guild, interaction.user)
    );

    if (result.ok) {
      await interaction.editReply({
        content: localizeText({
          fr: '✅ Message de bienvenue envoyé en privé. Regarde tes DM !',
          en: '✅ Welcome message sent to your DMs. Check them!'
        })
      });
    } else {
      // DM fermés : on affiche l'aperçu ici (visible uniquement par toi)
      await interaction.editReply({
        content: localizeText({
          fr: "⚠️ Je n'ai pas pu t'écrire en privé (DM fermés ?). Voici l'aperçu :",
          en: "⚠️ I couldn't DM you (DMs closed?). Here is the preview:"
        }),
        ...result.payload
      });
    }
    return true;
  }

  if (command === 'cancelmatch') {
    const matchId = interaction.options.getInteger('match_id', true);
    const matchState = activeMatches.get(matchId);

    if (!matchState) {
      await interaction.reply({
        content: localizeText({ fr: 'Match introuvable.', en: 'Match not found.' }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    if (!matchState.isPl) {
      await interaction.reply({
        content: localizeText({
          fr: 'Cette commande est réservée aux matchs Ascension To Heaven.',
          en: 'This command is reserved for Ascension To Heaven matches.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    if (matchState.resolved) {
      await interaction.reply({
        content: localizeText({ fr: 'Ce match est déjà terminé.', en: 'This match is already completed.' }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    if (matchState.participants.has(interaction.user.id)) {
      await interaction.reply({ content: '❌ You played this match: ask another admin.', flags: MessageFlags.Ephemeral });
      return true;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const summary = await finalizeMatchOutcome(matchState, 'cancel', interaction.user.id, interaction.client);
      if (!summary) {
        await interaction.editReply({
          content: localizeText({ fr: 'Le match est déjà annulé.', en: 'The match is already cancelled.' })
        });
        return true;
      }

      const guildContext = interaction.guild;
      const roleId = matchState.lobbyRoleId || findRoleIdByName(guildContext, UNKNOWN_PING_ROLE_NAME);
      const roleMention = roleId ? `<@&${roleId}>` : null;
      const notificationChannel = await interaction.client.channels.fetch(matchState.channelId).catch(() => null);

      if (notificationChannel?.isTextBased()) {
        await notificationChannel.send({
          content: [
            roleMention,
            localizeText({
              fr: `⚠️ Match Ascension To Heaven #${matchState.matchId} annulé.`,
              en: `⚠️ Ascension To Heaven match #${matchState.matchId} cancelled.`
            })
          ]
            .filter(Boolean)
            .join(' '),
          embeds: [buildMatchEmbed(matchState, summary)],
          allowedMentions: roleId ? { roles: [roleId] } : undefined
        });
      }

      await sendLogMessage(
        [`⚠️ Match #${matchState.matchId} cancelled (admin command).`, summary.text].join('\n')
      );

      await interaction.editReply({
        content: localizeText({ fr: 'Match Ascension To Heaven annulé.', en: 'Ascension To Heaven match cancelled.' })
      });
    } catch (err) {
      errorLog('Failed to cancel match:', err);
      await interaction.editReply({
        content: localizeText({
          fr: "Erreur lors de l'annulation du match.",
          en: 'Error while cancelling the match.'
        })
      });
    }

    return true;
  }

  if (command === 'disablepl' || command === 'enablepl') {
    const enable = command === 'enablepl';
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      await setPlSystemEnabled(enable);
      await interaction.editReply({
        content: enable
          ? localizeText({
              fr: '✅ Système Ascension To Heaven réactivé : attribution automatique des rôles de rang et commandes Ascension To Heaven rétablies.',
              en: '✅ Ascension To Heaven system re-enabled: automatic rank roles and Ascension To Heaven commands are back.'
            })
          : localizeText({
              fr: '⛔ Système Ascension To Heaven désactivé : plus d’attribution automatique des rôles de rang (bronze, or, top/bottom…) et les commandes Ascension To Heaven ne répondent plus.',
              en: '⛔ Ascension To Heaven system disabled: no more automatic rank roles (bronze, gold, top/bottom…) and Ascension To Heaven commands no longer respond.'
            })
      });
    } catch (err) {
      errorLog('Failed to update PL system setting:', err);
      await interaction.editReply({
        content: localizeText({
          fr: '❌ Impossible de mettre à jour le réglage Ascension To Heaven.',
          en: '❌ Could not update the Ascension To Heaven setting.'
        })
      });
    }

    return true;
  }

  if (command === 'applyresults') {
    await handleApplyResultsSlash(interaction);
    return true;
  }

  if (command === 'registration') {
    await registration.handleRegistrationSlash(interaction);
    return true;
  }

  if (command === 'blacklist') {
    await registration.handleBlacklistSlash(interaction);
    return true;
  }

  if (command === 'setup') {
    await prescup.handleSetupSlash(interaction);
    return true;
  }

  if (command === 'testflow') {
    await testflow.handleTestflowSlash(interaction);
    return true;
  }

  if (command === 'tournoi') {
    await tournament.handleTournoiSlash(interaction);
    return true;
  }

  if (command === 'checkteams') {
    await handleCheckTeamsSlash(interaction);
    return true;
  }

  if (command === 'validatetournament') {
    await handleValidateTournamentSlash(interaction);
    return true;
  }

  if (command === 'sync') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await syncAllRankRoles(interaction.guild);
      await interaction.editReply({
        content: localizeText(
          {
            fr: '✅ Synchronisation des rôles de rang terminée ({synced} joueurs synchronisés).',
            en: '✅ Rank role synchronization completed ({synced} players synced).'
          },
          { synced: result.synced }
        )
      });
    } catch (err) {
      errorLog('Failed to synchronize rank roles:', err);
      await interaction.editReply({
        content: localizeText({
          fr: '❌ Erreur pendant la synchronisation des rôles de rang.',
          en: '❌ Error while synchronizing rank roles.'
        })
      });
    }

    return true;
  }

  if (command === 'resetelo') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const { data: allPlayers, error: fetchError } = await supabase
        .from('players')
        .select('discord_id,games_played,wins,losses')
        .not('discord_id', 'is', null);

      if (fetchError) {
        throw fetchError;
      }

      const { error: resetError } = await supabase
        .from('players')
        .update({ solo_elo: DEFAULT_ELO })
        .not('id', 'is', null);

      if (resetError) {
        throw resetError;
      }

      const players = Array.isArray(allPlayers) ? allPlayers : [];
      let rolesUpdated = 0;

      for (const player of players) {
        const discordId = player?.discord_id?.toString();
        if (!discordId) {
          continue;
        }

        const gamesPlayed =
          typeof player?.games_played === 'number'
            ? player.games_played
            : (Number(player?.wins || 0) + Number(player?.losses || 0));
        const shouldKeepPLRole = gamesPlayed > 0;
        await syncMemberRankRole(interaction.guild, discordId, DEFAULT_ELO, {
          assignRankRole: false,
          removePlPlayerRole: !shouldKeepPLRole
        });
        rolesUpdated += 1;
      }

      performanceStores.playerStore.invalidateRankingSnapshot();

      await interaction.editReply({
        content: localizeText(
          {
            fr: '✅ AP réinitialisé à **{elo}** pour tous les joueurs. Rôles nettoyés pour **{count}** membres.',
            en: '✅ AP reset to **{elo}** for all players. Roles cleaned for **{count}** members.'
          },
          { elo: DEFAULT_ELO, count: rolesUpdated }
        )
      });
    } catch (err) {
      errorLog('Failed to reset all Elo values:', err);
      await interaction.editReply({
        content: localizeText({
          fr: "❌ Impossible de réinitialiser l'AP global.",
          en: '❌ Unable to reset global AP.'
        })
      });
    }

    return true;
  }

  if (command === 'banpl') {
    const targetUser = interaction.options.getUser('player', true);
    const durationInput = interaction.options.getString('duration', true);
    const durationMs = parseDurationToMs(durationInput);

    if (!durationMs) {
      await interaction.reply({
        content: localizeText({
          fr: 'Durée invalide. Utilisez un format comme `30m`, `2h`, `1d`.',
          en: 'Invalid duration. Use a format like `30m`, `2h`, `1d`.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const until = Date.now() + durationMs;
    await setRuntimePlBan(targetUser.id, until);

    await interaction.reply({
      content: localizeText(
        {
          fr: '🚫 <@{userId}> ne peut plus utiliser `!join` pendant {duration}.',
          en: '🚫 <@{userId}> can no longer use `!join` for {duration}.'
        },
        { userId: targetUser.id, duration: formatDurationMinutes(durationMs) }
      ),
      flags: MessageFlags.Ephemeral
    });

    return true;
  }

  if (command === 'addhonor') {
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (!hasPLAdminAccess(interaction)) {
      await reply('Staff only.');
      return true;
    }
    const target = interaction.options.getUser('player', true);
    const { data: player, error } = await supabase.from('players').select('honor').eq('discord_id', target.id).maybeSingle();
    if (error || !player) {
      await reply('❌ Player not found.');
      return true;
    }
    const before = player.honor ?? ascension.RULES.honorStart;
    const after = Math.max(0, Math.min(ascension.RULES.honorMax, before + interaction.options.getInteger('amount', true)));
    const res = await supabase.rpc('adjust_honor', { p_discord_id: target.id, p_delta: after - before });
    if (res.error) {
      errorLog('addhonor failed:', res.error.message);
      await reply('❌ Unable to update Honor.');
      return true;
    }
    await applyHonorChange(target.id);
    await reply(`✅ <@${target.id}>: Honor ${before} → ${after}`);
    return true;
  }

  if (command === 'unbanpl') {
    const targetUser = interaction.options.getUser('player', true);
    const wasBanned = getPLBanRemainingMs(targetUser.id) > 0;

    await removeRuntimePlBan(targetUser.id);

    await interaction.reply({
      content: wasBanned
        ? localizeText(
            { fr: '✅ <@{userId}> peut de nouveau utiliser `!join`.', en: '✅ <@{userId}> can use `!join` again.' },
            { userId: targetUser.id }
          )
        : localizeText(
            { fr: 'ℹ️ <@{userId}> n’était pas banni.', en: 'ℹ️ <@{userId}> was not banned.' },
            { userId: targetUser.id }
          ),
      flags: MessageFlags.Ephemeral
    });

    return true;
  }

  if (command === 'simulatematch') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const blueUsers = [
      interaction.options.getUser('blue1', true),
      interaction.options.getUser('blue2', true),
      interaction.options.getUser('blue3', true)
    ];
    const redUsers = [
      interaction.options.getUser('red1', true),
      interaction.options.getUser('red2', true),
      interaction.options.getUser('red3', true)
    ];

    const allUsers = [...blueUsers, ...redUsers];
    const uniqueIds = new Set(allUsers.map((user) => user.id));
    if (uniqueIds.size !== allUsers.length) {
      await interaction.editReply({
        content: localizeText({
          fr: '❌ Chaque joueur ne peut apparaître qu’une seule fois dans le match.',
          en: '❌ Each player can only appear once in the match.'
        })
      });
      return true;
    }

    try {
      const participants = [];
      for (const user of allUsers) {
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        const displayName = member?.displayName || user.username;
        const profile = await getOrCreatePlayer(user.id, displayName);
        participants.push(buildQueueEntry({ id: user.id, displayName, user }, profile));
      }

      // Lance le flow complet : teams tirées au sort, map, salon/fil, rôle de lobby
      // et boutons de vote — identique à un vrai match, rien n'est appliqué en avance.
      const state = await startMatch(participants, interaction.channel, false);

      await interaction.editReply({
        content: localizeText(
          {
            fr: '✅ Match simulé #{matchId} lancé — teams, map, fil et votes sont en place.',
            en: '✅ Simulated match #{matchId} launched — teams, map, thread and votes are ready.'
          },
          { matchId: state.matchId }
        )
      });
    } catch (err) {
      errorLog('Failed to simulate match:', err);
      await interaction.editReply({
        content: localizeText(
          { fr: '❌ Impossible de simuler le match : {error}', en: '❌ Unable to simulate the match: {error}' },
          { error: err.message }
        )
      });
    }

    return true;
  }

  if (command === 'clearqueue') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const cleared = await clearRuntimePlQueue(interaction.guild.id);
    await sendOrUpdateQueueMessage(interaction.guild, plQueueChannel);

    await interaction.editReply({
      content: cleared
        ? localizeText({ fr: '✅ File vidée (primaire + secondaire).', en: '✅ Queue cleared (primary + secondary).' })
        : localizeText({ fr: '❌ Impossible de vider la file pour le moment.', en: '❌ Unable to clear the queue.' })
    });

    return true;
  }

  if (command === 'counters') {
    const rawName = interaction.options.getString('brawler', true);
    const brawler = draft.resolveBrawler(rawName);

    if (!brawler) {
      await interaction.reply({ content: `❌ Brawler inconnu : **${rawName}**`, flags: MessageFlags.Ephemeral });
      return true;
    }

    const directCounters = draft.getLearnedCounters(brawler, null);
    const communityDuos = draft.getPartnerStats(brawler, null).map((d) => ({
      partner: d.partner,
      ratio: Math.round(d.ratio * 100),
      samples: d.samples,
      source: d.source
    }));

    const embed = new EmbedBuilder()
      .setTitle(`🎯 Counters & Synergies — ${brawler}`)
      .setColor(0xe74c3c)
      .setTimestamp(new Date());

    embed.addFields({
      name: '🛡️ Counters (appris en priorité sur les vrais résultats, sinon table de secours)',
      value: directCounters.length ? directCounters.join(', ') : '—'
    });

    if (communityDuos.length) {
      const realDuos = communityDuos.filter((d) => d.source.startsWith('real'));
      const otherDuos = communityDuos.filter((d) => !d.source.startsWith('real'));
      if (realDuos.length) {
        embed.addFields({
          name: '🏆 Duos confirmés par de vrais matchs (win rate)',
          value: realDuos.slice(0, 10).map((d) => `${d.partner} (${d.ratio}%, ${d.samples} matchs)`).join(', ')
        });
      }
      if (otherDuos.length) {
        embed.addFields({
          name: '🤝 Duos communautaires (votes, win rate ≥65%)',
          value: otherDuos.slice(0, 10).map((d) => `${d.partner} (${d.ratio}%)`).join(', ')
        });
      }
    }

    await interaction.reply({ embeds: [embed] });
    return true;
  }

  if (command === 'addplayer' || command === 'removeplayer') {
    if (!interaction.guild) {
      await interaction.reply({
        content: localizeText({
          fr: 'Cette commande doit être utilisée dans le serveur.',
          en: 'This command must be used in the server.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const targetUser = interaction.options.getUser('player', true);
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

    if (!member) {
      await interaction.reply({
        content: localizeText({ fr: 'Joueur introuvable sur le serveur.', en: 'Player not found in this server.' }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const shouldAdd = command === 'addplayer';
    const hasRole = athRegister.hasRole(member);

    if (shouldAdd && hasRole) {
      await interaction.reply({
        content: localizeText({
          fr: 'Ce joueur possède déjà le rôle joueur Ascension To Heaven.',
          en: 'This player already has the Ascension To Heaven player role.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    if (!shouldAdd && !hasRole) {
      await interaction.reply({
        content: localizeText({
          fr: 'Ce joueur ne possède pas le rôle joueur Ascension To Heaven.',
          en: 'This player does not have the Ascension To Heaven player role.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    try {
      if (shouldAdd) {
        await member.roles.add(await athRegister.ensureRole(member.guild), 'Commande /addplayer');
      } else {
        await member.roles.remove(await athRegister.ensureRole(member.guild), 'Commande /removeplayer');
      }

      await interaction.reply({
        content: localizeText(
          shouldAdd
            ? {
                fr: '✅ Rôle joueur Ascension To Heaven ajouté à <@{userId}>.',
                en: '✅ Ascension To Heaven player role added to <@{userId}>.'
              }
            : {
                fr: '✅ Rôle joueur Ascension To Heaven retiré à <@{userId}>.',
                en: '✅ Ascension To Heaven player role removed from <@{userId}>.'
              },
          { userId: targetUser.id }
        ),
        flags: MessageFlags.Ephemeral
      });
    } catch (err) {
      errorLog(`Failed to ${shouldAdd ? 'add' : 'remove'} PL player role:`, err);
      await interaction.reply({
        content: localizeText({
          fr: `❌ Impossible de ${shouldAdd ? 'donner' : 'retirer'} le rôle joueur Ascension To Heaven.`,
          en: `❌ Unable to ${shouldAdd ? 'grant' : 'remove'} the Ascension To Heaven player role.`
        }),
        flags: MessageFlags.Ephemeral
      });
    }

    return true;
  }

  const targetUser = interaction.options.getUser('player', true);

  let displayName = targetUser.username;
  if (interaction.guild) {
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    displayName = member?.displayName || displayName;
  }

  let player;
  try {
    player = await getOrCreatePlayer(targetUser.id, displayName);
  } catch (err) {
    errorLog('Failed to fetch player for admin update:', err);
    await interaction.reply({
      content: localizeText({
        fr: 'Impossible de récupérer le profil du joueur.',
        en: 'Unable to retrieve the player profile.'
      }),
      flags: MessageFlags.Ephemeral
    });
    return true;
  }

  if (command === 'setws' || command === 'setls') {
    const value = interaction.options.getInteger('value', true);
    const payload =
      command === 'setws'
        ? { win_streak: value, lose_streak: 0 }
        : { win_streak: 0, lose_streak: value };

    try {
      const { error } = await supabase.from('players').update(payload).eq('id', player.id);
      if (error) {
        throw error;
      }

      performanceStores.playerStore.invalidatePlayer(targetUser.id);
    } catch (err) {
      errorLog('Failed to update streak:', err);
      await interaction.reply({
        content: localizeText({
          fr: 'Erreur lors de la mise à jour de la série.',
          en: 'Error while updating streak.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const isWin = command === 'setws';
    await interaction.reply({
      content: localizeText(
        {
          fr: isWin
            ? '✅ Winstreak de <@{userId}> définie à **{value}**.'
            : '✅ Losestreak de <@{userId}> définie à **{value}**.',
          en: isWin
            ? '✅ <@{userId}> win streak set to **{value}**.'
            : '✅ <@{userId}> lose streak set to **{value}**.'
        },
        { userId: targetUser.id, value }
      ),
      flags: MessageFlags.Ephemeral
    });

    return true;
  }

  if (command === 'addearnings' || command === 'changecountry' || command === 'addgn') {
    const { data: existingProfile, error: fetchProfileError } = await supabase
      .from('lfn_player_profiles')
      .select('*')
      .eq('player_id', player.id)
      .maybeSingle();

    if (fetchProfileError && fetchProfileError.code !== 'PGRST116') {
      errorLog('Failed to fetch player profile:', fetchProfileError);
      await interaction.reply({
        content: localizeText({
          fr: 'Erreur lors de la récupération du profil du joueur.',
          en: 'Error while fetching the player profile.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const basePayload = {
      player_id: player.id,
      country_code: existingProfile?.country_code || 'FR',
      description: existingProfile?.description || '',
      ballon_dor: existingProfile?.ballon_dor || 0,
      golden_nullser: existingProfile?.golden_nullser || 0,
      team_id: existingProfile?.team_id || null,
      earnings: existingProfile?.earnings || 0,
      updated_at: new Date().toISOString()
    };

    if (command === 'addearnings') {
      const delta = interaction.options.getNumber('amount', true);
      const currentEarnings = Number(existingProfile?.earnings || 0);
      const nextEarnings = Math.max(0, Math.round((currentEarnings + delta) * 100) / 100);

      const { error: upsertError } = await supabase
        .from('lfn_player_profiles')
        .upsert({ ...basePayload, earnings: nextEarnings }, { onConflict: 'player_id' });

      if (upsertError) {
        errorLog('Failed to update player earnings:', upsertError);
        await interaction.reply({
          content: localizeText({
            fr: 'Erreur lors de la mise à jour des gains.',
            en: 'Error while updating earnings.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return true;
      }

      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(localizeText({ fr: 'Gains mis à jour', en: 'Earnings updated' }))
            .setDescription(`<@${targetUser.id}>`)
            .addFields(
              { name: localizeText({ fr: 'Anciens gains', en: 'Previous earnings' }), value: `${currentEarnings.toFixed(2)} €`, inline: true },
              { name: localizeText({ fr: 'Nouveaux gains', en: 'New earnings' }), value: `${nextEarnings.toFixed(2)} €`, inline: true },
              { name: localizeText({ fr: 'Delta', en: 'Delta' }), value: `${delta >= 0 ? '+' : ''}${delta} €`, inline: true }
            )
            .setColor(delta >= 0 ? 0x2ecc71 : 0xe74c3c)
            .setTimestamp(new Date())
        ],
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    if (command === 'addgn') {
      const delta = interaction.options.getInteger('amount') ?? 1;
      const currentGn = Number(existingProfile?.golden_nullser || 0);
      const nextGn = Math.max(0, currentGn + delta);

      const { error: upsertError } = await supabase
        .from('lfn_player_profiles')
        .upsert({ ...basePayload, golden_nullser: nextGn }, { onConflict: 'player_id' });

      if (upsertError) {
        errorLog('Failed to update player golden nullser count:', upsertError);
        await interaction.reply({
          content: localizeText({
            fr: 'Erreur lors de la mise à jour du nombre de Golden Nullser.',
            en: 'Error while updating the Golden Nullser count.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return true;
      }

      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(localizeText({ fr: 'Golden Nullser mis à jour', en: 'Golden Nullser updated' }))
            .setDescription(`<@${targetUser.id}>`)
            .addFields(
              { name: localizeText({ fr: 'Ancien total', en: 'Previous total' }), value: `${currentGn}`, inline: true },
              { name: localizeText({ fr: 'Nouveau total', en: 'New total' }), value: `${nextGn}`, inline: true },
              { name: localizeText({ fr: 'Delta', en: 'Delta' }), value: `${delta >= 0 ? '+' : ''}${delta}`, inline: true }
            )
            .setColor(delta >= 0 ? 0xf1c40f : 0xe74c3c)
            .setTimestamp(new Date())
        ],
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    // command === 'changecountry'
    const rawCountry = interaction.options.getString('country', true);
    const resolved = resolveCountry(rawCountry);

    if (!resolved) {
      await interaction.reply({
        content: localizeText(
          {
            fr: '❌ Pays introuvable : "{query}". Essaie avec le nom complet (ex: "France") ou le code ISO à 2 lettres (ex: "FR").',
            en: '❌ Country not found: "{query}". Try the full name (e.g. "France") or the 2-letter ISO code (e.g. "FR").'
          },
          { query: rawCountry }
        ),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const previousCountryCode = existingProfile?.country_code || 'FR';

    const { error: upsertError } = await supabase
      .from('lfn_player_profiles')
      .upsert({ ...basePayload, country_code: resolved.code }, { onConflict: 'player_id' });

    if (upsertError) {
      errorLog('Failed to update player country:', upsertError);
      await interaction.reply({
        content: localizeText({
          fr: 'Erreur lors de la mise à jour du pays.',
          en: 'Error while updating the country.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    await interaction.reply({
      content: localizeText(
        {
          fr: '✅ Pays de <@{userId}> mis à jour : **{previous}** → **{next}** ({name}).',
          en: '✅ <@{userId}> country updated: **{previous}** → **{next}** ({name}).'
        },
        { userId: targetUser.id, previous: previousCountryCode, next: resolved.code, name: resolved.name }
      ),
      flags: MessageFlags.Ephemeral
    });
    return true;
  }

  const amount = interaction.options.getInteger('amount', true);
  if (command === 'addpoints' || command === 'removepoints') {
    // Les points de tier existent en 3 versions : joueur, coach, manager (colonnes séparées)
    const pointsRole = interaction.options.getString('role') || 'player';
    const roleFields = {
      player: { pointsKey: 'points', tierKey: 'tier', label: { fr: 'joueur', en: 'player' } },
      coach: { pointsKey: 'coach_points', tierKey: 'coach_tier', label: { fr: 'coach', en: 'coach' } },
      manager: { pointsKey: 'manager_points', tierKey: 'manager_tier', label: { fr: 'manager', en: 'manager' } }
    }[pointsRole];
    const { pointsKey, tierKey } = roleFields;
    const isAdd = command === 'addpoints';
    const signedDelta = isAdd ? amount : -amount;
    const roleLabel = localizeText(roleFields.label);

    // La création des rôles Discord peut dépasser 3 s : on prend la main avant
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const activeSeasonId = await getActiveSeasonId();
    if (!activeSeasonId) {
      await interaction.editReply({
        content: localizeText({
          fr: 'Aucune saison active trouvée pour mettre à jour les points de tier.',
          en: 'No active season found to update tier points.'
        })
      });
      return true;
    }

    const { data: existingTierEntry, error: fetchTierError } = await supabase
      .from('lfn_player_tier_points')
      .select(`${pointsKey},${tierKey}`)
      .eq('player_id', player.id)
      .eq('season_id', activeSeasonId)
      .maybeSingle();

    if (fetchTierError) {
      errorLog('Failed to fetch current tier points:', fetchTierError);
      await interaction.editReply({
        content:
          fetchTierError.code === '42703'
            ? localizeText({
                fr: 'Colonnes coach/manager manquantes : exécute la migration SQL 202610120001 sur Supabase.',
                en: 'Coach/manager columns are missing: run the 202610120001 SQL migration on Supabase.'
              })
            : localizeText({
                fr: 'Erreur lors de la récupération des points de tier.',
                en: 'Error while fetching tier points.'
              })
      });
      return true;
    }

    const currentPoints = Number(existingTierEntry?.[pointsKey] || 0);
    const nextPoints = Math.max(0, currentPoints + signedDelta);
    const currentTier = existingTierEntry?.[tierKey] || (pointsRole === 'player' ? 'Tier E' : 'No Tier');

    // Il faut connaître les points de TOUS les joueurs de la saison pour
    // appliquer correctement la règle Tier S = meilleurs des Tier A.
    const { data: seasonPointsRows, error: seasonPointsError } = await supabase
      .from('lfn_player_tier_points')
      .select(`player_id, ${pointsKey}`)
      .eq('season_id', activeSeasonId);

    if (seasonPointsError) {
      errorLog('Failed to fetch season points for tier recompute:', seasonPointsError);
      await interaction.editReply({
        content: localizeText({ fr: 'Erreur lors du calcul du tier.', en: 'Error while computing tier.' })
      });
      return true;
    }

    const seasonPoints = (seasonPointsRows || [])
      .filter((row) => row.player_id !== player.id)
      .map((row) => ({ player_id: row.player_id, points: Number(row[pointsKey] || 0) }));
    seasonPoints.push({ player_id: player.id, points: nextPoints });

    const tierMap = computeTiersForSeason(seasonPoints);
    const recalculatedTier = tierMap.get(player.id) ?? null;

    const upsertPayload = {
      player_id: player.id,
      season_id: activeSeasonId,
      [pointsKey]: nextPoints,
      // Joueur : le tier reste "Tier E" par défaut ; coach/manager : null = pas de rôle
      [tierKey]: pointsRole === 'player' ? recalculatedTier || 'Tier E' : recalculatedTier,
      updated_at: new Date().toISOString()
    };

    const { error: updateTierError } = await supabase
      .from('lfn_player_tier_points')
      .upsert(upsertPayload, { onConflict: 'player_id,season_id' });

    if (updateTierError) {
      errorLog('Failed to update tier points:', updateTierError);
      await interaction.editReply({
        content: localizeText({
          fr: 'Erreur lors de la mise à jour des points de tier.',
          en: 'Error while updating tier points.'
        })
      });
      return true;
    }

    if (pointsRole === 'player') {
      await upsertSeasonStatsForPlayer(player.id, {
        points: nextPoints,
        tier: recalculatedTier || 'Tier E',
        wins: Number(player.wins || 0),
        losses: Number(player.losses || 0),
        games_played: Number(player.games_played || 0),
        solo_elo: Number(player.solo_elo || DEFAULT_ELO)
      });
      await syncSingleMemberTierRole(interaction.guild, targetUser.id, recalculatedTier);
    } else {
      await syncSingleMemberStaffRoles(interaction.guild, targetUser.id, { [pointsRole]: recalculatedTier });
    }

    // La frontière Tier S a pu bouger pour d'autres : synchro complète en arrière-plan
    syncTiersWithRoles().catch((err) => errorLog('Background tier sync after points change failed:', err));

    performanceStores.playerStore.invalidateRankingSnapshot();
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(
            isAdd
              ? localizeText({ fr: 'Points de tier ajoutés', en: 'Tier points added' })
              : localizeText({ fr: 'Points de tier retirés', en: 'Tier points removed' })
          )
          .setDescription(`<@${targetUser.id}> · ${roleLabel}`)
          .addFields(
            {
              name: localizeText({ fr: 'Anciens points', en: 'Previous points' }),
              value: `${Math.round(currentPoints)}`,
              inline: true
            },
            {
              name: localizeText({ fr: 'Nouveaux points', en: 'New points' }),
              value: `${Math.round(nextPoints)}`,
              inline: true
            },
            {
              name: localizeText({ fr: 'Delta', en: 'Delta' }),
              value: `${nextPoints - currentPoints >= 0 ? '+' : ''}${nextPoints - currentPoints}`,
              inline: true
            },
            {
              name: localizeText({ fr: 'Tier', en: 'Tier' }),
              value: `${currentTier} → ${recalculatedTier || 'No Tier'}`,
              inline: true
            }
          )
          .setColor(isAdd ? 0x2ecc71 : 0xe74c3c)
          .setTimestamp(new Date())
      ]
    });
    return true;
  }

  const delta = command === 'addelo' ? amount : -amount;
  const currentElo = normalizeRating(player.solo_elo);
  const nextElo = Math.max(0, currentElo + delta);

  try {
    const { error } = await supabase
      .from('players')
      .update({ solo_elo: nextElo })
      .eq('id', player.id);

    if (error) {
      throw error;
    }

    performanceStores.playerStore.invalidatePlayer(targetUser.id);
  } catch (err) {
    errorLog('Failed to update player elo:', err);
    await interaction.reply({
      content: localizeText({
        fr: "Erreur lors de la mise à jour de l'AP.",
        en: 'Error while updating AP.'
      }),
      flags: MessageFlags.Ephemeral
    });
    return true;
  }

  const embed = new EmbedBuilder()
    .setTitle(
      command === 'addelo'
        ? localizeText({ fr: 'AP ajouté', en: 'AP added' })
        : localizeText({ fr: 'AP retiré', en: 'AP removed' })
    )
    .setDescription(`<@${targetUser.id}>`)
    .addFields(
      { name: localizeText({ fr: 'Ancien AP', en: 'Previous AP' }), value: `${Math.round(currentElo)}`, inline: true },
      { name: localizeText({ fr: 'Nouveau AP', en: 'New AP' }), value: `${Math.round(nextElo)}`, inline: true },
      { name: localizeText({ fr: 'Delta', en: 'Delta' }), value: `${delta}`, inline: true }
    )
    .setColor(command === 'addelo' ? 0x2ecc71 : 0xe74c3c)
    .setTimestamp(new Date());

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  return true;
}

function getQueueLockRemainingMs(userId) {
  const until = dodgeQueueLocks.get(userId);
  if (!until) {
    return 0;
  }

  const remaining = until - Date.now();
  if (remaining <= 0) {
    dodgeQueueLocks.delete(userId);
    return 0;
  }

  return remaining;
}

function getPLBanRemainingMs(userId) {
  const until = plJoinBanLocks.get(userId);
  if (!until) {
    return 0;
  }

  const remaining = until - Date.now();
  if (remaining <= 0) {
    plJoinBanLocks.delete(userId);
    removeRuntimePlBan(userId).catch((err) =>
      warn('Unable to clean up expired PL ban:', err?.message || err)
    );
    return 0;
  }

  return remaining;
}

// === RUNTIME PL BANS (Supabase) ===
// Table runtime_pl_bans expected columns:
// user_id (text, PK), expires_at (timestamptz)

async function loadRuntimePlBans() {
  const { data, error } = await supabase.from('runtime_pl_bans').select('user_id, expires_at');

  if (error) {
    warn('Unable to load runtime PL bans:', error.message);
    return;
  }

  const now = Date.now();
  const expiredIds = [];

  for (const row of data || []) {
    const until = new Date(row.expires_at).getTime();
    if (!Number.isFinite(until) || until <= now) {
      expiredIds.push(row.user_id);
      continue;
    }
    plJoinBanLocks.set(row.user_id, until);
  }

  if (expiredIds.length) {
    await supabase.from('runtime_pl_bans').delete().in('user_id', expiredIds);
  }
}

async function setRuntimePlBan(userId, until) {
  plJoinBanLocks.set(userId, until);

  const { error } = await supabase
    .from('runtime_pl_bans')
    .upsert({ user_id: userId, expires_at: new Date(until).toISOString() }, { onConflict: 'user_id' });

  if (error) {
    errorLog('Unable to persist PL ban:', error.message);
    return { persisted: false };
  }

  return { persisted: true };
}

async function removeRuntimePlBan(userId) {
  plJoinBanLocks.delete(userId);

  const { error } = await supabase.from('runtime_pl_bans').delete().eq('user_id', userId);

  if (error) {
    errorLog('Unable to remove PL ban:', error.message);
    return { removed: false };
  }

  return { removed: true };
}

/**
 * Determines whether a Discord member has PL admin access.
 * Accepts either an interaction/message object (with .member / .memberPermissions)
 * or a raw GuildMember, so the same check works for slash commands, message
 * commands and select menu interactions.
 *
 * @param {import('discord.js').Interaction|import('discord.js').Message|import('discord.js').GuildMember} source
 * @returns {boolean}
 */
function hasPLAdminAccess(source) {
  const member = source?.member ?? source;
  const permissions = source?.memberPermissions ?? member?.permissions;

  if (
    permissions?.has(PermissionsBitField.Flags.ManageGuild) ||
    permissions?.has(PermissionsBitField.Flags.Administrator)
  ) {
    return true;
  }

  const roleCache = member?.roles?.cache;
  if (!roleCache) {
    return false;
  }

  return roleCache.has(PL_ADMIN_ROLE_ID) || roleCache.has(SECONDARY_PL_ADMIN_ROLE_ID);
}

// ── Système PL (rôles de rang automatiques + commandes PL), activable via /disablepl et /enablepl ──
const PL_SYSTEM_SETTING_KEY = 'pl_system_enabled';
const PL_DISABLED_COMMANDS = new Set(['profile', 'stats', 'ranks', 'lb', 'leaderboard', 'aplb', 'honorlb']);
let plRolesEnabled = true;

async function loadPlSystemSetting() {
  try {
    const { data, error } = await supabase
      .from('lfn_bot_settings')
      .select('value')
      .eq('key', PL_SYSTEM_SETTING_KEY)
      .maybeSingle();
    if (error) {
      warn('Unable to load PL system setting (default: enabled):', error.message || error);
      return;
    }
    if (typeof data?.value?.enabled === 'boolean') {
      plRolesEnabled = data.value.enabled;
    }
  } catch (err) {
    warn('Unable to load PL system setting (default: enabled):', err?.message || err);
  }
}

async function setPlSystemEnabled(enabled) {
  const { error } = await supabase
    .from('lfn_bot_settings')
    .upsert(
      { key: PL_SYSTEM_SETTING_KEY, value: { enabled }, updated_at: new Date().toISOString() },
      { onConflict: 'key' }
    );
  if (error) {
    throw error;
  }
  plRolesEnabled = enabled;
}

// Rôles des 6 rangs, retrouvés par leur nom ou créés (une seule fois même en parallèle)
let ascensionRolesPromise = null;
function ensureAscensionRoles(guildContext) {
  ascensionRolesPromise ||= (async () => {
    const roles = new Map();
    for (const { name } of ELO_RANKS) {
      const role = guildContext.roles.cache.find((entry) => entry.name === name)
        || (await guildContext.roles.create({ name, reason: 'Rang Ascension To Heaven' }));
      roles.set(name, role.id);
    }
    return roles;
  })().catch((err) => {
    ascensionRolesPromise = null;
    throw err;
  });
  return ascensionRolesPromise;
}

async function syncMemberRankRole(guildContext, discordId, rating, options = {}) {
  if (!plRolesEnabled) {
    return;
  }
  if (!guildContext?.members || !discordId) {
    return;
  }

  const { assignRankRole = true, removePlPlayerRole = false } = options;
  let { honorGate } = options;
  if (assignRankRole && honorGate === undefined) {
    const { data, error } = await supabase.from('players').select('honor_gate').eq('discord_id', discordId).maybeSingle();
    // En cas d'erreur, on ne touche pas aux rôles plutôt que de rendre un rang perdu
    if (error) return warn('Unable to read Honor gate:', error.message);
    honorGate = data?.honor_gate;
  }
  const rankRoles = await ensureAscensionRoles(guildContext);
  const roleIds = [...rankRoles.values(), ...Object.values(ELO_RANK_ROLE_IDS)].filter(Boolean);
  const managedRoleIds = [...roleIds, ...(removePlPlayerRole ? [PL_PLAYER_ROLE_ID] : [])].filter(Boolean);
  if (!managedRoleIds.length) {
    return;
  }

  const member = await performanceStores.memberStore.fetchMember(guildContext, discordId);
  if (!member?.roles?.cache) {
    return;
  }

  const targetRoleId = assignRankRole ? rankRoles.get(getRankRoleKeyByRating(rating, honorGate)) : null;
  const rolesToRemove = managedRoleIds.filter((roleId) => roleId !== targetRoleId && member.roles.cache.has(roleId));

  if (rolesToRemove.length) {
    await member.roles.remove(rolesToRemove, 'LFN rank role sync after match validation').catch(() => null);
  }

  if (assignRankRole && targetRoleId && !member.roles.cache.has(targetRoleId)) {
    await member.roles.add(targetRoleId, 'LFN rank role sync after match validation').catch(() => null);
  }
}

function getPendingMatchForUser(userId) {
  for (const matchState of activeMatches.values()) {
    // Capture vérifiée (en attente ou contestée) : les joueurs peuvent rejouer
    if (!matchState.resolved && !matchState.claim && matchState.participants?.has(userId)) {
      return matchState;
    }
  }

  for (const record of runtimeActiveMatchesCache.values()) {
    if (record?.status !== 'pending') {
      continue;
    }
    if (record.players?.state?.claim || activeMatches.get(record.players?.matchId)?.claim) {
      continue;
    }

    const players = Array.isArray(record.players)
      ? record.players
      : Array.isArray(record?.players?.ids)
        ? record.players.ids
        : [];
    if (players.includes(userId)) {
      return record;
    }
  }

  return null;
}

async function syncAllRankRoles(guildContext) {
  if (!plRolesEnabled || !guildContext) {
    return { synced: 0 };
  }

  const { data, error } = await supabase
    .from('players')
    .select('discord_id,solo_elo,honor_gate,games_played,wins,losses,active')
    .eq('active', true)
    .not('discord_id', 'is', null)
    .order('solo_elo', { ascending: false });

  if (error) {
    throw new Error(error.message || 'Unable to sync rank roles.');
  }

  let synced = 0;
  for (const player of data || []) {
    if (!player?.discord_id) {
      continue;
    }

    const normalizedElo = normalizeRating(player.solo_elo);
    const gamesPlayed =
      typeof player?.games_played === 'number'
        ? player.games_played
        : (Number(player?.wins || 0) + Number(player?.losses || 0));
    const shouldHaveRankRole = normalizedElo > DEFAULT_ELO || gamesPlayed > 0;

    await syncMemberRankRole(guildContext, player.discord_id, normalizedElo, {
      assignRankRole: shouldHaveRankRole,
      removePlPlayerRole: !shouldHaveRankRole,
      honorGate: player.honor_gate
    });
    synced += 1;
  }

  return { synced };
}


async function getSiteRankingInfo(targetDiscordId) {
  try {
    const targetIdText = targetDiscordId?.toString();

    const snapshot = await performanceStores.playerStore.getRankingSnapshot({ includeInactive: false });
    const totalPlayers = snapshot.totalPlayers;
    const playerIndex = snapshot.rankedPlayers.findIndex((entry) => entry.discord_id?.toString() === targetIdText);
    const rank = playerIndex === -1 ? null : playerIndex + 1;

    return { rank, totalPlayers };
  } catch (err) {
    warn('Unable to compute site ranking info:', err.message);
    return { rank: null, totalPlayers: null };
  }
}

async function getSiteRankingMap() {
  const snapshot = await performanceStores.playerStore.getRankingSnapshot({ includeInactive: false });
  return {
    rankingByDiscordId: snapshot.rankingByDiscordId,
    totalPlayers: snapshot.totalPlayers
  };
}

function toCountryFlag(countryCode) {
  const normalized = String(countryCode || 'FR').trim().toUpperCase();
  if (normalized === 'ZZ') {
    return '🌐'; // pays non spécifié
  }
  if (!/^[A-Z]{2}$/.test(normalized)) {
    return '🏳️';
  }
  return String.fromCodePoint(...Array.from(normalized).map((char) => 127397 + char.charCodeAt(0)));
}

// Petit retry pour absorber les ratés réseau ponctuels ("TypeError: fetch failed")
// vers Supabase, notamment lors des rafales de requêtes au démarrage du bot.
async function withNetworkRetry(label, fn, attempts = 5, baseDelayMs = 500) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await fn();
    if (!result.error) return result;
    lastError = result.error;
    const isNetworkError = /fetch failed/i.test(String(result.error?.message || result.error || ''));
    if (!isNetworkError || attempt === attempts) return result;
    const delayMs = baseDelayMs * Math.pow(2, attempt - 1); // 500, 1000, 2000, 4000...
    warn(`[${label}] Tentative ${attempt}/${attempts} échouée (réseau), nouvel essai dans ${delayMs}ms:`, lastError.message || lastError);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return { data: null, error: lastError };
}

async function fetchSiteTierLeaderboard() {
  const activeSeasonId = await getActiveSeasonId();

  // Remarque : pas de relation FK déclarée entre lfn_player_tier_points et
  // lfn_player_profiles côté PostgREST, donc un embed jointe échouerait à
  // chaque appel ("Could not find a relationship..."). On va directement
  // sur les requêtes séparées plutôt que de perdre un aller-retour à chaque cycle.
  const { data: pointsData, error: pointsError } = await withNetworkRetry('fetchSiteTierLeaderboard:points', () => (
    activeSeasonId
      ? supabase.from('lfn_player_tier_points').select('player_id, points, tier').eq('season_id', activeSeasonId).order('points', { ascending: false })
      : supabase.from('lfn_player_tier_points').select('player_id, points, tier').order('points', { ascending: false })
  ));

  if (pointsError) throw new Error(pointsError.message);

  const filtered = (pointsData || []).filter(row => Number(row.points || 0) > 0);
  const playerIds = filtered.map(r => r.player_id);
  if (!playerIds.length) return [];

  // Note importante : on ne filtre PAS avec .in('id'/'player_id', playerIds) ici.
  // Avec ~400 joueurs, ça génère une URL GET de plusieurs milliers de caractères
  // (chaque UUID fait 36 caractères) qui peut dépasser la limite de taille d'URL
  // tolérée par certains proxys/reverse-proxys — et ça a fini par arriver en prod
  // ("TypeError: fetch failed" systématique sur la requête profiles, jamais sur
  // points qui est plus courte). Les deux tables restent petites (un nb de lignes
  // proportionnel au nombre de joueurs), donc on récupère tout et on filtre en mémoire.
  const { data: players, error: playersError } = await withNetworkRetry('fetchSiteTierLeaderboard:players', () => (
    supabase.from('players').select('id, name, discord_id, active')
  ));
  if (playersError) {
    errorLog('[fetchSiteTierLeaderboard] players en échec après retries:', playersError.message || playersError);
  }

  let { data: profiles, error: profilesError } = await withNetworkRetry('fetchSiteTierLeaderboard:profiles', () => (
    supabase.from('lfn_player_profiles').select('player_id, country_code, ballon_dor, golden_nullser, earnings, win_streak, wins, losses')
  ));
  // Colonne win_streak pas encore migrée : on retombe sur l'ancien select pour ne pas casser les pays
  if (profilesError?.code === '42703') {
    ({ data: profiles, error: profilesError } = await withNetworkRetry('fetchSiteTierLeaderboard:profiles-legacy', () => (
      supabase.from('lfn_player_profiles').select('player_id, country_code, ballon_dor, golden_nullser, earnings')
    )));
  }
  if (profilesError) {
    errorLog('[fetchSiteTierLeaderboard] profiles en échec après retries (les pays vont retomber sur FR par défaut !):', profilesError.message || profilesError);
  }

  const playerMap = new Map((players || []).map(p => [p.id, p]));
  const profileMap = new Map((profiles || []).map(p => [p.player_id, p]));

  return filtered.map(row => {
    const player = playerMap.get(row.player_id);
    if (!player || player.active === false) return null;
    const profile = profileMap.get(row.player_id);
    const countryCode = /^[A-Z]{2}$/.test(String(profile?.country_code || '').toUpperCase()) ? String(profile.country_code).toUpperCase() : 'FR';
    return {
      id: row.player_id,
      name: player.name || 'Joueur',
      discordId: player.discord_id || null,
      tier: row.tier || 'Tier E',
      points: Number(row.points || 0),
      countryCode,
      ballonDor: Number(profile?.ballon_dor || 0),
      goldenNullser: Number(profile?.golden_nullser || 0),
      earnings: Number(profile?.earnings || 0),
      winStreak: Number(profile?.win_streak || 0),
      wins: Number(profile?.wins || 0),
      losses: Number(profile?.losses || 0),
    };
  }).filter(Boolean);
}

async function fetchSiteTierPlayerByDiscordId(discordId) {
  if (!discordId) {
    return null;
  }

  const players = await fetchSiteTierLeaderboard();
  return players.find((player) => String(player?.discordId || '') === String(discordId)) || null;
}

async function fetchPLLeaderboard(limit = 50, metric = 'ap') {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const honorBoard = metric === 'honor';
  let query = supabase
    .from('players')
    .select(honorBoard ? 'name,discord_id,honor,games_played,active' : 'name,discord_id,solo_elo,honor_gate,active')
    .eq('active', true)
    .not('discord_id', 'is', null);

  // Honneur : seulement les inscrits ATH, à égalité celui qui a le plus joué passe devant
  query = honorBoard
    ? query
        .not('registered_at', 'is', null)
        .order('honor', { ascending: false, nullsFirst: false })
        .order('games_played', { ascending: false, nullsFirst: false })
    : query.order('solo_elo', { ascending: false });

  const { data, error } = await query.limit(safeLimit);

  if (error) {
    throw new Error(error.message || 'Unable to load Ascension To Heaven leaderboard.');
  }

  return Array.isArray(data) ? data : [];
}

async function fetchRostersLeaderboard(limit = 20) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  const activeSeasonId = await getActiveSeasonId();

  let teamsQuery = supabase
    .from('lfn_teams')
    .select('id,name,tag,division')
    .order('name', { ascending: true });
  if (activeSeasonId) {
    teamsQuery = teamsQuery.eq('season_id', activeSeasonId);
  }

  let matchesQuery = supabase
    .from('lfn_matches')
    .select('team_a_id,team_b_id,score_a,score_b,status,season_id');
  if (activeSeasonId) {
    matchesQuery = matchesQuery.eq('season_id', activeSeasonId);
  }

  const [{ data: teams, error: teamsError }, { data: matches, error: matchesError }] = await Promise.all([
    teamsQuery,
    matchesQuery
  ]);

  if (teamsError || matchesError) {
    throw new Error(teamsError?.message || matchesError?.message || 'Unable to load rosters leaderboard.');
  }

  const stats = new Map(
    (teams || []).map((team) => [
      String(team.id || ''),
      {
        teamId: String(team.id || ''),
        name: String(team.name || ''),
        tag: team.tag ? String(team.tag).toUpperCase() : null,
        setsWon: 0,
        setsLost: 0,
        wins: 0,
        losses: 0
      }
    ])
  );

  (matches || [])
    .filter((match) => ['finished', 'completed'].includes(String(match?.status || '').toLowerCase()))
    .forEach((match) => {
      const teamAId = String(match?.team_a_id || '');
      const teamBId = String(match?.team_b_id || '');
      const teamA = stats.get(teamAId);
      const teamB = stats.get(teamBId);
      if (!teamA || !teamB) {
        return;
      }

      const scoreA = Number(match?.score_a);
      const scoreB = Number(match?.score_b);
      if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) {
        return;
      }

      teamA.setsWon += scoreA;
      teamA.setsLost += scoreB;
      teamB.setsWon += scoreB;
      teamB.setsLost += scoreA;

      if (scoreA > scoreB) {
        teamA.wins += 1;
        teamB.losses += 1;
      } else if (scoreB > scoreA) {
        teamB.wins += 1;
        teamA.losses += 1;
      }
    });

  return Array.from(stats.values())
    .sort((a, b) => {
      if (b.setsWon !== a.setsWon) return b.setsWon - a.setsWon;
      if (a.setsLost !== b.setsLost) return a.setsLost - b.setsLost;
      if (b.wins !== a.wins) return b.wins - a.wins;
      return a.name.localeCompare(b.name, 'fr');
    })
    .slice(0, safeLimit);
}

async function getActiveSeasonId() {
  const { data, error } = await supabase
    .from('lfn_seasons')
    .select('id')
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    errorLog('Failed to resolve active season:', error);
    return null;
  }

  return data?.id || null;
}

// Saison active mise en cache 60 s : évite 1 requête lfn_seasons par joueur synchronisé
let cachedActiveSeasonForStats = null;
let cachedActiveSeasonForStatsExpires = 0;

async function getActiveSeasonCached() {
  if (cachedActiveSeasonForStats && cachedActiveSeasonForStatsExpires > Date.now()) {
    return cachedActiveSeasonForStats;
  }
  const season = await seasonSystem.getActiveSeason(supabase).catch(() => null);
  if (season?.id) {
    cachedActiveSeasonForStats = season;
    cachedActiveSeasonForStatsExpires = Date.now() + 60 * 1000;
  }
  return season;
}

async function upsertSeasonStatsForPlayer(playerId, payload) {
  const activeSeason = await getActiveSeasonCached();
  if (!activeSeason?.id || !playerId) {
    return;
  }

  const { data: existing } = await supabase
    .from('lfn_player_season_stats')
    .select('points,tier,wins,losses,games_played,solo_elo')
    .eq('season_id', activeSeason.id)
    .eq('player_id', playerId)
    .maybeSingle();

  const nextPayload = {
    points: payload.points ?? existing?.points ?? 0,
    tier: payload.tier ?? existing?.tier ?? 'Tier E',
    wins: payload.wins ?? existing?.wins ?? 0,
    losses: payload.losses ?? existing?.losses ?? 0,
    games_played: payload.games_played ?? existing?.games_played ?? 0,
    solo_elo: payload.solo_elo ?? existing?.solo_elo ?? DEFAULT_ELO
  };

  const { error } = await supabase.from('lfn_player_season_stats').upsert(
    {
      season_id: activeSeason.id,
      player_id: playerId,
      ...nextPayload,
      updated_at: new Date().toISOString()
    },
    { onConflict: 'season_id,player_id' }
  );

  if (error) {
    warn('Unable to sync season stats for player:', error.message);
  }
}

function normalizeTierInput(value) {
  if (!value) {
    return null;
  }

  const cleaned = value.toString().trim().toUpperCase();
  return ROOM_TIER_ORDER.includes(cleaned) ? cleaned : null;
}

function normalizeBestOfInput(value) {
  if (value == null) {
    return null;
  }

  if (typeof value === 'number' && BEST_OF_VALUES.includes(value)) {
    return value;
  }

  const text = value.toString().trim().toUpperCase();
  if (!text) {
    return null;
  }

  const numeric = parseInt(text, 10);
  if (!Number.isNaN(numeric) && BEST_OF_VALUES.includes(numeric)) {
    return numeric;
  }

  if (text.startsWith('BO')) {
    const suffix = parseInt(text.slice(2), 10);
    if (!Number.isNaN(suffix) && BEST_OF_VALUES.includes(suffix)) {
      return suffix;
    }
  }

  return null;
}

function getKFactorForBestOf() {
  return 80;
}

function getVolatilityMultiplierForRating(rating) {
  const normalizedRating = normalizeRating(rating);
  const entry = VOLATILITY_MULTIPLIERS.find((candidate) => normalizedRating >= candidate.min);
  return entry ? entry.multiplier : 1;
}

function getStreakKBonus(player) {
  const winStreak = Number.isFinite(player?.winStreak) ? player.winStreak : 0;
  const loseStreak = Number.isFinite(player?.loseStreak) ? player.loseStreak : 0;
  return Math.min(MAX_STREAK_K_BONUS, Math.max(0, winStreak, loseStreak));
}

function getUpsetMultiplier(playerRating, opponentAvg) {
  const diff = Math.abs(normalizeRating(playerRating) - normalizeRating(opponentAvg));

  if (diff >= 500) {
    return 1.6;
  }
  if (diff >= 350) {
    return 1.4;
  }
  if (diff >= 200) {
    return 1.2;
  }
  return 1.0;
}

function getPersonalizedKFactor(player, baseKFactor, rating, opponentAvg) {
  const streakBonus = getStreakKBonus(player);
  const upsetMultiplier = getUpsetMultiplier(rating, opponentAvg);
  const k = (baseKFactor + streakBonus) * upsetMultiplier;
  return Math.round(k);
}

function isValidTierRange(minTier, maxTier) {
  const minIndex = ROOM_TIER_ORDER.indexOf(minTier);
  const maxIndex = ROOM_TIER_ORDER.indexOf(maxTier);

  return minIndex !== -1 && maxIndex !== -1 && minIndex <= maxIndex;
}

function isTierWithinRange(playerTier, minTier, maxTier) {
  if (!playerTier || !minTier || !maxTier) {
    return false;
  }

  const playerIndex = ROOM_TIER_ORDER.indexOf(playerTier);
  const minIndex = ROOM_TIER_ORDER.indexOf(minTier);
  const maxIndex = ROOM_TIER_ORDER.indexOf(maxTier);

  if (playerIndex === -1 || minIndex === -1 || maxIndex === -1) {
    return false;
  }

  return playerIndex >= minIndex && playerIndex <= maxIndex;
}

function describeStreak(winStreak, loseStreak, { short = false } = {}) {
  const wins = Number.isFinite(winStreak) ? winStreak : 0;
  const losses = Number.isFinite(loseStreak) ? loseStreak : 0;

  if (wins > 0) {
    const label = localizeText({ fr: '🔥 **{count}**', en: '🔥 **{count}**' }, { count: wins });
    return { label, type: 'win', short };
  }

  if (losses > 0) {
    const label = localizeText({ fr: '💀 **{count}**', en: '💀 **{count}**' }, { count: losses });
    return { label, type: 'lose', short };
  }

  const neutralLabel = localizeText({ fr: '➖ **0**', en: '➖ **0**' });
  return { label: neutralLabel, type: 'neutral', short };
}

function formatPlayerList(team) {
  if (!team.length) {
    return '—';
  }

  return team
    .map(
      (player, index) => {
        const rankEmoji = formatEloRankEmoji(getEloRankByRating(player.soloElo, player.honorGate));
        return `${index + 1}. <@${player.discordId}>${rankEmoji ? ` ${rankEmoji}` : ''}`;
      }
    )
    .join('\n');
}

function calculateAverageElo(team) {
  if (!team.length) {
    return DEFAULT_ELO;
  }

  const total = team.reduce((sum, player) => sum + normalizeRating(player.soloElo), 0);
  return total / team.length;
}

function findPlayerInTeams(teams, discordId) {
  return teams.blue.find((player) => player.discordId === discordId) ||
    teams.red.find((player) => player.discordId === discordId) ||
    null;
}

function formatDodgeVoteLines(state) {
  const { dodgeVotes, teams } = state;

  if (!dodgeVotes) {
    return [];
  }

  const entries = Array.isArray(dodgeVotes)
    ? dodgeVotes
    : dodgeVotes instanceof Map
      ? [...dodgeVotes.entries()]
      : Object.entries(dodgeVotes);

  const lines = [];

  for (const [targetId, voters] of entries) {
    const voteCount = voters instanceof Set ? voters.size : Array.isArray(voters) ? voters.length : 0;
    if (!voteCount) {
      continue;
    }

    const player = findPlayerInTeams(teams, targetId);
    const playerLabel = player?.displayName || `<@${targetId}>`;

    lines.push(
      localizeText({ fr: '{name} : {count} vote(s)', en: '{name}: {count} vote(s)' }, {
        name: playerLabel,
        count: voteCount
      })
    );
  }

  return lines;
}

function buildDodgeSelectMenu(state) {
  const options = [...state.teams.blue, ...state.teams.red].map((player) => ({
    label: player.displayName || `<@${player.discordId}>`,
    value: player.discordId,
    description: localizeText({ fr: '{elo} AP', en: '{elo} AP' }, {
      elo: Math.round(normalizeRating(player.soloElo))
    })
  }));

  const select = new StringSelectMenuBuilder()
    .setCustomId(`match:dodge-select:${state.matchId}`)
    .setPlaceholder(localizeText({ fr: 'Qui a dodge ?', en: 'Who dodged?' }))
    .addOptions(options.slice(0, 25));

  return new ActionRowBuilder().addComponents(select);
}

async function applyDodgePenalty(targetPlayer) {
  if (!targetPlayer?.playerId) {
    return { success: false, reason: 'missing-profile' };
  }

  const newRating = Math.max(0, normalizeRating(targetPlayer.soloElo) - DODGE_ELO_PENALTY);
  const honor = Math.max(0, (targetPlayer.honor ?? ascension.RULES.honorStart) + ascension.RULES.honorDodge);

  const { error } = await supabase
    .from('players')
    .update({ solo_elo: newRating, locked_until: new Date(Date.now() + DODGE_QUEUE_LOCK_MS).toISOString() })
    .eq('id', targetPlayer.playerId);

  if (error) {
    throw new Error(`Unable to apply dodge penalty to ${targetPlayer.playerId}: ${error.message}`);
  }

  const { error: honorError } = await supabase.rpc('adjust_honor', {
    p_discord_id: targetPlayer.discordId, p_delta: ascension.RULES.honorDodge
  });
  if (honorError) warn('Unable to apply dodge Honor penalty:', honorError.message);

  targetPlayer.honor = honor;
  targetPlayer.soloElo = newRating;
  performanceStores.playerStore.invalidatePlayer(targetPlayer.discordId);
  const lockUntil = Date.now() + DODGE_QUEUE_LOCK_MS;
  dodgeQueueLocks.set(targetPlayer.discordId, Math.max(dodgeQueueLocks.get(targetPlayer.discordId) || 0, lockUntil));
  runInBackground('Heaven sync', syncHeaven);

  await sendLogMessage(
    localizeText(
      {
        fr: '🚫 {name} perd {penalty} AP ({count} votes dodge) et ne peut plus jouer pendant 1h.',
        en: '🚫 {name} loses {penalty} AP ({count} dodge votes) and cannot play for 1 hour.'
      },
      {
        name: targetPlayer.displayName || `<@${targetPlayer.discordId}>`,
        penalty: DODGE_ELO_PENALTY,
        count: DODGE_VOTES_REQUIRED
      }
    )
  );

  return { success: true, newRating, lockUntil };
}

async function refreshMatchMessage(matchState, client) {
  const channel = await client.channels.fetch(matchState.channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return;
  }

  const message = await channel.messages.fetch(matchState.messageId).catch(() => null);
  if (!message) {
    return;
  }

  await message.edit({ embeds: [buildMatchEmbed(matchState)], components: [buildResultButtons(false)] });
}

function buildPrivateMatchEmbed(state) {
  const { requestedBy, primaryMap, mapChoices = [], teams, createdAt } = state;
  const title = primaryMap
    ? `${primaryMap.emoji} ${primaryMap.mode} — ${primaryMap.map}`
    : localizeText({ fr: 'Partie privée', en: 'Private match' });

  const embed = new EmbedBuilder()
    .setTitle(
      localizeText({ fr: 'Partie privée — {title}', en: 'Private match — {title}' }, { title })
    )
    .setDescription(
      localizeText({ fr: 'Proposée par <@{userId}>', en: 'Created by <@{userId}>' }, { userId: requestedBy })
    )
    .addFields(
      {
        name: localizeText({ fr: 'Équipe Bleue', en: 'Blue team' }),
        value: formatPlayerList(teams.blue),
        inline: true
      },
      {
        name: localizeText({ fr: 'Équipe Rouge', en: 'Red team' }),
        value: formatPlayerList(teams.red),
        inline: true
      }
    )
    .setTimestamp(createdAt || new Date())
    .setColor(0x9b59b6)
    .setFooter({
      text: localizeText({
        fr: 'Match amical — aucun résultat enregistré',
        en: 'Friendly match — no result recorded'
      })
    });

  if (mapChoices.length) {
    const mapLines = mapChoices
      .map((choice, index) => `${index + 1}. ${choice.emoji} ${choice.mode} — **${choice.map}**`)
      .join('\n');
    embed.addFields({
      name: localizeText({ fr: 'Maps proposées', en: 'Suggested maps' }),
      value: mapLines
    });
  }

  const blueAvg = calculateAverageElo(teams.blue);
  const redAvg = calculateAverageElo(teams.red);
  const diff = Math.abs(blueAvg - redAvg);

  embed.addFields({
    name: localizeText({ fr: 'Équilibre AP', en: 'AP balance' }),
    value: [
      localizeText({ fr: 'Bleus : {value}', en: 'Blue: {value}' }, { value: Math.round(blueAvg) }),
      localizeText({ fr: 'Rouges : {value}', en: 'Red: {value}' }, { value: Math.round(redAvg) }),
      localizeText({ fr: 'Écart : {value}', en: 'Difference: {value}' }, { value: Math.round(diff) })
    ].join('\n')
  });

  return embed;
}

// Embed réduit à l'image de la carte de match (les deux équipes)
function buildMatchImageEmbed(fileName = 'match.gif') {
  return new EmbedBuilder().setColor(0xffc300).setImage(`attachment://${fileName}`);
}

function buildMatchEmbed(state, resultSummary = null) {
  if (!resultSummary) return buildMatchImageEmbed();
  const { matchId, primaryMap, mapChoices = [], teams, createdAt, votes, timeoutAt } = state;
  const votesRequired = getVotesRequired(state);
  const mapTitle = primaryMap
    ? `${primaryMap.emoji} ${primaryMap.mode} — ${primaryMap.map}`
    : localizeText({ fr: 'Match en attente', en: 'Match pending' });
  const title = matchId
    ? localizeText({ fr: 'Match #{matchId} — {mapTitle}', en: 'Match #{matchId} — {mapTitle}' }, { matchId, mapTitle })
    : mapTitle;

  const embed = new EmbedBuilder()
    .setTitle(title)
    .addFields(
      {
        name: localizeText({ fr: 'Équipe Bleue', en: 'Blue team' }),
        value: formatPlayerList(teams.blue),
        inline: true
      },
      {
        name: localizeText({ fr: 'Équipe Rouge', en: 'Red team' }),
        value: formatPlayerList(teams.red),
        inline: true
      }
    )
    .setTimestamp(createdAt || new Date())
    .setColor(resultSummary ? resultSummary.color : 0xffc300);

  if (mapChoices.length) {
    const mapLines = mapChoices
      .map((choice, index) => `${index + 1}. ${choice.emoji} ${choice.mode} — **${choice.map}**`)
      .join('\n');
    embed.addFields({
      name: localizeText({ fr: 'Maps proposées', en: 'Suggested maps' }),
      value: mapLines
    });
  }

  if (timeoutAt) {
    const cancelRelativeTime = formatDiscordTimestamp(timeoutAt, 'R');
    const cancelAbsoluteTime = formatDiscordTimestamp(timeoutAt, 'F');
    if (cancelRelativeTime) {
      embed.addFields({
        name: localizeText({ fr: 'Annulation automatique', en: 'Automatic cancellation' }),
        value: localizeText(
          {
            fr: 'Le match sera annulé {relative} ({absolute}) sans résultat.',
            en: 'The match will be cancelled {relative} ({absolute}) if no result is submitted.'
          },
          {
            relative: cancelRelativeTime,
            absolute: cancelAbsoluteTime || cancelRelativeTime
          }
        )
      });
    }
  }

  const dodgeVoteEntries = formatDodgeVoteLines(state);
  if (dodgeVoteEntries.length) {
    embed.addFields({
      name: localizeText({ fr: 'Votes dodge', en: 'Dodge votes' }),
      value: dodgeVoteEntries.join('\n')
    });
  }

  if (resultSummary) {
    embed.addFields({
      name: localizeText({ fr: 'Résultat', en: 'Result' }),
      value: resultSummary.text
    });
  } else {
    if (votes) {
      const voteLines = [
        localizeText({ fr: '⚪ Match annulé : {count}', en: '⚪ Match cancelled: {count}' }, {
          count: votes.cancel.size
        })
      ].join('\n');
      embed.addFields({ name: localizeText({ fr: 'Votes', en: 'Votes' }), value: voteLines });
    }

    embed.setFooter({
      text: localizeText(
        {
          fr: 'Envoyez la capture de fin de partie (avec les stats) dans le fil du match. Annulation : {count} votes.',
          en: 'Send the end screen (with stats) in the match thread to set the winner. Cancel needs {count} votes, at least 2 per team.'
        },
        { count: votesRequired }
      )
    });
  }

  return embed;
}

async function sendRankUpNotification(player, oldRating, newRating) {
  const oldRank = getEloRankByRating(oldRating, player?.honorGate);
  const newRank = getEloRankByRating(newRating, player?.honorGate);
  if (!oldRank || !newRank || newRank.index >= oldRank.index) {
    return;
  }

  if (!client) {
    return;
  }

  const channel = await client.channels.fetch(RANK_UP_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) {
    return;
  }

  const playerLabel = player?.discordId ? `<@${player.discordId}>` : player?.displayName || 'Player';
  const oldLabel = formatEloRankLabel(oldRank);
  const newLabel = formatEloRankLabel(newRank);
  const playerUser = player?.discordId ? await client.users.fetch(player.discordId).catch(() => null) : null;
  const avatarUrl = playerUser?.displayAvatarURL?.({ extension: 'png', size: 256 });

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('🎉 RANK UP! 🎉')
    .setDescription(
      localizeText(
        {
          fr: '{player}\n**{old}** → **{new}**',
          en: '{player}\n**{old}** → **{new}**'
        },
        { player: playerLabel, old: oldLabel, new: newLabel }
      )
    )
    .setTimestamp(new Date());

  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
  }

  await channel.send({
    embeds: [embed]
  });
}

function buildResultButtons(disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('match:dodge')
      .setLabel(localizeText({ fr: 'Vote dodge', en: 'Vote dodge' }))
      .setEmoji('⚠️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId('match:cancel')
      .setLabel(localizeText({ fr: 'Match annulé', en: 'Match cancelled' }))
      .setEmoji('⚪')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
}

function calculateExpectedScore(rating, opponentRating) {
  return 1 / (1 + Math.pow(10, (opponentRating - rating) / ELO_DIVISOR));
}

async function fetchPlayerByDiscordId(discordId, options = {}) {
  return performanceStores.playerStore.getPlayerByDiscordId(discordId, options);
}


async function getOrCreatePlayer(discordId, displayName) {
  const existing = await fetchPlayerByDiscordId(discordId);
  if (existing) {
    const mmr = normalizeRating(existing.mmr);
    const soloElo = normalizeRating(existing.solo_elo);

    if (displayName && displayName !== existing.name) {
      const { error: updateError } = await supabase
        .from('players')
        .update({ name: displayName })
        .eq('id', existing.id);

      if (updateError) {
        warn(`Unable to sync display name for player ${discordId}:`, updateError.message);
      } else {
        performanceStores.playerStore.cachePlayer({
          ...existing,
          name: displayName,
          mmr,
          solo_elo: soloElo
        });
      }
    }

    return { ...existing, mmr, solo_elo: soloElo };
  }

  const insertPayload = {
    discord_id: discordId,
    name: displayName || null,
    mmr: DEFAULT_ELO,
    solo_elo: DEFAULT_ELO,
    wins: 0,
    losses: 0,
    games_played: 0,
    win_streak: 0,
    lose_streak: 0,
    active: true
  };

  const { data: inserted, error } = await supabase
    .from('players')
    .insert(insertPayload)
    .select()
    .single();

  if (error) {
    throw new Error(`Unable to create player ${discordId}: ${error.message}`);
  }

  performanceStores.playerStore.cachePlayer(inserted);
  log(`Created new player entry for ${discordId}.`);
  return inserted;
}

function buildQueueEntry(member, playerRecord) {
  const wins = typeof playerRecord.wins === 'number' ? playerRecord.wins : 0;
  const losses = typeof playerRecord.losses === 'number' ? playerRecord.losses : 0;
  const games = typeof playerRecord.games_played === 'number' ? playerRecord.games_played : wins + losses;
  const winStreak = typeof playerRecord.win_streak === 'number' ? playerRecord.win_streak : 0;
  const loseStreak = typeof playerRecord.lose_streak === 'number' ? playerRecord.lose_streak : 0;
  const shieldActive = Boolean(playerRecord.shield_active);
  const shieldThreshold = typeof playerRecord.shield_threshold === 'number' ? playerRecord.shield_threshold : 0;

  return {
    discordId: member.id,
    displayName: member.displayName || member.user.username,
    playerId: playerRecord.id,
    mmr: normalizeRating(playerRecord.mmr),
    soloElo: normalizeRating(playerRecord.solo_elo),
    mu: typeof playerRecord.mm_mu === 'number' ? playerRecord.mm_mu : undefined,
    sigma: typeof playerRecord.mm_sigma === 'number' ? playerRecord.mm_sigma : undefined,
    honor: typeof playerRecord.honor === 'number' ? playerRecord.honor : ascension.RULES.honorStart,
    honorGate: playerRecord.honor_gate,
    wins,
    losses,
    games,
    winStreak,
    loseStreak,
    shieldActive,
    shieldThreshold,
    joinedAt: new Date()
  };
}

function computeQueueEloRange(entries) {
  if (!entries?.length) {
    return { min: null, max: null, diff: 0 };
  }

  let min = Infinity;
  let max = -Infinity;

  for (const entry of entries) {
    const elo = normalizeRating(entry.soloElo);
    if (elo < min) {
      min = elo;
    }
    if (elo > max) {
      max = elo;
    }
  }

  return { min, max, diff: max - min };
}

function computeQueueMajorRankRange(entries) {
  if (!entries?.length) {
    return { min: null, max: null, diff: 0 };
  }

  let min = Infinity;
  let max = -Infinity;

  for (const entry of entries) {
    const level = getEloMajorRankLevel(entry?.soloElo);
    if (level < min) {
      min = level;
    }
    if (level > max) {
      max = level;
    }
  }

  return { min, max, diff: max - min };
}

function computeQueueAverageElo(entries) {
  if (!entries?.length) {
    return null;
  }

  const total = entries.reduce((sum, entry) => sum + normalizeRating(entry.soloElo), 0);
  return total / entries.length;
}

function formatQueueStatus() {
  const hasEntries = matchQueues.some((queue) => queue.length);

  if (!hasEntries) {
    return localizeText({
      fr: 'Les files sont vides. Utilisez `!join` pour participer.',
      en: 'Queues are empty. Use `!join` to participate.'
    });
  }

  const sections = matchQueues.map((queue, index) => {
    const queueConfig = QUEUE_CONFIGS[index];
    const limitDescription = queueConfig.maxEloDifference
      ? localizeText(
          {
            fr: ` (écart max ${queueConfig.maxEloDifference})`,
            en: ` (max diff ${queueConfig.maxEloDifference})`
          }
        )
      : localizeText({ fr: ' (sans limite de rang)', en: ' (no AP limit)' });

    if (!queue.length) {
      return localizeText(
        { fr: 'File {id}{note} vide.', en: 'Queue {id}{note} is empty.' },
        { id: index + 1, note: limitDescription }
      );
    }

    const lines = queue.map((entry, playerIndex) => {
      const rank = playerIndex + 1;
      return formatTemplate('{rank}. {name} ({elo} AP)', {
        rank,
        name: entry.displayName,
        elo: Math.round(normalizeRating(entry.soloElo))
      });
    });

    return [
      localizeText(
        {
          fr: 'File {id}{note} ({count}/{size}) :',
          en: 'Queue {id}{note} ({count}/{size}):'
        },
        { id: index + 1, note: limitDescription, count: queue.length, size: MATCH_SIZE }
      ),
      ...lines
    ].join('\n');
  });

  return sections.join('\n\n');
}

function buildQueueStatusEmbed() {
  return new EmbedBuilder()
    .setTitle('Matchmaking – Live queue')
    .setDescription(formatQueueStatus())
    .setColor(0x0b132b)
    .setTimestamp(new Date());
}

async function sendOrUpdateQueueStatusMessage(guildContext, channel) {
  if (!guildContext) {
    return null;
  }

  let targetChannel = channel?.isTextBased() ? channel : null;
  const storedMessage = queueStatusMessages.get(guildContext.id);

  if ((!targetChannel || (storedMessage && storedMessage.channelId !== targetChannel.id)) && storedMessage?.channelId) {
    const resolvedChannel =
      guildContext.channels?.cache?.get(storedMessage.channelId) ||
      (await guildContext.channels.fetch(storedMessage.channelId).catch(() => null));

    if (resolvedChannel?.isTextBased()) {
      targetChannel = resolvedChannel;
    }
  }

  if (!targetChannel?.isTextBased()) {
    return null;
  }

  const embed = buildQueueStatusEmbed();
  let queueMessage = null;

  if (storedMessage?.messageId) {
    try {
      queueMessage = await targetChannel.messages.fetch(storedMessage.messageId);
      await queueMessage.edit({ embeds: [embed] });
    } catch (err) {
      warn('Unable to update matchmaking queue embed:', err?.message || err);
      queueMessage = null;
    }
  }

  if (!queueMessage) {
    queueMessage = await targetChannel.send({ embeds: [embed] });
    queueStatusMessages.set(guildContext.id, { channelId: targetChannel.id, messageId: queueMessage.id });
  }

  return queueMessage;
}

function shufflePlayers(players) {
  const shuffled = [...players];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }

  return shuffled;
}

function assignRandomTeams(players) {
  const shuffled = shufflePlayers(players);

  return {
    blue: shuffled.slice(0, TEAM_SIZE),
    red: shuffled.slice(TEAM_SIZE, TEAM_SIZE * 2)
  };
}

async function sendLogMessage(content) {
  if (!logChannel || !logChannel.isTextBased()) {
    return;
  }

  try {
    await logChannel.send(content);
  } catch (err) {
    warn('Unable to send log message:', err.message);
  }
}

async function handleCreateRoomCommand(message) {
  const leaderId = message.author.id;

  for (const [requestId, entry] of pendingRoomForms.entries()) {
    if (entry.leaderId === leaderId) {
      pendingRoomForms.delete(requestId);
    }
  }

  const requestId = `${Date.now()}-${leaderId}`;
  pendingRoomForms.set(requestId, { leaderId, channelId: message.channel.id, createdAt: Date.now() });

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`room:open:${requestId}`)
      .setLabel(localizeText({ fr: 'Remplir le formulaire', en: 'Fill out the form' }))
      .setStyle(ButtonStyle.Primary)
  );

  await message.reply({
    content: localizeText({
      fr: 'Cliquez sur le bouton pour renseigner le code de la room et les tiers autorisés. Seul le créateur peut remplir ce formulaire.',
      en: 'Click the button to provide the room code and allowed tiers. Only the creator can submit this form.'
    }),
    components: [actionRow]
  });
}

async function handleRoomJoinRequest(message, leaderUser) {
  const room = customRooms.get(leaderUser.id);

  if (!room) {
    await message.reply({
      content: localizeText({
        fr: 'Aucune room active trouvée pour <@{leaderId}>.',
        en: 'No active room found for <@{leaderId}>.'
      }, { leaderId: leaderUser.id })
    });
    return;
  }

  if (!room.members) {
    room.members = new Set([room.leaderId]);
  }

  if (room.members.has(message.author.id)) {
    await message.reply({
      content: localizeText({
        fr: 'Vous êtes déjà inscrit dans cette room.',
        en: 'You are already registered in this room.'
      })
    });
    return;
  }

  const guildContext = message.guild || guild;
  const member =
    message.member ||
    (guildContext ? await guildContext.members.fetch(message.author.id).catch(() => null) : null);

  if (!member) {
    await message.reply({
      content: localizeText({
        fr: 'Impossible de vérifier votre tier. Réessayez dans un instant.',
        en: 'Unable to verify your tier. Please try again shortly.'
      })
    });
    return;
  }

  const playerTier = getMemberTier(member);
  if (!playerTier) {
    await message.reply({
      content: localizeText({
        fr: '❌ Aucun rôle de tier détecté. Synchronisez vos rôles (`!tiers`) pour rejoindre cette room.',
        en: '❌ No tier role detected. Sync your roles (`!tiers`) to join this room.'
      })
    });
    return;
  }

  const roomBestOf = room.bestOf || DEFAULT_MATCH_BEST_OF;
  const roomKFactor = room.kFactor || getKFactorForBestOf(roomBestOf);
  room.bestOf = roomBestOf;
  room.kFactor = roomKFactor;

  if (!isTierWithinRange(playerTier, room.minTier, room.maxTier)) {
    await message.reply({
      content: localizeText(
        {
          fr: '❌ Cette room accepte uniquement les joueurs entre {minTier} et {maxTier}. Ton tier actuel : {currentTier}.',
          en: '❌ This room only accepts players between {minTier} and {maxTier}. Your current tier: {currentTier}.'
        },
        { minTier: room.minTier, maxTier: room.maxTier, currentTier: playerTier }
      )
    });
    return;
  }

  room.members.add(message.author.id);

  await message.reply({
    content: localizeText(
      {
        fr: '✅ <@{memberId}> a rejoint la room de <@{leaderId}>.\nCode de la room : `{code}`\nTiers autorisés : {minTier} → {maxTier}\nFormat : Bo{bestOf} — Facteur K {kFactor}',
        en: '✅ <@{memberId}> joined <@{leaderId}>\'s room.\nRoom code: `{code}`\nAllowed tiers: {minTier} → {maxTier}\nFormat: Bo{bestOf} — K-factor {kFactor}'
      },
      {
        memberId: message.author.id,
        leaderId: leaderUser.id,
        code: room.code,
        minTier: room.minTier,
        maxTier: room.maxTier,
        bestOf: roomBestOf,
        kFactor: roomKFactor
      }
    )
  });
}

async function handleRoomInfoCommand(message) {
  const room = findRoomByMember(message.author.id);

  if (!room) {
    await message.reply({
      content: localizeText({
        fr: "Vous n'êtes inscrit dans aucune room personnalisée.",
        en: 'You are not in any custom room.'
      })
    });
    return;
  }

  const members = [...room.members].map((id) => `<@${id}>`).join(', ');
  const bestOf = room.bestOf || DEFAULT_MATCH_BEST_OF;
  const kFactor = room.kFactor || getKFactorForBestOf(bestOf);
  room.bestOf = bestOf;
  room.kFactor = kFactor;
  const embed = new EmbedBuilder()
    .setTitle(localizeText({ fr: 'Room personnalisée', en: 'Custom room' }))
    .setDescription(
      localizeText({ fr: 'Créée par <@{leaderId}>', en: 'Created by <@{leaderId}>' }, { leaderId: room.leaderId })
    )
    .addFields(
      {
        name: localizeText({ fr: 'Code', en: 'Code' }),
        value: `\`${room.code}\``,
        inline: true
      },
      {
        name: localizeText({ fr: 'Tiers', en: 'Tiers' }),
        value: `${room.minTier} → ${room.maxTier}`,
        inline: true
      },
      {
        name: localizeText({ fr: 'Format', en: 'Format' }),
        value: localizeText(
          { fr: 'Bo{bestOf} — Facteur K {kFactor}', en: 'Bo{bestOf} — K-factor {kFactor}' },
          { bestOf, kFactor }
        ),
        inline: true
      },
      {
        name: localizeText({ fr: 'Membres', en: 'Members' }),
        value: members || localizeText({ fr: '—', en: '—' })
      }
    )
    .setColor(0x2ecc71)
    .setTimestamp(room.createdAt);

  await message.reply({ embeds: [embed] });
}

async function handleRoomLeaveCommand(message) {
  const room = findRoomByMember(message.author.id);

  if (!room) {
    await message.reply({
      content: localizeText({
        fr: "Vous n'êtes inscrit dans aucune room personnalisée.",
        en: 'You are not in any custom room.'
      })
    });
    return;
  }

  if (room.leaderId === message.author.id) {
    customRooms.delete(room.leaderId);
    await message.reply({
      content: localizeText({
        fr: 'Vous avez fermé votre room personnalisée.',
        en: 'You closed your custom room.'
      })
    });
    return;
  }

  room.members?.delete(message.author.id);
  await message.reply({
    content: localizeText(
      { fr: 'Vous avez quitté la room de <@{leaderId}>.', en: 'You left <@{leaderId}>\'s room.' },
      { leaderId: room.leaderId }
    )
  });
}

const TEMP_REPLY_MS = 15 * 1000;

// Réponse visible même avec les MP fermés, effacée pour garder le salon propre
async function replyTemporarily(message, payload) {
  const body = typeof payload === 'string' ? { content: payload } : payload;
  try {
    const sent = await message.channel.send({
      ...body,
      content: [`<@${message.author.id}>`, body.content].filter(Boolean).join(' '),
      allowedMentions: { users: [message.author.id] }
    });
    setTimeout(() => sent.delete().catch(() => null), TEMP_REPLY_MS).unref?.();
  } catch (err) {
    warn('Unable to reply to queue command:', err?.message || err);
  }
}

async function handlePLJoinCommand(message) {
  if (!message.guild || message.guild.id !== DISCORD_GUILD_ID) {
    return;
  }

  const requestedQueue = message.content.trim().split(/\s+/)[1] === '2' ? 2 : 1;
  const joinResult = await addPlayerToPLQueue(message.author.id, message.guild, { queueIndex: requestedQueue });
  if (joinResult.added) {
    runInBackground('PL queue', processPLQueue); // la draft ne doit pas bloquer la réponse
  }

  if (joinResult.blockedByRankGap) {
    await replyTemporarily(message, { embeds: [buildRankGapErrorEmbed()] });
  } else if (joinResult.blockedByMissingPLRole) {
    await replyTemporarily(message, { embeds: [buildMissingPLRoleEmbed()] });
  } else {
    await replyTemporarily(message, buildPLJoinReplyContent(joinResult));
  }

  if (message.deletable) {
    await message.delete().catch(() => null);
  }
}

async function handlePLLeaveCommand(message) {
  if (!message.guild || message.guild.id !== DISCORD_GUILD_ID) {
    return;
  }

  const leaveResult = await removePlayerFromPLQueue(message.author.id, message.guild);
  const replyContent = leaveResult.removed
    ? leaveResult.queueIndex === 2
      ? 'You left queue 2.'
      : 'You left the Ascension To Heaven queue.'
    : 'You are not in the Ascension To Heaven queue.';

  await replyTemporarily(message, replyContent);

  if (message.deletable) {
    await message.delete().catch(() => null);
  }
}

async function handleSimpleLobbyJoin(message) {
  if (!message.guild) {
    return;
  }

  if (!isSimpleLobbyEnabled()) {
    return;
  }

  const queue = getSimpleLobbyQueue(message.guild.id);
  const memberId = message.author.id;
  const lockRemainingMs = getQueueLockRemainingMs(memberId);

  if (lockRemainingMs > 0) {
    await message.reply({
      content: `🚫 You are locked out of the queue. Try again in ${formatDurationMinutes(lockRemainingMs)}.`,
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (queue.includes(memberId)) {
    await message.reply({
      content: `✅ <@${memberId}> est déjà dans le lobby (${queue.length}/${SIMPLE_LOBBY_SIZE}).`,
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (queue.length >= SIMPLE_LOBBY_SIZE) {
    queue.length = 0;
  }

  queue.push(memberId);

  if (queue.length < SIMPLE_LOBBY_SIZE) {
    await message.reply({
      content: `✅ <@${memberId}> a rejoint le lobby (${queue.length}/${SIMPLE_LOBBY_SIZE}).`,
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const teamSize = getSimpleLobbyTeamSize();
  const shuffled = shufflePlayers(queue);
  const teamOne = shuffled.slice(0, teamSize);
  const teamTwo = shuffled.slice(teamSize, teamSize * 2);

  queue.length = 0;

  await message.channel.send({
    content: [
      '🎮 Lobby prêt !',
      `Équipe 1 (${teamOne.length}) : ${teamOne.map((id) => `<@${id}>`).join(' ')}`,
      `Équipe 2 (${teamTwo.length}) : ${teamTwo.map((id) => `<@${id}>`).join(' ')}`
    ].join('\n')
  });
}

async function handleSimpleLobbyLeave(message) {
  if (!message.guild) {
    return;
  }

  if (!isSimpleLobbyEnabled()) {
    return;
  }

  const queue = getSimpleLobbyQueue(message.guild.id);
  const memberId = message.author.id;
  const index = queue.indexOf(memberId);

  if (index === -1) {
    await message.reply({
      content: "❌ You are not in the lobby.",
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  queue.splice(index, 1);
  await message.reply({
    content: `🚪 <@${memberId}> a quitté le lobby (${queue.length}/${SIMPLE_LOBBY_SIZE}).`,
    allowedMentions: { repliedUser: false }
  });
}

async function handleJoinCommand(message, args) {
  if (message.guild?.id === DISCORD_GUILD_ID) {
    if (shouldUseSimpleLobby(message)) {
      await handleSimpleLobbyJoin(message);
      return;
    }

    await ensureRuntimePlQueueLoaded(message.guild.id);

    if (!plQueueChannel) {
      plQueueChannel = await ensurePLQueueChannel(message.guild);
    }

    if (plQueueChannel || message.channelId === PL_QUEUE_CHANNEL_ID) {
      const requestedQueue = args[0] === '2' ? 2 : 1;
      const joinResult = await addPlayerToPLQueue(message.author.id, message.guild, { queueIndex: requestedQueue });
      if (joinResult.added) {
        runInBackground('PL queue', processPLQueue); // la draft ne doit pas bloquer la réponse
      }

      const replyContent = buildPLJoinReplyContent(joinResult);
      if (joinResult.blockedByRankGap) {
        await message.reply({ embeds: [buildRankGapErrorEmbed()] });
      } else if (joinResult.blockedByMissingPLRole) {
        await message.reply({ embeds: [buildMissingPLRoleEmbed()] });
      } else if (joinResult.added) {
        await addWhiteCheckmarkReaction(message);
      } else {
        await message.reply({ content: replyContent });
      }
      return;
    }
  }

  const mentionedUser = message.mentions.users.first();

  if (mentionedUser) {
    await message.reply({
      content:
        'Custom rooms are temporarily disabled to simplify the competitive system.',
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const member = message.member || (guild ? await guild.members.fetch(message.author.id).catch(() => null) : null);

  if (!member) {
    await message.reply({
      content: localizeText({
        fr: 'Impossible de récupérer votre profil Discord.',
        en: 'Unable to retrieve your Discord profile.'
      })
    });
    return;
  }

  const activeMatch = findActiveMatchByParticipant(member.id);

  if (activeMatch) {
    await message.reply({
      content: localizeText({
        fr: 'Vous êtes déjà inscrit dans un match en attente. Attendez sa validation avant de rejoindre la file.',
        en: 'You are already part of a pending match. Wait for it to be validated before joining the queue.'
      })
    });
    return;
  }

  if (queueEntries.has(member.id)) {
    await message.reply({
      content: localizeText({
        fr: "Vous êtes déjà dans la file d'attente.",
        en: 'You are already in the queue.'
      })
    });
    return;
  }

  let playerRecord;
  try {
    playerRecord = await getOrCreatePlayer(member.id, member.displayName || member.user.username);
  } catch (err) {
    errorLog('Failed to join queue:', err);
    await message.reply({
      content: localizeText({
        fr: "Erreur lors de l'accès à la base de données. Réessayez plus tard.",
        en: 'Database error. Please try again later.'
      })
    });
    return;
  }

  const entry = buildQueueEntry(member, playerRecord);
  const requestedQueueIndex = args.length ? Number.parseInt(args[0], 10) - 1 : null;

  if (requestedQueueIndex != null && (Number.isNaN(requestedQueueIndex) || requestedQueueIndex !== 0)) {
    await message.reply({
      content: localizeText({
        fr: 'Il n\'y a qu\'une seule file de matchmaking.',
        en: 'There is only one matchmaking queue.'
      })
    });
    return;
  }

  const entryElo = normalizeRating(entry.soloElo);
  let targetQueueIndex = requestedQueueIndex;

  if (targetQueueIndex == null) {
    let bestIndex = null;
    let bestDiff = Infinity;

    matchQueues.forEach((queue, index) => {
      const queueConfig = QUEUE_CONFIGS[index];
      const average = computeQueueAverageElo(queue);
      const diff = average == null ? Infinity : Math.abs(average - entryElo);
      const eloRange = computeQueueEloRange([...queue, entry]);
      const exceedsLimit =
        queueConfig.maxEloDifference != null && eloRange.diff >= queueConfig.maxEloDifference;

      if (exceedsLimit) {
        return;
      }

      if (
        diff < bestDiff ||
        (diff === bestDiff && (bestIndex == null || queue.length < matchQueues[bestIndex].length))
      ) {
        bestIndex = index;
        bestDiff = diff;
      }
    });

    if (bestIndex == null) {
      const unlimitedIndex = QUEUE_CONFIGS.findIndex((config) => config.maxEloDifference == null);
      targetQueueIndex = unlimitedIndex !== -1 ? unlimitedIndex : 0;
    } else {
      targetQueueIndex = bestIndex;
    }
  }

  const targetQueue = matchQueues[targetQueueIndex];
  const targetQueueConfig = QUEUE_CONFIGS[targetQueueIndex];
  const eloRange = computeQueueEloRange([...targetQueue, entry]);
  const rankRange = computeQueueMajorRankRange([...targetQueue, entry]);

  if (targetQueueConfig.maxEloDifference != null && eloRange.diff >= targetQueueConfig.maxEloDifference) {
    await message.reply({
      content: localizeText(
        {
          fr: `❌ L'écart AP dépasse la limite de la file ${targetQueueIndex + 1} (max ${
            targetQueueConfig.maxEloDifference
          }).`,
          en: `❌ AP gap exceeds queue ${targetQueueIndex + 1}'s limit (max ${
            targetQueueConfig.maxEloDifference
          }).`
        }
      )
    });
    return;
  }

  if (rankRange.diff > MAX_MATCHMAKING_MAJOR_RANK_GAP) {
    await message.reply({ embeds: [buildRankGapErrorEmbed()] });
    return;
  }

  targetQueue.push(entry);
  queueEntries.set(member.id, { entry, queueIndex: targetQueueIndex });

  const queueSize = targetQueue.length;
  await message.reply({
    content: localizeText(
      {
        fr: '✅ Tu as rejoint la file {queue}. ({count}/{size} joueurs en attente)',
        en: '✅ You joined queue {queue}. ({count}/{size} players waiting)'
      },
      { queue: targetQueueIndex + 1, count: queueSize, size: MATCH_SIZE }
    )
  });

  await sendOrUpdateQueueStatusMessage(message.guild, message.channel);

  if (targetQueue.length >= MATCH_SIZE) {
    const participants = targetQueue.splice(0, MATCH_SIZE);
    participants.forEach((player) => queueEntries.delete(player.discordId));

    try {
      await startMatch(participants, message.channel);
    } catch (err) {
      errorLog('Failed to start match:', err);
      await message.channel.send(
        localizeText({
          fr: '❌ Impossible de créer la partie. La file est réinitialisée.',
          en: '❌ Unable to create the match. The queue has been restored.'
        })
      );
      participants.forEach((player) => {
        targetQueue.push(player);
        queueEntries.set(player.discordId, { entry: player, queueIndex: targetQueueIndex });
      });
    }

    await sendOrUpdateQueueStatusMessage(message.guild, message.channel);
  }
}

async function handleLeaveCommand(message) {
  const memberId = message.author.id;

  if (message.guild?.id === DISCORD_GUILD_ID) {
    if (shouldUseSimpleLobby(message)) {
      await handleSimpleLobbyLeave(message);
      return;
    }

    if (message.channelId === PL_QUEUE_CHANNEL_ID) {
      await handlePLLeaveCommand(message);
      return;
    }

    await ensureRuntimePlQueueLoaded(message.guild.id);

    if (isInPLQueue(message.guild.id, memberId)) {
      await ensurePLQueueChannel(message.guild);
      const leaveResult = await removePlayerFromPLQueue(memberId, message.guild);

      const replyContent = leaveResult.removed
        ? leaveResult.queueIndex === 2
          ? 'You left queue 2.'
          : 'You left the Ascension To Heaven queue.'
        : 'You are not in the Ascension To Heaven queue.';

      if (leaveResult.removed) {
        await addWhiteCheckmarkReaction(message);
      } else {
        await message.reply({ content: replyContent });
      }
      return;
    }
  }

  const queueEntry = queueEntries.get(memberId);

  if (!queueEntry) {
    await message.reply({
      content: localizeText({
        fr: "Vous n'êtes pas dans la file.",
        en: 'You are not in the queue.'
      })
    });
    return;
  }

  const { entry, queueIndex } = queueEntry;
  const queue = matchQueues[queueIndex];
  const index = queue.findIndex((player) => player.discordId === memberId);
  if (index !== -1) {
    queue.splice(index, 1);
  }

  queueEntries.delete(memberId);
  await message.reply({
    content: localizeText(
      {
        fr: '🚪 {name} a quitté la file {queue}.\n{status}',
        en: '🚪 {name} left queue {queue}.\n{status}'
      },
      { name: entry.displayName, queue: queueIndex + 1, status: formatQueueStatus() }
    )
  });

  await sendOrUpdateQueueStatusMessage(message.guild, message.channel);
}

// Ce que les cartes affichent d'un joueur : pseudo, photo et rang (jamais les AP)
async function buildCardPlayer(cardGuild, id, profiles) {
  const profile = profiles.get(id.toString());
  const member = await cardGuild.members.fetch(id.toString()).catch(() => null);
  return {
    name: member?.displayName || profile?.name || 'Player',
    avatarUrl: member?.displayAvatarURL({ extension: 'png', size: 128 }),
    rank: getEloRankByRating(profile?.solo_elo, profile?.honor_gate).name
  };
}

// Image fixe d'abord, puis l'animation ; le message et ses boutons sont déjà en place
async function attachMatchCard(sentMessage, cardGuild, state) {
  const ids = [...state.teams.blue, ...state.teams.red].map((player) => player.discordId.toString());
  const profiles = await performanceStores.playerStore.getPlayersByDiscordIds(ids);
  const team = (players) => Promise.all(players.map((player) => buildCardPlayer(cardGuild, player.discordId, profiles)));
  const match = {
    matchId: state.matchId,
    map: state.primaryMap?.map,
    mode: state.primaryMap?.mode,
    teams: { blue: await team(state.teams.blue), red: await team(state.teams.red) }
  };
  const still = await renderMatchCard(match, true);
  await sentMessage.edit({ embeds: [buildMatchImageEmbed('match.png')], files: [{ attachment: still, name: 'match.png' }], attachments: [] });
  const gif = await renderMatchCard(match);
  await sentMessage.edit({ embeds: [buildMatchImageEmbed('match.gif')], files: [{ attachment: gif, name: 'match.gif' }], attachments: [] });
}

// Image du match (les deux équipes) aussi postée dans le fil du match
async function postMatchCardToThread(thread, cardGuild, state) {
  const ids = [...state.teams.blue, ...state.teams.red].map((player) => player.discordId.toString());
  const profiles = await performanceStores.playerStore.getPlayersByDiscordIds(ids);
  const team = (players) => Promise.all(players.map((player) => buildCardPlayer(cardGuild, player.discordId, profiles)));
  const still = await renderMatchCard({
    matchId: state.matchId,
    map: state.primaryMap?.map,
    mode: state.primaryMap?.mode,
    teams: { blue: await team(state.teams.blue), red: await team(state.teams.red) }
  }, true);
  await thread.send({ files: [{ attachment: still, name: 'match.png' }], allowedMentions: { parse: [] } });
}

async function handleQueueCommand(message) {
  if (!message.guild || message.guild.id !== DISCORD_GUILD_ID) {
    return;
  }

  await ensureRuntimePlQueueLoaded(message.guild.id);
  const queue = [...getPLQueueByIndex(message.guild.id, 1)];
  runInBackground('Queue message', () => sendOrUpdateQueueMessage(message.guild, plQueueChannel));

  try {
    await message.channel.sendTyping().catch(() => null);
    const profiles = queue.length
      ? await performanceStores.playerStore.getPlayersByDiscordIds(queue.map((id) => id.toString()))
      : new Map();
    const players = await Promise.all(queue.map((id) => buildCardPlayer(message.guild, id, profiles)));
    // Image fixe seulement : l'animation en arrière-plan ralentissait les commandes suivantes
    await message.reply({
      files: [{ attachment: await renderQueueStill(players, MATCH_SIZE), name: 'queue.png' }],
      allowedMentions: { repliedUser: false }
    });
  } catch (err) {
    errorLog('Queue card failed:', err?.message || err);
    await message.reply({
      content: `Ascension To Heaven: **${queue.length}/${MATCH_SIZE}** players in queue. Type \`!join\` to play.`,
      allowedMentions: { repliedUser: false }
    });
  }
}

async function handleProfileCommand(message) {
  const targetUser = message.mentions.users.first() || message.author;
  const targetId = targetUser.id;

  try {
    await message.channel.sendTyping().catch(() => null);
    const [siteRanking, player] = await Promise.all([
      getSiteRankingInfo(targetId),
      fetchPlayerByDiscordId(targetId)
    ]);
    if (!player) {
      await message.reply({ content: 'No profile found for this player.', allowedMentions: { repliedUser: false } });
      return;
    }

    const ap = Math.round(normalizeRating(player.solo_elo));
    const rankInfo = getEloRankByRating(ap, player.honor_gate);
    const next = getNextEloRank(rankInfo);
    const floor = Math.max(0, rankInfo.min);
    // describeStreak renvoie du Markdown et des emojis, illisibles dans une image
    // Série de victoires en cours (le record est dans !stats), défaites jamais affichées
    const streak = player.win_streak ? `${player.win_streak}` : '-';
    const goal = ascension.nextGoal(ap, player.honor ?? ascension.RULES.honorStart, next, player.honor_gate);
    const base = await buildCardPlayer(message.guild, targetId, new Map([[targetId, player]]));
    const profile = {
      ...base,
      avatarUrl: targetUser.displayAvatarURL({ extension: 'png', size: 256 }),
      ap,
      ranking: siteRanking.rank ? `#${siteRanking.rank}/${siteRanking.totalPlayers}` : '-',
      honor: player.honor ?? ascension.RULES.honorStart,
      record: `${player.wins || 0} / ${player.losses || 0}`,
      rating: (await athRating.averageRating(supabase, targetId))?.toFixed(1) || '-',
      streak,
      goal,
      progress: next ? (ap - floor) / (next.min - floor) : 1
    };

    // Image fixe seulement : l'animation en arrière-plan ralentissait les commandes suivantes
    await message.reply({
      files: [{ attachment: await renderProfileCard(profile, true), name: 'profile.png' }],
      allowedMentions: { repliedUser: false }
    });
  } catch (err) {
    errorLog('Profile card failed:', err?.message || err);
    await message.reply({ content: 'Unable to load this profile right now.', allowedMentions: { repliedUser: false } });
  }
}


// Cumul des stats de tous les matchs notés d'un joueur (pagination : Supabase limite à 1000 lignes)
async function fetchCareerStats(discordId) {
  const PAGE = 1000;
  const totals = { matches: 0, perfect: 0, kills: 0, deaths: 0 };
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('ath_match_stats')
      .select('kills,deaths,rating')
      .eq('discord_id', discordId)
      .order('match_id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      totals.matches += 1;
      if (Number(row.rating) >= 10) totals.perfect += 1;
      totals.kills += Number(row.kills) || 0;
      totals.deaths += Number(row.deaths) || 0;
    }
    if (!data || data.length < PAGE) return totals;
  }
}

// !stats [@joueur] : stats de carrière, séparées de !profile pour ne pas le surcharger
async function handleStatsCommand(message) {
  const targetUser = message.mentions.users.first() || message.author;

  try {
    const [totals, { data: player, error }] = await Promise.all([
      fetchCareerStats(targetUser.id),
      supabase.from('players').select('solo_elo,peak_ap,win_streak,best_win_streak').eq('discord_id', targetUser.id).maybeSingle()
    ]);
    // Le reste s'affiche même si la fiche joueur est illisible (ex. migration pas encore passée)
    if (error) warn('Unable to read player peaks:', error.message || error);
    else if (!player) {
      await message.reply({
        content: localizeText({ fr: 'Aucun profil AP trouvé pour ce joueur.', en: 'No AP profile found for this player.' }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const peak = player?.peak_ap != null ? `${Math.round(Number(player.peak_ap))} AP` : '-';
    const peakStreak = player ? Math.max(player.best_win_streak || 0, player.win_streak || 0) : '-';
    const embed = new EmbedBuilder()
      .setColor(0x2563eb)
      .setTitle(`📊 Stats — ${targetUser.displayName || targetUser.username}`)
      .setThumbnail(targetUser.displayAvatarURL({ extension: 'png', size: 256 }))
      .addFields(
        { name: localizeText({ fr: '🌟 Notes 10/10', en: '🌟 10/10 ratings' }), value: `${totals.perfect}`, inline: true },
        { name: '📈 Peak AP', value: peak, inline: true },
        { name: '🔥 Peak winstreak', value: `${peakStreak}`, inline: true },
        { name: localizeText({ fr: '⚔️ Kills', en: '⚔️ Kills' }), value: `${totals.kills}`, inline: true },
        { name: localizeText({ fr: '💀 Morts', en: '💀 Deaths' }), value: `${totals.deaths}`, inline: true },
        { name: '\u200b', value: '\u200b', inline: true }
      )
      .setFooter({ text: localizeText({ fr: 'Sur {count} match(s) avec stats enregistrées', en: 'Over {count} match(es) with recorded stats' }, { count: totals.matches }) });

    await message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } });
  } catch (err) {
    errorLog('Stats command failed:', err?.message || err);
    await message.reply({
      content: localizeText({ fr: 'Impossible de charger les stats pour le moment.', en: 'Unable to load stats right now.' }),
      allowedMentions: { repliedUser: false }
    });
  }
}

async function handleRanksCommand(message) {
  const targetId = message.author.id;

  let player;
  try {
    player = await fetchPlayerByDiscordId(targetId);
  } catch (err) {
    errorLog('Failed to fetch player ranks:', err);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement.',
        en: 'Error while fetching rankings.'
      }),
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (!player) {
    await message.reply({
      content: localizeText({
        fr: 'Aucun profil AP trouvé pour ce joueur.',
        en: 'No AP profile found for this player.'
      }),
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const soloElo = normalizeRating(player.solo_elo);
  const currentRank = getEloRankByRating(soloElo, player.honor_gate);
  const nextRank = getNextEloRank(currentRank);
  const remaining = nextRank ? Math.max(0, Math.ceil(nextRank.min - soloElo)) : 0;

  // 500 AP ou plus sans être dans le top 5 : il ne manque pas des AP mais une place
  const waitingForSlot = Boolean(nextRank) && soloElo >= nextRank.min;
  const progressionLines = ELO_RANKS.slice()
    .reverse()
    .map((rank) => {
      const rankLabel = formatEloRankLabel(rank);
      // Un rang n'est coché que s'il est réellement détenu (AP, Honneur et place)
      const reached = rank.min === -Infinity || rank.min <= currentRank.min;
      const marker = reached ? '✅' : '⬜';

      if (rank.min === -Infinity) {
        return `${marker} ${localizeText(
          { fr: '{rank} — < 100 AP', en: '{rank} — < 100 AP' },
          { rank: rankLabel }
        )}`;
      }

      return `${marker} ${localizeText({ fr: '{rank} — {min} AP', en: '{rank} — {min} AP' }, {
        rank: rankLabel,
        min: rank.min
      })}`;
    });

  const honor = player.honor ?? ascension.RULES.honorStart;
  const goal = ascension.nextGoal(Math.round(soloElo), honor, nextRank, player.honor_gate);
  const goalLine = `🎯 ${goal}`;
  const gateLine = `Your Honor: ${honor} · required: Eclipse 130, Summit 150, Heaven 170`;

  // Carte du chemin : les 6 zones du bas (Abyss) vers le haut (Heaven), avec le rang actuel.
  // Texte de l'image toujours en anglais, comme les autres overlays.
  const bottomUpRanks = ELO_RANKS.slice().reverse();
  const rankRangeLabel = (rank, next) => {
    if (!next) {
      return `Top ${ascension.RULES.heavenSlots} · ${rank.min}+`;
    }
    if (rank.min === -Infinity) {
      return `< ${next.min} AP`;
    }
    return `${rank.min}–${next.min - 1} AP`;
  };
  let pathImage = null;
  try {
    const currentPos = bottomUpRanks.findIndex((rank) => rank.name === currentRank?.name);
    pathImage = await renderRanksPathPng({
      ranks: bottomUpRanks.map((rank, index) => ({
        name: rank.name,
        label: rankRangeLabel(rank, bottomUpRanks[index + 1])
      })),
      current: currentPos >= 0 ? currentPos : null,
      ap: Math.round(soloElo),
      title: 'ASCENSION TO HEAVEN',
      subtitle: `Your AP: ${Math.round(soloElo)}`,
      here: 'YOU ARE HERE',
      footer: nextRank ? goal : 'Top rank reached: Heaven'
    });
  } catch (err) {
    errorLog('Failed to render ranks path:', err);
  }

  const PAGE_SIZE = 8;
  const rankPages = [];
  for (let index = 0; index < progressionLines.length; index += PAGE_SIZE) {
    rankPages.push(progressionLines.slice(index, index + PAGE_SIZE));
  }

  const buildRanksEmbed = (pageIndex) => {
    // Image seule quand elle est disponible ; sinon repli sur l'embed texte
    if (pathImage) return new EmbedBuilder().setColor(0xf5a623).setImage('attachment://ranks-path.png');
    const page = rankPages[pageIndex] || [];
    const pageLabel = localizeText(
      {
        fr: 'Page {current}/{total}',
        en: 'Page {current}/{total}'
      },
      { current: pageIndex + 1, total: rankPages.length }
    );

    const embed = new EmbedBuilder()
      .setTitle(localizeText({ fr: 'Rangs Ascension To Heaven', en: 'Ascension To Heaven ranks' }))
      .setDescription(`${goalLine}\n${gateLine}`)
      .addFields(
        {
          name: localizeText({ fr: 'Ton AP', en: 'Your AP' }),
          value: `**${Math.round(soloElo)}**`,
          inline: true
        },
        {
          name: localizeText({ fr: 'Rang actuel', en: 'Current rank' }),
          value: formatEloRankLabel(currentRank),
          inline: true
        },
        {
          name: localizeText({ fr: 'Paliers AP', en: 'AP milestones' }),
          value: page.join('\n') || '—'
        }
      )
      .setFooter({ text: pageLabel })
      .setColor(0x9b59b6)
      .setTimestamp(new Date());
    if (pathImage) {
      embed.setImage('attachment://ranks-path.png');
    }
    return embed;
  };

  let currentPage = 0;
  const needsPagination = rankPages.length > 1;

  const buildNavigationRow = () =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('ranks_prev')
        .setLabel('◀')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(currentPage === 0),
      new ButtonBuilder()
        .setCustomId('ranks_next')
        .setLabel('▶')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(currentPage >= rankPages.length - 1)
    );

  const sentMessage = await message.reply({
    embeds: [buildRanksEmbed(currentPage)],
    components: needsPagination ? [buildNavigationRow()] : [],
    files: pathImage ? [{ attachment: pathImage, name: 'ranks-path.png' }] : [],
    allowedMentions: { repliedUser: false }
  });

  if (!needsPagination) {
    return;
  }

  const collector = sentMessage.createMessageComponentCollector({
    filter: (interaction) =>
      interaction.isButton() &&
      ['ranks_prev', 'ranks_next'].includes(interaction.customId) &&
      interaction.user.id === message.author.id,
    time: 120000
  });

  collector.on('collect', async (interaction) => {
    if (interaction.customId === 'ranks_prev' && currentPage > 0) {
      currentPage -= 1;
    }

    if (interaction.customId === 'ranks_next' && currentPage < rankPages.length - 1) {
      currentPage += 1;
    }

    await interaction.update({
      embeds: [buildRanksEmbed(currentPage)],
      components: [buildNavigationRow()]
    });
  });

  collector.on('end', async () => {
    try {
      await sentMessage.edit({
        components: []
      });
    } catch (err) {
      warn('Unable to clear ranks pagination controls:', err?.message || err);
    }
  });
}

async function handleAchievementsCommand(message) {
  const mention = message.mentions.users.first();
  const targetId = mention ? mention.id : message.author.id;
  const targetUser = mention || message.author;

  let player;
  try {
    player = await fetchPlayerByDiscordId(targetId);
  } catch (err) {
    errorLog('Failed to fetch player achievements:', err);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération des succès.',
        en: 'Error while fetching achievements.'
      })
    });
    return;
  }

  if (!player) {
    await message.reply({
      content: localizeText({
        fr: "Aucun profil trouvé pour ce joueur.",
        en: 'No profile found for this player.'
      })
    });
    return;
  }

  const siteRanking = await getSiteRankingInfo(targetId);
  const currentRankLabel = siteRanking.rank
    ? `#${siteRanking.rank}`
    : localizeText({ fr: 'Unranked', en: 'Unranked' });

  const scrimWins = typeof player.scrim_wins === 'number' ? player.scrim_wins : 0;
  const prissCupOpenWins =
    typeof player.prisscup_open_wins === 'number' ? player.prisscup_open_wins : 0;
  const prissCup1v1Wins =
    typeof player.prisscup_1v1_wins === 'number' ? player.prisscup_1v1_wins : 0;


  const achievementFields = [
    {
      name: localizeText({ fr: 'Victoires en scrim', en: 'Scrim wins' }),
      value: `${scrimWins}`,
      inline: true
    }
  ];

  if (prissCupOpenWins > 0) {
    achievementFields.push({
      name: localizeText({ fr: 'Victoires PRISSCup Open', en: 'PRISSCup Open wins' }),
      value: `${prissCupOpenWins}`,
      inline: true
    });
  }

  if (prissCup1v1Wins > 0) {
    achievementFields.push({
      name: localizeText({ fr: 'Victoires PRISSCup 1v1', en: 'PRISSCup 1v1 wins' }),
      value: `${prissCup1v1Wins}`,
      inline: true
    });
  }

  achievementFields.push({
    name: localizeText({ fr: 'Rang actuel', en: 'Current rank' }),
    value: currentRankLabel,
    inline: true
  });

  const embed = new EmbedBuilder()
    .setTitle(
      localizeText(
        { fr: 'Succès — {name}', en: 'Achievements — {name}' },
        { name: player.name || localizeText({ fr: `Joueur ${targetId}`, en: `Player ${targetId}` }) }
      )
    )
    .addFields(achievementFields)
    .setColor(0xffbe0b)
    .setThumbnail(targetUser.displayAvatarURL({ size: 256 }))
    .setTimestamp(new Date());

  await message.reply({ embeds: [embed] });
}

async function handleLeaderboardCommand(message, args) {
  try {
    const allPlayers = await fetchSiteTierLeaderboard();
    if (!allPlayers.length) {
      await message.reply({
        content: localizeText({
          fr: 'Aucun joueur classé pour le moment.',
          en: 'No ranked players yet.'
        })
      });
      return;
    }

    const rawQuery = args.join(' ').trim();
    if (rawQuery) {
      const normalizedQuery = rawQuery.toLowerCase();
      const matchedPlayers = allPlayers.filter((player) =>
        String(player?.name || '')
          .toLowerCase()
          .includes(normalizedQuery)
      );

      if (!matchedPlayers.length) {
        await message.reply({
          content: localizeText(
            {
              fr: "Aucun joueur trouvé pour la recherche: **{query}**.",
              en: 'No player found for search: **{query}**.'
            },
            { query: rawQuery }
          ),
          allowedMentions: { repliedUser: false }
        });
        return;
      }

      const lines = matchedPlayers.slice(0, 10).map((player) => {
        const absoluteRank =
          allPlayers.findIndex(
            (entry) =>
              String(entry?.discordId || '') === String(player?.discordId || '') &&
              String(entry?.name || '').toLowerCase() === String(player?.name || '').toLowerCase()
          ) + 1;
        const countryFlag = toCountryFlag(player.countryCode);
        const displayRank = absoluteRank > 0 ? absoluteRank : '?';
        return `**#${displayRank}** **${player.name}** • ${countryFlag} ${String(player.countryCode || 'FR').toUpperCase() === 'ZZ' ? 'N/A' : String(player.countryCode || 'FR').toUpperCase()} • ${
          player.tier
        } • **${Math.round(Number(player.points || 0))} pts**`;
      });

      await message.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0x8e44ad)
            .setTitle(
              localizeText(
                { fr: '🔎 Résultats de recherche — {query}', en: '🔎 Search results — {query}' },
                { query: rawQuery }
              )
            )
            .setDescription(lines.join('\n'))
            .setFooter({
              text: localizeText(
                { fr: '{count} résultat(s)', en: '{count} result(s)' },
                { count: matchedPlayers.length }
              )
            })
            .setTimestamp(new Date())
        ],
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    let requestedLimit = allPlayers.length;
    if (args[0]) {
      const parsed = parseInt(args[0], 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        requestedLimit = Math.min(parsed, allPlayers.length);
      }
    }

    const players = allPlayers.slice(0, requestedLimit);
    const pageSize = 10;
    const pages = [];
    for (let index = 0; index < players.length; index += pageSize) {
      pages.push(players.slice(index, index + pageSize));
    }

    const buildEmbed = (pageIndex) => {
      const page = pages[pageIndex] || [];
      const lines = page.map((player, index) => {
        const globalRank = pageIndex * pageSize + index + 1;
        const trophy = globalRank <= 3 ? `${TROPHY_EMOJI} ` : '';
        const countryFlag = toCountryFlag(player.countryCode);
        return `**#${globalRank}** ${trophy}**${player.name}** • ${countryFlag} ${String(
          player.countryCode || 'FR'
        ).toUpperCase()} • ${player.tier} • **${Math.round(Number(player.points || 0))} pts**`;
      });

      return new EmbedBuilder()
        .setTitle(
          localizeText(
            { fr: `${TROPHY_EMOJI} Classement Tier — Top {count}`, en: `${TROPHY_EMOJI} Tier leaderboard — Top {count}` },
            { count: players.length }
          )
        )
        .setDescription(lines.join('\n'))
        .setColor(0xf1c40f)
        .setFooter({
          text: localizeText(
            { fr: 'Page {current}/{total}', en: 'Page {current}/{total}' },
            { current: pageIndex + 1, total: pages.length }
          )
        })
        .setTimestamp(new Date());
    };

    let currentPage = 0;
    const needsPagination = pages.length > 1;
    const buildNavigationRow = () =>
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('tierleaderboard_prev')
          .setLabel('◀')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(currentPage === 0),
        new ButtonBuilder()
          .setCustomId('tierleaderboard_next')
          .setLabel('▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(currentPage >= pages.length - 1),
        new ButtonBuilder()
          .setCustomId('tierleaderboard_search')
          .setLabel(localizeText({ fr: 'Rechercher un joueur', en: 'Search player' }))
          .setStyle(ButtonStyle.Primary)
      );

    const sentMessage = await message.reply({
      embeds: [buildEmbed(currentPage)],
      components: needsPagination ? [buildNavigationRow()] : [],
      allowedMentions: { repliedUser: false }
    });

    if (!needsPagination) {
      return;
    }

    const collector = sentMessage.createMessageComponentCollector({
      filter: (interaction) =>
        interaction.isButton() &&
        ['tierleaderboard_prev', 'tierleaderboard_next', 'tierleaderboard_search'].includes(interaction.customId) &&
        interaction.user.id === message.author.id,
      time: 120000
    });

    collector.on('collect', async (interaction) => {
      if (interaction.customId === 'tierleaderboard_search') {
        const modalCustomId = `tierleaderboard_search_modal:${interaction.user.id}:${sentMessage.id}`;
        const modal = new ModalBuilder()
          .setCustomId(modalCustomId)
          .setTitle(localizeText({ fr: 'Rechercher un joueur', en: 'Search player' }))
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('player_name')
                .setLabel(localizeText({ fr: 'Nom du joueur', en: 'Player name' }))
                .setPlaceholder(localizeText({ fr: 'Ex: Prissme', en: 'e.g. Prissme' }))
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(32)
            )
          );

        await interaction.showModal(modal);

        const modalInteraction = await interaction
          .awaitModalSubmit({
            filter: (submitted) => submitted.customId === modalCustomId && submitted.user.id === message.author.id,
            time: 60000
          })
          .catch(() => null);

        if (!modalInteraction) {
          return;
        }

        const query = (modalInteraction.fields.getTextInputValue('player_name') || '').trim().toLowerCase();
        const matchedPlayers = players
          .map((player, index) => ({
            player,
            globalRank: index + 1
          }))
          .filter((entry) => String(entry.player?.name || '').toLowerCase().includes(query))
          .slice(0, 10);

        if (!matchedPlayers.length) {
          await modalInteraction.reply({
            content: localizeText({
              fr: 'Aucun joueur trouvé avec cette recherche.',
              en: 'No player found with this search.'
            }),
            flags: MessageFlags.Ephemeral
          });
          return;
        }

        await modalInteraction.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(0x8e44ad)
              .setTitle(localizeText({ fr: '🔎 Résultat de recherche', en: '🔎 Search result' }))
              .setDescription(
                matchedPlayers
                  .map(
                    ({ player, globalRank }) =>
                      `**#${globalRank}** **${player.name}** • ${player.tier} • **${Math.round(
                        Number(player.points || 0)
                      )} pts**`
                  )
                  .join('\n')
              )
              .setTimestamp(new Date())
          ],
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.customId === 'tierleaderboard_prev' && currentPage > 0) {
        currentPage -= 1;
      }

      if (interaction.customId === 'tierleaderboard_next' && currentPage < pages.length - 1) {
        currentPage += 1;
      }

      await interaction.update({
        embeds: [buildEmbed(currentPage)],
        components: [buildNavigationRow()]
      });
    });

    collector.on('end', async () => {
      try {
        await sentMessage.edit({ components: [] });
      } catch (err) {
        warn('Unable to clear tier leaderboard pagination controls:', err?.message || err);
      }
    });
  } catch (error) {
    errorLog('Failed to fetch tier leaderboard:', error);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement.',
        en: 'Failed to retrieve leaderboard.'
      })
    });
  }
}

async function handlePLLeaderboardCommand(message, args, metric = 'ap') {
  try {
    let requestedLimit = 50;
    if (args[0]) {
      const parsed = parseInt(args[0], 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        requestedLimit = Math.min(parsed, 100);
      }
    }

    const honorBoard = metric === 'honor';
    const players = await fetchPLLeaderboard(requestedLimit, metric);
    if (!players.length) {
      await message.reply({
        content: localizeText({
          fr: 'Aucun joueur Ascension To Heaven classé pour le moment.',
          en: 'No Ascension To Heaven ranked players yet.'
        })
      });
      return;
    }

    const pages = [];
    for (let i = 0; i < players.length; i += PL_LEADERBOARD_PAGE_SIZE) {
      pages.push(players.slice(i, i + PL_LEADERBOARD_PAGE_SIZE));
    }

    const buildPageEmbed = (pageIndex) => {
      const page = pages[pageIndex] || [];
      const lines = page.map((player, index) => {
        const rank = pageIndex * PL_LEADERBOARD_PAGE_SIZE + index + 1;
        const rankInfo = getEloRankByRating(player?.solo_elo, player?.honor_gate);
        const rankLabel = formatEloRankLabel(rankInfo);
        const trophy = rank <= 3 ? `${TROPHY_EMOJI} ` : '';
        const elo = Math.round(Number(player?.solo_elo || 0));
        const name = player?.name || `Player ${player?.discord_id || '?'}`;
        if (honorBoard) {
          const honor = player?.honor ?? ascension.RULES.honorStart;
          return `**#${rank}** ${trophy}**${name}** • **${honor} Honor**`;
        }
        return `**#${rank}** ${trophy}**${name}** • ${rankLabel} • **${elo} AP**`;
      });

      return new EmbedBuilder()
        .setTitle(`${TROPHY_EMOJI} Ascension To Heaven ${honorBoard ? 'Honor' : 'AP'} leaderboard`)
        .setDescription(lines.join('\n'))
        .setFooter({
          text: localizeText(
            { fr: 'Page {current}/{total}', en: 'Page {current}/{total}' },
            { current: pageIndex + 1, total: pages.length }
          )
        })
        .setColor(0x5865f2)
        .setTimestamp(new Date());
    };

    let currentPage = 0;
    const sentMessage = await message.reply({
      embeds: [buildPageEmbed(currentPage)],
      components:
        pages.length > 1
          ? [
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setCustomId('plleaderboard_prev')
                  .setLabel(localizeText({ fr: 'Précédent', en: 'Previous' }))
                  .setStyle(ButtonStyle.Secondary)
                  .setDisabled(true),
                new ButtonBuilder()
                  .setCustomId('plleaderboard_next')
                  .setLabel(localizeText({ fr: 'Suivant', en: 'Next' }))
                  .setStyle(ButtonStyle.Primary)
              )
            ]
          : [],
      allowedMentions: { repliedUser: false }
    });

    if (pages.length <= 1) {
      return;
    }

    const collector = sentMessage.createMessageComponentCollector({
      filter: (interaction) =>
        ['plleaderboard_prev', 'plleaderboard_next'].includes(interaction.customId) &&
        interaction.user.id === message.author.id,
      time: 60_000
    });

    collector.on('collect', async (interaction) => {
      if (interaction.customId === 'plleaderboard_prev' && currentPage > 0) {
        currentPage -= 1;
      } else if (interaction.customId === 'plleaderboard_next' && currentPage < pages.length - 1) {
        currentPage += 1;
      }

      await interaction.update({
        embeds: [buildPageEmbed(currentPage)],
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('plleaderboard_prev')
              .setLabel(localizeText({ fr: 'Précédent', en: 'Previous' }))
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(currentPage === 0),
            new ButtonBuilder()
              .setCustomId('plleaderboard_next')
              .setLabel(localizeText({ fr: 'Suivant', en: 'Next' }))
              .setStyle(ButtonStyle.Primary)
              .setDisabled(currentPage >= pages.length - 1)
          )
        ]
      });
    });

    collector.on('end', async () => {
      try {
        await sentMessage.edit({ components: [] });
      } catch (err) {
        warn('Unable to clear PL leaderboard pagination controls:', err?.message || err);
      }
    });
  } catch (error) {
    errorLog('Failed to fetch PL leaderboard:', error);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement Ascension To Heaven.',
        en: 'Failed to retrieve Ascension To Heaven leaderboard.'
      })
    });
  }
}

async function handleRostersLeaderboardCommand(message, args) {
  try {
    let requestedLimit = 20;
    if (args[0]) {
      const parsed = parseInt(args[0], 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        requestedLimit = Math.min(parsed, 50);
      }
    }

    const rosters = await fetchRostersLeaderboard(requestedLimit);
    if (!rosters.length) {
      await message.reply({
        content: localizeText({
          fr: 'Aucun roster classé pour le moment.',
          en: 'No ranked rosters yet.'
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const lines = rosters.map((team, index) => {
      const rosterEmoji = team.tag ? `:GO${team.tag}: ` : '';
      return `**#${index + 1}** ${rosterEmoji}**${team.name}** • **${team.setsWon} pts** (${team.wins}V-${team.losses}D, ${team.setsLost} sets perdus)`;
    });

    const embed = new EmbedBuilder()
      .setColor(0x1abc9c)
      .setTitle(localizeText({ fr: '🏟️ Classement rosters (sets gagnés)', en: '🏟️ Rosters leaderboard (sets won)' }))
      .setDescription(lines.join('\n'))
      .setFooter({
        text: localizeText({
          fr: '1 set gagné = 1 point',
          en: '1 set won = 1 point'
        })
      })
      .setTimestamp(new Date());

    await message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } });
  } catch (error) {
    errorLog('Failed to fetch rosters leaderboard:', error);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement rosters.',
        en: 'Failed to retrieve rosters leaderboard.'
      }),
      allowedMentions: { repliedUser: false }
    });
  }
}

async function handleWorldLeaderboardCommand(message) {
  try {
    const allPlayers = await fetchSiteTierLeaderboard();
    if (!allPlayers.length) {
      await message.reply({
        content: localizeText({
          fr: 'Aucun joueur classé pour le moment.',
          en: 'No ranked players yet.'
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const countries = new Map();

    for (const player of allPlayers) {
      const normalizedCountryCode = String(player?.countryCode || 'FR').trim().toUpperCase();
      const points = Number(player?.points || 0);
      const currentEntry = countries.get(normalizedCountryCode) || {
        countryCode: normalizedCountryCode,
        playerPoints: [],
        players: 0
      };

      currentEntry.playerPoints.push(Number.isFinite(points) ? points : 0);
      currentEntry.players += 1;
      countries.set(normalizedCountryCode, currentEntry);
    }

    // Points d'un pays = Top1 . (1/2)^0 + Top2 . (1/2)^1 + Top3 . (1/2)^2 + ...
    for (const entry of countries.values()) {
      const sortedPoints = entry.playerPoints.slice().sort((a, b) => b - a);
      const weightedTotal = sortedPoints.reduce(
        (sum, playerPoints, idx) => sum + playerPoints * Math.pow(0.5, idx),
        0
      );
      entry.points = Math.round(weightedTotal * 100) / 100;
    }

    const countryRanking = Array.from(countries.values()).sort((a, b) => {
      if (b.points !== a.points) {
        return b.points - a.points;
      }
      if (b.players !== a.players) {
        return b.players - a.players;
      }
      return a.countryCode.localeCompare(b.countryCode);
    });

    const lines = countryRanking.slice(0, 20).map((entry, index) => {
      const rank = index + 1;
      const trophy = rank <= 3 ? `${TROPHY_EMOJI} ` : '';
      const flag = toCountryFlag(entry.countryCode);
      return `**#${rank}** ${trophy}${flag} **${entry.countryCode}** • **${entry.points.toFixed(2)} pts** (${entry.players} joueur(s))`;
    });

    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x3498db)
          .setTitle(localizeText({ fr: '🌍 Classement mondial des pays', en: '🌍 World country leaderboard' }))
          .setDescription(lines.join('\n'))
          .setFooter({
            text: localizeText(
              { fr: '{count} pays classés', en: '{count} ranked countries' },
              { count: countryRanking.length }
            )
          })
          .setTimestamp(new Date())
      ],
      allowedMentions: { repliedUser: false }
    });
  } catch (error) {
    errorLog('Failed to fetch world leaderboard:', error);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement mondial.',
        en: 'Failed to retrieve world leaderboard.'
      }),
      allowedMentions: { repliedUser: false }
    });
  }
}

const COUNTRY_NAMES_EN = new Intl.DisplayNames(['en'], { type: 'region' });

function getEnglishCountryName(country) {
  try {
    return COUNTRY_NAMES_EN.of(country.code) || country.name;
  } catch {
    return country.name;
  }
}

async function handleCountryLeaderboardCommand(message, args) {
  try {
    const query = (args || []).join(' ').trim();

    if (!query) {
      await message.reply({
        content: localizeText({
          fr: 'Utilisation : `!countrylb <pays>` (ex: `!countrylb France`, `!countrylb BE`).',
          en: 'Usage: `!countrylb <country>` (e.g. `!countrylb France`, `!countrylb BE`).'
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const country = resolveCountry(query);

    if (!country) {
      await message.reply({
        content: localizeText({
          fr: `❌ Pays introuvable : "${query}". Essaie avec le nom complet (ex: "France") ou le code ISO à 2 lettres (ex: "FR").`,
          en: `❌ Country not found: "${query}". Try the full name (e.g. "France") or the 2-letter ISO code (e.g. "FR").`
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const allPlayers = await fetchSiteTierLeaderboard();
    const countryPlayers = allPlayers
      .filter((player) => String(player?.countryCode || '').toUpperCase() === country.code)
      .sort((a, b) => Number(b?.points || 0) - Number(a?.points || 0));

    if (!countryPlayers.length) {
      await message.reply({
        content: localizeText(
          {
            fr: `Aucun joueur classé pour ${toCountryFlag(country.code)} ${country.name} pour le moment.`,
            en: `No ranked players for ${toCountryFlag(country.code)} ${country.name} yet.`
          }
        ),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const lines = countryPlayers.slice(0, 30).map((player, index) => {
      const rank = index + 1;
      const trophy = rank <= 3 ? `${TROPHY_EMOJI} ` : '';
      const points = Math.round(Number(player?.points || 0));
      const tier = player?.tier ? ` • ${formatTierEmoji(player.tier)}` : '';
      return `**#${rank}** ${trophy}**${player.name}** • **${points} pts**${tier}`;
    });

    const flag = toCountryFlag(country.code);
    const countryNameEn = getEnglishCountryName(country);

    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x3498db)
          .setTitle(`${flag} Leaderboard — ${countryNameEn}`)
          .setDescription(lines.join('\n'))
          .setFooter({
            text: localizeText(
              { fr: '{count} joueur(s) classé(s) pour {country}', en: '{count} ranked player(s) for {country}' },
              { count: countryPlayers.length, country: countryNameEn }
            )
          })
          .setTimestamp(new Date())
      ],
      allowedMentions: { repliedUser: false }
    });
  } catch (error) {
    errorLog('Failed to fetch country leaderboard:', error);
    await message.reply({
      content: localizeText({
        fr: 'Erreur lors de la récupération du classement du pays.',
        en: 'Failed to retrieve the country leaderboard.'
      }),
      allowedMentions: { repliedUser: false }
    });
  }
}

async function handleMapsCommand(message) {
  const frenchLines = [
    '🗺️ **Rotation des maps disponibles**',
    '',
    '<:GemGrab:1436473738765008976> **Razzia de gemmes** : Mine hard-rock, Tunnel de mine, Bruissements',
    '<:Brawlball:1436473735573143562> **Brawlball** : Tir au buts, Super plage, Triple Dribble, Backyard Bowl',
    "<:KnockOut:1436473703083937914> **Hors-jeu** : Rocher de la belle, Ravin du bras d'or, À découvert",
    "<:Heist:1436473730812481546> **Braquage** : C'est chaud patate, Arrêt au stand, Zone sécurisée",
    '<:HotZone:1436473698491175137> **Zone réservée** : Duel de scarabées, Cercle de feu, Stratégies parallèles',
    '<:Bounty:1436473727519948962> **Prime** : Cachette secrète, Étoile filante, Mille-feuille, Snake Prairie'
  ];

  const englishLines = [
    '🗺️ **Available map rotation**',
    '',
    '<:GemGrab:1436473738765008976> **Gem Grab**: Hard Rock Mine, Minecart Madness, Crystal Arcade',
    '<:Brawlball:1436473735573143562> **Brawl Ball**: Super Stadium, Sneaky Fields, Triple Dribble, Backyard Bowl',
    "<:KnockOut:1436473703083937914> **Knockout**: Belle's Rock, Goldarm Gulch, Out in the Open",
    '<:Heist:1436473730812481546> **Heist**: Hot Potato, Pit Stop, Safe Zone',
    '<:HotZone:1436473698491175137> **Hot Zone**: Dueling Beetles, Ring of Fire, Parallel Plays',
    '<:Bounty:1436473727519948962> **Bounty**: Snake Prairie, Shooting Star, Layer Cake'
  ];

  const lines = currentLanguage === LANGUAGE_EN ? englishLines : frenchLines;

  await message.reply({ content: lines.join('\n') });
}

async function handlePrivatePartyCommand(message) {
  const targetGuild = message.guild || guild;

  if (!targetGuild) {
    await message.reply({
      content: localizeText({
        fr: 'Impossible de récupérer les informations du serveur.',
        en: 'Unable to fetch server information.'
      })
    });
    return;
  }

  const mentionedUsers = Array.from(message.mentions.users.values()).filter((user) => !user.bot);
  const uniqueIds = new Set(mentionedUsers.map((user) => user.id));

  if (uniqueIds.size < MATCH_SIZE && !uniqueIds.has(message.author.id)) {
    uniqueIds.add(message.author.id);
  }

  const participantIds = Array.from(uniqueIds);

  if (participantIds.length !== MATCH_SIZE) {
    const needed = MATCH_SIZE - participantIds.length;
    if (participantIds.length < MATCH_SIZE) {
      await message.reply({
        content:
          needed === MATCH_SIZE
            ? localizeText({
                fr: 'Mentionnez 5 joueurs supplémentaires pour générer une partie privée (6 joueurs au total).',
                en: 'Mention 5 more players to generate a private match (6 players total).'
              })
            : localizeText(
                {
                  fr: 'Il manque {count} joueur(s) pour générer une partie privée aléatoire.',
                  en: '{count} player(s) are missing to create a random private match.'
                },
                { count: needed }
              )
      });
    } else {
      await message.reply({
        content: localizeText({
          fr: 'Trop de joueurs mentionnés. Veuillez en sélectionner exactement 6 pour lancer la partie privée.',
          en: 'Too many players mentioned. Please select exactly 6 to create the private match.'
        })
      });
    }
    return;
  }

  try {
    const participants = await Promise.all(
      participantIds.map(async (id) => {
        const member = await targetGuild.members.fetch(id).catch(() => null);
        const profile = await fetchPlayerByDiscordId(id).catch((err) => {
          throw new Error(`Supabase error for ${id}: ${err.message}`);
        });

        const wins = typeof profile?.wins === 'number' ? profile.wins : 0;
        const losses = typeof profile?.losses === 'number' ? profile.losses : 0;
        const games = typeof profile?.games_played === 'number' ? profile.games_played : wins + losses;

        return {
          discordId: id,
          displayName:
            member?.displayName ||
            member?.user?.username ||
            profile?.name ||
            localizeText({ fr: `Joueur ${id}`, en: `Player ${id}` }),
          playerId: profile?.id || null,
          mmr: normalizeRating(profile?.mmr),
          soloElo: normalizeRating(profile?.solo_elo),
          wins,
          losses,
          games,
          joinedAt: new Date()
        };
      })
    );

    const teams = assignRandomTeams(participants);
    const mapChoices = pickRandomMaps(MAP_CHOICES_COUNT);

    const embed = buildPrivateMatchEmbed({
      requestedBy: message.author.id,
      primaryMap: mapChoices[0] || null,
      mapChoices,
      teams,
      createdAt: new Date()
    });

    const mentions = participantIds.map((id) => `<@${id}>`).join(' ');
    const content = [
      localizeText({ fr: '🎉 Partie privée générée !', en: '🎉 Private match ready!' }),
      localizeText({ fr: 'Participants : {mentions}', en: 'Participants: {mentions}' }, { mentions })
    ].join('\n');

    await message.reply({ content, embeds: [embed] });
  } catch (err) {
    errorLog('Failed to create private party match:', err);
    await message.reply({
      content: localizeText({
        fr: 'Impossible de générer la partie privée pour le moment. Réessayez plus tard.',
        en: 'Unable to create the private match right now. Please try again later.'
      })
    });
  }
}

async function handlePingCommand(message) {
  if (PING_ROLE_ID) {
    await message.channel.send({ content: `<@&${PING_ROLE_ID}>` });
  } else {
    await message.reply({
      content: localizeText({
        fr: 'Aucun rôle de ping configuré.',
        en: 'No ping role configured.'
      })
    });
  }
}

// ==== PRISSCUP 3V3 REGISTRATION START ====
function sanitizePrisscupTeamName(name) {
  if (!name) {
    return 'Team';
  }

  const cleaned = name.replace(/[^\w\s-]/g, '').trim();
  const trimmed = cleaned.slice(0, 25) || 'Team';
  return trimmed;
}

function formatPrisscupRoleName(name) {
  return `TEAM | ${sanitizePrisscupTeamName(name)}`;
}

async function fetchPrisscupTeams(guildId, eventName) {
  if (!guildId) {
    return [];
  }

  const { data, error } = await supabase
    .from('prisscup_teams')
    .select('team_name, leader_id, mate1_id, mate2_id, created_at')
    .eq('guild_id', guildId)
    .eq('event_name', eventName)
    .order('created_at', { ascending: true });

  if (error) {
    warn('Unable to load PrissCup teams:', error.message);
    return [];
  }

  return data || [];
}

function formatPrisscupTeamLine(team, index) {
  const badge = PRISSCUP_TEAM_BADGES[index % PRISSCUP_TEAM_BADGES.length];
  const teammates = [team.leader_id, team.mate1_id, team.mate2_id]
    .filter(Boolean)
    .map((id) => `<@${id}>`)
    .join(', ');

  return `${badge} **${sanitizePrisscupTeamName(team.team_name)}** — ${teammates || 'Team to complete'}`;
}

async function isUserRegisteredForPrisscup(guildId, eventName, userId) {
  const { data, error } = await supabase
    .from('prisscup_teams')
    .select('id')
    .eq('guild_id', guildId)
    .eq('event_name', eventName)
    .or(`leader_id.eq.${userId},mate1_id.eq.${userId},mate2_id.eq.${userId}`)
    .limit(1);

  if (error) {
    warn('Unable to verify PrissCup registration:', error.message);
    return false;
  }

  return Array.isArray(data) && data.length > 0;
}

async function sendPrisscupEmbed(guildContext) {
  if (!guildContext) {
    return null;
  }

  const channel =
    guildContext.channels?.cache?.get(PRISSCUP_ANNOUNCE_CHANNEL_ID) ||
    (await guildContext.channels.fetch(PRISSCUP_ANNOUNCE_CHANNEL_ID).catch(() => null));

  if (!channel?.isTextBased()) {
    warn('PrissCup announce channel is not text-based or missing.');
    return null;
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('prisscup_register')
      .setLabel('Register')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('prisscup_info')
      .setLabel('Info')
      .setStyle(ButtonStyle.Secondary)
  );

  const content = `Event Discord : ${PRISSCUP_EVENT_URL}`;
  const storedMessageId = prisscupData.messageIdByGuild[guildContext.id];
  let existingMessage = null;

  if (storedMessageId) {
    try {
      existingMessage = await channel.messages.fetch(storedMessageId);
    } catch (err) {
      warn('Unable to fetch stored PrissCup message:', err?.message || err);
    }
  }

  if (!existingMessage) {
    try {
      const botId = client?.user?.id;
      if (botId) {
        const recentMessages = await channel.messages.fetch({ limit: 50 });
        existingMessage = recentMessages.find((message) => {
          const authorMatch = message.author.id === botId;
          const hasButtons =
            message.components?.[0]?.components?.some((component) =>
              ['prisscup_register', 'prisscup_info'].includes(component.customId)
            ) || false;
          const contentMatch = message.content?.includes(PRISSCUP_EVENT_URL);

          return authorMatch && hasButtons && contentMatch;
        });
      }
    } catch (err) {
      warn('Unable to search for existing PrissCup message:', err?.message || err);
    }
  }

  if (existingMessage) {
    await existingMessage.edit({ content, embeds: [], components: [row] });
    prisscupData.messageIdByGuild[guildContext.id] = existingMessage.id;
    return existingMessage;
  }

  const sentMessage = await channel.send({ content, components: [row] });
  prisscupData.messageIdByGuild[guildContext.id] = sentMessage.id;
  return sentMessage;
}

  async function handlePrissCup3v3Command(message) {
    const isAdmin = hasPLAdminAccess(message);
    if (!isAdmin) {
      await message.reply({
        content: 'Only administrators can post the PrissCup announcement.',
        allowedMentions: { repliedUser: false }
      });
      return;
    }

  await sendPrisscupEmbed(message.guild);
  await message.reply({
    content: 'PrissCup message posted in the dedicated channel.',
    allowedMentions: { repliedUser: false }
  });
}

async function handlePrisscupDeleteTeamCommand(message, args) {
  const isAdmin = hasPLAdminAccess(message);
  if (!isAdmin) {
    await message.reply({
      content: "Seuls les administrateurs peuvent supprimer une équipe PrissCup. / Only administrators can delete a PrissCup team.",
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const teamName = args.join(' ');
  if (!teamName.trim()) {
    await message.reply({
      content: "Merci d'indiquer le nom de l'équipe à supprimer. / Please provide the team name to delete.",
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const result = await deletePrisscupTeam(message.guild, teamName);

  if (!result.success) {
    const errorMessages = {
      missing_guild: 'Serveur introuvable. / Guild missing.',
      missing_name: "Nom d'équipe manquant. / Team name missing.",
      not_found: "Aucune équipe trouvée avec ce nom. / No team found with that name.",
      lookup_failed: "Erreur en recherchant l'équipe. / Error while searching the team.",
      delete_failed: "Impossible de supprimer l'équipe. / Unable to delete the team."
    };

    await message.reply({
      content: errorMessages[result.reason] || 'Suppression impossible. / Deletion failed.',
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  await sendPrisscupEmbed(message.guild);

  await message.reply({
    content: `L'équipe **${sanitizePrisscupTeamName(result.team.team_name)}** a été supprimée. / Team **${sanitizePrisscupTeamName(result.team.team_name)}** has been deleted.`,
    allowedMentions: { repliedUser: false }
  });
}

async function registerPrisscupTeam(guildContext, leaderId, mateIds, teamName) {
  if (!guildContext) {
    throw new Error('Guild context missing for PrissCup registration.');
  }

  const participantIds = [leaderId, ...mateIds];
  for (const participantId of participantIds) {
    if (await isUserRegisteredForPrisscup(guildContext.id, PRISSCUP_EVENT_NAME, participantId)) {
      return { success: false, reason: 'already_registered' };
    }
  }

  const roleName = formatPrisscupRoleName(teamName);
  let role = null;

  try {
    role = await guildContext.roles.create({
      name: roleName,
      reason: 'PrissCup 3v3 team registration'
    });
  } catch (err) {
    errorLog('Unable to create PrissCup team role:', err.message || err);
    return { success: false, reason: 'role_creation_failed' };
  }

  const members = await Promise.all(
    participantIds.map((id) => guildContext.members.fetch(id).catch(() => null))
  );

  if (members.some((member) => !member)) {
    warn('One or more PrissCup participants are not in the guild.');
  }

  await Promise.all(
    members
      .filter(Boolean)
      .map((member) => member.roles.add(role, 'PrissCup 3v3 team registration').catch(() => null))
  );

  const { error } = await supabase.from('prisscup_teams').insert({
    guild_id: guildContext.id,
    event_name: PRISSCUP_EVENT_NAME,
    leader_id: leaderId,
    mate1_id: mateIds[0],
    mate2_id: mateIds[1],
    team_role_id: role.id,
    team_name: sanitizePrisscupTeamName(teamName),
    created_at: new Date().toISOString()
  });

  if (error) {
    errorLog('Unable to save PrissCup team:', error.message || error);
    return { success: false, reason: 'save_failed' };
  }

  return { success: true, role };
}

async function deletePrisscupTeam(guildContext, teamName) {
  if (!guildContext) {
    return { success: false, reason: 'missing_guild' };
  }

  const trimmedName = (teamName || '').trim();
  if (!trimmedName) {
    return { success: false, reason: 'missing_name' };
  }

  const sanitizedName = sanitizePrisscupTeamName(trimmedName);
  const { data, error } = await supabase
    .from('prisscup_teams')
    .select('id, team_role_id, leader_id, mate1_id, mate2_id, team_name')
    .eq('guild_id', guildContext.id)
    .eq('event_name', PRISSCUP_EVENT_NAME)
    .ilike('team_name', sanitizedName)
    .limit(1)
    .maybeSingle();

  if (error && error.code !== 'PGRST116') {
    warn('Unable to look up PrissCup team for deletion:', error.message);
    return { success: false, reason: 'lookup_failed' };
  }

  if (!data) {
    return { success: false, reason: 'not_found' };
  }

  const memberIds = [data.leader_id, data.mate1_id, data.mate2_id].filter(Boolean);
  if (data.team_role_id) {
    const role =
      guildContext.roles.cache.get(data.team_role_id) ||
      (await guildContext.roles.fetch(data.team_role_id).catch(() => null));

    if (role) {
      await Promise.all(
        memberIds.map((id) =>
          guildContext.members
            .fetch(id)
            .then((member) => member.roles.remove(role, 'PrissCup team removed'))
            .catch(() => null)
        )
      );

      await role.delete('PrissCup team removed by admin').catch(() => null);
    }
  }

  const { error: deleteError } = await supabase.from('prisscup_teams').delete().eq('id', data.id);
  if (deleteError) {
    errorLog('Unable to delete PrissCup team:', deleteError.message || deleteError);
    return { success: false, reason: 'delete_failed' };
  }

  return { success: true, team: data };
}
// ==== PRISSCUP 3V3 REGISTRATION END ====

async function handleTeamsCommand(message) {
  const lines = ['📋 PRISS Cup – Teams', ''];

  for (const [teamName, players] of Object.entries(TEAMS)) {
    lines.push(`${teamName} : ${players.join(', ')}`);
  }

  const formattedMessage = lines.join('\n');

  await message.reply({ content: formattedMessage });
}

async function handleTierSyncCommand(message) {
  const hasPermission = message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);

  if (!hasPermission) {
    await message.reply({
      content: localizeText({
        fr: "❌ Vous n'avez pas la permission d'exécuter cette commande.",
        en: "❌ You don't have permission to run this command."
      })
    });
    return;
  }

  const response = await message.reply({
    content: localizeText({
      fr: '🔄 Synchronisation des tiers en cours…',
      en: '🔄 Synchronizing tiers…'
    })
  });

  try {
    await syncTiersWithRoles();
    await response.edit(
      localizeText({ fr: '✅ Synchronisation des tiers terminée.', en: '✅ Tier synchronization complete.' })
    );
  } catch (err) {
    errorLog('Manual tier sync failed:', err);
    await response.edit(
      localizeText({
        fr: "❌ Impossible de synchroniser les tiers. Consultez les logs pour plus d'informations.",
        en: '❌ Unable to sync tiers. Check the logs for details.'
      })
    );
  }
}

async function handleRefreshTierNamesCommand(message) {
  const hasPermission = message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);

  if (!hasPermission) {
    await message.reply({
      content: localizeText({
        fr: "❌ Vous n'avez pas la permission d'exécuter cette commande.",
        en: "❌ You don't have permission to run this command."
      })
    });
    return;
  }

  const response = await message.reply({
    content: localizeText({
      fr: '🔄 Rafraîchissement des pseudos Discord du classement en cours…',
      en: '🔄 Refreshing Discord display names for the leaderboard…'
    })
  });

  try {
    const summary = await refreshDiscordNames();
    await response.edit(
      localizeText(
        {
          fr:
            `✅ Pseudos rafraîchis : **${summary.updated}** mis à jour, **${summary.unchanged}** déjà à jour, ` +
            `**${summary.notFound}** introuvables sur le serveur, **${summary.noDiscordId}** sans compte Discord lié` +
            `${summary.errors ? `, **${summary.errors}** erreurs` : ''} (sur ${summary.total} joueurs classés).`,
          en:
            `✅ Display names refreshed: **${summary.updated}** updated, **${summary.unchanged}** already up to date, ` +
            `**${summary.notFound}** not found on the server, **${summary.noDiscordId}** without a linked Discord account` +
            `${summary.errors ? `, **${summary.errors}** errors` : ''} (out of ${summary.total} ranked players).`
        }
      )
    );
  } catch (err) {
    errorLog('Failed to refresh tier leaderboard display names:', err);
    await response.edit(
      localizeText({
        fr: "❌ Impossible de rafraîchir les pseudos. Consultez les logs pour plus d'informations.",
        en: '❌ Unable to refresh display names. Check the logs for details.'
      })
    );
  }
}

async function handleRefreshTop100Command(message) {
  const hasPermission = message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);

  if (!hasPermission) {
    await message.reply({
      content: localizeText({
        fr: "❌ Vous n'avez pas la permission d'exécuter cette commande.",
        en: "❌ You don't have permission to run this command."
      })
    });
    return;
  }

  const response = await message.reply({
    content: localizeText({
      fr: '🔄 Rafraîchissement du classement Top 100 en cours…',
      en: '🔄 Refreshing the Top 100 leaderboard…'
    })
  });

  try {
    await sendOrUpdateTierLeaderboardEmbed();
    await response.edit(
      localizeText({
        fr: '✅ Classement Top 100 rafraîchi avec succès.',
        en: '✅ Top 100 leaderboard refreshed successfully.'
      })
    );
  } catch (err) {
    errorLog('Failed to refresh top100 leaderboard:', err);
    await response.edit(
      localizeText({
        fr: "❌ Impossible de rafraîchir le classement Top 100. Consultez les logs pour plus d'informations.",
        en: '❌ Unable to refresh the Top 100 leaderboard. Check the logs for details.'
      })
    );
  }
}

async function handleRefreshWorldLbCommand(message) {
  const hasPermission = message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);

  if (!hasPermission) {
    await message.reply({
      content: localizeText({
        fr: "❌ Vous n'avez pas la permission d'exécuter cette commande.",
        en: "❌ You don't have permission to run this command."
      })
    });
    return;
  }

  const response = await message.reply({
    content: localizeText({
      fr: '🔄 Rafraîchissement du classement mondial (pays) en cours…',
      en: '🔄 Refreshing the world (country) leaderboard…'
    })
  });

  try {
    const result = await sendOrUpdateWorldLeaderboardEmbed();
    if (result?.updated) {
      await response.edit(
        localizeText({
          fr: '✅ Classement mondial rafraîchi avec succès.',
          en: '✅ World leaderboard refreshed successfully.'
        })
      );
    } else {
      await response.edit(
        localizeText({
          fr: `⚠️ Aucune mise à jour effectuée (raison : ${result?.reason || 'inconnue'}).`,
          en: `⚠️ No update performed (reason: ${result?.reason || 'unknown'}).`
        })
      );
    }
  } catch (err) {
    errorLog('Failed to refresh world leaderboard:', err);
    await response.edit(
      localizeText({
        fr: "❌ Impossible de rafraîchir le classement mondial. Consultez les logs pour plus d'informations.",
        en: '❌ Unable to refresh the world leaderboard. Check the logs for details.'
      })
    );
  }
}

async function fetchPlayerTierDescription(playerId) {
  if (!playerId) {
    return '';
  }

  const { data, error } = await supabase
    .from('lfn_player_profiles')
    .select('description')
    .eq('player_id', playerId)
    .maybeSingle();

  if (error && error.code !== 'PGRST116' && error.code !== '42P01' && error.code !== '42703') {
    throw new Error(error.message || 'Unable to load player description.');
  }

  return String(data?.description || '').trim();
}

async function handleTierCommand(message) {
  const mention = message.mentions.users.first();
  const targetUser = mention || message.author;

  let description = '';
  const playerProfile = await fetchPlayerByDiscordId(targetUser.id).catch(() => null);
  if (playerProfile?.id) {
    description = await fetchPlayerTierDescription(playerProfile.id).catch(() => '');
  }

  const siteTierPlayer = await fetchSiteTierPlayerByDiscordId(targetUser.id).catch(() => null);
  if (!siteTierPlayer) {
    await message.reply({ content: 'No-Tier' });
    return;
  }

  const tierLeaderboard = await fetchSiteTierLeaderboard().catch(() => []);
  const playerRank = tierLeaderboard.findIndex(
    (player) => String(player?.discordId || '') === String(targetUser.id)
  ) + 1;
  const rankLabel = playerRank ? `#${playerRank}` : 'Unranked';
  const countryCode = String(siteTierPlayer.countryCode || 'FR').toUpperCase();
  const countryFlag = toCountryFlag(countryCode);
  const tierLabel = String(siteTierPlayer.tier || 'No Tier');
  const tierEmoji = formatTierEmoji(tierLabel);
  const ballonDor = Number(siteTierPlayer.ballonDor || 0);
  const goldenNullser = Number(siteTierPlayer.goldenNullser || 0);
  const earnings = Number(siteTierPlayer.earnings || 0);
  const winStreak = Number(siteTierPlayer.winStreak || 0);

  const achievementsText = tierAchievements.formatForDisplay(description);
  const embedFields = [
    { name: 'Global Rank', value: `**${rankLabel}**`, inline: true },
    { name: 'Points', value: `**${Math.round(Number(siteTierPlayer.points || 0))}**`, inline: true },
    { name: "Ballon D'Or", value: `**🏆 ${ballonDor}**`, inline: true },
    { name: 'Golden Nullser', value: `**⭐ ${goldenNullser}**`, inline: true },
    { name: 'Country', value: countryCode === 'ZZ' ? '**🌐 Unspecified**' : `**${countryFlag} ${countryCode}**`, inline: true }
  ];

  if (earnings > 0) {
    embedFields.push({
      name: 'Earnings',
      value: `**💰 €${earnings.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}**`,
      inline: true
    });
  }

  if (winStreak > 0) {
    embedFields.push({ name: 'Winstreak', value: `**🔥 ${winStreak}**`, inline: true });
  }

  const wins = Number(siteTierPlayer.wins || 0);
  const losses = Number(siteTierPlayer.losses || 0);
  if (wins + losses > 0) {
    const winRate = Math.round((wins / (wins + losses)) * 1000) / 10;
    embedFields.push({ name: 'W / L', value: `**${wins} / ${losses}**`, inline: true });
    embedFields.push({ name: 'Winrate', value: `**${winRate}%**`, inline: true });
  }

  await message.reply({
    embeds: [
      new EmbedBuilder()
        .setColor(PUBLIC_TIER_COLORS[siteTierPlayer.tier] || 0x00b894)
        .setTitle(`${TROPHY_EMOJI} ${tierEmoji ? `${tierEmoji} ` : ''}${tierLabel.toUpperCase()}`)
        .setDescription(achievementsText ? `📝 ${achievementsText}` : '‎')
        .addFields(...embedFields)
        .setThumbnail(targetUser.displayAvatarURL({ extension: 'png', size: 256 }))
    ]
  });
}

function formatRoleReference(guildContext, roleId, fallbackLabel) {
  if (!roleId) {
    return fallbackLabel || 'Rôle non défini';
  }

  const roleName = guildContext?.roles?.cache?.get(roleId)?.name;
  if (roleName) {
    return `<@&${roleId}>`;
  }

  return fallbackLabel || 'Role';
}

function resolveTierByPoints(points) {
  const safePoints = Number.isFinite(Number(points)) ? Number(points) : 0;
  if (safePoints <= 0) {
    return null;
  }
  if (safePoints >= 55) {
    return 'Tier A';
  }
  if (safePoints >= 30) {
    return 'Tier B';
  }
  if (safePoints >= 15) {
    return 'Tier C';
  }
  if (safePoints >= 5) {
    return 'Tier D';
  }
  return 'Tier E';
}

// Calcule le tier de chaque joueur pour une saison entière, en appliquant
// la règle Tier S = top 20% des joueurs classés Tier A (par points).
// pointsRows: [{ player_id, points }, ...]
// Retourne une Map(player_id -> tier | null)
function computeTiersForSeason(pointsRows) {
  const tierMap = new Map();
  const tierACandidates = [];

  for (const row of pointsRows || []) {
    const playerId = row.player_id;
    const points = Number(row.points || 0);
    const baseTier = resolveTierByPoints(points);
    tierMap.set(playerId, baseTier);

    if (baseTier === 'Tier A') {
      tierACandidates.push({ player_id: playerId, points });
    }
  }

  if (tierACandidates.length > 0) {
    tierACandidates.sort((a, b) => b.points - a.points);
    const promoteCount = Math.max(1, Math.ceil(tierACandidates.length * 0.1));
    for (let i = 0; i < promoteCount; i++) {
      tierMap.set(tierACandidates[i].player_id, 'Tier S');
    }
  }

  return tierMap;
}

// Joueurs ayant masqué leur rôle tier (/hidetier) : identifiés par discord_id
const hiddenTierDiscordIds = new Set();
// Idem pour les rôles coach / manager (/hidetier coach | manager)
const hiddenStaffTierDiscordIds = { coach: new Set(), manager: new Set() };

async function loadHiddenTierRoles() {
  try {
    const { data, error } = await supabase
      .from('players')
      .select('discord_id, hide_tier_role, hide_coach_tier_role, hide_manager_tier_role')
      .or('hide_tier_role.eq.true,hide_coach_tier_role.eq.true,hide_manager_tier_role.eq.true')
      .not('discord_id', 'is', null);
    if (error) {
      warn('Unable to load hidden tier roles:', error.message || error);
      return;
    }
    hiddenTierDiscordIds.clear();
    hiddenStaffTierDiscordIds.coach.clear();
    hiddenStaffTierDiscordIds.manager.clear();
    for (const row of data || []) {
      if (row.hide_tier_role) hiddenTierDiscordIds.add(row.discord_id);
      if (row.hide_coach_tier_role) hiddenStaffTierDiscordIds.coach.add(row.discord_id);
      if (row.hide_manager_tier_role) hiddenStaffTierDiscordIds.manager.add(row.discord_id);
    }
  } catch (err) {
    warn('Unable to load hidden tier roles:', err?.message || err);
  }
}

function tierLabelToLetter(tierLabel) {
  const normalized = String(tierLabel || '')
    .replace(/^tier\s*/i, '')
    .trim()
    .toUpperCase();
  return ROOM_TIER_ORDER.includes(normalized) ? normalized : null;
}

async function syncSingleMemberTierRole(targetGuild, discordId, tierLabel) {
  if (!targetGuild || !discordId) {
    return;
  }

  let member = null;
  try {
    member = await targetGuild.members.fetch(discordId);
  } catch (err) {
    return;
  }

  if (!member) {
    return;
  }

  const allTierRoleIds = Object.values(tierRoleMap).filter(Boolean);
  // Joueur masqué (/hidetier) : aucun rôle tier, il reste dans les classements
  const effectiveTierLabel = hiddenTierDiscordIds.has(discordId) ? null : tierLabel;
  const tierLetter = tierLabelToLetter(effectiveTierLabel);
  const targetRoleId = effectiveTierLabel ? tierRoleMap[tierLetter] : null;
  const rolesToRemove = allTierRoleIds.filter((id) => id !== targetRoleId && member.roles.cache.has(id));

  if (!targetRoleId) {
    for (const roleId of rolesToRemove) {
      await member.roles.remove(roleId, 'Tier synchronization').catch((err) => {
        warn(`Unable to remove tier role ${roleId} from ${member.id}:`, err?.message || err);
      });
    }
    return;
  }

  if (!member.roles.cache.has(targetRoleId)) {
    await member.roles.add(targetRoleId, 'Tier synchronization').catch((err) => {
      warn(`Unable to add tier role ${tierLetter} to ${member.id}:`, err?.message || err);
    });
  }

  for (const roleId of rolesToRemove) {
    await member.roles.remove(roleId, 'Tier synchronization').catch((err) => {
      warn(`Unable to remove tier role ${roleId} from ${member.id}:`, err?.message || err);
    });
  }
}

// ─── Rôles Tier Coach / Manager ──────────────────────────────────────────────
// 12 rôles (Coach Tier S..E, Manager Tier S..E) créés automatiquement par le bot s'ils n'existent pas.
// Un ID peut être forcé via ROLE_COACH_TIER_S, ROLE_MANAGER_TIER_A, etc.
const STAFF_ROLE_KINDS = ['coach', 'manager'];
const staffRoleCache = new Map(); // "coach:S" -> roleId
let staffRolesPending = null;
let staffRolesLastAttempt = 0;

function staffRoleName(kind, letter) {
  return `${kind === 'coach' ? 'Coach' : 'Manager'} Tier ${letter}`;
}

async function doEnsureStaffRoles(targetGuild) {
  await targetGuild.roles.fetch().catch(() => null);
  for (const kind of STAFF_ROLE_KINDS) {
    for (const letter of ROOM_TIER_ORDER) {
      const key = `${kind}:${letter}`;
      const cachedId = staffRoleCache.get(key);
      if (cachedId && targetGuild.roles.cache.has(cachedId)) {
        continue;
      }

      const name = staffRoleName(kind, letter);
      const envId = process.env[`ROLE_${kind.toUpperCase()}_TIER_${letter}`];
      let role = envId ? targetGuild.roles.cache.get(envId) : null;
      if (!role) {
        role = targetGuild.roles.cache.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
      }
      if (!role) {
        try {
          role = await targetGuild.roles.create({
            name,
            color: PUBLIC_TIER_COLORS[`Tier ${letter}`],
            hoist: false,
            mentionable: false,
            reason: 'Coach/Manager tier roles'
          });
          log(`Created staff role "${name}".`);
        } catch (err) {
          warn(`Unable to create staff role "${name}":`, err?.message || err);
        }
      }
      if (role) {
        staffRoleCache.set(key, role.id);
      }
    }
  }
}

// Une seule création à la fois ; si des rôles manquent encore, on ne réessaie qu'après 5 minutes (sauf force)
function ensureStaffRoles(targetGuild, { force = false } = {}) {
  if (!targetGuild) {
    return Promise.resolve();
  }
  const complete = staffRoleCache.size === STAFF_ROLE_KINDS.length * ROOM_TIER_ORDER.length;
  if (complete && !force) {
    return Promise.resolve();
  }
  if (!force && Date.now() - staffRolesLastAttempt < 5 * 60 * 1000) {
    return staffRolesPending || Promise.resolve();
  }
  if (!staffRolesPending) {
    staffRolesLastAttempt = Date.now();
    staffRolesPending = doEnsureStaffRoles(targetGuild).finally(() => {
      staffRolesPending = null;
    });
  }
  return staffRolesPending;
}

// tiers: { coach?: 'Tier A' | null, manager?: 'Tier B' | null } — une clé absente = on n'y touche pas, null = on retire le rôle
async function syncSingleMemberStaffRoles(targetGuild, discordId, tiers) {
  if (!targetGuild || !discordId) {
    return;
  }

  await ensureStaffRoles(targetGuild);

  let member = null;
  try {
    member = await targetGuild.members.fetch(discordId);
  } catch (err) {
    return;
  }
  if (!member) {
    return;
  }

  for (const kind of STAFF_ROLE_KINDS) {
    if (!Object.prototype.hasOwnProperty.call(tiers, kind)) {
      continue;
    }
    // Rôle masqué (/hidetier coach|manager) : on retire, on ne réattribue pas
    const effectiveTier = hiddenStaffTierDiscordIds[kind].has(discordId) ? null : tiers[kind];
    const letter = tierLabelToLetter(effectiveTier);
    const targetRoleId = letter ? staffRoleCache.get(`${kind}:${letter}`) : null;
    const kindRoleIds = ROOM_TIER_ORDER.map((tierLetter) => staffRoleCache.get(`${kind}:${tierLetter}`)).filter(Boolean);
    const rolesToRemove = kindRoleIds.filter((id) => id !== targetRoleId && member.roles.cache.has(id));

    if (targetRoleId && !member.roles.cache.has(targetRoleId)) {
      await member.roles.add(targetRoleId, 'Staff tier synchronization').catch((err) => {
        warn(`Unable to add ${kind} tier role to ${member.id}:`, err?.message || err);
      });
    }
    for (const roleId of rolesToRemove) {
      await member.roles.remove(roleId, 'Staff tier synchronization').catch((err) => {
        warn(`Unable to remove ${kind} tier role ${roleId} from ${member.id}:`, err?.message || err);
      });
    }
  }
}

async function handleSeasonCommand(message, args) {
  const sub = String(args[0] || '').toLowerCase();

  if (sub === 'start') {
    const hasPermission = message.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);
    if (!hasPermission) {
      await message.reply({
        content: localizeText({
          fr: "❌ Vous n'avez pas la permission de démarrer une saison.",
          en: "❌ You don't have permission to start a season."
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const seasonIdentifier = args.slice(1).join('-');
    if (!seasonIdentifier.trim()) {
      await message.reply({
        content: localizeText({
          fr: 'Utilisation: `!season start <identifiant>` (ex: `!season start s3-2026`)',
          en: 'Usage: `!season start <identifier>` (e.g. `!season start s3-2026`)'
        }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    try {
      const result = await seasonSystem.startNewSeason(supabase, {
        identifier: seasonIdentifier,
        baseElo: DEFAULT_ELO,
        resetElo: true
      });

      await message.reply({
        embeds: [
          buildSeasonStartEmbed({
            ...result,
            localizeText
          })
        ],
        allowedMentions: { repliedUser: false }
      });
      return;
    } catch (error) {
      errorLog('Failed to start new season:', error);
      await message.reply({
        content: localizeText(
          {
            fr: 'Impossible de démarrer la saison: {message}',
            en: 'Unable to start season: {message}'
          },
          { message: error.message }
        ),
        allowedMentions: { repliedUser: false }
      });
      return;
    }
  }

  if (sub === 'current' || sub === 'info') {
    const activeSeason = await seasonSystem.getActiveSeason(supabase).catch(() => null);
    if (!activeSeason) {
      await message.reply({ content: localizeText({ fr: 'Aucune saison active.', en: 'No active season.' }) });
      return;
    }

    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x3498db)
          .setTitle(localizeText({ fr: 'Saison actuelle', en: 'Current season' }))
          .addFields(
            { name: localizeText({ fr: 'Nom', en: 'Name' }), value: activeSeason.name || 'n/a', inline: true },
            {
              name: localizeText({ fr: 'Identifiant', en: 'Identifier' }),
              value: activeSeason.identifier || 'n/a',
              inline: true
            },
            {
              name: localizeText({ fr: 'Début', en: 'Start' }),
              value: activeSeason.starts_at ? `<t:${Math.floor(new Date(activeSeason.starts_at).getTime() / 1000)}:F>` : 'n/a',
              inline: false
            }
          )
      ]
    });
    return;
  }

  if (sub === 'prevlb' || sub === 'previouslb') {
    const activeSeason = await seasonSystem.getActiveSeason(supabase).catch(() => null);
    const previousSeason = await seasonSystem.getPreviousSeason(supabase, activeSeason?.id).catch(() => null);

    if (!previousSeason?.id) {
      await message.reply({
        content: localizeText({ fr: 'Aucune saison précédente archivée.', en: 'No archived previous season.' })
      });
      return;
    }

    const leaderboard = await seasonSystem.getSeasonLeaderboard(supabase, previousSeason.id, { limit: 25 });
    await message.reply({
      embeds: [
        buildSeasonLeaderboardEmbed({
          season: previousSeason,
          entries: leaderboard,
          localizeText,
          title: localizeText({ fr: '🏁 Classement final — saison précédente', en: '🏁 Final leaderboard — previous season' })
        })
      ],
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (sub === 'profile') {
    const activeSeason = await seasonSystem.getActiveSeason(supabase).catch(() => null);
    if (!activeSeason?.id) {
      await message.reply({ content: localizeText({ fr: 'Aucune saison active.', en: 'No active season.' }) });
      return;
    }

    const targetUser = message.mentions.users.first() || message.author;
    const player = await fetchPlayerByDiscordId(targetUser.id).catch(() => null);
    if (!player?.id) {
      await message.reply({
        content: localizeText({ fr: 'Profil joueur introuvable.', en: 'Player profile not found.' }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    const profile = await seasonSystem.getSeasonPlayerProfile(supabase, player.id, activeSeason.id).catch(() => null);
    if (!profile) {
      await message.reply({
        content: localizeText({ fr: 'Aucune progression sur cette saison.', en: 'No progress for this season yet.' }),
        allowedMentions: { repliedUser: false }
      });
      return;
    }

    await message.reply({
      embeds: [
        buildSeasonPlayerProfileEmbed({
          playerName: player.name || targetUser.username,
          season: activeSeason,
          profile,
          localizeText
        })
      ],
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const activeSeason = await seasonSystem.getActiveSeason(supabase).catch(() => null);
  if (!activeSeason?.id) {
    await message.reply({ content: localizeText({ fr: 'Aucune saison active.', en: 'No active season.' }) });
    return;
  }

  const leaderboard = await seasonSystem.getSeasonLeaderboard(supabase, activeSeason.id, { limit: 25 });
  await message.reply({
    embeds: [
      buildSeasonLeaderboardEmbed({
        season: activeSeason,
        entries: leaderboard,
        localizeText,
        title: localizeText({ fr: '🏆 Classement saison en cours', en: '🏆 Current season leaderboard' })
      })
    ],
    allowedMentions: { repliedUser: false }
  });
}

function buildTierCriteriaEmbed(guild) {
  const roleARef = formatRoleReference(guild, ROLE_TIER_A, 'Tier A');
  const roleSRef = formatRoleReference(guild, ROLE_TIER_S, 'Tier S');
  const rows = [
    { tier: 'E', criteria: '0 à 4 points' },
    { tier: 'D', criteria: '5 à 14 points' },
    { tier: 'C', criteria: '15 à 29 points' },
    { tier: 'B', criteria: '30 à 54 points' },
    { tier: 'A', criteria: `55+ points • ${roleARef}` },
    { tier: 'S', criteria: `Top players du Tier A • ${roleSRef}` }
  ];

  const rulebookUrl = 'https://www.lfn-esports.fr/reglement#tier-system';

  const description = rows
    .map(({ tier, criteria }) => {
      const emoji = formatTierEmoji(tier);
      return `${emoji} **Tier ${tier}**\n↳ ${criteria}`;
    })
    .join('\n\n');

  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('📊 Critères des tiers')
    .setDescription(`${description}\n\n⚠️ Si ton rôle Discord n'est pas à jour, utilise \`!synctiers\`.`)
    .addFields({ name: 'Rulebook complet', value: rulebookUrl })
    .setURL(rulebookUrl);
}

async function handleTierCriteriaCommand(message) {
  await message.reply({ embeds: [buildTierCriteriaEmbed(message.guild)] });
}

// ── Boutons du Top 100 ───────────────────────────────────────

function buildTop100HowTierEmbed() {
  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('How to Get Your Tier ?')
    .setDescription(
      'To Claim Tier E, Register to your First Tournament / IS and create a ticket in https://discord.com/channels/1236724293027496047/1376052088047665242'
    );
}

function buildTop100PointsEmbed() {
  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('How to win points ?')
    .setDescription(
      [
        '**Match results** — points depend on the tier of both teams at the time of the match:',
        '• Win against a higher tier (upset): **+3** for the winner, **-3** for the loser',
        '• Win against the same tier: **+2** for the winner, **-2** for the loser',
        '• Win against a lower tier: **+1** for the winner, **-1** for the loser',
        '',
        '**Tournament placement:**',
        '• Top 1: **+3**',
        '• Top 2: **+2**',
        '• Top 3: **+1**'
      ].join('\n')
    );
}

async function handleTop100Button(interaction) {
  let embed;
  if (interaction.customId === TOP100_BUTTON_IDS.howTier) {
    embed = buildTop100HowTierEmbed();
  } else if (interaction.customId === TOP100_BUTTON_IDS.criteria) {
    embed = buildTierCriteriaEmbed(interaction.guild);
  } else if (interaction.customId === TOP100_BUTTON_IDS.points) {
    embed = buildTop100PointsEmbed();
  } else {
    return;
  }
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function handleLfnCommand(message) {
  await message.reply({
    embeds: [
      new EmbedBuilder()
        .setColor(0xe39f30)
        .setTitle(localizeText({ fr: 'LFN Esports — Ligue francophone', en: 'LFN Esports — French league' }))
        .setDescription(
          localizeText({
            fr: "La LFN est une compétition Null's Brawl francophone organisée sur plusieurs saisons, avec classement, matchs et suivi des équipes.",
            en: "LFN is a French-speaking Null's Brawl competition run across multiple seasons, with standings, matches, and team tracking."
          })
        )
        .addFields({ name: 'Site officiel', value: 'https://www.lfn-esports.fr/' })
        .setURL('https://www.lfn-esports.fr/')
    ]
  });
}

async function handleEnglishCommand(message, args) {
  const option = (args[0] || '').toLowerCase();

  if (['off', 'fr', 'french'].includes(option)) {
    currentLanguage = LANGUAGE_FR;
    await message.reply({
      content: localizeText({
        fr: '✅ Le bot parle à nouveau français.',
        en: '✅ The bot is back to French.'
      })
    });
    return;
  }

  if (['status', 'etat', 'état'].includes(option)) {
    await message.reply({
      content: localizeText(
        {
          fr: 'Langue actuelle : {language}.',
          en: 'Current language: {language}.'
        },
        {
          language:
            currentLanguage === LANGUAGE_EN
              ? localizeText({ fr: 'anglais', en: 'English' })
              : localizeText({ fr: 'français', en: 'French' })
        }
      )
    });
    return;
  }

  currentLanguage = LANGUAGE_EN;
  await message.reply({
    content: localizeText({
      fr: '✅ Le bot parle désormais anglais. Utilisez `!english off` pour revenir en français.',
      en: '✅ The bot will now respond in English. Use `!english off` to switch back to French.'
    })
  });
}

function formatDraftList(items) {
  if (!items.length) {
    return '—';
  }
  return items.join(', ');
}

function buildDraftEmbed(session) {
  const aiBans = draft.getAIBans(session);
  // On ne révèle jamais les bans de l'IA tant que le joueur n'a pas terminé
  // ses 3 bans : un brawler peut être banni des deux côtés, la surprise doit
  // être préservée jusqu'à la fin de la phase de bans.
  const aiBansVisible = session.phase !== 'BAN';
  const aiBansDisplay = aiBansVisible ? formatDraftList(aiBans) : '❔ Hidden until your bans are done';
  const available = draft.getAvailable(session);
  const summary = draft.summarizeResult(session);
  const victoryArgs = draft.buildVictoryArguments(session);
  const isDone = draft.isDraftDone(session);
  const turn = draft.getTurn(session);
  let description = '';

  if (session.phase === 'BAN') {
    description = 'Type a brawler name to ban it (3 bans).';
  } else if (!isDone) {
    description = turn === 'USER' ? 'Type a brawler name to pick it.' : "AI's turn…";
  } else {
    description = 'Draft complete.';
  }

  const embed = new EmbedBuilder()
    .setTitle('AI Draft')
    .setDescription(description)
    // On met l'embed en doré quand la draft est finie, sinon en violet
    .setColor(isDone ? 0xf1c40f : 0x9b59b6) 
    .setTimestamp(new Date());

  const mapLine = formatModeAndMap(session);
  if (mapLine) {
    embed.addFields({ name: 'Map', value: mapLine, inline: false });
  }

  embed.addFields(
    { name: 'Phase', value: session.phase === 'BAN' ? `Bans (${session.userBans.length}/3)` : 'Draft', inline: true },
    { name: 'Turn', value: isDone ? 'Done' : turn === 'USER' ? 'You' : 'AI', inline: true },
    { name: 'First pick', value: session.firstPick === 'USER' ? 'You' : 'AI', inline: true },
    { name: 'Your Bans', value: formatDraftList(session.userBans), inline: true },
    { name: 'AI Bans', value: aiBansDisplay, inline: true },
    { name: '\u200B', value: '\u200B', inline: true }, // Permet d'aligner la grille proprement
    { name: 'Your Picks', value: formatDraftList(session.userPicks), inline: true },
    { name: 'AI Picks', value: formatDraftList(session.aiPicks), inline: true }
  );

  // AJOUT DES RÉSULTATS EN GROS
  if (isDone && summary) {
    const chance = draft.estimateWinChance(summary.userScore, summary.aiScore);
    const verdict = summary.winner === 'user' ? '✅ VICTORY' : summary.winner === 'ai' ? '❌ DEFEAT' : '🤝 DRAW';
    
    embed.addFields({ 
      name: '🏆 FINAL RESULT', 
      value: `**${verdict}**\nWin chance: **${chance}%**`, 
      inline: false 
    });

    if (victoryArgs && victoryArgs.length > 0) {
       embed.addFields({ 
         name: '🧠 Draft Analysis', 
         value: `- ${victoryArgs.join('\n- ')}`, 
         inline: false 
       });
    }
  }

  return embed;
}

async function sendOrUpdateDraftMessage(session, channel) {
  const embed = buildDraftEmbed(session);
  let message = null;

  // On supprime l'ancien message pour éviter qu'il se perde dans un chat actif
  if (session.interfaceMessageId) {
    try {
      const oldMessage = await channel.messages.fetch(session.interfaceMessageId);
      await oldMessage.delete();
    } catch (err) {
      // Ignorer l'erreur si le message a déjà été supprimé manuellement
    }
  }

  // On envoie toujours un nouveau message en bas du chat
  message = await channel.send({ embeds: [embed] });
  session.interfaceMessageId = message.id;

  // Lancer l'annonce des résultats si ce n'est pas déjà fait
  if (draft.isDraftDone(session) && !session.resultAnnounced) {
    await announceDraftResult(session, channel);
  }

  return message;
}

async function announceDraftResult(session, channel) {
  if (session.resultAnnounced) {
    return;
  }
  const summary = draft.summarizeResult(session);
  const victoryArgs = draft.buildVictoryArguments(session);
  if (!summary) {
    return;
  }
  const chance = draft.estimateWinChance(summary.userScore, summary.aiScore);
  await channel.send({ content: `🎯 Estimated win chance for you: **${chance}%**` });
  const verdict =
    summary.winner === 'user' ? '✅ You win the draft' : summary.winner === 'ai' ? '❌ AI wins the draft' : '🤝 Balanced draft';
  await channel.send({ content: `🏆 Final result: **${verdict}**` });
  if (victoryArgs?.length) {
    await channel.send({ content: `🧠 Reasons:\n- ${victoryArgs.join('\n- ')}` });
  }
  session.resultAnnounced = true;
}

function formatDraftStatus(session) {
  const aiBans = draft.getAIBans(session);
  // Idem que dans l'embed : les bans IA restent cachés pendant la phase de bans.
  const aiBansVisible = session.phase !== 'BAN';
  const aiBansDisplay = aiBansVisible ? formatDraftList(aiBans) : '❔ Hidden until your bans are done';
  const available = draft.getAvailable(session);
  const lines = [];

  if (session.phase === 'BAN') {
    lines.push(`Ban phase (you ${session.userBans.length}/3)`);
  } else {
    lines.push('Draft phase');
  }

  lines.push(`AI bans: ${aiBansDisplay}`);
  lines.push(`Your bans: ${formatDraftList(session.userBans)}`);
  lines.push(`Your picks: ${formatDraftList(session.userPicks)}`);
  lines.push(`AI picks: ${formatDraftList(session.aiPicks)}`);

  if (draft.isDraftDone(session)) {
    const summary = draft.summarizeResult(session);
    if (summary) {
      const verdict =
        summary.winner === 'user' ? '✅ You win the draft' : summary.winner === 'ai' ? '❌ AI wins the draft' : '🤝 Balanced draft';
      lines.push(`Result: You ${summary.userScore.toFixed(2)} / AI ${summary.aiScore.toFixed(2)} — ${verdict}`);
      const victoryArgs = draft.buildVictoryArguments(session);
      if (victoryArgs?.length) {
        lines.push(`Reasons: ${victoryArgs.join(' | ')}`);
      }
    }
  } else {
    const turn = draft.getTurn(session);
    lines.push(`Turn: ${turn === 'USER' ? 'You' : 'AI'}`);
  }

  lines.push(`Available pool (${available.length}): ${available.join(', ')}`);
  return lines.join('\n');
}

async function appendDraftResult(payload) {
  await fs.mkdir(path.dirname(DRAFT_RESULTS_PATH), { recursive: true });
  let entries = [];
  try {
    const raw = await fs.readFile(DRAFT_RESULTS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      entries = parsed;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  }
  entries.push(payload);
  await fs.writeFile(DRAFT_RESULTS_PATH, `${JSON.stringify(entries, null, 2)}\n`);
}

// Construit un identifiant stable "mode|map" pour une session de draft,
// utilisé pour les votes communautaires (une compo peut être forte sur une map
// et nulle sur une autre).
function getDraftMapInfo(session) {
  const modeKey = session?.map?.mode || 'unknown';
  const mapName = session?.map?.name || 'Unknown';
  return {
    modeKey,
    mapName,
    mapKey: `${modeKey}|${mapName}`
  };
}

async function persistDraftResult(session, message) {
  if (session.resultSaved) {
    return;
  }
  const summary = draft.summarizeResult(session);
  if (!summary) {
    return;
  }

  const aiBans = draft.getAIBans(session);
  const victoryArgs = draft.buildVictoryArguments(session);
  const { mapKey, mapName, modeKey } = getDraftMapInfo(session);

  // Backup local (best-effort, ne bloque jamais la suite) — conserve l'historique complet
  // au cas où l'insertion Supabase échouerait.
  const localPayload = {
    created_at: new Date().toISOString(),
    guild_id: message.guild?.id || null,
    channel_id: message.channel?.id || null,
    user_id: session.ownerId,
    meta_profile: session.metaProfile,
    first_pick: session.firstPick,
    user_bans: session.userBans,
    ai_bans: aiBans,
    user_picks: session.userPicks,
    ai_picks: session.aiPicks,
    user_score: summary.userScore,
    ai_score: summary.aiScore,
    winner: summary.winner,
    arguments: victoryArgs || []
  };
  try {
    await appendDraftResult(localPayload);
  } catch (error) {
    errorLog('Failed to store local draft result backup:', error);
  }

  // Insertion Supabase : c'est CETTE table (draft_matches) qui alimente désormais
  // l'apprentissage continu des trios/counters, une fois le vrai résultat du match
  // reporté par le joueur (colonne real_winner, remplie plus tard via les boutons
  // "Vrai résultat" ou !draft resultat). On enregistre donc TOUTES les drafts, y
  // compris celles vs IA, contrairement à avant où seules les drafts non-IA étaient
  // sauvegardées (et jamais dans Supabase).
  try {
    const { data, error } = await supabase
      .from('draft_matches')
      .insert({
        guild_id: message.guild?.id || 'unknown',
        channel_id: message.channel?.id || 'unknown',
        user_id: session.ownerId,
        meta_profile: session.metaProfile,
        map_mode: modeKey || null,
        map_name: mapName || null,
        user_bans: session.userBans,
        ai_bans: aiBans,
        user_picks: session.userPicks,
        ai_picks: session.aiPicks,
        user_score: summary.userScore,
        ai_score: summary.aiScore,
        winner: summary.winner
      })
      .select('id')
      .single();
    if (error) throw error;
    session.draftMatchId = data?.id || null;
  } catch (error) {
    errorLog('Failed to store draft result in Supabase:', error);
  }

  session.resultSaved = true;
}

// Rangée de boutons permettant au joueur de reporter le VRAI résultat de la partie
// jouée en jeu (pas le score simulé de la draft). C'est cette donnée qui alimente
// REAL_RESULTS_CACHE côté draft.js et remplace progressivement les trios/counters
// codés en dur par de l'apprentissage continu.
function buildRealResultRow(draftMatchId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`draft_real_result:${draftMatchId}:win`)
      .setLabel('Real result: Win')
      .setEmoji('🏆')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`draft_real_result:${draftMatchId}:lose`)
      .setLabel('Real result: Loss')
      .setEmoji('💀')
      .setStyle(ButtonStyle.Danger)
  );
}

async function handleDraftCommand(message, args) {
  const userId = message.author.id;
  const isDM = !message.guild;
  const command = (args[0] || '').toLowerCase();
  let session = draftSessions.get(userId);

  if (session && draft.isDraftDone(session) && (!command || command === 'status')) {
    session = null;
    draftSessions.delete(userId);
  }

  // Tente de récupérer/ouvrir le canal DM du joueur. Si ses DMs sont fermés,
  // on le prévient dans le salon d'origine plutôt que de planter en silence.
  let dm;
  try {
    dm = await getDraftDMChannel(message.author);
  } catch (err) {
    await message.reply({
      content: "❌ I can't send you a DM. Check that your DMs are open (server privacy settings) then run `!draft` again.",
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (command === 'reset') {
    draftSessions.delete(userId);
    draftMapPending.delete(userId);
    await dm.send({ content: 'Draft reset. Use `!draft` to start again.' });
    if (!isDM) {
      await message.reply({ content: '📬 Draft reset — the rest happens in your DMs.', allowedMentions: { repliedUser: false } });
    }
    return;
  }

  if (command === 'help') {
    const helpContent =
      'Draft commands:\n' +
      '- `!draft` → pick a map then start the draft (interface, in DM)\n' +
      '- Just type a brawler name to ban/pick (in DM)\n' +
      '- `!draft status` → show the current status\n' +
      '- `!draft reset` → reset the draft';
    await dm.send({ content: helpContent });
    if (!isDM) {
      await message.reply({ content: "📬 I've sent you the help in DM.", allowedMentions: { repliedUser: false } });
    }
    return;
  }

  // Pas de session en cours : on démarre (ou on relance) le sélecteur de map
  // avant de créer la vraie session de draft. Chaque joueur a sa propre
  // sélection (clé = userId), donc plusieurs drafts peuvent tourner en
  // parallèle sans se gêner.
  if (!session) {
    const pending = draftMapPending.get(userId);

    if (pending) {
      // Sélection déjà en cours : on renvoie simplement le sélecteur.
      await dm.send({
        content: 'Pick a game mode for the draft first 👇',
        components: [buildModeSelectRow(userId)]
      });
      if (!isDM) {
        await message.reply({ content: '📬 Check your DMs, a map selection is already in progress!', allowedMentions: { repliedUser: false } });
      }
      return;
    }

    draftMapPending.set(userId, { ownerId: userId });
    await dm.send({
      content: 'Pick a game mode for the draft first 👇',
      components: [buildModeSelectRow(userId)]
    });
    if (!isDM) {
      await message.reply({ content: "📬 I've sent you the draft flow in DM — check your messages!", allowedMentions: { repliedUser: false } });
    }
    return;
  }

  if (command === 'status' || !command) {
    await sendOrUpdateDraftMessage(session, dm);
    if (!isDM) {
      await message.reply({ content: '📬 Your draft continues in DM.', allowedMentions: { repliedUser: false } });
    }
    return;
  }

  if (command === 'ban') {
    const rawName = args.slice(1).join(' ');
    const brawler = draft.resolveBrawler(rawName);
    if (!brawler) {
      await message.reply({ content: 'Unknown brawler. Check the exact spelling.', allowedMentions: { repliedUser: false } });
      return;
    }
    const result = draft.applyUserBan(session, brawler);
    if (!result.ok) {
      await message.reply({ content: "Can't ban this brawler right now.", allowedMentions: { repliedUser: false } });
      return;
    }
    if (session.phase === 'DRAFT') {
      draft.runAiPicks(session);
    }
    await sendOrUpdateDraftMessage(session, dm);
    return;
  }

  if (command === 'pick') {
      const rawName = args.slice(1).join(' ');
      const brawler = draft.resolveBrawler(rawName);
      if (!brawler) {
        await message.reply({ content: 'Unknown brawler. Check the exact spelling.', allowedMentions: { repliedUser: false } });
        return;
      }
      const result = draft.applyUserPick(session, brawler);
      if (!result.ok) {
        await message.reply({ content: "Can't pick this brawler right now.", allowedMentions: { repliedUser: false } });
        return;
      }

      draft.runAiPicks(session);

      if (draft.isDraftDone(session)) {
        await persistDraftResult(session, message);
        await sendOrUpdateDraftMessage(session, dm);
        await announceDraftResult(session, dm);

        const sortedAiPicks = [...session.aiPicks].sort().join(',');
        const sortedUserPicks = [...session.userPicks].sort().join(',');
        const { mapKey, mapName } = getDraftMapInfo(session);
        const evalRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`draft_eval_ai:${mapKey}:${sortedAiPicks}:up`)
            .setLabel('Good Draft (AI)')
            .setEmoji('👍')
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(`draft_eval_ai:${mapKey}:${sortedAiPicks}:down`)
            .setLabel('Bad Draft (AI)')
            .setEmoji('👎')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(`draft_ok_user:${mapKey}:${sortedUserPicks}`)
            .setLabel('Draft OK')
            .setEmoji('🤝')
            .setStyle(ButtonStyle.Secondary)
        );

        const components = [evalRow];
        if (session.draftMatchId) {
          components.push(buildRealResultRow(session.draftMatchId));
        }

        await dm.send({
          content: `📊 How do you rate the AI's draft on **${mapName}**?\n🎮 Once you've played the match in-game, report the real result below: it's far more reliable than the votes above and directly trains the AI.`,
          components
        });
        return;
      }

      await sendOrUpdateDraftMessage(session, dm);
      return;
    }

  await dm.send({ content: 'Unknown draft command. Use `!draft help`.' });
}

async function handleDraftFreeInput(message) {
  // Le flow de draft se joue désormais entièrement en DM : on ignore tout
  // texte libre tapé ailleurs (chaque session est de toute façon clé par
  // userId, donc aucun risque de collision entre plusieurs drafts en cours).
  if (message.guild) {
    return false;
  }

  const userId = message.author.id;
  const session = draftSessions.get(userId);
  if (!session) {
    return false;
  }

  const brawler = draft.findBrawlerInText(message.content);
  if (!brawler) {
    return false;
  }

  const dm = message.channel;

  if (session.phase === 'BAN') {
    const result = draft.applyUserBan(session, brawler);
    if (!result.ok) {
      await message.reply({
        content: "Can't ban this brawler right now.",
        allowedMentions: { repliedUser: false }
      });
      return true;
    }
    if (session.phase === 'DRAFT') {
      draft.runAiPicks(session);
    }
    await sendOrUpdateDraftMessage(session, dm);
    return true;
  }

  if (session.phase === 'DRAFT') {
    if (draft.isDraftDone(session)) {
      await message.reply({
        content: 'The draft is already over.',
        allowedMentions: { repliedUser: false }
      });
      return true;
    }
    if (draft.getTurn(session) !== 'USER') {
      await message.reply({
        content: "It's not your turn yet.",
        allowedMentions: { repliedUser: false }
      });
      return true;
    }
    const result = draft.applyUserPick(session, brawler);
    if (!result.ok) {
      await message.reply({
        content: "Can't pick this brawler right now.",
        allowedMentions: { repliedUser: false }
      });
      return true;
    }

    draft.runAiPicks(session);
    await sendOrUpdateDraftMessage(session, dm);

    if (draft.isDraftDone(session)) {
      await persistDraftResult(session, message);
      await announceDraftResult(session, dm);

      const sortedAiPicks = [...session.aiPicks].sort().join(',');
      const sortedUserPicks = [...session.userPicks].sort().join(',');
      const { mapKey, mapName } = getDraftMapInfo(session);
      const evalRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`draft_eval_ai:${mapKey}:${sortedAiPicks}:up`)
          .setLabel('Good Draft (AI)')
          .setEmoji('👍')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`draft_eval_ai:${mapKey}:${sortedAiPicks}:down`)
          .setLabel('Bad Draft (AI)')
          .setEmoji('👎')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`draft_ok_user:${mapKey}:${sortedUserPicks}`)
          .setLabel('Draft OK')
          .setEmoji('🤝')
          .setStyle(ButtonStyle.Secondary)
      );

      const components = [evalRow];
      if (session.draftMatchId) {
        components.push(buildRealResultRow(session.draftMatchId));
      }

      await dm.send({
        content: `📊 How do you rate the AI's draft on **${mapName}**?\n🎮 Once you've played the match in-game, report the real result below: it's far more reliable than the votes above and directly trains the AI.`,
        components
      });
    }

    return true;
  }

  return false;
}

const TIER_LABELS = {
  3: '⭐⭐⭐ S-tier',
  2: '⭐⭐ A-tier',
  1: '⭐ B-tier'
};

function formatCompList(entries) {
  return entries
    .map((e) => `${e.brawlers.join(' + ')} (${Math.round(e.ratio * 100)}%, ${e.samples} matchs)`)
    .join('\n');
}

async function handleMetaCommand(message, args) {
  const query = args.join(' ').trim();

  if (!query) {
    await message.reply({
      content:
        '📊 **!meta <map>** — see what the AI currently knows about a map (top brawlers + best learned comps).\n' +
        'Example: `!meta Hard Rock Mine`\n\n' +
        `**Available maps:**\n${listAllMapsText()}`,
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const found = findMapEntry(query);
  if (!found) {
    await message.reply({
      content: `❌ Unknown map: **${query}**.\n\n**Available maps:**\n${listAllMapsText()}`,
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const { mode, mapName } = found;
  const mapKey = draft.buildMapKey(mode.key, mapName);
  const ranking = draft.getMapPriorityRanking(mapKey);
  const comps = draft.getMapTopComps(mapKey);

  const embed = new EmbedBuilder()
    .setTitle(`📊 Meta — ${mode.label} — ${mapName}`)
    .setDescription("Here's what the AI currently knows about this map.")
    .setColor(0x3498db)
    .setTimestamp(new Date());

  // Tier list (priorité de map statique + ajustement appris), regroupée par palier.
  // La priorité n'est plus forcément un entier depuis que getMapPriority peut être
  // ajustée par les vrais résultats de matchs (ex. 2 + 0.75 = 2.75) : on arrondit au
  // palier le plus proche pour l'affichage.
  const tierLines = [3, 2, 1]
    .map((tier) => {
      const names = ranking
        .filter((r) => Math.max(1, Math.min(3, Math.round(r.priority))) === tier)
        .map((r) => r.brawler);
      return names.length ? `${TIER_LABELS[tier]}: ${names.join(', ')}` : null;
    })
    .filter(Boolean);

  embed.addFields({
    name: '🏆 Top brawlers (static tier list)',
    value: tierLines.length ? tierLines.join('\n') : '—'
  });

  if (comps.realTrios.length) {
    embed.addFields({ name: '🤖 Best trios — learned from real matches', value: formatCompList(comps.realTrios) });
  }
  if (comps.realPairs.length) {
    embed.addFields({ name: '🤖 Best duos — learned from real matches', value: formatCompList(comps.realPairs) });
  }
  if (comps.communityTrios.length) {
    embed.addFields({ name: '🗳️ Best trios — community votes', value: formatCompList(comps.communityTrios) });
  }
  if (comps.communityPairs.length) {
    embed.addFields({ name: '🗳️ Best duos — community votes', value: formatCompList(comps.communityPairs) });
  }

  const { realMatchSamples, realPairsObserved, realTriosObserved, communityVoteSamples, communityPairsObserved, communityTriosObserved } =
    comps.learningStats;

  if (!realMatchSamples && !communityVoteSamples) {
    embed.addFields({
      name: '📈 Learning status',
      value:
        "No data learned yet for this map — the AI is only relying on the static tier list above.\n" +
        "Report real match results (buttons after a draft) or vote on drafts to help it learn!"
    });
  } else {
    embed.addFields({
      name: '📈 Learning status',
      value:
        `Real match reports: **${realMatchSamples}** (${realPairsObserved} duos / ${realTriosObserved} trios observed)\n` +
        `Community votes: **${communityVoteSamples}** (${communityPairsObserved} duos / ${communityTriosObserved} trios observed)`
    });
  }

  await message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } });
}

async function handleHelpCommand(message) {
  await message.reply({
    embeds: [
      new EmbedBuilder()
        .setTitle('!help')
        .setDescription('Choose a topic using the buttons below.')
        .setColor(0x00b894)
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('help_pl').setLabel('Ascension To Heaven Topics').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('help_esports').setLabel('E-Sports Topics').setStyle(ButtonStyle.Secondary)
      )
    ]
  });
}

async function createLobbyRoleForMatch(guildContext, matchId, participantIds) {
  if (!guildContext?.roles) {
    return null;
  }

  try {
    const role = await guildContext.roles.create({
      name: localizeText({ fr: `Match #${matchId}`, en: `Match #${matchId}` }),
      mentionable: true,
      reason: `Lobby role for match #${matchId}`
    });

    for (const discordId of participantIds) {
      const member = await guildContext.members.fetch(discordId).catch(() => null);
      if (member) {
        await member.roles.add(role, 'Match lobby role');
      }
    }

    return role;
  } catch (err) {
    warn('Unable to create or assign lobby role:', err.message);
    return null;
  }
}

async function addMembersToThread(thread, participantIds) {
  if (!thread?.members) {
    return;
  }

  await thread.join().catch(() => null);

  for (const discordId of participantIds) {
    await thread.members.add(discordId).catch(() => null);
    await thread.permissionOverwrites
      ?.edit(discordId, {
        ViewChannel: true,
        SendMessages: true,
        SendMessagesInThreads: true,
        ReadMessageHistory: true
      })
      .catch(() => null);
  }
}


async function ensureLobbyRoleThreadPermissions(channel, lobbyRole) {
  if (!channel?.permissionOverwrites || !lobbyRole?.id) {
    return;
  }

  await channel.permissionOverwrites
    .edit(lobbyRole.id, {
      ViewChannel: true,
      SendMessages: true,
      SendMessagesInThreads: true,
      ReadMessageHistory: true,
      CreatePublicThreads: true,
      CreatePrivateThreads: true
    }, { reason: 'Allow match participants to speak in match thread' })
    .catch((err) => {
      warn('Unable to grant thread permissions to lobby role:', err?.message || err);
    });
}

async function createMatchThread(channel, matchId, lobbyRole, participantIds) {
  if (!channel?.threads?.create) {
    return null;
  }

  const threadName = localizeText({ fr: `Match #${matchId}`, en: `Match #${matchId}` });
  try {
    const thread = await channel.threads.create({
      name: threadName,
      autoArchiveDuration: 1440,
      invitable: false,
      type: ChannelType.PrivateThread,
      reason: `Discussion for match #${matchId}`
    });

    await addMembersToThread(thread, participantIds);

    await thread.send({
      content: 'When the game is over, post the end screen with stats here: it sets the winner.\nThis chat is saved for the staff when the match ends.'
    });

    await thread.send({
      content: lobbyRole
        ? localizeText(
            {
              fr: `<@&${lobbyRole.id}> Voici le fil pour votre match. Seuls les joueurs ajoutés peuvent parler ici.`,
              en: `<@&${lobbyRole.id}> Here is your match thread. Only added players can chat here.`
            }
          )
        : localizeText({
            fr: 'Voici le fil pour votre match. Seuls les joueurs ajoutés peuvent parler ici.',
            en: 'Here is your match thread. Only added players can chat here.'
          })
    });

    return thread;
  } catch (err) {
    warn('Unable to create match thread:', err.message);
    return null;
  }
}

// Match annulé : le bouton de signalement reste disponible 24 h
async function offerCancelledReport({ matchId, channelId }) {
  const { data, error } = await supabase.from('matches').select('status').eq('id', matchId).maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.status !== 'cancelled') return;
  const channel = (channelId && await client.channels.fetch(channelId).catch(() => null)) || matchChannel || plQueueChannel;
  if (channel?.isTextBased()) await channel.send(ascensionUi.cancelledPrompt(matchId));
}

async function cleanupMatchResources(state) {
  if (!state) {
    return;
  }

  const guildContext = guild;

  if (!guildContext) {
    warn('Cannot clean up match resources: guild not resolved yet.');
    return;
  }

  if (state.threadId) {
    let thread = guildContext.channels?.cache?.get(state.threadId) || null;

    if (!thread) {
      thread = await guildContext.channels.fetch(state.threadId).catch(() => null);
    }

    if (thread?.isThread?.()) {
      // Le fil n'est supprimé qu'une fois la transcription chez le staff
      const archived = state.isPl === false || await client.channels
        .fetch(process.env.REPORT_CHANNEL_ID || LOG_CHANNEL_ID)
        .then((channel) => archiveThread({ thread, matchId: state.matchId, channel, supabase }))
        .catch((err) => {
          warn(`Thread of match #${state.matchId} kept, archive failed:`, err?.message || err);
          return false;
        });
      if (archived) {
        await thread.delete('Match resolved — removing private thread').catch((err) => {
          warn('Unable to delete match thread:', err?.message || err);
        });
      }
    }
  }

  if (state.isPl !== false && state.matchId) {
    await offerCancelledReport(state).catch((err) => warn('Unable to post report button:', err?.message || err));
  }

  if (state.lobbyRoleId) {
    const role = guildContext.roles?.cache?.get(state.lobbyRoleId) ||
      (await guildContext.roles.fetch(state.lobbyRoleId).catch(() => null));

    if (role) {
      await role.delete('Match resolved — removing temporary lobby role').catch((err) => {
        warn('Unable to delete lobby role:', err?.message || err);
      });
    }
  }
}

async function startMatch(participants, fallbackChannel, isPl = false, draftedTeams = null) {
  const mapChoices = pickRandomMaps(MAP_CHOICES_COUNT);
  const primaryMap = mapChoices[0];
  const teams = draftedTeams || ascension.autoDraft(participants);
  const bestOf = DEFAULT_MATCH_BEST_OF;
  const kFactor = getKFactorForBestOf(bestOf);

  const guildContext = fallbackChannel?.guild || guild;

  const matchPayload = {
    map_mode: primaryMap?.mode || null,
    map_name: primaryMap?.map || null,
    map_emoji: primaryMap?.emoji || null,
    team1_ids: teams.blue.map((player) => player.discordId),
    team2_ids: teams.red.map((player) => player.discordId),
    status: 'pending',
    winner: null,
    best_of: bestOf,
    k_factor: kFactor
  };

  const participantIds = participants.map((player) => player.discordId);

  const hasMissingColumnError = (error, column) => {
    const errorMessage = (error?.message || '').toLowerCase();
    const errorDetails = (error?.details || '').toLowerCase();
    return errorMessage.includes(column) || errorDetails.includes(column);
  };

  const fallbackStrategies = [
    {
      column: 'best_of',
      logMessage: 'Database schema is missing best_of column. Falling back without storing the format.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        delete nextPayload.best_of;
        return nextPayload;
      }
    },
    {
      column: 'k_factor',
      logMessage: 'Database schema is missing k_factor column. Falling back without storing the K factor.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        delete nextPayload.k_factor;
        return nextPayload;
      }
    },
    {
      column: 'map_emoji',
      logMessage:
        'Database schema is missing map_emoji column. Falling back to match insertion without map emoji.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        delete nextPayload.map_emoji;
        return nextPayload;
      }
    },
    {
      column: 'map_mode',
      logMessage:
        'Database schema is missing map_mode column. Falling back to match insertion without map mode.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        delete nextPayload.map_mode;
        if (matchPayload.map_mode && matchPayload.map_name) {
          nextPayload.map_name = `${matchPayload.map_mode} — ${matchPayload.map_name}`;
        }
        return nextPayload;
      }
    },
    {
      column: 'map_name',
      logMessage:
        'Database schema is missing map_name column. Falling back to match insertion using legacy map column.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        const combinedName =
          currentPayload.map_name ||
          (matchPayload.map_mode && matchPayload.map_name
            ? `${matchPayload.map_mode} — ${matchPayload.map_name}`
            : matchPayload.map_name || matchPayload.map_mode);
        if (combinedName) {
          nextPayload.map = combinedName;
        }
        delete nextPayload.map_name;
        return nextPayload;
      }
    },
    {
      column: 'map',
      logMessage:
        'Database schema is missing map column. Falling back to match insertion without map information.',
      apply: (currentPayload) => {
        const nextPayload = { ...currentPayload };
        delete nextPayload.map;
        return nextPayload;
      }
    }
  ];

  let insertedMatch = null;
  let matchError = null;
  let payloadToInsert = { ...matchPayload };

  const appliedFallbacks = new Set();

  for (let attempt = 0; attempt <= fallbackStrategies.length; attempt += 1) {
    ({ data: insertedMatch, error: matchError } = await supabase
      .from('matches')
      .insert(payloadToInsert)
      .select()
      .single());

    if (!matchError) {
      break;
    }

    const fallback = fallbackStrategies.find(
      (strategy) =>
        !appliedFallbacks.has(strategy.column) &&
        hasMissingColumnError(matchError, strategy.column)
    );

    if (!fallback) {
      break;
    }

    warn(fallback.logMessage);
    payloadToInsert = fallback.apply(payloadToInsert);
    appliedFallbacks.add(fallback.column);
  }

  if (matchError) {
    throw new Error(`Unable to create match record: ${matchError.message}`);
  }

  const lobbyRole = await createLobbyRoleForMatch(guildContext, insertedMatch.id, participantIds);

  const channel = matchChannel && matchChannel.isTextBased() ? matchChannel : fallbackChannel;
  if (!channel || !channel.isTextBased()) {
    throw new Error('No valid text channel available to announce the match.');
  }

  const contentParts = [];
  if (lobbyRole?.id) {
    contentParts.push(`<@&${lobbyRole.id}>`);
  } else if (PING_ROLE_ID) {
    contentParts.push(`<@&${PING_ROLE_ID}>`);
  }

  const state = {
    matchId: insertedMatch.id,
    mapChoices,
    primaryMap,
    teams,
    bestOf,
    kFactor,
    isPl,
    createdAt: new Date(insertedMatch?.created_at || Date.now()),
    timeoutAt: isPl ? new Date(Date.now() + PL_MATCH_TIMEOUT_MS).toISOString() : null,
    participants: new Set(participants.map((player) => player.discordId)),
    channelId: channel.id,
    messageId: null,
    threadId: null,
    lobbyRoleId: lobbyRole?.id || null,
    resolved: false,
    dodgeVotes: new Map(),
    penalizedDodges: new Set(),
    votes: {
      blue: new Set(),
      red: new Set(),
      cancel: new Set()
    }
  };

  const messagePayload = {
    content: contentParts.filter(Boolean).join(' '),
    embeds: [buildMatchEmbed(state)],
    components: [buildResultButtons(false)]
  };

  const sentMessage = await channel.send(messagePayload);
  state.messageId = sentMessage.id;
  runInBackground('Match card', () => attachMatchCard(sentMessage, guildContext, state));
  await ensureLobbyRoleThreadPermissions(channel, lobbyRole);
  const matchThread = await createMatchThread(channel, state.matchId, lobbyRole, participantIds);
  if (matchThread) {
    state.threadId = matchThread.id;
    runInBackground('Match card thread', () => postMatchCardToThread(matchThread, guildContext, state));
  }
  if (isPl) {
    // Le meilleur capitaine héberge : une seule personne sait que c'est à elle d'agir
    const host = teams.blue[0];
    await (matchThread || channel).send({
      content: `🎮 <@${host.discordId}>, you are the host: create the room and post its code here.`,
      allowedMentions: { users: [host.discordId] }
    }).catch((err) => warn('Unable to announce the room host:', err?.message || err));
  }
  activeMatches.set(state.matchId, state);

  const runtimePlayers = {
    ids: participantIds,
    teams: {
      blue: teams.blue.map((player) => player.discordId),
      red: teams.red.map((player) => player.discordId)
    },
    matchId: state.matchId,
    map: state.primaryMap
  };

  if (!isPl) {
    await saveRuntimeActiveMatch({
      message_id: state.messageId,
      guild_id: guildContext.id,
      players: runtimePlayers,
      is_pl: false,
      status: 'pending',
      created_at: new Date().toISOString(),
      timeout_at: null
    });
  }

  await sendLogMessage(
    [
      localizeText(
        {
          fr: '🆚 Nouveau match (#{id}) — {maps}',
          en: '🆚 New match (#{id}) — {maps}'
        },
        {
          id: state.matchId,
          maps: mapChoices.map((choice) => `${choice.emoji} ${choice.mode} (${choice.map})`).join(' | ')
        }
      ),
      localizeText({ fr: 'Bleus : {players}', en: 'Blue: {players}' }, {
        players: teams.blue.map((p) => p.displayName).join(', ')
      }),
      localizeText({ fr: 'Rouges : {players}', en: 'Red: {players}' }, {
        players: teams.red.map((p) => p.displayName).join(', ')
      })
    ].join('\n')
  );

  return state;
}

async function updateMatchRecord(matchId, payload) {
  const { error: updateError } = await supabase
    .from('matches')
    .update(payload)
    .eq('id', matchId);

  if (updateError) {
    throw new Error(`Unable to update match #${matchId}: ${updateError.message}`);
  }
}

function runInBackground(taskName, task) {
  Promise.resolve()
    .then(task)
    .catch((error) => {
      errorLog(`${taskName} failed:`, error);
    });
}

// Calcul d'un match terminé : aucune écriture, aucun joueur modifié (aussi utilisé par « !test pl »)
function computePlRatings(state, outcome) {
  const levels = ascension.rateTeams(state.teams.blue, state.teams.red, outcome);
  const updates = [];
  const changes = [];
  const shieldLogLines = [];

  for (const side of ['blue', 'red']) {
    state.teams[side].forEach((player, i) => {
      const won = side === outcome;
      const { mu, sigma } = levels[side][i];
      const oldAp = normalizeRating(player.soloElo);
      const honor = player.honor ?? ascension.RULES.honorStart;

      // Honneur : rien pour jouer (le MVP et les couronnes le donnent)
      const honorDelta = ascension.RULES.honorPlayed;

      const wanted = Math.max(0, oldAp + ascension.apDelta(oldAp, mu, won));
      const { ap, gate } = ascension.applyGate(oldAp, wanted, honor + honorDelta, player.honorGate);
      if (gate) shieldLogLines.push(`🔒 ${player.displayName} : ${gate.honor} Honor required to pass ${gate.ap} AP`);

      updates.push({
        id: player.playerId, ap, mu, sigma, honor_delta: honorDelta,
        wins: player.wins + (won ? 1 : 0),
        losses: player.losses + (won ? 0 : 1),
        games_played: player.games + 1,
        win_streak: won ? (player.winStreak || 0) + 1 : 0,
        lose_streak: won ? 0 : (player.loseStreak || 0) + 1
      });
      changes.push({ player, oldRating: oldAp, newRating: ap, delta: ap - oldAp });
    });
  }

  return { updates, changes, shieldLogLines };
}

const HEAVEN_SYNC_INTERVAL_MS = 10 * 60 * 1000;

// Recalcule le seuil puis resynchronise tous les joueurs à partir d'Eclipse (rangs soumis à l'Honneur)
async function syncHeaven() {
  await refreshHeavenCutoff();
  if (!guild) return;
  const { data, error } = await supabase
    .from('players').select('discord_id,solo_elo,honor_gate').eq('active', true).gte('solo_elo', 300)
    .not('discord_id', 'is', null);
  if (error) throw new Error(error.message);
  for (const player of data || []) {
    await syncMemberRankRole(guild, player.discord_id, player.solo_elo, { honorGate: player.honor_gate });
  }
}

// Recalcule le seuil Heaven (AP du 5e joueur)
async function refreshHeavenCutoff() {
  const { data, error } = await supabase
    .from('players').select('solo_elo').eq('active', true)
    .gte('solo_elo', ascension.RULES.heavenMinAp)
    .gte('honor_gate', ascension.HONOR_GATES.length)
    .order('solo_elo', { ascending: false })
    .limit(ascension.RULES.heavenSlots);
  if (error) {
    warn('Unable to refresh Heaven cutoff:', error.message);
    return;
  }
  setHeavenCutoff(data?.length === ascension.RULES.heavenSlots ? data[data.length - 1].solo_elo : 0);
}

// Après un changement d'Honneur : cache, rôle et places Heaven
async function applyHonorChange(discordId) {
  performanceStores.playerStore.invalidatePlayer(discordId);
  const { data, error } = await supabase.from('players')
    .select('id,solo_elo,honor_gate,wins,losses,games_played').eq('discord_id', discordId).maybeSingle();
  if (error || !data) return null;
  await refreshHeavenCutoff();
  if (guild) await syncMemberRankRole(guild, discordId, data.solo_elo, { honorGate: data.honor_gate });
  return data;
}

// Sanction prononcée ou annulée : blocage de file, AP de saison et rôle
async function applySanction(result) {
  const id = result.discord_id;
  const until = result.locked_until ? new Date(result.locked_until).getTime() : 0;
  if (until > Date.now()) {
    dodgeQueueLocks.set(id, until);
    if (guild && isInPLQueue(guild.id, id)) await removePlayerFromPLQueue(id, guild);
  } else {
    dodgeQueueLocks.delete(id);
  }
  const player = await applyHonorChange(id);
  if (player && (result.category === 'cheat' || result.status === 'lifted')) {
    await upsertSeasonStatsForPlayer(player.id, {
      wins: player.wins, losses: player.losses, games_played: player.games_played, solo_elo: player.solo_elo
    }).catch((err) => warn('Unable to update season stats:', err?.message || err));
  }
}

// Les écritures de rang passent l'une après l'autre : un joueur peut avoir deux résultats en attente
let ratingWrites = Promise.resolve();
function queueRatingWrite(task) {
  const run = ratingWrites.then(task);
  ratingWrites = run.catch(() => null);
  return run;
}

// Le résultat peut arriver après d'autres matchs : on repart des valeurs actuelles en base
async function refreshMatchPlayers(state) {
  const players = [...state.teams.blue, ...state.teams.red];
  const rows = await performanceStores.playerStore.getPlayersByDiscordIds(
    players.map((p) => p.discordId), { forceRefresh: true });
  for (const player of players) {
    const row = rows.get(String(player.discordId));
    if (!row) throw new Error(`Unable to reload player ${player.discordId}`);
    Object.assign(player, currentStats(row, ascension.RULES.honorStart, normalizeRating));
  }
}

function applyMatchOutcome(state, outcome, userId) {
  return queueRatingWrite(() => applyMatchOutcomeNow(state, outcome, userId));
}

async function applyMatchOutcomeNow(state, outcome, userId) {
  if (state.resolved) {
    return null;
  }

  const winner =
    outcome === 'blue'
      ? localizeText({ fr: 'Bleue', en: 'Blue' })
      : outcome === 'red'
        ? localizeText({ fr: 'Rouge', en: 'Red' })
        : null;
  const summary = {
    outcome,
    color:
      outcome === 'blue' ? 0x3498db : outcome === 'red' ? 0xe74c3c : 0x95a5a6,
    text: ''
  };

  if (outcome === 'cancel') {
    await updateMatchRecord(state.matchId, {
      status: 'cancelled',
      winner: null,
      completed_at: new Date().toISOString()
    });

    summary.text = localizeText({
      fr: 'Match annulé par <@{userId}>. Aucun changement de score AP.',
      en: 'Match cancelled by <@{userId}>. No AP changes applied.'
    }, { userId });
    return summary;
  }

  await refreshMatchPlayers(state);
  const { updates, changes, shieldLogLines } = computePlRatings(state, outcome);

  // Même groupe encore et encore : les gains d'AP sont réduits
  const lobby = [...state.teams.blue, ...state.teams.red].map((p) => String(p.discordId));
  let history = [];
  try {
    history = await antiWintrade.recentMatches(supabase, {
      matchId: state.matchId, players: lobby, sinceMs: antiWintrade.LIMITS.alertDays * antiWintrade.DAY
    });
  } catch (err) {
    warn('Anti-wintrade: unable to read match history:', err?.message || err);
  }
  const reduced = antiWintrade.reduceGains(updates, changes, antiWintrade.repeatPlayers(history, lobby));

  // Une seule transaction : impossible de compter deux fois le même résultat
  const { data: applied, error: applyError } = await supabase.rpc('apply_ascension_result', {
    p_match_id: Number(state.matchId), p_winner: outcome, p_rows: updates
  });
  if (applyError) {
    throw new Error(`Unable to apply result: ${applyError.message}`);
  }
  if (!applied) {
    return null;
  }

  await Promise.all(
    updates.map((update) =>
      upsertSeasonStatsForPlayer(update.id, {
        wins: update.wins, losses: update.losses, games_played: update.games_played, solo_elo: update.ap
      }).catch((err) => warn('Unable to update season stats:', err?.message || err))
    )
  );

  performanceStores.playerStore.invalidatePlayers(changes.map((entry) => entry?.player?.discordId).filter(Boolean));
  await refreshHeavenCutoff();

  const crownChannel = matchChannel?.isTextBased() ? matchChannel : plQueueChannel;
  if (crownChannel) {
    runInBackground('Crown prompt', () => crownChannel.send(ascensionUi.crownPrompt(state.matchId)));
  }
  if (guild) {
    runInBackground('Crown DMs', () => ascensionUi.sendCrownDMs(guild, state.matchId, lobby));
  }

  if (reduced.length && crownChannel) {
    runInBackground('Repeat group notice', () => crownChannel.send({
      content: `♻️ Match #${state.matchId}: reduced AP gain for ${reduced.map((p) => `<@${p.discordId}>`).join(', ')} (same group more than ${antiWintrade.LIMITS.freeMatchesPerDay} times in 24 h).`,
      allowedMentions: { parse: [] }
    }));
  }

  const reasons = antiWintrade.alertReasons(history, {
    team1_ids: state.teams.blue.map((p) => p.discordId),
    team2_ids: state.teams.red.map((p) => p.discordId),
    winner: outcome
  }, { createdAt: state.createdAt, postedAt: state.claim?.postedAt });
  if (reasons.length) {
    runInBackground('Wintrade alert', async () => {
      const channel = await client.channels.fetch(process.env.REPORT_CHANNEL_ID || LOG_CHANNEL_ID);
      await channel.send({
        content: `🕵️ Match #${state.matchId} to review: ${reasons.join('; ')}.\nPlayers: ${lobby.map((id) => `<@${id}>`).join(' ')}\nThe result was applied, nothing else is sanctioned automatically.`,
        allowedMentions: { parse: [] }
      });
    });
  }

  if (shieldLogLines.length > 0) {
    runInBackground('Shield logging', () => sendLogMessage(shieldLogLines.join('\n')));
  }

  runInBackground('Rank-up notifications', async () => {
    await Promise.all(
      changes.map((change) => sendRankUpNotification(change.player, change.oldRating, change.newRating))
    );
  });

  if (guild) {
    runInBackground('Rank role synchronization', async () => {
      await Promise.all(
        changes.map((change) => syncMemberRankRole(guild, change.player.discordId, change.newRating))
      );
      await syncHeaven();
    });
  }

  const winnerLine = localizeText(
    {
      fr: 'Victoire {winner} (déclarée par <@{userId}>).',
      en: '{winner} win reported by <@{userId}>.'
    },
    {
      winner,
      userId
    }
  );
  const changeLines = changes
    .map((change) => {
      const symbol = change.delta > 0 ? '+' : '';
      return `• ${change.player.displayName}: ${change.oldRating} → ${change.newRating} (${symbol}${change.delta})`;
    })
    .join('\n');

  summary.text = `${winnerLine}\n${changeLines}`;
  return summary;
}

const handleDodgeReview = createDodgeReview({
  isStaff: (interaction) => hasPLAdminAccess(interaction),
  getPlayersOfMatch: async (matchId) => {
    const { data, error } = await supabase.from('matches').select('team1_ids::text,team2_ids::text').eq('id', matchId).single();
    if (error) throw new Error(error.message);
    return [...antiWintrade.idList(data.team1_ids), ...antiWintrade.idList(data.team2_ids)];
  },
  // Même file d'attente que les résultats : les AP ne sont jamais écrits en parallèle
  penalize: (discordId) => queueRatingWrite(async () => {
    performanceStores.playerStore.invalidatePlayer(discordId);
    const player = await fetchPlayerByDiscordId(discordId);
    if (!player) throw new Error(`Unknown player ${discordId}`);
    await applyDodgePenalty({
      discordId, playerId: player.id, displayName: player.name, soloElo: player.solo_elo, honor: player.honor
    });
  }),
  onError: (...args) => errorLog(...args)
});

async function handleInteraction(interaction) {
  if (await athRegister.handleInteraction(interaction, { supabase, getOrCreatePlayer, errorLog })) return;
  if (await resultContest.handleInteraction(interaction)) return;
  if (await athPortraits.handleInteraction(interaction, { supabase, isStaff: hasPLAdminAccess, correct: correctBrawler, redraw: redrawResultsCard })) return;
  if (await handleDodgeReview(interaction)) return;
  if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && await ascensionUi.handleCrown(interaction, supabase, {
    onHonorChange: (id) => id && runInBackground('Honor change', () => applyHonorChange(id)),
    onSanction: applySanction,
    getGuild: () => guild,
    sendDM: async (id, payload) => {
      const user = await client.users.fetch(id);
      await user.send(payload);
    },
    isStaff: hasPLAdminAccess,
    postToStaff: async (payload) => {
      const channel = await client.channels.fetch(process.env.REPORT_CHANNEL_ID || LOG_CHANNEL_ID);
      await channel.send(payload);
    }
  })) return;
  if (interaction.isButton() && Object.values(TOP100_BUTTON_IDS).includes(interaction.customId)) {
    await handleTop100Button(interaction);
    return;
  }
  //  ON AJOUTE CES DEUX LIGNES ICI 
  if (await bracketPredictions.handleInteraction(interaction)) return;
  if (await tournamentPredictions.handleInteraction(interaction)) return;
  if (await prissPredictions.handleInteraction(interaction)) return;
  if (await tierAchievements.handleInteraction(interaction)) return;
  const handledByTournament = await handleTournamentInteractions(interaction);
  if (handledByTournament) return; 

  // Le reste de ton code d'origine reste identique en dessous :
  if (
    (interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) &&
    interaction.customId?.startsWith('room')
  ) {
    const replyPayload = {
      content:
        'Custom rooms are temporarily disabled to simplify the competitive system.',
      flags: MessageFlags.Ephemeral
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(replyPayload);
    } else {
      await interaction.reply(replyPayload);
    }
    return;
  }

  if (await predictions.handleInteraction(interaction)) {
    return;
  }

  if (await handleAdminSlashCommand(interaction)) {
    return;
  }

  if (await handlePublicSlashCommand(interaction)) {
    return;
  }

  // --- Évaluation communautaire des drafts ---
  if (interaction.isButton() && interaction.customId === 'draft_lang_fr') {
    currentLanguage = LANGUAGE_FR;
    await interaction.reply({ content: '🇫🇷 Langue de draft passée en français.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.isButton() && interaction.customId === 'draft_lang_en') {
    currentLanguage = LANGUAGE_EN;
    await interaction.reply({ content: '🇬🇧 Draft language set to English.', flags: MessageFlags.Ephemeral });
    return;
  }

  // --- Sélection de la map avant le démarrage de la draft ---
  // Ces menus ne s'affichent que dans le DM du joueur : la clé userId suffit
  // à identifier la bonne sélection, pas besoin de vérifier un "propriétaire"
  // différent (chacun ne voit que son propre menu, en privé).
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('draft_mode_select:')) {
    const userId = interaction.customId.split(':')[1];
    const pending = draftMapPending.get(userId);

    if (!pending || interaction.user.id !== userId) {
      await interaction.reply({ content: '❌ This map selection has expired. Run `!draft` again.', flags: MessageFlags.Ephemeral });
      return;
    }

    const modeKey = interaction.values[0];
    const mode = getGameMode(modeKey);
    if (!mode) {
      await interaction.reply({ content: '❌ Unknown game mode.', flags: MessageFlags.Ephemeral });
      return;
    }

    pending.mode = modeKey;

    await interaction.update({
      content: `${mode.emoji} **${mode.label}** — now pick the map 👇`,
      components: [buildMapSelectRow(userId, modeKey)]
    });
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('draft_map_select:')) {
    const [, userId, modeKey] = interaction.customId.split(':');
    const pending = draftMapPending.get(userId);

    if (!pending || interaction.user.id !== userId) {
      await interaction.reply({ content: '❌ This map selection has expired. Run `!draft` again.', flags: MessageFlags.Ephemeral });
      return;
    }

    const mode = getGameMode(modeKey);
    const mapName = interaction.values[0];
    if (!mode || !mode.maps.includes(mapName)) {
      await interaction.reply({ content: '❌ Unknown map for this mode.', flags: MessageFlags.Ephemeral });
      return;
    }

    draftMapPending.delete(userId);

    const session = draft.createSession(pending.ownerId, draft.META_DEFAULT, {
      isAIDraft: true,
      map: { mode: modeKey, name: mapName }
    });
    draftSessions.set(userId, session);

    await interaction.update({
      content: `${mode.emoji} **${mode.label}** — ${mapName} selected. Draft starting right below 👇`,
      components: []
    });

    const dm = await getDraftDMChannel(interaction.user);
    await sendOrUpdateDraftMessage(session, dm);
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('draft_real_result:')) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const parts = interaction.customId.split(':');
      const draftMatchId = parts[1];
      const outcome = parts[2]; // 'win' ou 'lose'

      if (!draftMatchId || !['win', 'lose'].includes(outcome)) {
        await interaction.editReply({ content: '❌ Invalid report.' });
        return;
      }

      const realWinner = outcome === 'win' ? 'user' : 'ai';

      const { error: updateError } = await supabase
        .from('draft_matches')
        .update({
          real_winner: realWinner,
          real_winner_reported_by: interaction.user.id,
          real_winner_reported_at: new Date().toISOString()
        })
        .eq('id', draftMatchId)
        .is('real_winner', null); // un seul report par match, pas d'écrasement

      if (updateError) throw new Error(updateError.message);

      await interaction.editReply({
        content: outcome === 'win'
          ? '🏆 Thanks! Your real win has been recorded and will feed the AI\'s learning.'
          : '💀 Thanks! Your real loss has been recorded and will feed the AI\'s learning.'
      });

      // Rafraîchit immédiatement le cache d'apprentissage réel pour que les prochaines
      // drafts bénéficient tout de suite de ce nouveau résultat.
      draft.refreshRealResultsCache(supabase).catch((err) =>
        warn('Real results cache refresh failed after report:', err?.message || err)
      );
    } catch (err) {
      errorLog('Failed to record real draft result:', err);
      await interaction.editReply({ content: "❌ Couldn't save this result right now. Try again later." });
    }

    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('draft_eval_ai:')) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const parts = interaction.customId.split(':');
      // format : draft_eval_ai:mode|map:b1,b2,b3:up|down
      const mapKey = parts[1] || 'unknown|Unknown';
      const brawlersPart = parts[2] || '';
      const voteType = parts[3]; // 'up' ou 'down'
      const [mapMode, mapName] = mapKey.split('|');
      const [b1, b2, b3] = brawlersPart.split(',');

      if (!b1 || !b2 || !b3 || !['up', 'down'].includes(voteType)) {
        await interaction.editReply({
          content: '❌ Invalid vote. Try again from a new draft.'
        });
        return;
      }

      const voteField = voteType === 'up' ? 'upvotes' : 'downvotes';

      const { data: existing, error: fetchError } = await supabase
        .from('draft_community_evals')
        .select('id, upvotes, downvotes')
        .eq('brawler_1', b1)
        .eq('brawler_2', b2)
        .eq('brawler_3', b3)
        .eq('map_mode', mapMode || 'unknown')
        .eq('map_name', mapName || 'Unknown')
        .maybeSingle();

      if (fetchError) {
        throw new Error(fetchError.message);
      }

      if (existing) {
        const { error: updateError } = await supabase
          .from('draft_community_evals')
          .update({ [voteField]: (existing[voteField] || 0) + 1 })
          .eq('id', existing.id);

        if (updateError) {
          throw new Error(updateError.message);
        }
      } else {
        const { error: insertError } = await supabase
          .from('draft_community_evals')
          .insert({
            brawler_1: b1,
            brawler_2: b2,
            brawler_3: b3,
            map_mode: mapMode || 'unknown',
            map_name: mapName || 'Unknown',
            upvotes: voteType === 'up' ? 1 : 0,
            downvotes: voteType === 'down' ? 1 : 0
          });

        if (insertError) {
          throw new Error(insertError.message);
        }
      }

      await interaction.editReply({
        content: voteType === 'up'
          ? `👍 Thanks! Your positive vote on **${mapName || 'this map'}** has been recorded.`
          : `👎 Thanks! Your negative vote on **${mapName || 'this map'}** has been recorded.`
      });
    } catch (err) {
      errorLog('Failed to record draft community eval:', err);
      await interaction.editReply({
        content: "❌ Couldn't save your vote right now. Try again later."
      });
    }

    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('draft_ok_user:')) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const rest = interaction.customId.replace('draft_ok_user:', '');
      const parts = rest.split(':');
      // format : draft_ok_user:mode|map:b1,b2,b3
      const mapKey = parts[0] || 'unknown|Unknown';
      const brawlersPart = parts[1] || '';
      const [mapMode, mapName] = mapKey.split('|');
      const [b1, b2, b3] = brawlersPart.split(',');

      if (!b1 || !b2 || !b3) {
        await interaction.editReply({ content: '❌ Invalid draft data.' });
        return;
      }

      const { data: existing, error: fetchError } = await supabase
        .from('draft_community_evals')
        .select('id, mid_votes')
        .eq('brawler_1', b1)
        .eq('brawler_2', b2)
        .eq('brawler_3', b3)
        .eq('map_mode', mapMode || 'unknown')
        .eq('map_name', mapName || 'Unknown')
        .maybeSingle();

      if (fetchError) throw new Error(fetchError.message);

      if (existing) {
        const { error: updateError } = await supabase
          .from('draft_community_evals')
          .update({ mid_votes: (existing.mid_votes || 0) + 1 })
          .eq('id', existing.id);
        if (updateError) throw new Error(updateError.message);
      } else {
        const { error: insertError } = await supabase
          .from('draft_community_evals')
          .insert({
            brawler_1: b1,
            brawler_2: b2,
            brawler_3: b3,
            map_mode: mapMode || 'unknown',
            map_name: mapName || 'Unknown',
            upvotes: 0,
            downvotes: 0,
            mid_votes: 1
          });
        if (insertError) throw new Error(insertError.message);
      }

      await interaction.editReply({
        content: `🤝 Noted — **${b1} / ${b2} / ${b3}** flagged as a close/viable comp on **${mapName || 'this map'}**.`
      });
    } catch (err) {
      errorLog('Failed to record draft_ok_user vote:', err);
      await interaction.editReply({ content: "❌ Couldn't save the vote. Try again later." });
    }

    return;
  }

  if (interaction.isButton()) {
    if (interaction.customId === 'help_pl') {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          new EmbedBuilder()
            .setTitle('Ascension To Heaven Topics')
            .setColor(0x2563eb)
            .setDescription(
              [
                '`/register` — Register before your first match',
                '`!join` — Join the Ascension To Heaven queue',
                '`!leave` — Leave the Ascension To Heaven queue',
                '`!lb` / `!aplb` — AP leaderboard',
                '`!honorlb` — Honor leaderboard',
                '`!queue` / `!file` — View queue status',
                '`!profile [@player]` — View a player profile',
                '`!stats [@player]` — 10/10 ratings, kills, deaths, peak AP and peak winstreak',
                '`!ranks` — View ranks',
                '`!maps` — View maps',
                'After a match, post the end screen with stats in the match thread',
                'The losing team has 15 minutes to confirm or contest the result. You can queue again right away',
                'Give your 👑 or report a player with the buttons posted after the match',
                'Honor: +1 for your first 👑 in a match, +3 from two. Needed to hold Eclipse, Summit and Heaven'
              ].join('\n')
            )
        ]
      });
      return;
    }

    if (interaction.customId === 'help_esports') {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          new EmbedBuilder()
            .setTitle('E-Sports Topics')
            .setColor(0x0ea5e9)
            .setDescription(
              [
                '`!tier <name>` — View a player\'s tier',
                '`!tiercriteria` — Tier criteria',
                '`!tierlb` — Tier leaderboard',
                '`!worldlb` — World leaderboard',
                '`!countrylb` — Country leaderboard',
                '`!draft` — Launch the draft system'
              ].join('\n')
            )
        ]
      });
      return;
    }

    if (interaction.customId === 'prisscup_info') {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          new EmbedBuilder()
            .setTitle('PrissCup 3v3 — Info')
            .setDescription(
              [
                'Competitive 3v3. Maps announced on the server.',
                'Be on time: 10 minutes late = DQ.',
                'Check Discord for maps and schedule.'
              ].join('\n')
            )
            .setColor(0x0b132b)
        ]
      });
      return;
    }

    if (interaction.customId === 'prisscup_register') {
      if (!interaction.guild || interaction.guild.id !== DISCORD_GUILD_ID) {
        return;
      }

      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId('prisscup_select_mates')
          .setMinValues(2)
          .setMaxValues(2)
          .setPlaceholder('Select 2 teammates')
      );

      await interaction.reply({
        content: 'Pick your 2 teammates for PrissCup 3v3.',
        components: [row],
        flags: MessageFlags.Ephemeral
      });
      return;
    }
  }

  if (interaction.isButton()) {
    if (interaction.customId === 'pl_queue_join') {
      if (!interaction.guild || interaction.guild.id !== DISCORD_GUILD_ID) {
        return;
      }

      const joinResult = await addPlayerToPLQueue(interaction.user.id, interaction.guild, { queueIndex: 1 });
      if (joinResult.added) {
        runInBackground('PL queue', processPLQueue); // la draft ne doit pas bloquer la réponse
      }

      if (joinResult.blockedByRankGap) {
        await interaction.reply({
          embeds: [buildRankGapErrorEmbed()],
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (joinResult.blockedByMissingPLRole) {
        await interaction.reply({
          embeds: [buildMissingPLRoleEmbed()],
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.reply({
        content: buildPLJoinReplyContent(joinResult),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (interaction.customId === 'pl_queue_leave') {
      if (!interaction.guild || interaction.guild.id !== DISCORD_GUILD_ID) {
        return;
      }

      const leaveResult = await removePlayerFromPLQueue(interaction.user.id, interaction.guild);
      if (!leaveResult.removed) {
        await interaction.reply({
          content: 'You are not in the Ascension To Heaven queue.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.reply({
        content: leaveResult.queueIndex === 2
          ? 'You left queue 2.'
          : 'You left the Ascension To Heaven queue.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (interaction.customId === 'prisscup_team_name') {
      // Handled in modal submit branch
      return;
    }

    const [prefix, action, requestId] = interaction.customId.split(':');

    if (prefix === 'room' && action === 'open') {
      const pending = pendingRoomForms.get(requestId);

      if (!pending) {
        await interaction.reply({
          content: localizeText({
            fr: 'Ce formulaire a expiré ou est introuvable. Demandez à rouvrir une nouvelle demande.',
            en: 'This form expired or no longer exists. Please ask for a new request to be opened.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (pending.leaderId !== interaction.user.id) {
        await interaction.reply({
          content: localizeText({
            fr: 'Seul le créateur de la room peut remplir ce formulaire.',
            en: 'Only the room creator can complete this form.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const modal = new ModalBuilder()
        .setCustomId(`room:submit:${requestId}`)
        .setTitle(localizeText({ fr: 'Créer une room personnalisée', en: 'Create a custom room' }));

      const codeInput = new TextInputBuilder()
        .setCustomId('roomCode')
        .setLabel(localizeText({ fr: 'Code de la room', en: 'Room code' }))
        .setPlaceholder(localizeText({ fr: 'Exemple : ABCD', en: 'Example: ABCD' }))
        .setMaxLength(20)
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      const minTierInput = new TextInputBuilder()
        .setCustomId('minTier')
        .setLabel(localizeText({ fr: 'Tier minimum (S/A/B/C/D/E)', en: 'Minimum tier (S/A/B/C/D/E)' }))
        .setMaxLength(1)
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      const maxTierInput = new TextInputBuilder()
        .setCustomId('maxTier')
        .setLabel(localizeText({ fr: 'Tier maximum (S/A/B/C/D/E)', en: 'Maximum tier (S/A/B/C/D/E)' }))
        .setMaxLength(1)
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      const bestOfInput = new TextInputBuilder()
        .setCustomId('bestOf')
        .setLabel(localizeText({ fr: 'Format (bo1 uniquement)', en: 'Format (bo1 only)' }))
        .setPlaceholder(localizeText({ fr: 'bo1', en: 'bo1' }))
        .setMaxLength(3)
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      modal.addComponents(
        new ActionRowBuilder().addComponents(codeInput),
        new ActionRowBuilder().addComponents(minTierInput),
        new ActionRowBuilder().addComponents(maxTierInput),
        new ActionRowBuilder().addComponents(bestOfInput)
      );

      await interaction.showModal(modal);
      return;
    }

    if (prefix === 'matchcancel') {
      await interaction.update({
        content: localizeText({ fr: 'Validation annulée. Ton vote normal reste enregistré.', en: 'Validation cancelled. Your normal vote is still recorded.' }),
        components: []
      });
      return;
    }

    if (prefix === 'matchconfirm') {
      const outcome = action;
      const matchId = requestId;
      const matchState = activeMatches.get(Number(matchId)) || activeMatches.get(matchId);

      if (!matchState || matchState.resolved) {
        await interaction.update({
          content: localizeText({ fr: 'Ce match a déjà été terminé ou est introuvable.', en: 'This match was already completed or cannot be found.' }),
          components: []
        });
        return;
      }

      if (!hasPLAdminAccess(interaction)) {
        await interaction.update({
          content: localizeText({ fr: 'Seuls les admins Ascension To Heaven peuvent confirmer.', en: 'Only Ascension To Heaven admins can confirm.' }),
          components: []
        });
        return;
      }

      if (matchState.participants.has(interaction.user.id)) {
        await interaction.update({ content: 'You played this match: ask another admin.', components: [] });
        return;
      }

      if (matchResolutionLocks.has(matchState.messageId)) {
        await interaction.update({
          content: localizeText({ fr: 'Le résultat est déjà en cours de validation.', en: 'The result is already being validated.' }),
          components: []
        });
        return;
      }
      matchResolutionLocks.add(matchState.messageId);

      try {
        matchState.adminValidated = true;
        const summary = await applyMatchOutcome(matchState, outcome, interaction.user.id);
        if (!summary) {
          matchResolutionLocks.delete(matchState.messageId);
          await interaction.update({
            content: localizeText({ fr: 'Le résultat a déjà été enregistré.', en: 'The result has already been recorded.' }),
            components: []
          });
          return;
        }

        matchState.resolved = true;
        activeMatches.delete(matchState.matchId);
        await handlePLMatchResolved(matchState.messageId);

        const matchChannel = client.channels.cache.get(matchState.channelId) || (await client.channels.fetch(matchState.channelId).catch(() => null));
        const matchMessage = matchChannel ? await matchChannel.messages.fetch(matchState.messageId).catch(() => null) : null;
        if (matchMessage) {
          await matchMessage.edit({
            embeds: [buildMatchEmbed(matchState, summary)],
            components: [buildResultButtons(true)]
          });
        }

        await interaction.update({
          content: localizeText({ fr: '✅ Match validé.', en: '✅ Match validated.' }),
          components: []
        });

        runInBackground('Match resource cleanup', () => cleanupMatchResources(matchState));

        const mapLabel = matchState.primaryMap
          ? `${matchState.primaryMap.emoji} ${matchState.primaryMap.mode}`
          : localizeText({ fr: 'Map inconnue', en: 'Unknown map' });
        await sendLogMessage(
          [`✅ Match #${matchState.matchId} finished (${mapLabel})`, summary.text].join('\n')
        );
      } catch (err) {
        errorLog('Failed to confirm match result:', err);
        await interaction.followUp({
          content: localizeText({ fr: "Erreur lors de l'enregistrement du résultat.", en: 'Error while saving the result.' }),
          flags: MessageFlags.Ephemeral
        }).catch(() => null);
      } finally {
        matchResolutionLocks.delete(matchState.messageId);
      }
      return;
    }

    if (prefix !== 'match') {
      return;
    }

    const outcome = action;
    const matchState = [...activeMatches.values()].find((state) => state.messageId === interaction.message.id);
    if (!matchState) {
      await interaction.reply({
        content: localizeText({
          fr: 'Match introuvable ou déjà traité.',
          en: 'Match not found or already handled.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (matchState.resolved) {
      await interaction.reply({
        content: localizeText({
          fr: 'Ce match a déjà été terminé.',
          en: 'This match has already been completed.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (matchResolutionLocks.has(matchState.messageId)) {
      await interaction.reply({
        content: localizeText({
          fr: 'Le résultat est en cours de validation, réessayez dans quelques secondes.',
          en: 'The result is currently being validated, please try again in a few seconds.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const isParticipant = matchState.participants.has(interaction.user.id);
    const hasPLAdminRole = hasPLAdminAccess(interaction);

    if (!isParticipant && !hasPLAdminRole) {
      await interaction.reply({
        content: localizeText({
          fr: 'Seuls les joueurs du match et les admins Ascension To Heaven peuvent voter.',
          en: 'Only match participants and Ascension To Heaven admins can vote.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    try {
      if (outcome === 'dodge') {
        await interaction.reply({
          content: localizeText({
            fr: 'Sélectionnez le joueur qui a dodge le match.',
            en: 'Select the player who dodged the match.'
          }),
          components: [buildDodgeSelectMenu(matchState)],
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (outcome !== 'cancel') {
        await interaction.reply({
          content: localizeText({
            fr: 'Le vote du vainqueur est supprimé : envoie la capture de fin de partie dans le fil du match.',
            en: 'Winner voting is gone: send the end screenshot in the match thread.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (!matchState.votes) {
        matchState.votes = {
          blue: new Set(),
          red: new Set(),
          cancel: new Set()
        };
      }

      const votes = matchState.votes;

      // Un admin qui clique une 1ère fois vote normalement (comme un joueur).
      // S'il clique une 2e fois sur le même résultat, on lui demande de
      // confirmer avant de valider le match instantanément.
      if (hasPLAdminRole && !isParticipant && votes[outcome].has(interaction.user.id)) {
        await interaction.reply({
          content: localizeText({
            fr: '⚠️ Confirmer la validation immédiate de ce match ?',
            en: '⚠️ Confirm instant validation of this match?'
          }),
          components: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`matchconfirm:${outcome}:${matchState.matchId}`)
                .setLabel(localizeText({ fr: 'Confirmer', en: 'Confirm' }))
                .setStyle(ButtonStyle.Danger),
              new ButtonBuilder()
                .setCustomId(`matchcancel:${outcome}:${matchState.matchId}`)
                .setLabel(localizeText({ fr: 'Annuler', en: 'Cancel' }))
                .setStyle(ButtonStyle.Secondary)
            )
          ],
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const allVoteSets = [votes.blue, votes.red, votes.cancel];
      const outcomeLabel = (o) =>
        o === 'blue'
          ? localizeText({ fr: 'Victoire Bleue', en: 'Blue victory' })
          : o === 'red'
            ? localizeText({ fr: 'Victoire Rouge', en: 'Red victory' })
            : localizeText({ fr: 'Match annulé', en: 'Match cancelled' });

      let previousOutcome = null;
      for (const [key, set] of Object.entries(votes)) {
        if (set.has(interaction.user.id)) {
          previousOutcome = key;
          break;
        }
      }

      for (const voteSet of allVoteSets) {
        voteSet.delete(interaction.user.id);
      }

      votes[outcome].add(interaction.user.id);
      await persistMatch(matchState);

      const voteChangeNote =
        previousOutcome && previousOutcome !== outcome
          ? localizeText(
              { fr: '(Vote changé de {from} à {to}.)', en: '(Vote changed from {from} to {to}.)' },
              { from: outcomeLabel(previousOutcome), to: outcomeLabel(outcome) }
            )
          : null;

      const voteCounts = {
        blue: votes.blue.size,
        red: votes.red.size,
        cancel: votes.cancel.size
      };

      const votesRequired = getVotesRequired(matchState);
      const shouldResolve = voteCounts[outcome] >= votesRequired && hasVotesFromBothTeams(matchState, votes[outcome]);

      if (!shouldResolve) {
        await interaction.update({
          embeds: [buildMatchEmbed(matchState)],
          components: [buildResultButtons(false)]
        });

        await interaction.followUp({
          content: [
            localizeText(
              {
                fr: 'Votre vote pour {choice} a été pris en compte. ({count}/{needed})',
                en: 'Your vote for {choice} has been recorded. ({count}/{needed})'
              },
              {
                choice:
                  outcome === 'blue'
                    ? localizeText({ fr: 'la victoire bleue', en: 'a blue win' })
                    : outcome === 'red'
                      ? localizeText({ fr: 'la victoire rouge', en: 'a red win' })
                      : localizeText({ fr: "l'annulation", en: 'cancelling the match' }),
                count: voteCounts[outcome],
                needed: votesRequired
              }
            ),
            'Cancelling also needs at least 2 votes from each team.',
            voteChangeNote
          ]
            .filter(Boolean)
            .join('\n'),
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();

      // Re-vérification atomique (check+add synchrones, sans await entre les
      // deux) : le timeout automatique a pu poser ce verrou pendant les
      // await ci-dessus (reply, deferUpdate). S'il l'a fait, ce match vient
      // d'être annulé pour timeout — on ne doit pas le résoudre en plus.
      if (matchResolutionLocks.has(matchState.messageId)) {
        await interaction.followUp({
          content: localizeText({
            fr: 'Ce match vient d\'être annulé pour timeout, impossible de valider le résultat.',
            en: 'This match was just cancelled for timeout, the result cannot be validated.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return;
      }
      matchResolutionLocks.add(matchState.messageId);

      const summary = await applyMatchOutcome(matchState, outcome, interaction.user.id);
      if (!summary) {
        matchResolutionLocks.delete(matchState.messageId);
        await interaction.followUp({
          content: localizeText({
            fr: 'Le résultat a déjà été enregistré.',
            en: 'The result has already been recorded.'
          }),
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      matchState.resolved = true;
      activeMatches.delete(matchState.matchId);
      await handlePLMatchResolved(matchState.messageId);

      await interaction.editReply({
        embeds: [buildMatchEmbed(matchState, summary)],
        components: [buildResultButtons(true)]
      });

      runInBackground('Match resource cleanup', () => cleanupMatchResources(matchState));

      const mapLabel = matchState.primaryMap
        ? `${matchState.primaryMap.emoji} ${matchState.primaryMap.mode}`
        : localizeText({ fr: 'Map inconnue', en: 'Unknown map' });
      await sendLogMessage(
        [`✅ Match #${matchState.matchId} finished (${mapLabel})`, summary.text].join('\n')
      );
      matchResolutionLocks.delete(matchState.messageId);
    } catch (err) {
      if (matchState?.messageId) {
        matchResolutionLocks.delete(matchState.messageId);
      }
      errorLog('Failed to process match result:', err);
      const errorResponse = {
        content: localizeText({
          fr: "Erreur lors de l'enregistrement du résultat.",
          en: 'Error while saving the result.'
        }),
        flags: MessageFlags.Ephemeral
      };

      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(errorResponse);
      } else {
        await interaction.reply(errorResponse);
      }
    }

    return;
  }

  if (interaction.isStringSelectMenu()) {
    const [prefix, action, matchId] = interaction.customId.split(':');

    if (prefix !== 'match' || action !== 'dodge-select') {
      return;
    }

    const matchState = activeMatches.get(Number.parseInt(matchId, 10));

    if (!matchState) {
      await interaction.reply({
        content: localizeText({ fr: 'Match introuvable ou expiré.', en: 'Match not found or expired.' }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (matchState.resolved) {
      await interaction.reply({
        content: localizeText({ fr: 'Le match est déjà validé.', en: 'The match is already resolved.' }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const member = interaction.member;
    const isParticipant = matchState.participants.has(interaction.user.id);
    const isModerator = member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);

    if (!isParticipant && !isModerator) {
      await interaction.reply({
        content: localizeText({
          fr: 'Seuls les joueurs du match peuvent voter.',
          en: 'Only match participants can vote.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const targetId = interaction.values?.[0];
    if (!targetId) {
      await interaction.reply({
        content: localizeText({ fr: 'Sélection invalide.', en: 'Invalid selection.' }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (!matchState.participants.has(targetId)) {
      await interaction.reply({
        content: localizeText({ fr: 'Ce joueur ne fait pas partie du match.', en: 'This player is not in the match.' }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    let previousTarget = null;
    for (const [candidateId, voteSet] of matchState.dodgeVotes.entries()) {
      if (voteSet.has(interaction.user.id)) {
        previousTarget = candidateId;

        if (candidateId !== targetId) {
          voteSet.delete(interaction.user.id);
        }
      }
    }

    const voterSet = matchState.dodgeVotes.get(targetId) || new Set();

    if (previousTarget === targetId && voterSet.has(interaction.user.id)) {
      await interaction.reply({
        content: localizeText({
          fr: 'Vous avez déjà voté pour ce joueur.',
          en: 'You have already voted for this player.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    voterSet.add(interaction.user.id);
    matchState.dodgeVotes.set(targetId, voterSet);
    await persistMatch(matchState);

    const voteCount = voterSet.size;
    const player = findPlayerInTeams(matchState.teams, targetId);
    const remaining = Math.max(0, DODGE_VOTES_REQUIRED - voteCount);
    let penaltyMessage = '';
    const reachedThreshold = voteCount >= DODGE_VOTES_REQUIRED && hasVotesFromBothTeams(matchState, voterSet);

    // Warn the targeted player before the penalty actually hits, so they
    // aren't blindsided by a sudden -30 Elo + 1h lock.
    if (!reachedThreshold && remaining === 1) {
      try {
        const targetUser = await interaction.client.users.fetch(targetId);
        await targetUser.send({
          content: localizeText({
            fr: `⚠️ Attention : tu as ${voteCount}/${DODGE_VOTES_REQUIRED} votes dodge contre toi sur le match #${matchState.matchId}. Un vote de plus enverra un signalement au staff.`,
            en: `⚠️ Warning: you have ${voteCount}/${DODGE_VOTES_REQUIRED} dodge votes against you on match #${matchState.matchId}. One more vote will send a report to the staff.`
          })
        });
      } catch (err) {
        // DMs closed or user unreachable — not critical, skip silently.
      }
    }

    if (reachedThreshold && !matchState.penalizedDodges.has(targetId)) {
      // Aucune pénalité automatique : le staff confirme ou rejette
      matchState.penalizedDodges.add(targetId);
      try {
        const channel = await client.channels.fetch(process.env.REPORT_CHANNEL_ID || LOG_CHANNEL_ID);
        await channel.send(dodgeRequest({
          matchId: matchState.matchId, targetId, voters: [...voterSet],
          penaltyAp: DODGE_ELO_PENALTY, penaltyHonor: -ascension.RULES.honorDodge
        }));
        penaltyMessage = 'Report sent to the staff: they decide on the penalty.';
      } catch (err) {
        matchState.penalizedDodges.delete(targetId);
        errorLog('Failed to send the dodge report:', err?.message || err);
        penaltyMessage = 'Unable to reach the staff channel: please tell a staff member.';
      }
      await persistMatch(matchState);
    }

    let autoCancelled = false;

    if (reachedThreshold && !matchState.resolved) {
      const summaryText = localizeText(
        {
          fr: 'Match annulé automatiquement suite à 4 votes dodge contre {name}. Aucun changement de score AP.',
          en: 'Match automatically cancelled after 4 dodge votes against {name}. No AP changes applied.'
        },
        {
          name: player?.displayName || `<@${targetId}>`
        }
      );

      const summary = await finalizeMatchOutcome(
        matchState,
        'cancel',
        interaction.user.id,
        interaction.client,
        { summaryText }
      );

      autoCancelled = Boolean(summary);
    }

    if (!autoCancelled) {
      await refreshMatchMessage(matchState, interaction.client);
    }

    const voteLine = localizeText(
      {
        fr: 'Vote enregistré contre {name}. ({count}/{needed} votes)',
        en: 'Vote recorded against {name}. ({count}/{needed} votes)'
      },
      {
        name: player?.displayName || `<@${targetId}>`,
        count: voteCount,
        needed: DODGE_VOTES_REQUIRED
      }
    );

    const followupLines = [voteLine];
    if (!reachedThreshold) {
      followupLines.push('A dodge report needs at least 2 votes from each team.');
    }
    if (penaltyMessage) {
      followupLines.push(penaltyMessage);
    }

    if (autoCancelled) {
      followupLines.push(
        localizeText(
          {
            fr: '⚪ Match #{matchId} annulé automatiquement (4/4 votes dodge).',
            en: '⚪ Match #{matchId} automatically cancelled (4/4 dodge votes).'
          },
          { matchId: matchState.matchId }
        )
      );
    } else if (remaining > 0) {
      followupLines.push(
        localizeText(
          { fr: '{remaining} vote(s) restants.', en: '{remaining} vote(s) remaining.' },
          { remaining }
        )
      );
    }

    await interaction.reply({ content: followupLines.join('\n'), flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.isUserSelectMenu() && interaction.customId === 'prisscup_select_mates') {
    if (!interaction.guild || interaction.guild.id !== DISCORD_GUILD_ID) {
      return;
    }

    if (!Array.isArray(interaction.values) || interaction.values.length !== 2) {
      await interaction.reply({
        content: 'Please select exactly 2 players.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const leaderId = interaction.user.id;
    const mateIds = interaction.values;
    const uniqueIds = new Set([leaderId, ...mateIds]);

    if (uniqueIds.size < 3) {
      await interaction.reply({
        content:
          'Chaque joueur doit être unique. Merci de choisir 2 mates différents. / Each player must be unique, please pick two different teammates.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const participantProfiles = [];
    for (const participantId of uniqueIds) {
      const profile = await fetchPlayerByDiscordId(participantId).catch((err) => {
        warn('Unable to load participant profile for PrissCup validation:', err?.message || err);
        return null;
      });

      participantProfiles.push({
        majorRankLevel: getEloMajorRankLevel(profile?.solo_elo)
      });
    }

    const sortedByLevel = participantProfiles.slice().sort((a, b) => a.majorRankLevel - b.majorRankLevel);
    const lowestRank = sortedByLevel[0];
    const highestRank = sortedByLevel[sortedByLevel.length - 1];

    if (lowestRank && highestRank && highestRank.majorRankLevel - lowestRank.majorRankLevel > 3) {
      await interaction.reply({
        content:
          'Écart de rang trop élevé: maximum 3 rangs entre joueurs (ex: Mythique↔Silver autorisé, Mythique↔Bronze interdit). / Rank gap too high: max 3 ranks between players (ex: Mythic↔Silver allowed, Mythic↔Bronze blocked).',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    for (const participantId of uniqueIds) {
      if (await isUserRegisteredForPrisscup(interaction.guild.id, PRISSCUP_EVENT_NAME, participantId)) {
        await interaction.reply({
          content:
            'Un des joueurs est déjà inscrit dans une autre équipe. (One of the players is already registered in another team.)',
          flags: MessageFlags.Ephemeral
        });
        return;
      }
    }

    pendingPrisscupTeams.set(leaderId, {
      guildId: interaction.guild.id,
      leaderId,
      mateIds,
      expiresAt: Date.now() + 5 * 60 * 1000
    });

    const modal = new ModalBuilder()
      .setCustomId('prisscup_team_name')
      .setTitle("Nom de l'équipe / Team name")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('team_name')
            .setLabel("Nom de l'équipe (Team name)")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(20)
        )
      );

    await interaction.showModal(modal);
    return;
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'prisscup_team_name') {
      const pending = pendingPrisscupTeams.get(interaction.user.id);

      if (!pending || pending.expiresAt < Date.now()) {
        pendingPrisscupTeams.delete(interaction.user.id);
        await interaction.reply({
          content:
            'Sélection expirée ou introuvable. Merci de recommencer. / Selection expired or not found, please start again.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.guild?.id !== pending.guildId) {
        await interaction.reply({
          content: 'Cette demande ne correspond pas à ce serveur. / This request does not match this server.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const teamName = interaction.fields.getTextInputValue('team_name');
      const participantIds = [pending.leaderId, ...pending.mateIds];

      for (const participantId of participantIds) {
        if (await isUserRegisteredForPrisscup(interaction.guild.id, PRISSCUP_EVENT_NAME, participantId)) {
          await interaction.reply({
            content:
              'Un des joueurs est déjà inscrit dans une autre équipe. (One of the players is already registered in another team.)',
            flags: MessageFlags.Ephemeral
          });
          pendingPrisscupTeams.delete(interaction.user.id);
          return;
        }
      }

      const registration = await registerPrisscupTeam(interaction.guild, pending.leaderId, pending.mateIds, teamName);
      pendingPrisscupTeams.delete(interaction.user.id);

      if (!registration.success) {
        await interaction.reply({
          content:
            "Erreur lors de l'inscription de l'équipe. Merci de réessayer. / Error while registering the team. Please try again.",
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await sendPrisscupEmbed(interaction.guild);

      const matesMention = pending.mateIds.map((id) => `<@${id}>`).join(', ');

      await interaction.reply({
        content: `Ton équipe **${sanitizePrisscupTeamName(teamName)}** est inscrite à la PrissCup 3v3 ! (Your team **${sanitizePrisscupTeamName(teamName)}** is registered for PrissCup 3v3!)\n${matesMention}`,
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const [prefix, action, requestId] = interaction.customId.split(':');

    if (prefix !== 'room' || action !== 'submit') {
      return;
    }

    const pending = pendingRoomForms.get(requestId);

    if (!pending) {
      await interaction.reply({
        content: localizeText({
          fr: 'Formulaire introuvable. Demandez au staff de créer une nouvelle room.',
          en: 'Form not found. Please ask the staff to open a new room form.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (pending.leaderId !== interaction.user.id) {
      await interaction.reply({
        content: localizeText({
          fr: 'Seul le créateur de la room peut valider ce formulaire.',
          en: 'Only the room creator can submit this form.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const rawCode = interaction.fields.getTextInputValue('roomCode') || '';
    const rawMinTier = interaction.fields.getTextInputValue('minTier') || '';
    const rawMaxTier = interaction.fields.getTextInputValue('maxTier') || '';
    const rawBestOf = interaction.fields.getTextInputValue('bestOf') || '';

    const roomCode = rawCode.trim().toUpperCase();
    const minTier = normalizeTierInput(rawMinTier);
    const maxTier = normalizeTierInput(rawMaxTier);
    const bestOf = normalizeBestOfInput(rawBestOf);

    if (!roomCode) {
      pendingRoomForms.delete(requestId);
      await interaction.reply({
        content: localizeText({
          fr: 'Le code de room ne peut pas être vide.',
          en: 'The room code cannot be empty.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (!minTier || !maxTier) {
      pendingRoomForms.delete(requestId);
      await interaction.reply({
        content: localizeText({
          fr: 'Les tiers doivent être parmi S, A, B, C, D ou E.',
          en: 'Tiers must be one of S, A, B, C, D, or E.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (!isValidTierRange(minTier, maxTier)) {
      pendingRoomForms.delete(requestId);
      await interaction.reply({
        content: localizeText({
          fr: 'Le tier minimum doit être inférieur ou égal au tier maximum.',
          en: 'The minimum tier must be lower than or equal to the maximum tier.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (!bestOf) {
      pendingRoomForms.delete(requestId);
      await interaction.reply({
        content: localizeText({
          fr: 'Le format doit être bo1.',
          en: 'The format must be bo1.'
        }),
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    pendingRoomForms.delete(requestId);

    const roomState = {
      leaderId: pending.leaderId,
      code: roomCode,
      minTier,
      maxTier,
      bestOf,
      kFactor: getKFactorForBestOf(bestOf),
      channelId: pending.channelId,
      messageId: null,
      createdAt: new Date(),
      members: new Set([pending.leaderId])
    };

    customRooms.set(pending.leaderId, roomState);

    const embed = new EmbedBuilder()
      .setTitle(localizeText({ fr: 'Room personnalisée', en: 'Custom room' }))
      .setDescription(
        localizeText({ fr: 'Créée par <@{leaderId}>', en: 'Created by <@{leaderId}>' }, { leaderId: pending.leaderId })
      )
      .addFields(
        { name: localizeText({ fr: 'Code de la room', en: 'Room code' }), value: `\`${roomCode}\``, inline: true },
        { name: localizeText({ fr: 'Tier minimum', en: 'Minimum tier' }), value: minTier, inline: true },
        { name: localizeText({ fr: 'Tier maximum', en: 'Maximum tier' }), value: maxTier, inline: true },
        {
          name: localizeText({ fr: 'Format', en: 'Format' }),
          value: localizeText(
            { fr: 'Bo{bestOf} — Facteur K {kFactor}', en: 'Bo{bestOf} — K-factor {kFactor}' },
            { bestOf, kFactor: roomState.kFactor }
          ),
          inline: true
        },
        {
          name: localizeText({ fr: 'Comment rejoindre ?', en: 'How to join?' }),
          value: localizeText(
            {
              fr: 'Utilisez `!join <@{leaderId}>` pour recevoir le code directement.',
              en: 'Use `!join <@{leaderId}>` to receive the code directly.'
            },
            { leaderId: pending.leaderId }
          )
        }
      )
      .setColor(0x2ecc71)
      .setTimestamp(roomState.createdAt);

    await interaction.reply({
      content: localizeText({
        fr: '✅ Room créée avec succès !',
        en: '✅ Room created successfully!'
      }),
      embeds: [embed]
    });

    const replyMessage = await interaction.fetchReply().catch(() => null);
    if (replyMessage) {
      roomState.messageId = replyMessage.id;
    }
  }
}

async function applyInactivityPenalties() {
  log('Inactivity point penalties are disabled; no player points were changed.');
}

async function syncTiersWithRoles() {
  if (!guild) {
    warn('Cannot sync tiers: guild not resolved yet.');
    return;
  }
  await loadHiddenTierRoles();

  const activeSeasonId = await getActiveSeasonId();
  if (!activeSeasonId) {
    warn('Cannot sync tiers: no active season found.');
    return;
  }

  let players = [];
  let pointsRows = [];
  let staffSyncEnabled = true;
  try {
    const { data: playersData, error: playersError } = await supabase
      .from('players')
      .select('id, discord_id, name, active')
      .not('discord_id', 'is', null);

    if (playersError) {
      throw playersError;
    }

    let { data: tierData, error: tierError } = await supabase
      .from('lfn_player_tier_points')
      .select('player_id, points, tier, coach_points, coach_tier, manager_points, manager_tier')
      .eq('season_id', activeSeasonId);

    // Migration coach/manager pas encore passée : on synchronise les joueurs seulement
    if (tierError && tierError.code === '42703') {
      staffSyncEnabled = false;
      ({ data: tierData, error: tierError } = await supabase
        .from('lfn_player_tier_points')
        .select('player_id, points, tier')
        .eq('season_id', activeSeasonId));
    }

    if (tierError) {
      throw tierError;
    }

    players = playersData || [];
    pointsRows = tierData || [];
  } catch (err) {
    errorLog('Failed to fetch players for tier sync:', err);
    return;
  }

  if (!players.length) {
    warn('No players found for tier synchronization.');
    return;
  }

  const pointsByPlayerId = new Map(pointsRows.map((row) => [row.player_id, row]));
  const playersToSync = players.filter((player) => player.active !== false);
  const tierMap = computeTiersForSeason(pointsRows);
  const coachTierMap = staffSyncEnabled
    ? computeTiersForSeason(pointsRows.map((row) => ({ player_id: row.player_id, points: row.coach_points })))
    : null;
  const managerTierMap = staffSyncEnabled
    ? computeTiersForSeason(pointsRows.map((row) => ({ player_id: row.player_id, points: row.manager_points })))
    : null;
  if (staffSyncEnabled) {
    await ensureStaffRoles(guild);
  }

  // EGRESS/LOGS : on charge les stats de saison UNE fois (pagination 1000) au lieu de
  // 3 requêtes par joueur à chaque synchro, et on n'écrit que ce qui a changé.
  const seasonStatsByPlayerId = new Map();
  try {
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data: statsPage, error: statsError } = await supabase
        .from('lfn_player_season_stats')
        .select('player_id, points, tier')
        .eq('season_id', activeSeasonId)
        .range(from, from + PAGE - 1);
      if (statsError) throw statsError;
      for (const row of statsPage || []) seasonStatsByPlayerId.set(row.player_id, row);
      if (!statsPage || statsPage.length < PAGE) break;
    }
  } catch (err) {
    warn('Unable to preload season stats for tier sync (fallback: write everything):', err?.message || err);
  }

  for (const player of playersToSync) {
    const tierRow = pointsByPlayerId.get(player.id);
    const points = Number(tierRow?.points || 0);
    const recalculatedTier = tierMap.get(player.id) ?? null;
    const persistedTier = recalculatedTier || 'Tier E';

    if (tierRow && tierRow.tier !== persistedTier) {
      await supabase
        .from('lfn_player_tier_points')
        .update({ tier: persistedTier })
        .eq('season_id', activeSeasonId)
        .eq('player_id', player.id)
        .then(({ error }) => {
          if (error) {
            warn(`Unable to update tier points row for ${player.id}:`, error.message);
          }
        });
    }

    const existingStats = seasonStatsByPlayerId.get(player.id);
    if (!existingStats || Number(existingStats.points || 0) !== points || existingStats.tier !== persistedTier) {
      await upsertSeasonStatsForPlayer(player.id, { points, tier: persistedTier });
    }
    await syncSingleMemberTierRole(guild, player.discord_id, recalculatedTier);

    if (staffSyncEnabled && tierRow) {
      const coachTier = coachTierMap.get(player.id) ?? null;
      const managerTier = managerTierMap.get(player.id) ?? null;
      if ((tierRow.coach_tier ?? null) !== coachTier || (tierRow.manager_tier ?? null) !== managerTier) {
        await supabase
          .from('lfn_player_tier_points')
          .update({ coach_tier: coachTier, manager_tier: managerTier })
          .eq('season_id', activeSeasonId)
          .eq('player_id', player.id)
          .then(({ error }) => {
            if (error) {
              warn(`Unable to update staff tiers for ${player.id}:`, error.message);
            }
          });
      }
      await syncSingleMemberStaffRoles(guild, player.discord_id, { coach: coachTier, manager: managerTier });
    }
  }

  log('Tier synchronization complete.');
}

async function onReady(readyClient) {
  log(`Connected to Discord as ${readyClient.user.tag}.`);
  await loadPlSystemSetting();
  await loadHiddenTierRoles();
  await loadPromoChannels();
  try {
    await readyClient.user.setPresence({ status: 'invisible' });
  } catch (err) {
    warn('Unable to set bot presence to invisible:', err?.message || err);
  }

  try {
    guild = await readyClient.guilds.fetch(DISCORD_GUILD_ID);
  } catch (err) {
    errorLog('Unable to fetch guild:', err);
    return;
  }

  try {
    matchChannel = await readyClient.channels.fetch(MATCH_CHANNEL_ID);
    if (!matchChannel?.isTextBased()) {
      warn(`Configured match channel ${MATCH_CHANNEL_ID} is not text-based.`);
      matchChannel = null;
    }
  } catch (err) {
    warn(`Unable to fetch match channel ${MATCH_CHANNEL_ID}:`, err.message);
    matchChannel = null;
  }

  try {
    plQueueChannel = await readyClient.channels.fetch(PL_QUEUE_CHANNEL_ID);
    if (!plQueueChannel?.isTextBased()) {
      warn(`Configured PL queue channel ${PL_QUEUE_CHANNEL_ID} is not text-based.`);
      plQueueChannel = null;
    }
  } catch (err) {
    warn(`Unable to fetch PL queue channel ${PL_QUEUE_CHANNEL_ID}:`, err.message);
    plQueueChannel = null;
  }

  try {
    logChannel = await readyClient.channels.fetch(LOG_CHANNEL_ID);
    if (!logChannel?.isTextBased()) {
      warn(`Configured log channel ${LOG_CHANNEL_ID} is not text-based.`);
      logChannel = null;
    }
  } catch (err) {
    warn(`Unable to fetch log channel ${LOG_CHANNEL_ID}:`, err.message);
    logChannel = null;
  }

  // Crée les 12 rôles Coach/Manager Tier s'ils n'existent pas encore (sans bloquer le démarrage)
  ensureStaffRoles(guild, { force: true }).catch((err) => warn('Unable to prepare staff roles:', err?.message || err));

  // ENREGISTREMENT UNIQUE DES COMMANDES SLASH
  // Le premier appel redondant a été supprimé — on envoie tout en une seule fois
  // avec un timeout de 30s pour éviter le hang infini sur commands.set()
  const allCommands = [
    ...buildAdminSlashCommands({
      localizeText,
      optionType: ApplicationCommandOptionType,
      adminPermission: String(PermissionsBitField.Flags.ManageGuild)
    }),
    ...buildStaffSlashCommands({ localizeText, optionType: ApplicationCommandOptionType }),
    ...tierAchievements.buildSlashCommands(),
    ...(Array.isArray(slashCommandsData) ? slashCommandsData : []),
    ...(Array.isArray(tournamentPredictions.slashCommands) ? tournamentPredictions.slashCommands : []),
    ...(Array.isArray(bracketPredictions.slashCommands) ? bracketPredictions.slashCommands : []),
    ...(Array.isArray(prissPredictions.slashCommands) ? prissPredictions.slashCommands : []),
    ...registration.slashCommands,
    ...athRegister.slashCommands,
    ...prescup.slashCommands,
    ...testflow.slashCommands,
    ...tournament.slashCommands,
  ];
  log('[onReady] Enregistrement de ' + allCommands.length + ' slash commands...');
  if (sandbox.isSandbox(process.env.TEST_GUILD_ID)) {
    const body = [...registration.slashCommands, ...prescup.slashCommands, ...testflow.slashCommands, ...tournament.slashCommands]
      .map((cmd) => (typeof cmd?.toJSON === 'function' ? cmd.toJSON() : cmd));
    client.rest.put(`/applications/${client.application.id}/guilds/${process.env.TEST_GUILD_ID}/commands`, { body })
      .catch((err) => warn('Commandes du serveur de test:', err?.message || err));
  }
  const REGISTER_COMMANDS_TIMEOUT_MS = 60_000;
  const registerCommandsStartedAt = Date.now();
  let registerCommandsSettled = false;

  const registerCommandsPromise = predictions
    .registerCommands(allCommands)
    .then(() => {
      registerCommandsSettled = true;
      const elapsed = Date.now() - registerCommandsStartedAt;
      // Si ce log apparaît APRÈS le message "timeout" ci-dessous, ça confirme
      // que l'appel finit bien par réussir en arrière-plan, mais trop tard —
      // c'est un problème de lenteur (Supabase et/ou Discord API), pas un vrai hang infini.
      log(`[onReady] registerCommands a fini par réussir après ${elapsed}ms.`);
    })
    .catch((err) => {
      registerCommandsSettled = true;
      const elapsed = Date.now() - registerCommandsStartedAt;
      errorLog(`[onReady] registerCommands a échoué après ${elapsed}ms:`, err?.message || err);
    });

  await Promise.race([
    registerCommandsPromise,
    new Promise((resolve) => setTimeout(() => {
      if (!registerCommandsSettled) {
        warn(
          `[onReady] registerCommands timeout (${REGISTER_COMMANDS_TIMEOUT_MS / 1000}s) — ` +
            'poursuite du démarrage. L\'appel continue en arrière-plan ; ' +
            'voir le prochain log [onReady] registerCommands pour savoir s\'il finit par aboutir.'
        );
      }
      resolve();
    }, REGISTER_COMMANDS_TIMEOUT_MS))
  ]);
  log('[onReady] Enregistrement slash commands terminé, démarrage des syncs...');

  // Sync tiers périodique
  if (tierSyncInterval) {
    clearInterval(tierSyncInterval);
  }
  tierSyncInterval = setInterval(() => {
    syncTiersWithRoles().catch((err) => errorLog('Tier sync failed:', err));
  }, TIER_SYNC_INTERVAL_MS);

  // Heaven = 5 places : on retire le rôle à ceux qui sortent du top 5
  if (heavenSyncInterval) {
    clearInterval(heavenSyncInterval);
  }
  heavenSyncInterval = setInterval(() => {
    supabase.rpc('drift_honor').then(({ error }) => error && warn('Honor drift failed:', error.message));
    syncHeaven().catch((err) => warn('Heaven sync failed:', err?.message || err));
  }, HEAVEN_SYNC_INTERVAL_MS);

  if (queueExpiryInterval) {
    clearInterval(queueExpiryInterval);
  }
  queueExpiryInterval = setInterval(() => {
    expireQueue().catch((err) => warn('Queue expiry failed:', err?.message || err));
  }, 60 * 1000);
  if (disputeReminderInterval) {
    clearInterval(disputeReminderInterval);
  }
  disputeReminderInterval = setInterval(() => {
    remindDisputes().catch((err) => warn('Dispute reminder failed:', err?.message || err));
  }, DISPUTE_REMINDER_MS);

  // Restauration de l'état PL — timeout 20s pour ne jamais bloquer
  log('[onReady] Démarrage restorePLState...');
  await Promise.race([
    restorePLState().catch((err) =>
      warn('[onReady] restorePLState failed:', err?.message || err)
    ),
    new Promise((resolve) => setTimeout(() => {
      warn('[onReady] restorePLState timeout (20s) — poursuite du démarrage.');
      resolve();
    }, 20_000))
  ]);
  log('[onReady] restorePLState terminé.');

  // Petite pause tampon : restorePLState peut encore tourner
  // en tâche de fond après leur timeout (le timeout arrête d'attendre, pas le travail
  // lui-même). On laisse un peu de marge avant de solliciter Supabase pour les
  // leaderboards, pour éviter une rafale réseau concurrente au démarrage.
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  // Tier leaderboard
  log('[onReady] Appel initTierLeaderboard...');
  initTierLeaderboard(readyClient, guild, supabase, SITE_BASE_URL);
  log('[onReady] initTierLeaderboard appelé.');

  // World country leaderboard
  log('[onReady] Appel initWorldCountryLeaderboard...');
  setFetchSiteTierLeaderboard(fetchSiteTierLeaderboard); // même source de data que !worldlb
  initWorldCountryLeaderboard(readyClient, guild);
  log('[onReady] initWorldCountryLeaderboard appelé.');

  // Rôles Discord par pays (ex: "🇧🇪 Belgique") + attribution aux joueurs
  log('[onReady] Appel initCountryRoles...');
  initCountryRoles(guild, supabase);
  log('[onReady] initCountryRoles appelé.');
  
  tournamentPredictions.init({
    supabase,
    guildId: DISCORD_GUILD_ID,
    client: readyClient
  });

  bracketPredictions.init({ 
    supabase, 
    guildId: DISCORD_GUILD_ID, 
    client: readyClient 
  });

  prissPredictions.init({
    supabase,
    guildId: DISCORD_GUILD_ID,
    client: readyClient
  });

  // Cache communautaire des drafts (Version Intelligence Temps Réel)
  try {
    await draft.refreshCommunityDraftsCache(supabase);
    log('Community drafts cache initialized.');
  } catch (err) {
    warn('Failed to initialize community drafts cache:', err?.message || err);
  }
  setInterval(() => {
    draft.refreshCommunityDraftsCache(supabase).catch((err) =>
      warn('Community drafts cache refresh failed:', err?.message || err)
    );
  }, 60 * 60 * 1000);

  // Cache d'apprentissage basé sur les VRAIS résultats de matchs (draft_matches.real_winner).
  // C'est cette source qui remplace progressivement les trios/counters codés en dur.
  try {
    await draft.refreshRealResultsCache(supabase);
    log('Real results learning cache initialized.');
  } catch (err) {
    warn('Failed to initialize real results learning cache:', err?.message || err);
  }
  setInterval(() => {
    draft.refreshRealResultsCache(supabase).catch((err) =>
      warn('Real results cache refresh failed:', err?.message || err)
    );
  }, 30 * 60 * 1000);

  // Démarrage de la file PL
  runInBackground('PL queue', processPLQueue); // la draft ne doit pas bloquer la réponse
}

async function handleMessage(message) {
  if (message.author.bot) {
    return;
  }

  await handlePromoMessage(message);

  const content = message.content.trim();

  // ==========================================
  // FLOW DE DRAFT EN MESSAGE PRIVÉ
  // ==========================================
  // Toute la draft (bans, picks, statut...) se joue désormais en DM, ce qui
  // permet à plusieurs joueurs de drafter en simultané sans se gêner (chaque
  // session est clé par userId). On traite ce cas AVANT la restriction
  // générale de guilde, sinon ces messages seraient ignorés/spammés.
  if (!message.guild) {
    if (content.toLowerCase().startsWith('!draft')) {
      const [, ...draftArgs] = content.slice(1).split(/\s+/);
      await handleDraftCommand(message, draftArgs);
      return;
    }
    if (content.toLowerCase().startsWith('!meta')) {
      const [, ...metaArgs] = content.slice(1).split(/\s+/);
      await handleMetaCommand(message, metaArgs);
      return;
    }
    // Texte libre (nom de brawler) pour une session déjà en cours.
    const handledDraft = await handleDraftFreeInput(message);
    if (handledDraft) {
      return;
    }
    return; // On ignore silencieusement le reste des DMs pour ne pas spammer.
  }

  // ==========================================
  // SÉCURITÉ & RESTRICTION DU SALON DE DÉCLENCHEMENT DE DRAFT
  // ==========================================
  // `!draft` ne peut être lancé que depuis ce salon (la suite se déroule en
  // DM juste après).
  const ALLOWED_DRAFT_CHANNEL = '1510006264602693804';

  if (content.toLowerCase().startsWith('!draft') && message.channel.id !== ALLOWED_DRAFT_CHANNEL) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('❌ Wrong channel')
          .setDescription(`Draft can only be started from <#${ALLOWED_DRAFT_CHANNEL}> (it then continues in your DMs).`)
          .setColor(0xed4245)
      ],
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  if (sandbox.isSandbox(message.guild?.id)) {
    if (/^!test\s+pl\b/i.test(content.trim())) {
      await pltest.handleMessage(message).catch((err) => errorLog('!test pl failed:', err));
      return;
    }
    if (/^!test\s+screen\b/i.test(content.trim())) {
      await screentest.handleMessage(message).catch((err) => errorLog('!test screen failed:', err));
      return;
    }
    if (/^!test(\s+<#\d+>)?$/i.test(content.trim())) {
      await sandbox.setup(message).catch(async (err) => {
        errorLog('!test failed:', err);
        await message.reply(`❌ ${err?.message || err}`);
      });
    }
    return;
  }

  if (!message.guild || message.guild.id !== DISCORD_GUILD_ID) {
    if (!message.guild && content.startsWith('!')) {
      await message.channel.send('Commands only work on the LFN server.');
    }
    return;
  }

  // Une image postée dans le fil d'un match est traitée comme la capture de fin
  if (message.attachments.size) {
    const match = findScreenshotMatch(message);
    if (match) {
      await handleScreenshot(message, match);
      return;
    }
  }

  if (!content.startsWith('!')) {
    return;
  }

  const [commandName, ...args] = content.slice(1).split(/\s+/);
  const command = commandName.toLowerCase();

  if (command === 'promo') {
    await handlePromoCommand(message, args);
    return;
  }

  if (command === 'teamtiers') {
    await handleTeamTiersCommand(message);
    return;
  }

  if (command === 'applyresults') {
    await handleApplyResultsCommand(message, args);
    return;
  }

  if (command === 'checkteams') {
    await handleCheckTeamsCommand(message, args);
    return;
  }

  if (command === 'validatetournament') {
    await handleValidateTournamentCommand(message, args);
    return;
  }

  if (PL_DISABLED_COMMANDS.has(command) && !plRolesEnabled) {
    await message.reply({
      content: localizeText({
        fr: '⛔ Le système Ascension To Heaven est actuellement désactivé.',
        en: '⛔ The Ascension To Heaven system is currently disabled.'
      }),
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  const disabledCommands = new Set(['teams', 'lfn']);
  if (disabledCommands.has(command)) {
    await message.reply({
      content: 'This command is disabled.',
      allowedMentions: { repliedUser: false }
    });
    return;
  }

  try {
    switch (command) {
      case 'join':
        await handleJoinCommand(message, args);
        break;
      case 'leave':
        await handleLeaveCommand(message, args);
        break;
      case 'queue':
      case 'file':
        await handleQueueCommand(message, args);
        break;
      case 'teams':
        await handleTeamsCommand(message, args);
        break;
      case 'profile':
        await handleProfileCommand(message);
        break;
      case 'stats':
        await handleStatsCommand(message);
        break;
      case 'ranks':
        await handleRanksCommand(message, args);
        break;
      case 'lb':
      case 'leaderboard':
      case 'aplb':
        await handlePLLeaderboardCommand(message, args);
        break;
      case 'honorlb':
        await handlePLLeaderboardCommand(message, args, 'honor');
        break;
      case 'tierlb':
      case 'tierleaderboard':
        await handleLeaderboardCommand(message, args);
        break;
      case 'worldlb':
      case 'worldleaderboard':
        await handleWorldLeaderboardCommand(message, args);
        break;
      case 'countrylb':
      case 'countryleaderboard':
        await handleCountryLeaderboardCommand(message, args);
        break;
      case 'maps':
        await handleMapsCommand(message, args);
        break;
      case 'tier':
      case 'ier':
        await handleTierCommand(message, args);
        break;
      case 'tiercriteria':
      case 'tiercrit':
      case 'criteriatier':
        await handleTierCriteriaCommand(message, args);
        break;
      case 'tiers':
      case 'tiersync':
      case 'synctier':
      case 'synctiers':
        await handleTierSyncCommand(message, args);
        break;
      case 'refreshnames':
      case 'refreshpseudos':
      case 'syncnames':
        await handleRefreshTierNamesCommand(message, args);
        break;
      case 'refreshtop100':
        await handleRefreshTop100Command(message, args);
        break;
      case 'refreshworldlb':
        await handleRefreshWorldLbCommand(message, args);
        break;
      case 'lfn':
        await handleLfnCommand(message, args);
        break;
      case 'draft':
        await handleDraftCommand(message, args);
        break;
      case 'meta':
        await handleMetaCommand(message, args);
        break;
      case 'endscreen':
        await message.reply({ content: 'Post the screenshot in your match thread.', allowedMentions: { repliedUser: false } });
        break;
      case 'forceresult':
        await handleForceResult(message, args);
        break;
      case 'report':
        await handleReportCommand(message, args);
        break;
      case 'brawler':
        await handleBrawlerFixCommand(message, args);
        break;
      case 'unbanpl':
        await handleUnbanPlCommand(message);
        break;
      case 'unlocknoshow':
        await handleUnlockNoShowCommand(message);
        break;
      case 'unstuck':
        await handleUnstuckCommand(message);
        break;
      case 'aide':
      case 'help':
        await handleHelpCommand(message, args);
        break;
      default:
        break;
    }
  } catch (err) {
    errorLog(`Command ${command} failed:`, err);
    await message.reply({
      content: localizeText({
        fr: "❌ Erreur lors de l'exécution de la commande.",
        en: '❌ Error while executing the command.'
      })
    });
  }
}

// Le match dont le fil reçoit ce message (salon du match si le fil n'a pas pu être créé)
function findScreenshotMatch(message) {
  const matches = [...activeMatches.values()].filter((state) => state.isPl && (state.threadId
    ? state.threadId === message.channel.id
    : state.channelId === message.channel.id && state.participants.has(message.author.id)));
  // Sans fil, un joueur peut avoir deux matchs ouverts : celui qui attend sa capture d'abord
  return matches.find((state) => !state.claim) || matches[0];
}

const screenReadings = new Set();

// La capture décide du vainqueur : 6 pseudos, bonne map, bonnes équipes
async function handleScreenshot(message, state) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!state.participants.has(message.author.id) && !hasPLAdminAccess(message)) return;
  if (state.claim) {
    return reply(state.claim.disputedBy ? 'This result is contested: the staff will decide.' : 'A result is already waiting: use the Contest button if it is wrong.');
  }

  const image = message.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (!image) return reply('Attach the end-of-game screenshot.');
  if (image.size > 8 * 1024 * 1024) return reply('❌ Send an image under 8 MB.');
  if (screenReadings.has(state.matchId)) return reply('⏳ A screenshot is already being checked.');
  screenReadings.add(state.matchId);

  let thinking = null;
  try {
    thinking = await reply('🔎 Checking the screenshot...');
    const step = (name) => console.log(`[screen] match #${state.matchId}: ${name}`);
    step('download');
    const res = await fetch(image.url, { signal: AbortSignal.timeout(20_000) });
    const buffer = Buffer.from(await res.arrayBuffer());
    step('duplicate check');

    // La même image ne peut pas valider deux matchs
    const hash = createHash('sha256').update(buffer).digest('hex');
    const { data: used, error: usedError } = await supabase
      .from('runtime_active_matches').select('message_id')
      .eq('players->>screenHash', hash).neq('message_id', state.messageId).limit(1);
    if (usedError) throw new Error(usedError.message);
    if (used?.length) return await thinking.edit('❌ This screenshot was already used for another match.');

    step('Gemini');
    const screen = await analyzeEndScreen(buffer, image.contentType, undefined, { maps: MAP_POOL.map((m) => m.map) });
    step('verification');
    const profiles = await performanceStores.playerStore.getPlayersByDiscordIds([...state.participants], { forceRefresh: true });
    const gameNames = new Map([...state.participants].map((id) => [id, profiles.get(id)?.game_name]));
    // Gardée en mémoire pour découper les portraits (jamais sérialisée)
    Object.defineProperty(screen, 'image', { value: buffer });
    const { winner, problems, assigned } = verifyScreen(screen, state.teams, gameNames, state.primaryMap?.map);
    if (!winner) {
      return await thinking.edit({
        content: `❌ Screenshot refused:\n${problems.map((p) => `• ${p}`).join('\n')}\nSend another one, or ask the staff.`,
        allowedMentions: { parse: [] }
      });
    }

    const original = await antiWintrade.findRecycledScreen(supabase, {
      matchId: state.matchId,
      players: screen.players,
      pending: [...activeMatches.values()]
        .filter((other) => other.claim?.screen)
        .map((other) => ({ matchId: other.matchId, players: other.claim.screen.players }))
    });
    if (original) {
      await sendLogMessage(`🕵️ Match #${state.matchId}: <@${message.author.id}> sent the stats of match #${original}.`);
      return await thinking.edit('❌ These stats already belong to another match. Send the end screen of this game, or ask the staff.');
    }

    if (state.claim || state.resolved) return await thinking.edit('This match already has a verified result.');
    state.screenHash = hash;
    await thinking.edit(await resultContest.open(state, { winner, userId: message.author.id, screen, assigned, postedAt: message.createdTimestamp }));
  } catch (err) {
    errorLog('Screenshot check failed:', err?.message || err);
    const text = '❌ The check failed, send the screenshot again in a minute.';
    await (thinking ? thinking.edit(text) : reply(text)).catch(() => null);
  } finally {
    screenReadings.delete(state.matchId);
  }
}

// Séries de victoires des gagnants (à partir de 3) et records
async function announceWinStreaks(channel, winnerIds) {
  const { data, error } = await supabase.from('players')
    .select('discord_id::text,win_streak,best_win_streak').in('discord_id', winnerIds);
  if (error) return errorLog('Win streaks unavailable:', error.message);
  const lines = (data || []).filter((p) => p.win_streak >= 3)
    .map((p) => `🔥 <@${p.discord_id}>: ${p.win_streak} wins in a row${p.win_streak >= p.best_win_streak ? ' (personal best!)' : ''}`);
  if (lines.length) await channel.send({ content: lines.join('\n'), allowedMentions: { parse: [] } });
}

// Stats de la capture : enregistrées puis notées, sans effet sur les AP
async function publishMatchRatings(state, screen, assigned, winner) {
  const sideOf = new Map(['blue', 'red'].flatMap((side) => state.teams[side].map((p) => [p.discordId, side])));
  const players = screen.players.map((column, i) => ({ ...column, discordId: assigned[i], won: sideOf.get(assigned[i]) === winner }));
  const rated = await athRating.recordMatch(supabase, {
    matchId: state.matchId,
    mode: state.primaryMap?.mode || screen.gameMode,
    map: state.primaryMap?.map || screen.mapName,
    players
  });
  const channel = client.channels.cache.get(state.channelId) || (await client.channels.fetch(state.channelId).catch(() => null));
  if (!channel?.isTextBased()) return;
  const ranked = [...rated].sort((a, b) => b.rating - a.rating);
  const lines = ranked.map((p, i) =>
    `${i === 0 ? '🏅' : '▫️'} **${p.rating.toFixed(1)}** <@${p.discordId}> (${p.brawler}) ${p.kills ?? '?'}/${p.deaths ?? '?'}`);
  const note = rated[0].provisional ? '\n_Provisional ratings: still learning this game mode._' : '';
  const components = await athPortraits.save(supabase, state.matchId, screen.image, screen.portraitBoxes, players)
    .catch((err) => { errorLog('Portraits not saved:', err?.message || err); return []; });
  const text = { components, content: `**Match #${state.matchId} performance**\n${lines.join('\n')}${note}`, allowedMentions: { parse: [] } };
  try {
    const profiles = await performanceStores.playerStore.getPlayersByDiscordIds(ranked.map((p) => p.discordId), { forceRefresh: false });
    const results = await Promise.all(ranked.map(async (p) => ({
      name: (await buildCardPlayer(channel.guild, p.discordId, profiles)).name,
      brawler: p.brawler, rating: p.rating, kills: p.kills ?? null, deaths: p.deaths ?? null,
      team: sideOf.get(p.discordId), won: sideOf.get(p.discordId) === winner
    })));
    const image = await renderResultsCard({
      matchId: state.matchId, mode: state.primaryMap?.mode || screen.gameMode, map: state.primaryMap?.map || screen.mapName,
      provisional: rated[0].provisional, results
    });
    await channel.send({ files: [{ attachment: image, name: 'results.png' }], components });
  } catch (err) {
    // L'image ne doit jamais faire disparaître les notes
    errorLog('Results card failed:', err?.message || err);
    await channel.send(text);
  }

  await announceWinStreaks(channel, state.teams[winner].map((p) => p.discordId));

  // Le MVP (meilleure note du match) gagne de l'Honneur
  const mvp = ranked[0].discordId;
  const { error } = await supabase.rpc('adjust_honor', { p_discord_id: mvp, p_delta: ascension.RULES.mvpHonor });
  if (error) return errorLog('MVP Honor failed:', error.message);
  await applyHonorChange(mvp);
  await channel.send({ content: `🏅 <@${mvp}>: +${ascension.RULES.mvpHonor} Honor (MVP)`, allowedMentions: { parse: [] } });
}

// Fin du délai de contestation sans opposition
async function applyClaim(state, claim) {
  const channel = client.channels.cache.get(state.threadId || state.channelId)
    || (await client.channels.fetch(state.threadId || state.channelId).catch(() => null));
  const reply = async (content) => { await channel?.send({ content, allowedMentions: { parse: [] } }); };
  if (await resolveFromScreen(state, claim.winner, claim.userId, reply)) {
    runInBackground('Match ratings', () => publishMatchRatings(state, claim.screen, claim.assigned, claim.winner));
  }
}

// Applique un résultat une seule fois (le timeout partage le même verrou)
async function resolveFromScreen(state, winner, userId, reply) {
  if (activeMatches.get(state.matchId) !== state || state.resolved || matchResolutionLocks.has(state.messageId)) {
    await reply('This match is already closed or being validated.').catch(() => null);
    return;
  }
  matchResolutionLocks.add(state.messageId);
  try {
    const summary = await finalizeMatchOutcome(state, winner, userId, client);
    if (summary) await sendLogMessage([`✅ Match #${state.matchId} finished`, summary.text].join('\n'));
    return Boolean(summary);
  } finally {
    matchResolutionLocks.delete(state.messageId);
  }
}

// Secours quand la capture est refusée : admin qui n'a PAS joué le match
// !unbanpl @joueur : retire le bannissement de file (ex. après un dodge) — admins PL uniquement
async function handleUnbanPlCommand(message) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!hasPLAdminAccess(message)) return;
  const target = message.mentions.users.first();
  if (!target) return reply('Usage: `!unbanpl @player`');
  const wasBanned = getPLBanRemainingMs(target.id) > 0;
  await removeRuntimePlBan(target.id);
  return reply(wasBanned
    ? `✅ <@${target.id}> can join the queue again.`
    : `ℹ️ <@${target.id}> was not banned from the queue.`);
}

// !unlocknoshow @joueur : lève le verrou de file (no-show ou dodge) avant la fin de noShowLockMin
async function handleUnlockNoShowCommand(message) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!hasPLAdminAccess(message)) return;
  const target = message.mentions.users.first();
  if (!target) return reply('Usage: `!unlocknoshow @player`');
  const wasLocked = getQueueLockRemainingMs(target.id) > 0;
  dodgeQueueLocks.delete(target.id);
  const { error } = await supabase.from('players').update({ locked_until: null }).eq('discord_id', target.id);
  if (error) {
    warn('Unable to clear queue lock:', error.message);
    return reply('❌ Unable to remove the lock right now.');
  }
  performanceStores.playerStore.invalidatePlayer(target.id);
  return reply(wasLocked
    ? `✅ Lock removed for <@${target.id}>, they can join the queue again.`
    : `ℹ️ <@${target.id}> had no active lock (the lock is cleared anyway).`);
}

// !report [match] : redonne le bouton de signalement (par défaut le dernier match joué, 24 h)
async function handleReportCommand(message, args) {
  const reply = (payload) => message.reply({ ...payload, allowedMentions: { parse: [], repliedUser: false } });
  let matchId = Number(String(args[0] || '').replace('#', ''));
  if (!matchId) {
    const { data, error } = await supabase.from('matches')
      .select('id,team1_ids::text,team2_ids::text')
      .in('status', ['completed', 'cancelled'])
      .gte('completed_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      .order('completed_at', { ascending: false })
      .limit(200);
    if (error) return reply({ content: '❌ Unable to read your matches.' });
    const own = new RegExp(`\\b${message.author.id}\\b`);
    matchId = data?.find((m) => own.test(`${m.team1_ids} ${m.team2_ids}`))?.id;
  }
  if (!matchId) return reply({ content: 'No finished match in the last 24 h. You can also use `!report <match>`.' });
  return reply({
    content: `Match #${matchId}: click to report a player. You need proof.`,
    components: ascensionUi.cancelledPrompt(matchId).components
  });
}

// !brawler <match> <nom> [@joueur] : corrige un brawler mal lu et recalcule les notes (aucun effet sur les AP)
async function handleBrawlerFixCommand(message, args) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  const usage = 'Usage: `!brawler <match> <brawler>` (staff: add `@player`)';
  const matchId = Number(String(args[0] || '').replace('#', ''));
  const name = args.slice(1).filter((a) => !a.startsWith('<@')).join(' ');
  const brawler = require('./draft').resolveBrawler(name);
  if (!matchId || !name) return reply(usage);
  if (!brawler) return reply(`❌ Unknown brawler: ${name.slice(0, 30)}`);
  const target = message.mentions.users.first()?.id || message.author.id;
  if (target !== message.author.id && !hasPLAdminAccess(message)) return reply('Only the staff can fix another player.');

  return reply(await correctBrawler(matchId, target, brawler, message.author.id));
}

// Remplace l'image d'une carte de résultats après une correction
async function redrawResultsCard(channel, matchId, messageId) {
  const [stats, match] = await Promise.all([
    supabase.from('ath_match_stats').select('discord_id::text,mode,map,brawler,won,kills,deaths,rating').eq('match_id', matchId),
    supabase.from('matches').select('team1_ids::text,team2_ids::text').eq('id', matchId).single()
  ]);
  if (stats.error || match.error) throw new Error((stats.error || match.error).message);
  const blue = new Set(antiWintrade.idList(match.data.team1_ids).map(String));
  const profiles = await performanceStores.playerStore.getPlayersByDiscordIds(stats.data.map((r) => r.discord_id), { forceRefresh: false });
  const results = await Promise.all(stats.data.map(async (r) => ({
    name: (await buildCardPlayer(channel.guild, r.discord_id, profiles)).name,
    brawler: r.brawler, rating: Number(r.rating), kills: r.kills, deaths: r.deaths,
    team: blue.has(r.discord_id) ? 'blue' : 'red', won: r.won
  })));
  const image = await renderResultsCard({ matchId, mode: stats.data[0].mode, map: stats.data[0].map, results });
  const message = await channel.messages.fetch(messageId);
  await message.edit({ files: [{ attachment: image, name: 'results.png' }], attachments: [] });
}

// Corrige un brawler, recalcule les notes du match et garde le portrait comme exemple validé
async function correctBrawler(matchId, target, name, byId) {
  const brawler = require('./draft').resolveBrawler(name);
  if (!brawler) return `❌ Unknown brawler: ${String(name).slice(0, 30)}`;
  const { data: rows, error } = await supabase.from('ath_match_stats')
    .select('discord_id::text,mode,map,brawler,won,star_player,kills,deaths,damage,damage_taken,healing,objective')
    .eq('match_id', matchId);
  if (error) return ('❌ Unable to read this match.');
  if (!rows?.some((r) => r.discord_id === target)) return ('No stats for this player in this match.');

  try {
    const rated = await athRating.recordMatch(supabase, {
      matchId,
      mode: rows[0].mode,
      map: rows[0].map,
      players: rows.map((r) => ({
        discordId: r.discord_id, brawler: r.discord_id === target ? brawler : r.brawler, won: r.won,
        starPlayer: r.star_player, kills: r.kills, deaths: r.deaths, damage: r.damage,
        damageTaken: r.damage_taken, healing: r.healing, objective: r.objective
      }))
    });
    const lines = [...rated].sort((a, b) => b.rating - a.rating)
      .map((p) => `**${p.rating.toFixed(1)}** <@${p.discordId}> (${p.brawler})`);
    await supabase.from('ath_portraits').update({ brawler, verified_by: byId }).eq('match_id', matchId).eq('discord_id', target);
    return (`✅ Match #${matchId} updated\n${lines.join('\n')}`);
  } catch (err) {
    errorLog('Brawler fix failed:', err?.message || err);
    return ('❌ Unable to save the correction.');
  }
}

// !unstuck @joueur : libère un joueur bloqué (« déjà en match » / draft) sans toucher aux matchs en cours
async function handleUnstuckCommand(message) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!hasPLAdminAccess(message)) return;
  const target = message.mentions.users.first();
  if (!target) return reply('Usage: `!unstuck @player`');
  const id = target.id;
  const wasDrafting = draftingPlayers.delete(id);
  let cleared = 0;
  for (const [messageId, record] of [...runtimeActiveMatchesCache.entries()]) {
    if (record?.status !== 'pending') continue;
    const ids = Array.isArray(record.players) ? record.players
      : Array.isArray(record?.players?.ids) ? record.players.ids : [];
    if (!ids.includes(id)) continue;
    // Un match réellement en cours n'est jamais annulé ici
    if ([...activeMatches.values()].some((s) => s.messageId === messageId)) continue;
    await updateRuntimeActiveMatchStatus(messageId, 'timeout');
    runtimeActiveMatchesCache.delete(messageId);
    cleared += 1;
  }
  return reply(`✅ <@${id}> unstuck${wasDrafting ? ' (draft)' : ''}${cleared ? `, ${cleared} stale match(es) closed` : ''}. Re-queue them now.`);
}

async function handleForceResult(message, args) {
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
  if (!hasPLAdminAccess(message)) return;
  const abusive = args.at(-1)?.toLowerCase() === 'abusive';
  if (abusive) args = args.slice(0, -1);
  const winner = args.at(-1)?.toLowerCase();
  const state = args.length > 1
    ? activeMatches.get(Number(args[0]))
    : [...activeMatches.values()].find((s) => s.threadId === message.channel.id);
  if (!state || !['blue', 'red'].includes(winner)) return reply('Usage: `!forceresult [matchId] blue|red [abusive]`');
  if (state.participants.has(message.author.id)) return reply('❌ You played this match: ask another admin.');
  const contester = state.claim?.disputedBy;
  // « abusive » n'a de sens que si la contestation est rejetée
  if (abusive && (!contester || winner !== state.claim.winner)) {
    return reply('❌ `abusive` only applies when you keep the contested result.');
  }
  await reply(`✅ Match #${state.matchId}: ${winner} win forced.`);
  const applied = await resolveFromScreen(state, winner, message.author.id, reply);
  if (!applied || !abusive) return;
  const { error } = await supabase.rpc('adjust_honor', { p_discord_id: contester, p_delta: -ABUSIVE_CONTEST_HONOR });
  if (error) return reply('⚠️ Result applied, but the Honor penalty failed.');
  await applyHonorChange(contester);
  await reply(`⚖️ <@${contester}>: -${ABUSIVE_CONTEST_HONOR} Honor (abusive contest).`);
}

async function startUnifiedBot() {
  if (botStarted) {
    warn('startUnifiedBot() called but the client is already running.');
    return client;
  }

  botStarted = true;

  try {
    await verifySupabaseConnection();
  } catch (err) {
    botStarted = false;
    throw err;
  }

  client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.DirectMessages
    ],
    partials: [Partials.Channel, Partials.Message, Partials.GuildMember, Partials.User]
  });

  predictions.initPredictionContext({
    client,
    guildId: DISCORD_GUILD_ID,
    supabase: createSupabaseClient(),
    localizeText,
    log,
    warn,
    error: errorLog
  });

  client.once(Events.ClientReady, (readyClient) => {
    onReady(readyClient).catch((err) => {
      errorLog('[onReady] CRASH NON GÉRÉ:', err?.message || err, err?.stack || '');
    });
  });
  client.on(Events.MessageCreate, handleMessage);
  client.on(Events.GuildMemberAdd, handleGuildMemberAdd);
  client.on(Events.InteractionCreate, handleInteraction);
  client.on(Events.Error, (err) => errorLog('Discord client error:', err));
  client.on(Events.Warn, (msg) => warn('Discord warning:', msg));
  registration.attach({ client, supabase, log, warn, errorLog });
  prescup.attach({ client, supabase, log, warn, errorLog });
  testflow.attach({ client, supabase, log, warn, errorLog });
  tournament.attach({ client, supabase, log, warn, errorLog, onFinal: sendPointsPreview });
  sandbox.attach({ client, supabase, errorLog });
  screentest.attach(client, errorLog);
  pltest.attach(client, errorLog, {
    assignRandomTeams: ascension.autoDraft,
    computePlRatings,
    kFactor: getKFactorForBestOf(DEFAULT_MATCH_BEST_OF),
    bestOf: DEFAULT_MATCH_BEST_OF
  });
  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith('vp:apply:')) return;
    handleApplyPointsButton(interaction).catch((err) => errorLog('Bouton Appliquer:', err));
  });
  roles.attachStartup(client, { log, warn });

  try {
    await client.login(DISCORD_BOT_TOKEN);
    log('Discord login successful.');
  } catch (err) {
    botStarted = false;
    errorLog('Failed to login to Discord:', err);
    throw err;
  }

  return client;
}

module.exports = { startUnifiedBot };
