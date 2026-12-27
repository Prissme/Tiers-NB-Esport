'use strict';
// Sérialisation d'un match en cours, pour qu'il survive à un redéploiement.

const toArray = (set) => [...(set || [])];

// Map et Set ne passent pas en JSON : on les convertit en tableaux
function serializeMatch(state) {
  return {
    ...state,
    createdAt: new Date(state.createdAt).toISOString(),
    participants: toArray(state.participants),
    penalizedDodges: toArray(state.penalizedDodges),
    dodgeVotes: [...(state.dodgeVotes || [])].map(([id, voters]) => [id, toArray(voters)]),
    votes: Object.fromEntries(Object.entries(state.votes || {}).map(([key, voters]) => [key, toArray(voters)]))
  };
}

function reviveMatch(data) {
  const votes = data.votes || {};
  return {
    ...data,
    createdAt: new Date(data.createdAt),
    participants: new Set(data.participants),
    penalizedDodges: new Set(data.penalizedDodges),
    dodgeVotes: new Map((data.dodgeVotes || []).map(([id, voters]) => [id, new Set(voters)])),
    votes: { blue: new Set(votes.blue), red: new Set(votes.red), cancel: new Set(votes.cancel) },
    resolved: false
  };
}

module.exports = { serializeMatch, reviveMatch };
