// TrueGlide (v45, lot II) : the board of the same drone, as TrueGlide
// Configurator keeps it offline in this browser (same site). Read only, to
// remind it in the question before sending to the ESCs: it never allows a
// write. The unique ID of the board stays in the browser.

const KEY = 'trueglide-cartes-hors-ligne';

/**
 * Changes prepared offline for the board of this drone, not sent yet.
 *
 * @param {string} uid unique ID of the flight controller
 * @returns {number|null} null when the board is not kept (or unreadable)
 */
function getFcPending(uid, storage = globalThis.localStorage) {
  if(!uid) {
    return null;
  }

  let state = null;
  try {
    state = JSON.parse(storage.getItem(KEY));
  } catch(e) {
    return null;
  }

  if(!state || !Array.isArray(state.slots)) {
    return null;
  }

  const board = state.slots.find((rec) => rec && rec.carte && rec.carte.uid === uid);
  if(!board) {
    return null;
  }

  const commands = board.simulee && Array.isArray(board.simulee.commandes) ? board.simulee.commandes.length : 0;
  const writes = Array.isArray(board.writes) ? board.writes.length : 0;

  return commands || writes;
}

export {
  getFcPending, 
};

/**
 * v45 (audit D9): the unique ID as shown in the log, which can be copied:
 * its last 4 digits only.
 *
 * @param {string} uid
 * @returns {string}
 */
export function maskUid(uid) {
  const text = String(uid || '');
  return text.length > 4 ? `…${text.slice(-4)}` : '…';
}
