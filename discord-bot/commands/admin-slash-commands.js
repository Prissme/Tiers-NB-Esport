'use strict';

function buildAdminSlashCommands({ localizeText, optionType, adminPermission }) {

  return [
    {
      name: 'addelo',
      description: localizeText({ fr: 'Ajouter de l’Elo à un joueur', en: 'Add Elo to a player' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Nombre d’Elo à ajouter', en: 'Elo amount to add' }),
          type: optionType.Integer,
          required: true,
          min_value: 1,
          max_value: 2000
        }
      ]
    },
    {
      name: 'removeelo',
      description: localizeText({ fr: 'Retirer de l’Elo à un joueur', en: 'Remove Elo from a player' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Nombre d’Elo à retirer', en: 'Elo amount to remove' }),
          type: optionType.Integer,
          required: true,
          min_value: 1,
          max_value: 2000
        }
      ]
    },
    {
      name: 'addpoints',
      description: localizeText({ fr: 'Ajouter des points de tier (joueur, coach ou manager)', en: 'Add tier points (player, coach or manager)' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Nombre de points à ajouter', en: 'Points amount to add' }),
          type: optionType.Integer,
          required: true,
          min_value: 1,
          max_value: 10000
        },
        {
          name: 'role',
          description: localizeText({ fr: 'Type de points (par défaut : joueur)', en: 'Points type (default: player)' }),
          type: optionType.String,
          required: false,
          choices: [
            { name: 'Joueur / Player', value: 'player' },
            { name: 'Coach', value: 'coach' },
            { name: 'Manager', value: 'manager' }
          ]
        }
      ]
    },
    {
      name: 'removepoints',
      description: localizeText({ fr: 'Retirer des points de tier (joueur, coach ou manager)', en: 'Remove tier points (player, coach or manager)' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Nombre de points à retirer', en: 'Points amount to remove' }),
          type: optionType.Integer,
          required: true,
          min_value: 1,
          max_value: 10000
        },
        {
          name: 'role',
          description: localizeText({ fr: 'Type de points (par défaut : joueur)', en: 'Points type (default: player)' }),
          type: optionType.String,
          required: false,
          choices: [
            { name: 'Joueur / Player', value: 'player' },
            { name: 'Coach', value: 'coach' },
            { name: 'Manager', value: 'manager' }
          ]
        }
      ]
    },
    {
      name: 'setws',
      description: localizeText({ fr: 'Définir la winstreak d’un joueur', en: 'Set a player win streak' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'value',
          description: localizeText({ fr: 'Valeur de winstreak', en: 'Win streak value' }),
          type: optionType.Integer,
          required: true,
          min_value: 0,
          max_value: 200
        }
      ]
    },
    {
      name: 'setls',
      description: localizeText({ fr: 'Définir la losestreak d’un joueur', en: 'Set a player lose streak' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'value',
          description: localizeText({ fr: 'Valeur de losestreak', en: 'Lose streak value' }),
          type: optionType.Integer,
          required: true,
          min_value: 0,
          max_value: 200
        }
      ]
    },
    {
      name: 'banpl',
      description: localizeText({ fr: 'Empêcher un joueur d’utiliser !join', en: 'Ban a player from !join' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'duration',
          description: localizeText({ fr: 'Durée (ex: 30m, 2h, 1d)', en: 'Duration (e.g. 30m, 2h, 1d)' }),
          type: optionType.String,
          required: true
        }
      ]
    },
    {
      name: 'unbanpl',
      description: localizeText({ fr: 'Lever le ban !join d’un joueur', en: 'Lift a player’s !join ban' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        }
      ]
    },
    {
      name: 'simulatematch',
      description: localizeText({
        fr: 'Lancer un match complet (6 joueurs) : teams, map, fil, rôle et votes',
        en: 'Launch a full match (6 players): teams, map, thread, role and votes'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'blue1',
          description: localizeText({ fr: 'Équipe bleue - joueur 1', en: 'Blue team - player 1' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'blue2',
          description: localizeText({ fr: 'Équipe bleue - joueur 2', en: 'Blue team - player 2' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'blue3',
          description: localizeText({ fr: 'Équipe bleue - joueur 3', en: 'Blue team - player 3' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'red1',
          description: localizeText({ fr: 'Équipe rouge - joueur 1', en: 'Red team - player 1' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'red2',
          description: localizeText({ fr: 'Équipe rouge - joueur 2', en: 'Red team - player 2' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'red3',
          description: localizeText({ fr: 'Équipe rouge - joueur 3', en: 'Red team - player 3' }),
          type: optionType.User,
          required: true
        }
      ]
    },
    {
      name: 'clearqueue',
      description: localizeText({
        fr: 'Vider entièrement la file d’attente !join (primaire + secondaire)',
        en: 'Completely clear the !join queue (primary + secondary)'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'cancelmatch',
      description: localizeText({ fr: 'Annuler un match PL en cours', en: 'Cancel a running PL match' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'match_id',
          description: localizeText({ fr: 'Identifiant du match', en: 'Match ID' }),
          type: optionType.Integer,
          required: true,
          min_value: 1
        }
      ]
    },
    {
      name: 'sync',
      description: localizeText({ fr: 'Synchroniser les rôles de rang PL', en: 'Synchronize PL rank roles' }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'counters',
      description: 'Liste les counters d\'un brawler',
      dm_permission: false,
      options: [
        {
          name: 'brawler',
          description: 'Nom du brawler',
          type: optionType.String,
          required: true
        }
      ]
    },
    {
      name: 'addplayer',
      description: localizeText({ fr: 'Ajouter le rôle joueur PL', en: 'Add PL player role' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        }
      ]
    },
    {
      name: 'removeplayer',
      description: localizeText({ fr: 'Retirer le rôle joueur PL', en: 'Remove PL player role' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        }
      ]
    },
    {
      name: 'resetelo',
      description: localizeText({ fr: "Réinitialiser l'Elo de tous les joueurs", en: 'Reset every player Elo' }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'addearnings',
      description: localizeText({ fr: 'Ajouter des gains (€) au profil d’un joueur', en: 'Add earnings (€) to a player profile' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Montant à ajouter (peut être négatif pour retirer)', en: 'Amount to add (can be negative to remove)' }),
          type: optionType.Number,
          required: true
        }
      ]
    },
    {
      name: 'changecountry',
      description: localizeText({ fr: 'Changer le pays d’un joueur', en: 'Change a player country' }),
      dm_permission: false,
      // Visible pour tous : la permission est vérifiée dans le bot (admins + rôle dédié)
      default_member_permissions: null,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'country',
          description: localizeText({ fr: 'Nom ou code ISO du pays (ex: France, FR)', en: 'Country name or ISO code (e.g. France, FR)' }),
          type: optionType.String,
          required: true
        }
      ]
    },
    {
      name: 'addgn',
      description: localizeText({ fr: 'Ajouter un Golden Nullser au profil d’un joueur', en: 'Add a Golden Nullser to a player profile' }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'player',
          description: localizeText({ fr: 'Joueur ciblé', en: 'Target player' }),
          type: optionType.User,
          required: true
        },
        {
          name: 'amount',
          description: localizeText({ fr: 'Nombre de Golden Nullser à ajouter (peut être négatif pour retirer)', en: 'Number of Golden Nullser to add (can be negative to remove)' }),
          type: optionType.Integer,
          required: false
        }
      ]
    },
    {
      name: 'disablepl',
      description: localizeText({
        fr: 'Désactive l’attribution automatique des rôles de rang PL et les commandes PL (elo, ranks, leaderboard)',
        en: 'Disables automatic PL rank roles and PL commands (elo, ranks, leaderboard)'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'enablepl',
      description: localizeText({
        fr: 'Réactive l’attribution automatique des rôles de rang PL et les commandes PL',
        en: 'Re-enables automatic PL rank roles and PL commands'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'welcometest',
      description: localizeText({
        fr: 'T’envoie le message de bienvenue en privé (test)',
        en: 'Sends you the welcome DM (test)'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission
    },
    {
      name: 'checkteams',
      description: localizeText({
        fr: 'Analyse les équipes inscrites du salon : tier moyen et prompt pour le bracket',
        en: 'Analyzes registered teams in this channel: average tier and bracket prompt'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'tournoi',
          description: localizeText({ fr: 'Nom du tournoi (pour le prompt)', en: 'Tournament name (for the prompt)' }),
          type: optionType.String,
          required: false
        }
      ]
    },
    {
      name: 'validatetournament',
      description: localizeText({
        fr: 'Applique un tournoi : points, achievements, winstreaks et W/L (aperçu sans confirm)',
        en: 'Applies a tournament: points, achievements, winstreaks and W/L (preview without confirm)'
      }),
      dm_permission: false,
      default_member_permissions: adminPermission,
      options: [
        {
          name: 'tournoi',
          description: localizeText({ fr: 'Nom du tournoi', en: 'Tournament name' }),
          type: optionType.String,
          required: true
        },
        {
          name: 'json',
          description: localizeText({ fr: 'JSON des 15 matchs ({"matches": [...]})', en: 'JSON of the 15 matches ({"matches": [...]})' }),
          type: optionType.String,
          required: true
        },
        {
          name: 'confirm',
          description: localizeText({ fr: 'Appliquer réellement (sinon aperçu)', en: 'Actually apply (otherwise preview)' }),
          type: optionType.Boolean,
          required: false
        }
      ]
    }
  ];

}

module.exports = { buildAdminSlashCommands };
