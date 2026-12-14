import { store } from '../../../store';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
jest.mock('i18next', () => ({
  changeLanguage: () => null,
  t: () => null,
}));
jest.mock('../../../utils/helpers/General', () => ({
  ...jest.requireActual('../../../utils/helpers/General'),
  delay: () => Promise.resolve(),
}));

// The ESCs as the 4-way interface gives them, before any reading
function prepareRead(fails) {
  const {
    setOpen,
    setFourWay,
  } = require('../serialSlice');
  const { setConnected } = require('../escsSlice');
  store.dispatch({ type: 'state/reset' });
  store.dispatch(setOpen(true));
  store.dispatch(setFourWay(false));
  store.dispatch(setConnected(0));

  const { App: AppClass } = require('../');
  const app = new AppClass();
  app.addLogMessage = jest.fn();
  app.measureBatteryBeforeRead = jest.fn();
  app.serial = {
    spinAllMotors: jest.fn(),
    getStatus: jest.fn(async() => ({ armingDisableFlagsReasons: { RX_FAILSAFE: true } })),
    enable4WayInterface: jest.fn(async() => ({ connectedESCs: 2 })),
    startFourWayInterface: jest.fn(),
  };
  const tries = [0, 0];
  app.handleReadEsc = jest.fn(async(i) => {
    tries[i] += 1;
    if(tries[i] <= fails) {
      throw new Error('Message not OK');
    }

    return {
      displayName: `AM32 ${i + 1}`,
      firmwareName: 'AM32',
      layoutRevision: '2',
      settings: {
        NAME: 'AM32',
        MAIN_REVISION: 2,
        SUB_REVISION: 17,
        BOOT_BYTE: 1,
      },
      individualSettings: {},
      meta: { available: true },
    };
  });

  return {
    app,
    tries,
  };
}

describe('App reading the ESCs again (bench TGE-V43)', () => {
  it('should read once more the ESCs that did not answer the first read after the passthrough', async() => {
    const {
      app,
      tries,
    } = prepareRead(1);

    await app.handleReadEscs();

    expect(app.addLogMessage).toHaveBeenCalledWith('readEscsRetry', {
      count: 2,
      round: 1,
      rounds: 3,
    });
    expect(tries).toEqual([2, 2]);
    expect(store.getState().escs.individual.map((esc) => esc.index)).toEqual([0, 1]);
  });

  it('should read again only the ESCs still missing, up to 3 times', async() => {
    const {
      app,
      tries,
    } = prepareRead(0);
    // ESC 2 answers only at the 3rd new read (bench: ESC 4 failed the 1st one)
    let second = 0;
    app.handleReadEsc.mockImplementation(async(i) => {
      tries[i] += 1;
      if(i === 1) {
        second += 1;
        if(second <= 3) {
          throw new Error('Message not OK');
        }
      }

      return {
        displayName: `AM32 ${i + 1}`,
        firmwareName: 'AM32',
        layoutRevision: '2',
        settings: {
          NAME: 'AM32',
          MAIN_REVISION: 2,
          SUB_REVISION: 17,
          BOOT_BYTE: 1,
        },
        individualSettings: {},
        meta: { available: true },
      };
    });

    await app.handleReadEscs();

    expect(tries).toEqual([1, 4]);
    expect(app.addLogMessage).toHaveBeenCalledWith('readEscsRetry', {
      count: 1,
      round: 3,
      rounds: 3,
    });
    expect(store.getState().escs.individual.map((esc) => esc.index)).toEqual([0, 1]);
  });

  it('should never read more than 3 times again', async() => {
    const {
      app,
      tries,
    } = prepareRead(10);

    await app.handleReadEscs();

    expect(tries).toEqual([4, 4]);
    expect(store.getState().escs.individual).toEqual([]);
  });

  it('should not read again when the first read works, nor on a later read', async() => {
    const {
      app,
      tries,
    } = prepareRead(0);

    await app.handleReadEscs();
    expect(app.addLogMessage).not.toHaveBeenCalledWith('readEscsRetry', expect.anything());
    expect(tries).toEqual([1, 1]);

    // Same passthrough: an ESC that fails is not read again
    app.handleReadEsc = jest.fn(async() => {
      throw new Error('Message not OK');
    });
    await app.handleReadEscs();
    expect(app.handleReadEsc).toHaveBeenCalledTimes(2);
    expect(app.addLogMessage).not.toHaveBeenCalledWith('readEscsRetry', expect.anything());
  });
});
