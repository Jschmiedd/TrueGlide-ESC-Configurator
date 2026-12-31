import React from 'react';
import {
  act, render, screen, fireEvent,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';

import configsReducer, { set } from '../../../Containers/App/configsSlice';

import sources from '../../../sources';
import settingsReducer, { update as updateSettings } from '../../AppSettings/settingsSlice';
import escsReducer from '../../../Containers/App/escsSlice';
import { MIGRATION } from '../../../utils/helpers/Settings';

let FirmwareSelector;

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

function setupTestStore() {
  const refObj = {};

  beforeEach(() => {
    const store = configureStore({
      reducer: {
        configs: configsReducer,
        escs: escsReducer,
        settings: settingsReducer,
      },
    });
    refObj.store = store;
    refObj.wrapper = ({ children }) => (
      <Provider store={store}>
        {children}
      </Provider>
    );
  });

  return refObj;
}

const mockJsonResponse = (content) =>
  new window.Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Time-Cached': Date.now().toString(),
    },
  });

let onSubmit;
let onLocalSubmit;

describe('FirmwareSelector', () => {
  const storeRef = setupTestStore();

  beforeAll(async () => {
    /**
     * require component instead of import so that we can properly
     * pre-populate the local storage
     */
    FirmwareSelector = require('../').default;
  });

  beforeEach(() => {
    onSubmit = jest.fn();
    onLocalSubmit = jest.fn();
  });

  it('should only offer the layout override in advanced mode', () => {
    storeRef.store.dispatch(updateSettings({
      name: 'enableAdvanced',
      value: true,
    }));

    render(
      <FirmwareSelector
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
        showUnstable={false}
      />,
      { wrapper: storeRef.wrapper }
    );

    expect(screen.getByText(/forceFlashText/i)).toBeInTheDocument();
    storeRef.store.dispatch(updateSettings({
      name: 'enableAdvanced',
      value: false,
    }));
  });

  it('should drop the layout override when advanced mode is turned off', () => {
    storeRef.store.dispatch(updateSettings({
      name: 'enableAdvanced',
      value: true,
    }));
    const localSubmit = jest.fn();

    render(
      <FirmwareSelector
        onLocalSubmit={localSubmit}
        onSubmit={onSubmit}
        showUnstable={false}
      />,
      { wrapper: storeRef.wrapper }
    );

    userEvent.click(screen.getByRole('checkbox', { name: /forceFlashText/i }));
    expect(screen.getByRole('checkbox', { name: /forceFlashText/i }).checked).toBeTruthy();

    act(() => {
      storeRef.store.dispatch(updateSettings({
        name: 'enableAdvanced',
        value: false,
      }));
    });
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();

    userEvent.click(screen.getByText('escButtonSelectLocally'));
    fireEvent.change(screen.getByTestId('input-file'));
    expect(localSubmit).toHaveBeenCalled();
    expect(localSubmit.mock.calls[0][1]).toBeFalsy();
  });

  it('should display firmware selection', () => {
    render(
      <FirmwareSelector
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
        showUnstable={false}
      />,
      { wrapper: storeRef.wrapper }
    );

    // The layout override is only offered in advanced mode
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();
    expect(screen.getByText(/flashDisclaimer/i)).toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    expect(screen.getByText(/escButtonSelectLocally/i)).toBeInTheDocument();
    expect(screen.getByText(/buttonCancel/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeInTheDocument();
    expect(screen.getByText(/selectTarget/i)).toBeInTheDocument();
  });

  it('should allow changing how settings are migrated', async() => {
    const json = `[{ "tag_name": "v0.10.0", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: "#S_H_90#" },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    expect(screen.getByRole(/combobox/i, { name: 'labelMigration' }).value).toEqual(MIGRATION.SAME);

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelMigration' }), {
      target: {
        value: MIGRATION.DEFAULTS,
        name: 'Migration',
      },
    });

    /**
     * The select is re-mounted on change, so it needs to be queried again.
     */
    expect(screen.getByRole(/combobox/i, { name: 'labelMigration' }).value).toEqual(MIGRATION.DEFAULTS);
  });

  it('should allow changing firmware options for BLHeli_S', async() => {
    const json = `[{ "tag_name": "v0.10.0", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: "#S_H_90#" },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    // The layout override is only offered in advanced mode
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();
    expect(screen.getByText(/flashDisclaimer/i)).toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    expect(screen.getByText(/escButtonSelectLocally/i)).toBeInTheDocument();
    expect(screen.getByText(/buttonCancel/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeInTheDocument();
    expect(screen.getByText(/selectTarget/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelFirmware' }), {
      target: {
        value: 'BLHeli_S',
        name: 'Firmware',
      },
    });

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelEsc' }), {
      target: {
        value: '#S_H_50#',
        name: 'ESC',
      },
    });

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
      target: {
        value: 'https://raw.githubusercontent.com/bitdump/BLHeli/master/BLHeli_S SiLabs/Hex files/{0}_REV16_7.HEX',
        name: 'Version',
      },
    });

    const checkboxes = screen.queryAllByRole(/checkbox/i);
    for(let i = 0; i < checkboxes.length; i += 1) {
      userEvent.click(checkboxes[i]);
    }

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelFirmware' }), {
      target: {
        value: 'Bluejay',
        name: 'Firmware',
      },
    });

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelEsc' }), {
      target: {
        value: '#S_H_50#',
        name: 'ESC',
      },
    });

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
      target: {
        value: 'https://github.com/bird-sanctuary/bluejay/releases/download/v0.10.0/',
        name: 'Version',
      },
    });

    expect(screen.getByText(/96/i)).toBeInTheDocument();
    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelPwmFrequency' }), {
      target: {
        value: '96',
        name: 'PWM Frequency',
      },
    });

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    userEvent.click(screen.getByText('escButtonSelect'));
    expect(onSubmit).toHaveBeenCalled();

    userEvent.click(screen.getByText('escButtonSelectLocally'));
    fireEvent.change(screen.getByTestId('input-file'));
    expect(onLocalSubmit).toHaveBeenCalled();

    userEvent.click(screen.getByText('buttonCancel'));
    const { targets } = storeRef.store.getState().escs;
    expect(targets.length).toBe(0);
  });

  it('should sort ESC layouts by name', async() => {
    const json = `[{ "tag_name": "v0.10.0", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: "#S_H_90#" },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    /**
     * Bluejay merges the BLHeli_S layouts with its own, so its layouts are the
     * ones which end up out of order when they are not sorted.
     */
    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelFirmware' }), {
      target: {
        value: 'Bluejay',
        name: 'Firmware',
      },
    });

    const select = screen.getByRole(/combobox/i, { name: 'labelEsc' });

    // First option is the disabled placeholder
    const names = Array.from(select.options).slice(1).map((option) => option.text);
    const sorted = [ ...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    expect(names).toEqual(sorted);

    /**
     * The Bluejay only 120 layouts are grouped with their BLHeli_S siblings
     * instead of being appended after all of them.
     */
    const pHigh = names.filter((name) => name.startsWith('P-H-'));
    expect(pHigh).toEqual([
      'P-H-0', 'P-H-5', 'P-H-10', 'P-H-15', 'P-H-20', 'P-H-25',
      'P-H-30', 'P-H-40', 'P-H-50', 'P-H-70', 'P-H-90', 'P-H-120',
    ]);

    const firstPHigh = names.indexOf('P-H-0');
    expect(names.slice(firstPHigh, firstPHigh + pHigh.length)).toEqual(pHigh);
  });

  it('should display title', async() => {
    const json = `[{ "tag_name": "v0.10.0", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    const escMock = {
      displayName: 'Display Name',
      settings: { LAYOUT: "#S_H_90#" },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    expect(screen.getByText('selectTarget (Display Name)')).toBeInTheDocument();
  });

  it('should allow changing firmware options for AM32', async() => {
    const json = `[{ "tag_name": "v1.94", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: "T-MOTOR 55A" },
      meta: {
        am32: {
          fileName: 'T-MOTOR_55A',
          mcuType: 'F051',
        },
        signature: 0x1F06,
      },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    // The layout override is only offered in advanced mode
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();
    expect(screen.getByText(/flashDisclaimer/i)).toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    expect(screen.getByText(/escButtonSelectLocally/i)).toBeInTheDocument();
    expect(screen.getByText(/buttonCancel/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeInTheDocument();
    expect(screen.getByText(/selectTarget/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeDisabled();

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
      target: {
        value: 'https://github.com/am32-firmware/AM32/releases/download/v1.94/',
        name: 'Version',
      },
    });

    userEvent.click(screen.getByText('escButtonSelect'));
    expect(onSubmit).toHaveBeenCalled();
  });

  it('should show the target of an AM32 2.22 ESC, whose settings hold no name (bench TGE-V43, C4)', async() => {
    const json = `[{ "tag_name": "v2.22", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    // EEPROM layout 4: no NAME, so no LAYOUT
    const escMock = {
      firmwareName: 'AM32',
      settings: {},
      meta: {
        am32: {
          fileName: 'SEQURE_4IN1_G071',
          mcuType: 'G071',
        },
        signature: 0x3506,
      },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    expect(screen.getByRole('option', { name: 'SEQURE_4IN1' })).toBeInTheDocument();
  });

  it('should disable esc layout selection after version 1.93', async () => {
    const json = `[{ "tag_name": "v1.94", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: "T-MOTOR 55A" },
      meta: { signature: 0x1F06 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    // The layout override is only offered in advanced mode
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();
    expect(screen.getByText(/flashDisclaimer/i)).toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    expect(screen.getByText(/escButtonSelectLocally/i)).toBeInTheDocument();
    expect(screen.getByText(/buttonCancel/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeInTheDocument();
    expect(screen.getByText(/selectTarget/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
      target: {
        value: 'https://github.com/am32-firmware/AM32/releases/download/v1.94/',
        name: 'Version',
      },
    });

    userEvent.click(screen.getByText('escButtonSelect'));
    expect(onSubmit).toHaveBeenCalled();
  });

  it('should say whether the chosen file was validated by TrueGlide', async() => {
    const json = `[{ "tag_name": "v0.19.2", "assets": [{}] }, { "tag_name": "v0.19.1", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }
    storeRef.store.dispatch(set(configs));

    const escMock = {
      settings: { LAYOUT: '#J_H_40#' },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onCancel={jest.fn()}
        onLocalSubmit={jest.fn()}
        onSubmit={jest.fn()}
      />,
      { wrapper: storeRef.wrapper }
    );

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelFirmware' }), {
      target: {
        value: 'Bluejay',
        name: 'Firmware',
      },
    });
    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelEsc' }), {
      target: {
        value: '#J_H_40#',
        name: 'ESC',
      },
    });

    const choose = (version, pwm) => {
      fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
        target: {
          value: `https://github.com/bird-sanctuary/bluejay/releases/download/${version}/`,
          name: 'Version',
        },
      });
      fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelPwmFrequency' }), {
        target: {
          value: pwm,
          name: 'PWM Frequency',
        },
      });
    };

    // Validated on the test drone: Bluejay 0.19.2, J-H-40, 24 kHz
    choose('v0.19.2', '24');
    expect(screen.getByText(/firmwareValidatedNote/i)).toBeInTheDocument();
    expect(screen.queryByText(/firmwareNotValidatedNote/i)).not.toBeInTheDocument();

    // Added after test M6: the same version in 48 kHz
    choose('v0.19.2', '48');
    expect(screen.getByText(/firmwareValidatedNote/i)).toBeInTheDocument();

    choose('v0.19.2', '96');
    expect(screen.getByText(/firmwareNotValidatedNote/i)).toBeInTheDocument();

    choose('v0.19.1', '24');
    expect(screen.getByText(/firmwareNotValidatedNote/i)).toBeInTheDocument();
    expect(screen.queryByText(/firmwareValidatedNote/i)).not.toBeInTheDocument();
  });

  //TODO: Once v0.22.0 is released, add this test
  /*
  it('should not show PMW selection for Bluejay v0.22.0 and up', async() => {
    const json = `[{ "tag_name": "v0.22.0", "assets": [{}] }]`;
    global.caches = {
      open: jest.fn().mockImplementation(() =>
        new Promise((resolve) => {
          resolve({ match: () => new Promise((resolve) => resolve(mockJsonResponse(json))) });
        })
      ),
    };

    const configs = {
      versions: {},
      escs: {},
    };

    for(let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const name = source.getName();

      configs.versions[name] = await source.getVersions();
      configs.escs[name] = source.getEscLayouts();
    }

    const onSubmit = jest.fn();
    const onLocalSubmit = jest.fn();
    const onCancel = jest.fn();

    const escMock = {
      settings: { LAYOUT: "#S_H_90#" },
      meta: { signature: 0xE8B2 },
    };

    render(
      <FirmwareSelector
        esc={escMock}
        onCancel={onCancel}
        onLocalSubmit={onLocalSubmit}
        onSubmit={onSubmit}
      />,
      { wrapper: storeRef.wrapper }
    );

    // The layout override is only offered in advanced mode
    expect(screen.queryByText(/forceFlashText/i)).not.toBeInTheDocument();
    expect(screen.getByText(/flashDisclaimer/i)).toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    expect(screen.getByText(/escButtonSelectLocally/i)).toBeInTheDocument();
    expect(screen.getByText(/buttonCancel/i)).toBeInTheDocument();

    expect(screen.getByText(/selectFirmware/i)).toBeInTheDocument();
    expect(screen.getByText(/selectTarget/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole(/combobox/i, { name: 'labelVersion' }), {
      target: {
        value: 'https://github.com/bird-sanctuary/bluejay/releases/download/v0.22.0/',
        name: 'Version',
      },
    });

    expect(screen.queryByText(/96/i)).not.toBeInTheDocument();

    expect(screen.getByText("escButtonSelect")).toBeInTheDocument();
    userEvent.click(screen.getByText('escButtonSelect'));
    expect(onSubmit).toHaveBeenCalled();

    userEvent.click(screen.getByText('escButtonSelectLocally'));
    fireEvent.change(screen.getByTestId('input-file'));
    expect(onLocalSubmit).toHaveBeenCalled();

    userEvent.click(screen.getByText('buttonCancel'));
    expect(onCancel).toHaveBeenCalled();
  });
  */
});
