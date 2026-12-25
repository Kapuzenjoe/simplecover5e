import { clearCoverDebug } from "../canvas/debug.mjs";
import { MODULE_ID, SETTING_KEYS, COVER } from "../config.mjs";
import { log } from "../utils.mjs";

/**
 * @import { ActorCoverStates, CoverLevel, CoverRemovalScope } from "../_types.mjs";
 */

const clearCoverSemaphore = new foundry.utils.Semaphore(1);

/**
 * Clear module-managed system cover effects for the configured scope, serialized to avoid duplicate deletions.
 * @param {Combat|null} combat The active combat, if any.
 * @returns {Promise<void>} Resolves when the batch delete operation has settled.
 */
export function clearSystemCoverEffects(combat) {
  return clearCoverSemaphore.add(_clearSystemCoverEffects, combat);
}

/* -------------------------------------------- */

/**
 * Delete module-managed system cover effects for the configured scope.
 * @param {Combat|null} combat The active combat, if any.
 * @returns {Promise<void>}
 */
async function _clearSystemCoverEffects(combat) {
  try {
    const scope = game.settings.get(MODULE_ID, SETTING_KEYS.COVER_SCOPE);
    const targets = resolveTokensForScope(combat, scope);
    const systemCoverEffects = getSystemCoverEffects();
    const operations = [];
    const seen = new Set();

    for ( const { actor } of targets ) {
      if ( !actor || seen.has(actor.uuid) ) continue;
      seen.add(actor.uuid);
      const ids = [];
      for ( const { statusId, effectId } of systemCoverEffects ) {
        if ( !effectId ) continue;
        if ( actor.statuses?.has?.(statusId) && actor.appliedEffects?.some(e => e.id === effectId) ) {
          ids.push(effectId);
        }
      }
      if ( ids.length ) {
        operations.push({ ids, action: "delete", documentName: "ActiveEffect", parent: actor });
      }
    }

    if ( operations.length ) await foundry.documents.modifyBatch(operations);

    if ( game.settings.get(MODULE_ID, SETTING_KEYS.DEBUG) ) clearCoverDebug();
  } catch (err) {
    log("clear cover effects", { extras: [err] });
  }
}

/* -------------------------------------------- */

/**
 * Determine the highest active embedded cover state on an actor.
 * @param {Actor5e} actor The actor to evaluate.
 * @returns {ActorCoverStates} The resolved cover states.
 */
export function getActorCoverStates(actor) {
  const effects = actor?.appliedEffects ?? [];
  const systemCoverEffects = getSystemCoverEffects();
  const effectBonus = actor?.overrides?.system?.attributes?.ac?.cover ?? 0;

  let embeddedCover = "none";
  if ( effectBonus >= COVER.BONUS.threeQuarters ) embeddedCover = "threeQuarters";
  else if ( effectBonus >= COVER.BONUS.half ) embeddedCover = "half";

  for ( const effect of effects ) {
    const isSystemEffect = systemCoverEffects.some(({ effectId }) => effect.id === effectId);
    if ( isSystemEffect ) continue;

    const statuses = effect?.statuses;
    if ( !statuses?.has ) continue;

    if ( statuses.has(COVER.IDS.total) ) {
      embeddedCover = "total";
      break;
    }
    if ( statuses.has(COVER.IDS.threeQuarters) && (COVER.ORDER[embeddedCover] < COVER.ORDER.threeQuarters) ) {
      embeddedCover = "threeQuarters";
    }
    if ( statuses.has(COVER.IDS.half) && (COVER.ORDER[embeddedCover] < COVER.ORDER.half) ) {
      embeddedCover = "half";
    }
  }

  return { embeddedCover };
}

/* -------------------------------------------- */

/**
 * Resolve the system cover status effects provided by dnd5e.
 * @returns {{ statusId: string, effectId: string|null }[]} The available system cover effects.
 */
function getSystemCoverEffects() {
  return [COVER.IDS.total, COVER.IDS.threeQuarters, COVER.IDS.half].map(statusId => ({
    statusId,
    effectId: CONFIG.statusEffects[statusId]._id
  }));
}

/* -------------------------------------------- */

/**
 * Handle the GM-side query used to synchronize a dnd5e cover status.
 * @param {{ actorUuid?: string, cover?: CoverLevel }|null|undefined} data The query payload.
 * @returns {Promise<{ ok: boolean, reason?: string }>} The query result.
 */
export async function onSetCoverStatus(data) {
  try {
    if ( !game.user.isGM ) return { ok: false, reason: "not-gm" };
    const { actorUuid, cover = "none" } = data ?? {};
    if ( !COVER.KEYS.includes(cover) ) return { ok: false, reason: "invalid-cover" };

    const actor = await fromUuid(actorUuid);
    if ( !(actor instanceof Actor) ) {
      log("setCoverStatus: actor not found for uuid", { extras: [actorUuid] });
      return { ok: false, reason: "no-actor" };
    }

    await _applyCoverStatus(actor, cover);
    return { ok: true };
  } catch (err) {
    log("query setCoverStatus failed:", { extras: [err, data] });
    return { ok: false, reason: "exception" };
  }
}

