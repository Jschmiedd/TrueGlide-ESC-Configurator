import {
  backupFileName,
  buildBackup,
  downloadBackup,
  formatSettingValue,
  getBackupCells,
  getBackupCount,
  getMismatchedSettings,
  getRestoredSettings,
  getSettingChanges,
  getWritableChanges,
  isSameCount,
  isSameSettings,
  isSameTarget,
  parseBackup,
  withSavedTypes,
} from '../SettingsBackup';

const bluejay = (index, settings = {}) => ({
  index,
  firmwareName: 'Bluejay',
  displayName: 'J-H-40 - Bluejay, 0.19, 24kHz',
  layoutRevision: '208',
  settings: {
    NAME: 'Bluejay',
    LAYOUT: '#J_H_40#',
    MAIN_REVISION: 0,
    SUB_REVISION: 19,
    BEEP_STRENGTH: 40,
    MOTOR_DIRECTION: 2,
    ...settings,
  },
});

describe('SettingsBackup', () => {
  it('should save the settings of each readable ESC, never BLHeli_32', () => {
    const blheli32 = {
      index: 2,
      firmwareName: 'BLHeli_32',
      settings: { NAME: 'BLHeli_32' },
    };
    const date = new Date('2026-11-06T10:00:00Z');
    const backup = buildBackup([bluejay(0), bluejay(1), blheli32, null], date);

    expect(backup.format).toEqual('trueglide-esc-reglages');
    expect(backup.version).toEqual(2);
    expect(backup.date).toEqual('2026-11-06T10:00:00.000Z');
    expect(backup.count).toEqual(3);
    expect(backup.escs.map((esc) => esc.index)).toEqual([0, 1]);
    expect(backup.escs[0].settings.BEEP_STRENGTH).toEqual(40);
  });

  it('should name the file with the date', () => {
    const name = backupFileName(new Date(2026, 10, 6, 9, 5, 3));
    expect(name).toEqual('trueglide-esc-reglages_2026-11-06_09-05-03.json');
  });

  it('should keep the cell count of the battery only when it is given', () => {
    const date = new Date('2026-11-06T10:00:00Z');

    expect(buildBackup([bluejay(0)], date, 4).cells).toEqual(4);
    expect(buildBackup([bluejay(0)], date, null)).not.toHaveProperty('cells');
    expect(buildBackup([bluejay(0)], date)).not.toHaveProperty('cells');
  });

  it('should add the cell count to the file name', () => {
    const date = new Date(2026, 10, 6, 9, 5, 3);

    expect(backupFileName(date, 4)).toEqual('trueglide-esc-reglages_2026-11-06_09-05-03_4S.json');
    expect(backupFileName(date, 3)).toEqual('trueglide-esc-reglages_2026-11-06_09-05-03_3S.json');
    expect(backupFileName(date, null)).toEqual('trueglide-esc-reglages_2026-11-06_09-05-03.json');
  });

  it('should read a file with a cell count in the same format version, and a v35 file without one', () => {
    const v35 = buildBackup([bluejay(0)]);
    const v36 = buildBackup([bluejay(0)], new Date(), 4);

    expect(v36.version).toEqual(v35.version);
    expect(getBackupCells(parseBackup(JSON.stringify(v35)))).toBeNull();
    expect(getBackupCells(parseBackup(JSON.stringify(v36)))).toEqual(4);
    [0, -3, 3.5, '4', null].forEach((cells) => {
      expect(getBackupCells(parseBackup(JSON.stringify({
        ...v35,
        cells,
      })))).toBeNull();
    });
  });

  it('should read back only its own files', () => {
    const backup = buildBackup([bluejay(0)]);
    expect(parseBackup(JSON.stringify(backup)).escs).toHaveLength(1);

    expect(() => parseBackup('not json')).toThrow();
    expect(() => parseBackup('{}')).toThrow();
    expect(() => parseBackup(JSON.stringify({
      ...backup,
      version: 3,
    }))).toThrow();
    expect(() => parseBackup(JSON.stringify({
      ...backup,
      escs: null,
    }))).toThrow();
  });

  it('should restore the saved settings on the same ESC only', () => {
    const backup = buildBackup([bluejay(0, { BEEP_STRENGTH: 60 }), bluejay(1, { MOTOR_DIRECTION: 1 })]);

    // The copy kept in memory during a flash, after a flash with factory
    // settings and a newer version
    const esc0 = bluejay(0, {
      BEEP_STRENGTH: 40,
      SUB_REVISION: 20,
    });
    const restored = getRestoredSettings(esc0, backup, [], true);
    expect(restored.BEEP_STRENGTH).toEqual(60);
    expect(restored.MOTOR_DIRECTION).toEqual(2);
    // Firmware values are never taken from the file
    expect(restored.SUB_REVISION).toEqual(20);

    const esc1 = getRestoredSettings(bluejay(1), backup);
    expect(esc1.MOTOR_DIRECTION).toEqual(1);
    expect(esc1.BEEP_STRENGTH).toEqual(40);
  });

  it('should refuse a backup of another firmware, layout or position', () => {
    const backup = buildBackup([bluejay(0, { BEEP_STRENGTH: 60 })]);

    expect(getRestoredSettings(bluejay(1), backup)).toBeNull();
    expect(getRestoredSettings(bluejay(0, { LAYOUT: '#A_H_5#' }), backup)).toBeNull();
    expect(getRestoredSettings({
      ...bluejay(0),
      layoutRevision: '207',
    }, backup)).toBeNull();
    expect(getRestoredSettings({
      ...bluejay(0),
      firmwareName: 'BLHeli_S',
    }, backup)).toBeNull();
    expect(getRestoredSettings({
      index: 0,
      firmwareName: 'BLHeli_32',
      settings: { NAME: 'BLHeli_32' },
    }, backup)).toBeNull();
    expect(getRestoredSettings(null, backup)).toBeNull();
  });

  it('should ignore values of the wrong type and unknown settings', () => {
    const backup = buildBackup([bluejay(0)]);
    backup.escs[0].settings.BEEP_STRENGTH = '255';
    backup.escs[0].settings.UNKNOWN = 3;

    const restored = getRestoredSettings(bluejay(0), backup);
    expect(restored.BEEP_STRENGTH).toEqual(40);
    expect(restored.UNKNOWN).toBeUndefined();
  });

  it('should keep the screen bounds when restoring', () => {
    const current = bluejay(0, {
      STARTUP_POWER_MIN: 51,
      STARTUP_MELODY: new Array(128).fill(0),
      STARTUP_MELODY_WAIT_MS: 0,
      MODE: 0x55AA,
    });
    const saved = bluejay(0, {
      BEEP_STRENGTH: 300,
      MOTOR_DIRECTION: 7,
      STARTUP_POWER_MIN: 60,
      STARTUP_MELODY: new Array(128).fill(7),
      STARTUP_MELODY_WAIT_MS: 1200,
      MODE: 0x1234,
    });
    const backup = buildBackup([saved]);

    const rejected = [];
    const restored = getRestoredSettings(current, backup, rejected);

    // Out of bounds: the ESC keeps its values, and the log names them
    expect(restored.BEEP_STRENGTH).toEqual(40);
    expect(restored.MOTOR_DIRECTION).toEqual(2);
    expect(rejected.sort()).toEqual(['BEEP_STRENGTH', 'MOTOR_DIRECTION']);

    // Within bounds
    expect(restored.STARTUP_POWER_MIN).toEqual(60);
    expect(restored.STARTUP_MELODY[0]).toEqual(7);
    expect(restored.STARTUP_MELODY_WAIT_MS).toEqual(1200);

    // Not offered on the screen: never taken from the file
    expect(restored.MODE).toEqual(0x55AA);
  });

  it('should refuse a melody of the wrong size', () => {
    const current = bluejay(0, { STARTUP_MELODY: new Array(128).fill(0) });
    const backup = buildBackup([bluejay(0, { STARTUP_MELODY: new Array(10).fill(7) })]);

    const rejected = [];
    expect(getRestoredSettings(current, backup, rejected).STARTUP_MELODY[0]).toEqual(0);
    expect(rejected).toEqual(['STARTUP_MELODY']);
  });

  it('should offer the file as a download when the browser can', () => {
    const backup = buildBackup([bluejay(0)]);

    const createObjectURL = URL.createObjectURL;
    const revokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = undefined;
    expect(downloadBackup(backup, 'a.json')).toBeFalsy();

    URL.createObjectURL = jest.fn(() => 'blob:x');
    URL.revokeObjectURL = jest.fn();
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    expect(downloadBackup(backup, 'a.json')).toBeTruthy();
    expect(click).toHaveBeenCalled();

    click.mockRestore();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  it('should refuse a file of another firmware version', () => {
    const backup = buildBackup([bluejay(0, { BEEP_STRENGTH: 60 })]);
    // The file says where it comes from: never an authorisation
    backup.origin = 'flash';

    expect(getRestoredSettings(bluejay(0, { SUB_REVISION: 20 }), backup)).toBeNull();
    expect(getRestoredSettings(bluejay(0, { MAIN_REVISION: 1 }), backup)).toBeNull();
    expect(getRestoredSettings(bluejay(0), backup).BEEP_STRENGTH).toEqual(60);
  });

  it('should leave a setting described otherwise by the new version', () => {
    const saved = {
      ...bluejay(0, {
        SUB_REVISION: 21,
        PWM_FREQUENCY: 48,
        BEEP_STRENGTH: 60,
      }),
      layoutRevision: '208',
    };
    const current = {
      ...bluejay(0, {
        SUB_REVISION: 22,
        PWM_FREQUENCY: 24,
      }),
      layoutRevision: '209',
    };

    const rejected = [];
    const restored = getRestoredSettings(current, buildBackup([saved]), rejected, true);
    expect(restored.BEEP_STRENGTH).toEqual(60);
    expect(restored.PWM_FREQUENCY).toEqual(24);
    expect(rejected).toEqual(['PWM_FREQUENCY']);
  });

  it('should keep the number of ESCs, also for the first files', () => {
    const backup = buildBackup([bluejay(0), bluejay(1), bluejay(2), bluejay(3)]);
    expect(getBackupCount(backup)).toEqual(4);

    const first = {
      ...backup,
      version: 1,
    };
    delete first.count;
    expect(getBackupCount(parseBackup(JSON.stringify(first)))).toEqual(4);
  });

  it('should refuse a damaged or incomplete file', () => {
    const backup = buildBackup([bluejay(0)]);
    const text = JSON.stringify(backup);

    expect(() => parseBackup(text.slice(0, text.length / 2))).toThrow();
    ['index', 'firmwareName', 'layoutRevision', 'settings'].forEach((key) => {
      const damaged = JSON.parse(text);
      delete damaged.escs[0][key];
      expect(() => parseBackup(JSON.stringify(damaged))).toThrow();
    });
    const nullEsc = JSON.parse(text);
    nullEsc.escs.push(null);
    expect(() => parseBackup(JSON.stringify(nullEsc))).toThrow();
  });

  it('should keep no unique identifier of the board or the ESC', () => {
    const esc = {
      ...bluejay(0),
      meta: {
        signature: 0xE8B2,
        input: 'PB4',
      },
      bootloader: { revision: 6 },
      uid: [1, 2, 3],
    };
    const text = JSON.stringify(buildBackup([esc]));

    expect(text).not.toMatch(/uid|signature|serial|mcu_id|bootloader/i);
  });

  it('should compare the number of ESCs read with the backup', () => {
    const backup = buildBackup([bluejay(0), bluejay(1)]);

    expect(isSameCount(backup, [bluejay(0), bluejay(1)])).toBeTruthy();
    expect(isSameCount(backup, [bluejay(0)])).toBeFalsy();
    expect(isSameCount(backup, [bluejay(0), null])).toBeFalsy();
    expect(isSameCount(backup, [bluejay(0), bluejay(1), bluejay(2)])).toBeFalsy();
  });

  it('should take nothing from a version it does not know', () => {
    const saved = {
      ...bluejay(0, {
        SUB_REVISION: 99,
        BEEP_STRENGTH: 60,
        MOTOR_DIRECTION: 1,
      }),
      layoutRevision: '299',
    };
    const current = bluejay(0);

    const rejected = [];
    const restored = getRestoredSettings(current, buildBackup([saved]), rejected, true);
    expect(restored).toEqual(current.settings);
    expect(rejected).toEqual(expect.arrayContaining(['BEEP_STRENGTH', 'MOTOR_DIRECTION']));
  });

  it('should list each setting that changes, with its label', () => {
    const before = bluejay(0).settings;
    const after = {
      ...before,
      BEEP_STRENGTH: 60,
      STARTUP_MELODY: [1, 2],
    };

    const changes = getSettingChanges(bluejay(0), before, after);
    expect(changes).toMatchObject([
      {
        name: 'BEEP_STRENGTH',
        label: 'escBeepStrength',
        before: 40,
        after: 60,
      },
      {
        name: 'STARTUP_MELODY',
        label: 'STARTUP_MELODY',
        before: undefined,
        after: [1, 2],
      },
    ]);
    expect(getSettingChanges(bluejay(0), before, { ...before })).toEqual([]);
  });

  it('should name the settings not read back as written', () => {
    const written = {
      ...bluejay(0).settings,
      BEEP_STRENGTH: 60,
      STARTUP_MELODY: [1, 2],
      UNKNOWN: 5,
    };
    const read = {
      ...written,
      BEEP_STRENGTH: 40,
      STARTUP_MELODY: [1, 3],
      UNKNOWN: 6,
    };

    expect(getMismatchedSettings(bluejay(0), written, read)).toEqual(['BEEP_STRENGTH', 'STARTUP_MELODY']);
    expect(getMismatchedSettings(bluejay(0), written, { ...written })).toEqual([]);
  });

  it('should show the label of the option for a setting chosen in a list', () => {
    const before = bluejay(0).settings;
    const after = {
      ...before,
      MOTOR_DIRECTION: 1,
    };

    expect(getSettingChanges(bluejay(0), before, after)).toMatchObject([{
      name: 'MOTOR_DIRECTION',
      label: 'escMotorDirection',
      before: 'Reversed',
      after: 'Normal',
    }]);
  });

  it('should write nothing to an ESC whose flash failed', () => {
    const backup = buildBackup([bluejay(0, { BEEP_STRENGTH: 60 })]);
    const failed = bluejay(0, { NAME: '**FLASH*FAILED**' });

    expect(getRestoredSettings(failed, backup)).toBeNull();
    expect(getRestoredSettings(failed, backup, [], true)).toBeNull();
  });

  it('should take a value chosen in a list (text) as the same value as in the ESC', () => {
    const inEsc = bluejay(0).settings;
    const fromScreen = {
      ...inEsc,
      MOTOR_DIRECTION: '2',
      BEEP_STRENGTH: '40',
    };

    expect(getMismatchedSettings(bluejay(0), fromScreen, inEsc)).toEqual([]);
    expect(getSettingChanges(bluejay(0), inEsc, fromScreen)).toEqual([]);
    expect(isSameSettings(fromScreen, inEsc)).toBeTruthy();
    expect(isSameSettings({ STARTUP_MELODY: [1, 2] }, { STARTUP_MELODY: [1, 3] })).toBeFalsy();

    const saved = withSavedTypes({
      ...fromScreen,
      NAME: 'Bluejay',
      EMPTY: '',
    }, {
      ...inEsc,
      EMPTY: 0,
    });
    expect(saved.MOTOR_DIRECTION).toEqual(2);
    expect(saved.BEEP_STRENGTH).toEqual(40);
    expect(saved.NAME).toEqual('Bluejay');
    expect(saved.EMPTY).toEqual('');
  });

  it('should refuse a layout revision that is not a number', () => {
    const backup = buildBackup([bluejay(0)]);
    ['constructor', 'toString', '__proto__', '20a', ''].forEach((revision) => {
      const forged = JSON.parse(JSON.stringify(backup));
      forged.escs[0].layoutRevision = revision;
      expect(() => parseBackup(JSON.stringify(forged))).toThrow();
    });
  });
});

describe('SettingsBackup with an AM32 layout that is not described', () => {
  it('should write nothing back to it, not even the melody', () => {
    const am32 = {
      index: 0,
      firmwareName: 'AM32',
      layoutRevision: '3',
      settings: {
        LAYOUT: 'AM32',
        MAIN_REVISION: 2,
        SUB_REVISION: 20,
        BEEP_VOLUME: 5,
        STARTUP_MELODY: [1, 2, 3],
      },
    };
    const backup = buildBackup([{
      ...am32,
      settings: {
        ...am32.settings,
        STARTUP_MELODY: [4, 5, 6],
      },
    }]);

    expect(getRestoredSettings(am32, backup)).toBeNull();
    expect(getRestoredSettings(am32, backup, [], true)).toBeNull();
  });
});

describe('SettingsBackup with AM32 layout 4', () => {
  // Layout 4 stores no name: the target comes from the displayed name
  const am32 = (settings) => ({
    index: 0,
    firmwareName: 'AM32',
    displayName: 'SEQURE_4IN1 - AM32, 2.22, Bootloader v13 (PB4), MCU: G071',
    layoutRevision: '4',
    settings: {
      BOOT_BYTE: 1,
      LAYOUT: undefined,
      MAIN_REVISION: 2,
      SUB_REVISION: 22,
      BEEP_VOLUME: 5,
      ABSOLUTE_VOLTAGE_CUTOFF: 10,
      LOW_VOLTAGE_CUTOFF: 0,
      ...settings,
    },
  });

  it('should never take the absolute voltage cutoff (byte 8) from a file', () => {
    const backup = buildBackup([am32({
      BEEP_VOLUME: 6,
      ABSOLUTE_VOLTAGE_CUTOFF: 40,
    })]);

    const restored = getRestoredSettings(am32(), backup);

    expect(restored.BEEP_VOLUME).toEqual(6);
    expect(restored.ABSOLUTE_VOLTAGE_CUTOFF).toEqual(10);
  });

  it('should write nothing back to it after an interrupted flash', () => {
    const backup = buildBackup([am32({ BEEP_VOLUME: 6 })]);

    expect(getRestoredSettings(am32({ BOOT_BYTE: 0 }), backup)).toBeNull();
  });
});

describe('SettingsBackup values shown as on the screen (bench TGE-V43)', () => {
  const am32 = (settings) => ({
    index: 0,
    firmwareName: 'AM32',
    layoutRevision: '2',
    settings: {
      BOOT_BYTE: 1,
      MAIN_REVISION: 2,
      SUB_REVISION: 17,
      TIMING_ADVANCE: 2,
      BRAKE_ON_STOP: 0,
      TEMPERATURE_LIMIT: 140,
      ...settings,
    },
  });

  it('should show the AM32 timing advance in degrees, never the number stored', () => {
    const [change] = getWritableChanges(am32(), am32().settings, {
      ...am32().settings,
      TIMING_ADVANCE: 3,
    });

    expect(change.name).toEqual('TIMING_ADVANCE');
    expect(change.rawBefore).toEqual(2);
    expect(change.rawAfter).toEqual(3);
    expect(formatSettingValue(change.description, change.rawBefore)).toEqual('15');
    expect(formatSettingValue(change.description, change.rawAfter)).toEqual('22.5');
  });

  it('should show a box as enabled or disabled, and the disabled value of a slider', () => {
    const t = (key) => `t:${key}`;
    const changes = getWritableChanges(am32(), am32().settings, {
      ...am32().settings,
      BRAKE_ON_STOP: 1,
      TEMPERATURE_LIMIT: 141,
    });
    const brake = changes.find((change) => change.name === 'BRAKE_ON_STOP');
    const temperature = changes.find((change) => change.name === 'TEMPERATURE_LIMIT');

    expect(formatSettingValue(brake.description, 0, t)).toEqual('t:disabled');
    expect(formatSettingValue(brake.description, 1, t)).toEqual('t:enabled');
    expect(formatSettingValue(temperature.description, 141, t)).toEqual('t:disabled');
    expect(formatSettingValue(temperature.description, 140, t)).toEqual('140');
  });

  it('should leave a value without description and a melody as they are', () => {
    expect(formatSettingValue(undefined, 5)).toEqual(5);
    expect(formatSettingValue({ type: 'number' }, [1, 2])).toEqual([1, 2]);
  });
});

describe('SettingsBackup from AM32 2.17 to 2.22 (bench TGE-V43, C3)', () => {
  const before = (settings = {}, mcu = 'G071') => ({
    index: 0,
    firmwareName: 'AM32',
    displayName: `SEQURE_4IN1 - AM32, 2.17, Bootloader v13 (PB4)${mcu ? `, MCU: ${mcu}` : ''}`,
    layoutRevision: '2',
    settings: {
      BOOT_BYTE: 1,
      LAYOUT: 'SEQURE 4IN1 ',
      MAIN_REVISION: 2,
      SUB_REVISION: 17,
      BEEP_VOLUME: 5,
      TEMPERATURE_LIMIT: 140,
      ...settings,
    },
  });
  const after = (settings = {}, mcu = 'G071', name = 'SEQURE_4IN1') => ({
    index: 0,
    firmwareName: 'AM32',
    displayName: `${name} - AM32, 2.22, Bootloader v13 (PB4)${mcu ? `, MCU: ${mcu}` : ''}`,
    layoutRevision: '4',
    settings: {
      BOOT_BYTE: 1,
      MAIN_REVISION: 2,
      SUB_REVISION: 22,
      BEEP_VOLUME: 2,
      TEMPERATURE_LIMIT: 140,
      ABSOLUTE_VOLTAGE_CUTOFF: 10,
      LOW_VOLTAGE_CUTOFF: 0,
      ...settings,
    },
  });

  it('should take the same target and MCU as the same ESC, although layout 4 has no name', () => {
    expect(isSameTarget(before(), after())).toBeTruthy();
  });

  it('should refuse another target, another MCU, or a name without MCU', () => {
    expect(isSameTarget(before(), after({}, 'F051'))).toBeFalsy();
    expect(isSameTarget(before(), after({}, 'G071', 'OTHER_ESC'))).toBeFalsy();
    expect(isSameTarget(before({}, null), after({}, null))).toBeFalsy();
    expect(isSameTarget(before(), {
      ...after(),
      firmwareName: 'Bluejay',
    })).toBeFalsy();
  });

  it('should restore the settings saved before the flash to the new version', () => {
    const backup = buildBackup([before({ BEEP_VOLUME: 5 })]);

    const restored = getRestoredSettings(after({ BEEP_VOLUME: 2 }), backup, [], true);

    expect(restored).not.toBeNull();
    expect(restored.BEEP_VOLUME).toEqual(5);
    // Never taken from a file
    expect(restored.ABSOLUTE_VOLTAGE_CUTOFF).toEqual(10);
  });

  it('should restore nothing between two 2.22 ESCs of other targets (layout 4 stores no name)', () => {
    const other = {
      ...after({}, 'G071', 'OTHER_ESC'),
      index: 0,
    };
    const backup = buildBackup([after({ BEEP_VOLUME: 5 })]);

    expect(isSameTarget(after(), other)).toBeFalsy();
    expect(getRestoredSettings(other, backup, [], true)).toBeNull();
    // Same 2.22 target: still restored
    expect(getRestoredSettings(after({ BEEP_VOLUME: 2 }), backup).BEEP_VOLUME).toEqual(5);
  });

  it('should restore nothing to another ESC', () => {
    const backup = buildBackup([before()]);

    expect(getRestoredSettings(after({}, 'G071', 'OTHER_ESC'), backup, [], true)).toBeNull();
  });
});

describe('isSameEscIdentity (v45: same ESC at the same output)', () => {
  const { isSameEscIdentity } = require('../SettingsBackup');
  const esc = (over = {}, settings = {}) => ({
    index: 1,
    firmwareName: 'Bluejay',
    displayName: 'G-H-30 - Bluejay, 0.21.0',
    layoutRevision: 208,
    settings: {
      LAYOUT: '#G_H_30#',
      MAIN_REVISION: 0,
      SUB_REVISION: 21,
      MCU: '#BLHELI$EFM8B21#',
      ...settings,
    },
    ...over,
  });

  it('should accept the same ESC at the same output', () => {
    expect(isSameEscIdentity(esc(), esc())).toBe(true);
  });

  it('should refuse another processor, an MCU shown on one side only, or another output', () => {
    expect(isSameEscIdentity(esc(), esc({}, { MCU: '#BLHELI$EFM8B10#' }))).toBe(false);
    expect(isSameEscIdentity(esc(), esc({}, { MCU: undefined }))).toBe(false);
    expect(isSameEscIdentity(esc(), esc({ index: 2 }))).toBe(false);
    expect(isSameEscIdentity(esc(), undefined)).toBe(false);
  });

  it('should refuse an AM32 ESC with another target or MCU in its name', () => {
    const am32 = (name) => esc({
      firmwareName: 'AM32',
      displayName: name,
    }, { MCU: undefined });
    const g071 = 'TEST_4IN1 - AM32, 2.22, Bootloader v13 (PB4), MCU: G071';
    expect(isSameEscIdentity(am32(g071), am32(g071))).toBe(true);
    expect(isSameEscIdentity(am32(g071), am32('TEST_4IN1 - AM32, 2.22, Bootloader v13 (PB4), MCU: F051'))).toBe(false);
    expect(isSameEscIdentity(am32(g071), am32('OTHER_ESC - AM32, 2.22, Bootloader v13 (PB4), MCU: G071'))).toBe(false);
  });

  it('should refuse an unknown identity (audit D3): AM32 without its name, or no MCU on both sides', () => {
    const am32 = (name) => esc({
      firmwareName: 'AM32',
      displayName: name,
    }, { MCU: undefined });
    // no « MCU: » in the name: the full target name still has to match
    expect(isSameEscIdentity(am32('ESC_A - AM32, 2.17'), am32('ESC_B - AM32, 2.17'))).toBe(false);
    expect(isSameEscIdentity(am32('ESC_A - AM32, 2.17'), am32('ESC_A - AM32, 2.17'))).toBe(true);
    expect(isSameEscIdentity(am32(''), am32(''))).toBe(false);
    expect(isSameEscIdentity(am32(undefined), am32(undefined))).toBe(false);
    // BLHeli_S / Bluejay with no MCU at all
    expect(isSameEscIdentity(esc({}, { MCU: undefined }), esc({}, { MCU: undefined }))).toBe(false);
  });
});

describe('v46 (E2) : aucun réglage d\'usine refusé au rechargement', () => {
  const {
    am32Source, blheliSSource, bluejaySource,
  } = require('../../sources');
  const cases = [am32Source, blheliSSource, bluejaySource]
    .flatMap((source) => source.getRevisions().map((revision) => [source.getName(), revision, source]));

  it.each(cases)('%s, layout %s', (name, revision, source) => {
    const defaults = source.getDefaultSettings(revision);
    if(!defaults) {
      return;
    }

    const esc = (settings) => ({
      index: 0,
      firmwareName: name,
      layoutRevision: revision,
      settings: {
        BOOT_BYTE: 1,
        LAYOUT: '#J_H_40#',
        MAIN_REVISION: 1,
        SUB_REVISION: 1,
        ...settings,
      },
    });
    // L'ESC tient d'autres valeurs : chaque réglage d'usine doit passer
    const other = Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, Array.isArray(value) ? value : value + 1]));
    const rejected = [];
    getRestoredSettings(esc(other), buildBackup([esc(defaults)]), rejected);
    expect(rejected).toEqual([]);
  });

  it('BLHeli (ancien) : gaz mini, maxi et centre aussi', () => {
    const esc = (ppm) => ({
      index: 0,
      firmwareName: 'BLHeli',
      layoutRevision: '21',
      settings: {
        LAYOUT: '#TEST#',
        PPM_CENTER_THROTTLE: 122 + ppm,
        PPM_MAX_THROTTLE: 208 + ppm,
        PPM_MIN_THROTTLE: 37 + ppm,
      },
    });
    const rejected = [];
    const restored = getRestoredSettings(esc(0), buildBackup([esc(1)]), rejected);
    expect(rejected).toEqual([]);
    expect(restored).toEqual(esc(1).settings);
  });
});
