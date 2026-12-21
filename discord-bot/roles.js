'use strict';

// Rôles du tournoi. Sécurité : le bot ne supprime QUE les rôles d'équipe qu'il a créés
// (table team_roles, identifiés par id). Le rôle « tournament ping » n'est jamais supprimé.
const { Events } = require('discord.js');

const TP_NAME = 'tournament ping';

async function findTournamentPingRole(guild) {
  const roles = await guild.roles.fetch();
  return roles.find((r) => r.name === TP_NAME) ?? null;
}

async function ensureTournamentPingRole(guild) {
  const existing = await findTournamentPingRole(guild);
  if (existing) return existing;
  return guild.roles.create({ name: TP_NAME, mentionable: true, reason: 'Prissme: rôle de ping du tournoi' });
}

async function ensureTeamRole(guild, sb, row) {
  const { data, error } = await sb
    .from('team_roles')
    .select('role_id')
    .eq('guild_id', guild.id)
    .eq('team_key', row.team_key)
    .maybeSingle();
  if (error) throw error;
  if (data) {
    const existing = await guild.roles.fetch(data.role_id).catch(() => null);
    if (existing) return existing;
  }

  const role = await guild.roles.create({
    name: row.team_name.slice(0, 100),
    mentionable: false,
    reason: `Prissme: équipe inscrite (${row.team_name})`
  });
  // Tout en bas de la hiérarchie (juste au-dessus de @everyone). Échoue si le bot est trop bas.
  await role.setPosition(1).catch(() => {});

  const { error: upsertError } = await sb
    .from('team_roles')
    .upsert({ guild_id: guild.id, team_key: row.team_key, role_id: role.id }, { onConflict: 'guild_id,team_key' });
  if (upsertError) throw upsertError;
  return role;
}

// Équipe validée : rôle équipe + rôle tournament ping pour tous ses membres (titulaires, subs, coach, manager).
async function onTeamValidated(guild, sb, row) {
  const tournamentRole = await ensureTournamentPingRole(guild);
  const teamRole = await ensureTeamRole(guild, sb, row);
  const ids = [...new Set([...row.player_ids, ...(row.sub_ids || []), row.coach_id, row.manager_id].filter(Boolean))];
  const missing = [];
  for (const id of ids) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) {
      missing.push(id);
      continue;
    }
    await member.roles.add([tournamentRole.id, teamRole.id], 'Prissme: équipe inscrite');
  }
  return { missing };
}

// Équipe retirée (désistement, suppression, purge) : on supprime SON rôle d'équipe, rien d'autre.
async function onTeamWithdrawn(guild, sb, row) {
  const { data, error } = await sb
    .from('team_roles')
    .select('role_id')
    .eq('guild_id', guild.id)
    .eq('team_key', row.team_key)
    .maybeSingle();
  if (error) throw error;
  if (!data) return;

  const role = await guild.roles.fetch(data.role_id).catch(() => null);
  if (role) await role.delete('Prissme: équipe retirée');

  const { error: deleteError } = await sb
    .from('team_roles')
    .delete()
    .eq('guild_id', guild.id)
    .eq('team_key', row.team_key);
  if (deleteError) throw deleteError;
}

// Au démarrage : s'assurer que le rôle tournament ping existe sur chaque serveur.
function attachStartup(client, { log, warn }) {
  const run = async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const role = await ensureTournamentPingRole(guild);
        log(`[Roles] « ${TP_NAME} » prêt sur ${guild.name} (${role.id}).`);
      } catch (err) {
        warn(`[Roles] impossible de préparer « ${TP_NAME} » sur ${guild.name}:`, err?.message || err);
      }
    }
  };
  if (client.isReady()) run();
  else client.once(Events.ClientReady, run);
}

module.exports = {
  TP_NAME,
  findTournamentPingRole,
  ensureTournamentPingRole,
  onTeamValidated,
  onTeamWithdrawn,
  attachStartup
};
