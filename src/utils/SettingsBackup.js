/**
 * Settings backup (TrueGlide).
 *
 * Before every flash the settings of the ESCs are saved to a JSON file the
 * user keeps. A file loaded again is only written back to the same number of
 * ESCs, each one at the same position and running the same firmware, version,
 * settings layout and hardware layout. Only the copy kept in memory during a
 * flash may go to another version of the same firmware.
 */
import {
  isErased,
  isFlashBlocked,
  isFlashFailed,
  isLayoutNotDescribed,
} from './helpers/Settings';
import { getSource } from './helpers/General';
import packages from '../../package.json';

const FORMAT = 'trueglide-esc-reglages';
const VERSION = 2;
const READABLE_VERSIONS = [1, 2];

// Values that describe the firmware or the hardware: never written back
const IDENTITY_KEYS = [
  'BOOT_LOADER_REVISION',
  'LAYOUT',
  'LAYOUT_REVISION',
  'MAIN_REVISION',
  'MCU',
  'NAME',
  'SUB_REVISION',
];

// Réglages du sens des moteurs (sens, mode 3D)
const ROTATION_KEYS = ['MOTOR_DIRECTION', 'BIDIRECTIONAL_MODE', 'RC_CAR_REVERSING'];

/**
 * The cell count (optional field « cells ») is only given when the battery
 * read before the ESCs is known and not doubtful. Older versions of this
 * program ignore it: the format version does not change.
 */
function buildBackup(individual, date = new Date(), cells = null) {
  const escs = individual
    // v46 (E4) : les réglages d'un ESC effacé ne sont pas une sauvegarde
    .filter((esc) => esc && esc.settings && !isFlashBlocked(esc) && !isErased(esc))
    .map((esc) => ({
      index: esc.index,
      firmwareName: esc.firmwareName,
      displayName: esc.displayName,
      layoutRevision: esc.layoutRevision,
      settings: { ...esc.settings },
    }));

  const backup = {
    format: FORMAT,
    version: VERSION,
    appVersion: packages.version,
    date: date.toISOString(),
    count: individual.filter((esc) => esc).length,
    escs,
  };
  if(cells) {
    backup.cells = cells;
  }

  return backup;
}

function backupFileName(date = new Date(), cells = null) {
  const pad = (n) => n.toString().padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  let name = `trueglide-esc-reglages_${stamp}`;
  if(cells) {
    name = `${name}_${cells}S`;
  }

  return `${name}.json`;
}

/**
 * Offer the backup as a download. Returns false when the browser cannot do
 * it (nothing is thrown: a missing backup must not block anything else).
 */
function downloadBackup(backup, fileName) {
  try {
    if(typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return false;
    }

    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    return true;
  } catch(e) {
    console.debug('Backup download failed', e);

    return false;
  }
}

function isSavedEsc(saved) {
  return Boolean(saved) &&
    Number.isInteger(saved.index) &&
    typeof saved.firmwareName === 'string' &&
    typeof saved.layoutRevision === 'string' &&
    /^\d+$/.test(saved.layoutRevision) &&
    Boolean(saved.settings) &&
    typeof saved.settings === 'object';
}

/**
 * Throws when the text is not a complete backup made by this program.
 */
function parseBackup(text) {
  const backup = JSON.parse(text);
  if(!backup || backup.format !== FORMAT || !READABLE_VERSIONS.includes(backup.version) ||
    !Array.isArray(backup.escs) || !backup.escs.every(isSavedEsc)) {
    throw new Error('Not a settings backup');
  }

  return backup;
}

/**
 * Number of ESCs the backup was made with. Files of the first version did not
 * keep it: the saved ESCs are counted instead.
 */
function getBackupCount(backup) {
  if(Number.isInteger(backup.count)) {
    return backup.count;
  }

  return backup.escs.length;
}

/**
 * Cell count of the battery the backup was made with, or null for a file
 * that does not hold a valid one (files of v35 and before never do).
 */
function getBackupCells(backup) {
  if(Number.isInteger(backup.cells) && backup.cells > 0) {
    return backup.cells;
  }

  return null;
}

/**
 * Same value whatever its type: a list on the screen gives "1" where the ESC
 * holds 1. A melody is compared as a whole.
 */
function isSameValue(a, b) {
  if(Array.isArray(a) || Array.isArray(b)) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  return String(a) === String(b);
}

/**
 * A value chosen in a list comes back as text: it is saved as a number again
 * where the ESC held a number.
 */
