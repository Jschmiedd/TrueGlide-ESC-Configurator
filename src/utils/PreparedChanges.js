// TrueGlide (v43): changes prepared offline for the ESCs of a kept drone, as
// TrueGlide Configurator prepares the changes of a flight controller. The
// harvest (the ESCs as read) stays as it is; the prepared settings of each
// ESC are kept apart until they are sent to the same ESCs.
import { getWritableChanges } from './SettingsBackup';

/**
 * Prepared settings of an ESC of the drone, or null.
 */
function getPreparedSettings(drone, index) {
  const prepared = drone && drone.prepared && Array.isArray(drone.prepared.escs) ? drone.prepared.escs : [];
  const item = prepared.find((esc) => esc && esc.index === index);

  return item && item.settings ? item.settings : null;
}

/**
 * Each prepared change, ESC by ESC: { index, name, label, before, after }
 * (before: the harvest, after: the prepared value).
 *
 * @param {object} drone
 * @returns {Array<object>}
 */
function getPreparedChanges(drone) {
  if(!drone || !drone.backup || !Array.isArray(drone.backup.escs)) {
    return [];
  }

  return drone.backup.escs.flatMap((esc) => {
    const settings = getPreparedSettings(drone, esc.index);
    if(!settings) {
      return [];
    }

    return getWritableChanges(esc, esc.settings, settings).map((change) => ({
      ...change,
      index: esc.index,
    }));
  });
}

/**
 * @param {object} drone
 * @returns {number}
 */
function countPrepared(drone) {
  return getPreparedChanges(drone).length;
}

/**
 * The harvest with the prepared settings of each ESC: what the screen shows
 * offline, and what is sent later.
 *
 * @param {object} drone
 * @returns {object} a settings backup
 */
function withPrepared(drone) {
  return {
    ...drone.backup,
    escs: drone.backup.escs.map((esc) => {
      const settings = getPreparedSettings(drone, esc.index);
      if(!settings) {
        return esc;
      }

      return {
        ...esc,
        settings: {
          ...esc.settings,
          ...settings,
        },
      };
    }),
  };
}

export {
  countPrepared,
  getPreparedChanges,
  getPreparedSettings,
  withPrepared,
};
