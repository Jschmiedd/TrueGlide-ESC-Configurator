// TrueGlide (v43): changes prepared offline for the ESCs of a kept drone, as
// TrueGlide Configurator prepares the changes of a flight controller. The
// harvest (the ESCs as read) stays as it is; the prepared settings of each
// ESC are kept apart until they are sent to the same ESCs.
import Rtttl from 'bluejay-rtttl-parse';

import {
  ROTATION_KEYS,
  formatSettingValue,
  getRestoredSettings,
  getSettingChanges,
  getWritableChanges,
  isSameValue,
} from './SettingsBackup';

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

/**
 * v46 (E1) : les changements préparés qui ne partiront pas, avec la raison :
 * « rotation » (le sens n'est jamais écrit depuis une préparation) ou « range »
 * (valeur hors des limites de l'écran).
 *
 * @param {object} drone
 * @returns {Array<object>}
 */
function getUnsendable(drone) {
  return getPreparedChanges(drone).flatMap((change) => {
    if(ROTATION_KEYS.includes(change.name)) {
      return [{
        ...change,
        reason: 'rotation',
      }];
    }

    const harvest = drone.backup.escs.find((esc) => esc.index === change.index);
    const settings = getRestoredSettings(harvest, withPrepared(drone));
    if(!settings || !isSameValue(settings[change.name], change.rawAfter)) {
      return [{
        ...change,
        reason: 'range',
      }];
    }

    return [];
  });
}

/**
 * v46 (N1) : sens, mode 3D ou mode voiture d'un ESC différents de la récolte :
 * après une coupure, le firmware a pu remettre ses valeurs d'usine. Une valeur
 * préparée par le pilote et déjà dans l'ESC n'est pas un écart.
 *
 * @param {object|null} drone
 * @param {Array<object>} escs ESC lus, avec les réglages de l'ESC
 * @returns {Array<object>} before : la récolte, after : l'ESC
 */
function getRotationDifferences(drone, escs) {
  if(!drone || !drone.backup || !Array.isArray(drone.backup.escs)) {
    return [];
  }

  return drone.backup.escs.flatMap((harvest) => {
    const esc = escs.find((item) => item && item.index === harvest.index);
    if(!esc || !esc.settings || !harvest.settings) {
      return [];
    }

    const prepared = getPreparedSettings(drone, harvest.index) || {};
    const read = Object.fromEntries(ROTATION_KEYS
      .filter((key) => harvest.settings[key] !== undefined && esc.settings[key] !== undefined)
      .filter((key) => prepared[key] === undefined || isSameValue(prepared[key], harvest.settings[key]) ||
        !isSameValue(prepared[key], esc.settings[key]))
      .map((key) => [key, esc.settings[key]]));

    return getSettingChanges(harvest, harvest.settings, read).map((change) => ({
      ...change,
      index: harvest.index,
    }));
  });
}

/**
 * v46 (N1) : réglages relus d'un ESC pour la récolte, avec le sens d'origine
 * là où l'ESC en a changé : il ne se remplace que par une nouvelle récolte.
 */
function withHarvestRotation(drone, index, settings) {
  const differences = getRotationDifferences(drone, [{
    index,
    settings,
  }]);

  return {
    ...settings,
    ...Object.fromEntries(differences.map((change) => [change.name, change.rawBefore])),
  };
}

/**
 * v46 (E5) : les changements préparés, un texte par ligne, à retaper. Une
 * mélodie est donnée en entier ; sa pause (STARTUP_MELODY_WAIT_MS) se calcule
 * toute seule.
 *
 * @param {object} drone
 * @param {Function} t textes de l'écran (common)
 * @returns {Array<string>}
 */
function listPreparedTexts(drone, t) {
  return getPreparedChanges(drone)
    .filter((change) => change.name !== 'STARTUP_MELODY_WAIT_MS')
    .map((change) => {
      if(Array.isArray(change.rawAfter)) {
        let melody = '';
        try {
          melody = Rtttl.fromBluejayStartupMelody(change.rawAfter);
        } catch(e) {
          // Mélodie illisible : seulement « changée »
        }

        return `${t('restorePreviewMelody', {
          index: change.index + 1,
          label: t(change.label),
        })} ${melody}`.trim();
      }

      return t('restorePreviewLine', {
        index: change.index + 1,
        label: t(change.label),
        before: formatSettingValue(change.description, change.rawBefore, t),
        after: formatSettingValue(change.description, change.rawAfter, t),
      });
    });
}

/**
 * v46 (m2) : le drone gardé (récolte et changements préparés) n'est plus celui
 * qui avait été lu, par exemple changé dans un autre onglet.
 *
 * @param {object|null} before
 * @param {object|null} now
 * @returns {boolean}
 */
function isKeptChanged(before, now) {
  const text = (drone) => (drone ? JSON.stringify([drone.backup, drone.prepared || null]) : null);

  return text(before) !== text(now);
}

export {
  countPrepared,
  getPreparedChanges,
  getPreparedSettings,
  getRotationDifferences,
  getUnsendable,
  isKeptChanged,
  listPreparedTexts,
  withHarvestRotation,
  withPrepared,
};