function withSavedTypes(settings, reference) {
  const result = { ...settings };
  Object.keys(result).forEach((name) => {
    const value = result[name];
    if(typeof value === 'string' && typeof reference[name] === 'number' &&
      value.trim() !== '' && !Number.isNaN(Number(value))) {
      result[name] = Number(value);
    }
  });

  return result;
}

/**
 * v46 (E2) : BLHeli_S et BLHeli décrivent l'échelle avec « factor » et
 * « offset », Bluejay et AM32 avec « displayFactor » et « displayOffset ».
 * Même ordre que l'écran (Settings).
 */
function getScale(description) {
  return {
    factor: description.factor || description.displayFactor || 1,
    offset: description.offset || description.displayOffset || 0,
  };
}

function isSameSettings(a, b) {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);

  return [...names].every((name) => isSameValue(a[name], b[name]));
}

/**
 * A value as the settings screen shows it (TrueGlide v43, bench TGE-V43):
 * numbers with their factor, offset and unit (the AM32 timing advance is
 * stored 0 to 3 and shown 0 to 22.5°), the « disabled » value of a slider,
 * yes or no for a box. The value written is never changed: only its text.
 */
function formatSettingValue(description, value, t = (key) => key) {
  if(!description || value === undefined || value === null || Array.isArray(value)) {
    return value;
  }

  switch(description.type) {
    case 'enum': {
      const option = description.options.find((item) => String(item.value) === String(value));

      return option ? option.label : value;
    }

    case 'bool': {
      return value ? t('enabled') : t('disabled');
    }

    case 'number': {
      const {
        factor, offset,
      } = getScale(description);
      // Same precision as the slider: 22.5 stays 22.5, Bluejay shows whole numbers
      const scale = 10 ** (description.displayPrecision === undefined ? 1 : description.displayPrecision);
      const shown = Math.round((value * factor + offset) * scale) / scale;
      if(description.disableValue !== undefined && shown === description.disableValue) {
        return t('disabled');
      }

      return `${shown}${description.suffix || ''}`;
    }

    default: {
      return value;
    }
  }
}

/**
 * The text the screen shows for a value: the label of its option for a list,
 * the value itself otherwise.
 */
function getValueText(description, value) {
  if(description && description.type === 'enum') {
    const option = description.options.find((item) => String(item.value) === String(value));
    if(option) {
      return option.label;
    }
  }

  return value;
}

/**
 * Settings whose value differs between two sets of settings of the same ESC,
 * with the label and the values the screen shows for them.
 */
function getSettingChanges(esc, before, after) {
  const descriptions = getDescriptions(esc);

  return Object.keys(after)
    .filter((name) => !isSameValue(before[name], after[name]))
    .map((name) => {
      let label = name;
      if(descriptions[name] && descriptions[name].label) {
        label = descriptions[name].label;
      }

      return {
        name,
        label,
        before: getValueText(descriptions[name], before[name]),
        after: getValueText(descriptions[name], after[name]),
        description: descriptions[name],
        rawBefore: before[name],
        rawAfter: after[name],
      };
    });
}

/**
 * Settings of the screen (and the melody) that were not read back as they
 * were written.
 */
function getMismatchedSettings(esc, written, read) {
  const descriptions = getDescriptions(esc);

  return Object.keys(written)
    .filter((name) => (descriptions[name] && descriptions[name].type !== 'dummy') || MELODY_KEYS.includes(name))
    .filter((name) => !isSameValue(written[name], read[name]));
}

/**
 * Changes between two sets of settings of an ESC, limited to what a file or a
 * preparation may write: the settings of the screen and the melody, never
 * the identity of the ESC (TrueGlide v43).
 */
function getWritableChanges(esc, before, after) {
  if(!esc || !esc.settings || isFlashBlocked(esc) || isFlashFailed(esc) || isLayoutNotDescribed(esc)) {
    return [];
  }

  const descriptions = getDescriptions(esc);
  const writable = Object.fromEntries(Object.keys(after)
    .filter((name) => !IDENTITY_KEYS.includes(name))
    // The wait after the melody only exists on Bluejay: never a change on AM32
    .filter((name) => (descriptions[name] && descriptions[name].type !== 'dummy') ||
      (MELODY_KEYS.includes(name) && before[name] !== undefined))
    .map((name) => [name, after[name]]));

  return getSettingChanges(esc, before, writable);
}

function isSameCount(backup, individual) {
  return getBackupCount(backup) === individual.filter((esc) => esc).length;
}

