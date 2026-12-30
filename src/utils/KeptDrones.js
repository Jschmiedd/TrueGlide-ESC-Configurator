// TrueGlide (v38): the ESC settings of a drone kept in this browser, to set them
// offline later without looking for a file. One entry per flight controller
// (same unique ID), at most MAX_DRONES.

export const MAX_DRONES = 10;
const KEY = 'trueglide-esc-drones';

function readAll(storage) {
  try {
    const drones = JSON.parse(storage.getItem(KEY));
    if(Array.isArray(drones)) {
      return drones.filter((drone) => drone && typeof drone.uid === 'string' && typeof drone.date === 'string' &&
        typeof drone.board === 'string' && drone.backup && Array.isArray(drone.backup.escs));
    }
  } catch(e) {
    // Unreadable: nothing kept
  }

  return [];
}

// The browser may refuse to store (private window, full): nothing is kept then
function writeAll(drones, storage) {
  try {
    storage.setItem(KEY, JSON.stringify(drones));
  } catch(e) {
    return false;
  }

  return true;
}

/**
 * The kept drones, the latest first.
 *
 * @returns {Array<object>}
 */
export function listDrones(storage = globalThis.localStorage) {
  return readAll(storage).sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * @param {string} uid
 * @returns {object|null}
 */
export function findDrone(uid, storage = globalThis.localStorage) {
  return readAll(storage).find((drone) => drone.uid === uid) || null;
}

/**
 * Keeps the ESCs of a drone: replaces the entry of the same flight
 * controller, else takes a free place. Returns false when all places are
 * taken by other drones, or when the browser cannot store.
 *
 * @param {object} drone { uid, name, board, backup }
 * @returns {boolean}
 */
export function keepDrone(drone, storage = globalThis.localStorage) {
  const drones = readAll(storage).filter((item) => item.uid !== drone.uid);
  if(drones.length >= MAX_DRONES) {
    return false;
  }

  drones.push({
    ...drone,
    date: drone.backup.date,
  });

  return writeAll(drones, storage);
}

/**
 * @param {string} uid
 */
export function removeDrone(uid, storage = globalThis.localStorage) {
  writeAll(readAll(storage).filter((drone) => drone.uid !== uid), storage);
}

/**
 * v46 (E5) : drone récolté avant le format actuel de l'identifiant de la carte
 * (24 chiffres). L'ancien format pouvait être le même pour deux cartes : ce
 * drone n'est jamais relié à une carte, rien ne peut donc lui être envoyé.
 *
 * @param {object} drone
 * @returns {boolean}
 */
export function isOldFormat(drone) {
  return !/^[0-9a-f]{24}$/.test(drone.uid);
}

/**
 * L'identifiant de cette carte dans l'ancien format (v44 et avant).
 *
 * @param {Array<number>} words
 * @returns {string}
 */
export function oldUid(words) {
  return `0${words.map((word) => word.toString(16)).join('')}`;
}

/**
 * Name shown for a kept drone: its name, then its flight controller.
 *
 * @param {object} drone
 * @returns {string}
 */
export function droneLabel(drone) {
  if(drone.name) {
    return `${drone.name} (${drone.board})`;
  }

  return drone.board;
}