/* -------------------------------------------- */

/**
 * Request the active GM to synchronize the visible dnd5e cover status on an actor.
 * @param {string} actorUuid The UUID of the actor to update.
 * @param {CoverLevel} cover The desired cover level.
 * @returns {Promise<boolean>} True if the GM handled the request successfully.
 */
export async function setCoverStatusViaGM(actorUuid, cover) {
  if ( game.user.isGM ) {
    try {
      if ( !COVER.KEYS.includes(cover) ) return false;
      const actor = await fromUuid(actorUuid);
      if ( !actor ) return false;
      await _applyCoverStatus(actor, cover);
      return true;
    } catch (e) {
      log("set cover status failed:", { extras: [e] });
      return false;
    }
  }

  const gm = game.users.activeGM;
  if ( !gm ) { log("no active GM"); return false; }

  try {
    const res = await gm.query(`${MODULE_ID}.setCoverStatus`, { actorUuid, cover }, { timeout: 8000 });
    return !!res?.ok;
  } catch (e) {
    log("GM query failed:", { extras: [e] });
    return false;
  }
}

/* -------------------------------------------- */

const coverStatusSemaphores = new Map();

/**
 * Apply a cover status directly on the current client, serialized per actor to avoid concurrent writes.
 * Requires the caller to have write permission on the actor.
 * @param {Actor5e} actor The actor to update.
 * @param {CoverLevel} cover The desired cover level.
 * @returns {Promise<void>}
 */
async function _applyCoverStatus(actor, cover) {
  let semaphore = coverStatusSemaphores.get(actor.uuid);
  if ( !semaphore ) {
    semaphore = new foundry.utils.Semaphore(1);
    coverStatusSemaphores.set(actor.uuid, semaphore);
  }
  try {
    return await semaphore.add(_toggleCoverStatus, actor, cover);
  } finally {
    if ( (semaphore.active === 0) && (semaphore.remaining === 0) ) coverStatusSemaphores.delete(actor.uuid);
  }
}

/* -------------------------------------------- */

/**
 * Toggle an actor's cover status effect to the desired cover level.
 * @param {Actor5e} actor The actor to update.
 * @param {CoverLevel} cover The desired cover level.
 * @returns {Promise<void>}
 */
async function _toggleCoverStatus(actor, cover) {
  const desiredStatusId = COVER.IDS[cover];

  const staleIds = getSystemCoverEffects()
    .filter(({ statusId, effectId }) => (statusId !== desiredStatusId) && actor.effects.has(effectId))
    .map(({ effectId }) => effectId);
  if ( staleIds.length ) await actor.deleteEmbeddedDocuments("ActiveEffect", staleIds);

  if ( desiredStatusId && !actor.statuses.has(desiredStatusId) ) {
    await actor.toggleStatusEffect(desiredStatusId, { active: true, overlay: false });
  }
}

/* -------------------------------------------- */

/**
 * Check whether a token or actor has a player owner.
 * @param {{ token?: Token5e, actor?: Actor5e }} data The token and actor pair to evaluate.
 * @returns {boolean} True if the token or actor has a player owner.
 */
function isPlayerOwned({ token, actor }) {
  if ( token?.hasPlayerOwner !== undefined ) return token.hasPlayerOwner;
  return !!actor?.hasPlayerOwner;
}

/* -------------------------------------------- */

/**
 * Resolve token/actor pairs for a cover update scope.
 * Supported scopes: "all", "combatants", and "players" (player-owned combatants).
 * @param {Combat|null} combat The active combat, if any.
 * @param {CoverRemovalScope} scope The selection scope.
 * @returns {{ token: TokenDocument5e|null, actor: Actor5e|null }[]} The resolved token and actor pairs.
 */
function resolveTokensForScope(combat, scope) {
  const combatScene =
    combat?.combatants?.find(c => c?.token?.parent)?.token?.parent
    ?? combat?.scene
    ?? null;
  const scene = combatScene ?? canvas?.scene;

  let targets = [];

  if ( scope === "combatants" ) {
    const turns = combat?.turns ?? [];
    for ( const c of turns ) {
      const tokenDoc =
        c?.token
        ?? scene?.tokens?.get?.(c?.tokenId)
        ?? null;

      targets.push({ actor: c?.actor ?? tokenDoc?.actor ?? null, token: tokenDoc });
    }
  } else {
    const tokenDocs = scene?.tokens?.contents ?? [];
    for ( const td of tokenDocs ) {
      targets.push({ actor: td?.actor ?? null, token: td });
    }
  }

  if ( scope === "players" ) {
    targets = targets.filter(isPlayerOwned);
  }
  return targets;
}