/**
 * Descriptions of the settings the screen offers for this ESC (common and
 * individual), with the overrides of its firmware version.
 */
function getDescriptions(esc) {
  const source = getSource(esc.firmwareName);
  if(!source) {
    return {};
  }

  const revision = `${esc.settings.MAIN_REVISION}.${esc.settings.SUB_REVISION}`;
  const result = {};
  [source.getCommonSettings(esc.layoutRevision), source.getIndividualSettings(esc.layoutRevision)]
    .forEach((descriptions) => {
      if(!descriptions || !descriptions.base) {
        return;
      }

      const overrides = descriptions.overrides ? descriptions.overrides[revision] || [] : [];
      descriptions.base.forEach((description) => {
        const override = overrides.find((item) => item.name === description.name);
        result[description.name] = override || description;
      });
    });

  return result;
}

// Written by the melody editor, not described on the settings screen
const MELODY_KEYS = ['STARTUP_MELODY', 'STARTUP_MELODY_WAIT_MS'];

function isAllowedMelody(current, value) {
  if(Array.isArray(current)) {
    return Array.isArray(value) &&
      value.length === current.length &&
      value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
  }

  return Number.isInteger(value) && value >= 0 && value <= 0xFFFF;
}

/**
 * Same bounds as the screen (audit R3)
 */
function isAllowed(description, value, current) {
  switch(description.type) {
    case 'melody': {
      return isAllowedMelody(current, value);
    }

    case 'bool': {
      return value === 0 || value === 1;
    }

    case 'enum': {
      return description.options.some((option) => String(option.value) === String(value));
    }

    case 'number': {
      const {
        factor, offset,
      } = getScale(description);
      const rawMin = Math.ceil((description.min - offset) / factor);
      const rawMax = Math.floor((description.max - offset) / factor);

      return Number.isInteger(value) && value >= rawMin && value <= rawMax;
    }

    default: {
      return false;
    }
  }
}

/**
 * A setting only goes to another firmware version when that version describes
 * it the same way (same type and bounds).
 */
function isSameDescription(description, savedDescription) {
  return JSON.stringify(description) === JSON.stringify(savedDescription);
}

/**
 * Target of an AM32 ESC from its displayed name: « SEQURE_4IN1 - AM32, 2.22,
 * Bootloader v13 (PB4), MCU: G071 » gives SEQURE_4IN1 and G071. Only when the
 * MCU is shown, that is when the firmware holds its target file name. Null
 * otherwise.
 */
function getAm32Target(esc) {
  if(!esc || esc.firmwareName !== 'AM32' || typeof esc.displayName !== 'string') {
    return null;
  }

  const name = esc.displayName.split(' - ')[0].trim();
  const mcu = esc.displayName.match(/MCU: ([A-Za-z0-9]+)/);
  if(!name || !mcu) {
    return null;
  }

  return `${name}_${mcu[1]}`;
}

/**
 * Same kind of ESC for its settings: same firmware and layout. Bench TGE-V43
 * (C3): from AM32 2.21 on, the settings no longer hold the name used as layout
 * (EEPROM layout 4); the target name and MCU stored by the firmware are then
 * compared instead.
 */
function isSameTarget(saved, esc) {
  if(!saved || !esc || !saved.settings || !esc.settings || saved.firmwareName !== esc.firmwareName) {
    return false;
  }

  // A layout that is not stored (AM32 layout 4) never proves the same target
  if(saved.settings.LAYOUT !== undefined && saved.settings.LAYOUT === esc.settings.LAYOUT) {
    return true;
  }

  const savedTarget = getAm32Target(saved);

  return savedTarget !== null && savedTarget === getAm32Target(esc);
}

/**
 * TrueGlide (v45, audit du protocole hors ligne) : the same ESC as at the
 * harvest, at the same output: same firmware, layout, revisions, and same
 * processor (MCU in its settings, AM32 target and MCU from its name), when
 * one of the two shows it. An MCU shown on one side only is not the same ESC.
 *
 * @param {object} harvest ESC kept at the harvest
 * @param {object} esc ESC read now
 * @returns {boolean}
 */
function isSameEscIdentity(harvest, esc) {
  if(!harvest || !esc || !harvest.settings || !esc.settings || harvest.index !== esc.index) {
    return false;
  }

  const same = (a, b) => String(a) === String(b);
  if(esc.firmwareName !== harvest.firmwareName ||
    !same(esc.layoutRevision, harvest.layoutRevision) ||
    !same(esc.settings.LAYOUT, harvest.settings.LAYOUT) ||
    !same(esc.settings.MAIN_REVISION, harvest.settings.MAIN_REVISION) ||
    !same(esc.settings.SUB_REVISION, harvest.settings.SUB_REVISION)) {
    return false;
  }

  // AM32: target and MCU from the name; the name must be known on both sides
  if(harvest.firmwareName === 'AM32') {
    const parts = (item) => {
      const name = typeof item.displayName === 'string' ? item.displayName.split(' - ')[0].trim() : '';
      const mcu = typeof item.displayName === 'string' ? item.displayName.match(/MCU: ([A-Za-z0-9]+)/) : null;

      return {
        mcu: mcu ? mcu[1] : null,
        name,
      };
    };
    const before = parts(harvest);
    const now = parts(esc);

    return before.name !== '' && before.name === now.name && before.mcu === now.mcu;
  }

  // BLHeli_S, Bluejay: the MCU of the settings, known on both sides (absent
  // on both sides is an unknown identity, not the same one: audit D3)
  return harvest.settings.MCU !== undefined && esc.settings.MCU !== undefined &&
    same(esc.settings.MCU, harvest.settings.MCU);
}

/**
 * v46 (E3) : l'ESC relu après une écriture est bien celui d'avant (même
 * firmware, même identité). Un ESC à la mémoire effacée n'a plus aucun réglage
 * décrit : sans ce contrôle, il passait pour « relu identique ».
 *
 * @param {object} before
 * @param {object} read
 * @returns {boolean}
 */
function isSameEscRead(before, read) {
  if(!before || !read || !before.settings || !read.settings || before.index !== read.index || isErased(read)) {
    return false;
  }

  return before.firmwareName === read.firmwareName &&
    String(before.layoutRevision) === String(read.layoutRevision) &&
    IDENTITY_KEYS.every((key) => String(before.settings[key]) === String(read.settings[key]));
}

/**
 * Settings to write to this ESC from the backup, or null when the backup
 * holds nothing that may be written to it. Only the settings the screen can
 * change are taken, and only within the screen's bounds; the names of the
 * values left out are added to "rejected".
 */
function getRestoredSettings(esc, backup, rejected = [], otherVersion = false) {
  // Never to an ESC whose firmware is broken by a failed flash, nor to an AM32
  // ESC whose layout is not described
  if(!esc || !esc.settings || isFlashBlocked(esc) || isFlashFailed(esc) || isLayoutNotDescribed(esc)) {
    return null;
  }

  const saved = backup.escs.find((item) => item && item.index === esc.index);
  if(!saved || !saved.settings) {
    return null;
  }

  if(!isSameTarget(saved, esc)) {
    return null;
  }

  if(!otherVersion && (
    saved.layoutRevision !== esc.layoutRevision ||
    saved.settings.MAIN_REVISION !== esc.settings.MAIN_REVISION ||
    saved.settings.SUB_REVISION !== esc.settings.SUB_REVISION)) {
    return null;
  }

  const descriptions = getDescriptions(esc);
  let savedDescriptions = descriptions;
  if(otherVersion) {
    savedDescriptions = getDescriptions(saved);
  }

  const settings = { ...esc.settings };
  Object.keys(esc.settings).forEach((key) => {
    const value = saved.settings[key];
    if(IDENTITY_KEYS.includes(key) || value === undefined) {
      return;
    }

    let allowed = false;
    if(descriptions[key]) {
      if(descriptions[key].type === 'dummy') {
        return;
      }
      allowed = isSameDescription(descriptions[key], savedDescriptions[key]) &&
        isAllowed(descriptions[key], value, esc.settings[key]);
    } else if(MELODY_KEYS.includes(key)) {
      allowed = isAllowedMelody(esc.settings[key], value);
    } else {
      // Not offered on the screen: the ESC keeps its value
      return;
    }

    if(allowed) {
      settings[key] = value;
    } else if(!isSameValue(value, esc.settings[key])) {
      rejected.push(key);
    }
  });

  return settings;
}

export {
  ROTATION_KEYS,
  backupFileName,
  buildBackup,
  downloadBackup,
  getBackupCells,
  getBackupCount,
  getMismatchedSettings,
  getRestoredSettings,
  getSettingChanges,
  isSameTarget,
  formatSettingValue,
  getWritableChanges,
  isSameCount,
  isSameEscIdentity,
  isSameEscRead,
  isSameSettings,
  isSameValue,
  parseBackup,
  withSavedTypes,
};
