/**
 * Audit de la v45 : envoi des changements préparés hors ligne, remise de la
 * sauvegarde, ESC effacé. L'application, le protocole 4 voies et les textes
 * sont les vrais ; seule la mémoire des ESC (EFM8BB21) est simulée.
 */
import i18next from 'i18next';

import FourWay from '../../../utils/FourWay';
import { COMMANDS } from '../../../utils/FourWayConstants';
import Convert from '../../../utils/helpers/Convert';
import blheliEeprom from '../../../sources/Blheli/eeprom';
import blheliSSettings from '../../../sources/BlheliS/settings';
import bluejayEeprom from '../../../sources/Bluejay/eeprom';
import bluejaySettings from '../../../sources/Bluejay/settings';
import {
  findDrone, keepDrone, listDrones,
} from '../../../utils/KeptDrones';
import {
  countPrepared, getRotationDifferences, 
} from '../../../utils/PreparedChanges';
import {
  getKeptOrigin, withRawPages, 
} from '../../../utils/ErasedOrigin';
import { buildBackup } from '../../../utils/SettingsBackup';
import { store } from '../../../store';
import {
  setConnected,
  setIndividual,
  setIndividualAtIndex,
  setMaster,
} from '../escsSlice';
import {
  setFourWay,
  setOffline,
  setOpen,
} from '../serialSlice';
import { App } from '../';

const EEPROM = 0x1A00;
const UID = '0025003a5856500a20383634';
// printf 'TrueGlide-ESC carte de vol 1:0025003a5856500a20383634' | sha256sum
const PRINT = '24a855e551cb2c24eccbf9aafd8d3bc48169e7d510440026383b4a05fbd98097';

const bluejayBytes = (settings = {}) => Convert.objectToSettingsArray({
  ...Object.fromEntries(Object.keys(bluejayEeprom.LAYOUT).map((name) => [name, 0])),
  ...bluejaySettings.DEFAULTS[208],
  STARTUP_MELODY: new Array(128).fill(1),
  MAIN_REVISION: 0,
  SUB_REVISION: 21,
  LAYOUT_REVISION: 208,
  MOTOR_DIRECTION: 1,
  BEEP_STRENGTH: 40,
  LAYOUT: '#J_H_40#',
  MCU: '#BLHELI$EFM8B21#',
  NAME: 'Bluejay',
  ...settings,
}, bluejayEeprom.LAYOUT, bluejayEeprom.LAYOUT_SIZE);

const blheliSBytes = (settings = {}) => Convert.objectToSettingsArray({
  ...Object.fromEntries(Object.keys(blheliEeprom.LAYOUT).map((name) => [name, 0])),
  ...blheliSSettings.DEFAULTS[33],
  MAIN_REVISION: 16,
  SUB_REVISION: 7,
  LAYOUT_REVISION: 33,
  LAYOUT: '#J_H_40#',
  MCU: '#BLHELI$EFM8B21#',
  NAME: '',
  ...settings,
}, blheliEeprom.LAYOUT, blheliEeprom.LAYOUT_SIZE);

let texts;
let bench;
let questions;
let answer;

// Un drone : la mémoire de chaque ESC, et de vraies pannes d'écriture
function makeBench(images) {
  const drone = {
    memories: images.map((bytes) => {
      const memory = new Uint8Array(0x2000);
      memory.fill(0xFF, EEPROM, EEPROM + 512);
      memory.set(bytes, EEPROM);

      return memory;
    }),
    signatures: images.map(() => 0xE8B2),
    silent: [],
    writes: [],
    // Appelé avant chaque écriture : lever une erreur = écriture ratée
    onWrite: () => {},
  };
  let target = 0;
  const fourWay = new FourWay(jest.fn());
  fourWay.sendMessagePromised = async(command, params = [0], address = 0) => {
    if(command === COMMANDS.cmd_DeviceInitFlash) {
      [target] = params;
    }
    if(drone.silent.includes(target)) {
      throw new Error('no answer');
    }

    const memory = drone.memories[target];
    switch(command) {
      case COMMANDS.cmd_DeviceInitFlash: {
        const signature = drone.signatures[target];

        return { params: [signature & 0xFF, signature >> 8, 0x64, 1] };
      }

      case COMMANDS.cmd_DeviceRead: {
        return { params: memory.slice(address, address + params[0]) };
      }

      case COMMANDS.cmd_DevicePageErase: {
        memory.fill(0xFF, params[0] * 512, (params[0] + 1) * 512);

        return { params: [0] };
      }

      case COMMANDS.cmd_DeviceWrite: {
        drone.onWrite(target);
        drone.writes.push(target);
        memory.set(params, address);

        return { params: [0] };
      }

      default: {
        return { params: [0] };
      }
    }
  };
  drone.serial = {
    disconnect: jest.fn(),
    getFourWayInterfaceInfo: (index) => fourWay.getInfo(index),
    rewriteErasedSettings: (index, esc) => fourWay.rewriteErasedSettings(index, esc),
    writeSettings: (index, esc, settings) => fourWay.writeSettings(index, esc, settings),
  };
  drone.bytes = (index) => Array.from(drone.memories[index].slice(EEPROM, EEPROM + images[index].length));
  drone.value = (index, name) => drone.memories[index][EEPROM + bluejayEeprom.LAYOUT[name].offset];

  return drone;
}

const readButton = (app) => (app.handleReadButton ? app.handleReadButton() : app.handleReadEscs());

async function connect(images) {
  bench = makeBench(images);
  const app = new App();
  app.serial = bench.serial;
  app.fcIdentity = {
    board: 'SPEEDYBEEF405MINI',
    fcUid: UID,
    name: 'Banc',
    print: PRINT,
    uid: UID,
  };
  app.lastConnected = images.length;
  store.dispatch(setConnected(images.length));
  store.dispatch(setOpen(true));
  store.dispatch(setFourWay(true));
  await readButton(app);

  return app;
}

// Récolte, puis « Écrire » hors ligne après le changement de l'écran
async function prepareOffline(app, change) {
  if(!findDrone(app.fcIdentity.uid)) {
    await app.handleKeepOffline();
  }
  store.dispatch(setOpen(false));
  app.handleOpenKeptDrone(app.fcIdentity.uid);
  change();
  app.handlePrepareOffline();
  await app.handleCloseOffline();
  store.dispatch(setOpen(true));
  store.dispatch(setFourWay(true));
  await readButton(app);
}

const setCommon = (values) => store.dispatch(setMaster({
  ...store.getState().escs.master,
  ...values,
}));
const setOwn = (index, values) => {
  const esc = store.getState().escs.individual.find((item) => item.index === index);
  store.dispatch(setIndividualAtIndex({
    index,
    settings: {
      ...esc,
      individualSettings: {
        ...esc.individualSettings,
        ...values,
      },
    },
  }));
};

// Les lignes du journal, telles qu'affichées, depuis le dernier appel
let logStart = 0;
const newLog = async() => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  const lines = store.getState().log.logTimestamped.map((line) => line.html);
  const fresh = lines.slice(logStart);
  logStart = lines.length;

  return fresh.join('\n');
};

beforeAll(async() => {
  texts = {
    common: require('../../../translations/fr/common.json'),
    log: require('../../../translations/fr/log.json'),
  };
  await i18next.init({
    fallbackLng: 'fr',
    interpolation: { escapeValue: false },
    lng: 'fr',
    resources: { fr: texts },
  });
});

beforeEach(async() => {
  localStorage.clear();
  URL.createObjectURL = jest.fn(() => 'blob:x');
  URL.revokeObjectURL = jest.fn();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  questions = [];
  answer = () => true;
  window.confirm = (text) => {
    questions.push(text);

    return answer(text);
  };
  await newLog();
});

afterEach(() => {
  jest.restoreAllMocks();
  delete window.confirm;
  store.dispatch(setOffline(null));
  store.dispatch(setIndividual([]));
  store.dispatch(setMaster({}));
  store.dispatch(setConnected(0));
  store.dispatch(setOpen(false));
  store.dispatch(setFourWay(false));
});

describe('E1 : seulement ce qui est écrit et relu est dit envoyé', () => {
  it('sens seul : rien d\'envoyé, c\'est dit, et le changement reste préparé', async() => {
    const app = await connect([bluejayBytes(), bluejayBytes()]);
    await newLog();
    await prepareOffline(app, () => setOwn(1, { MOTOR_DIRECTION: 2 }));
    // Dit dès la préparation
    expect(await newLog()).toMatch(/ESC 2 : le sens .* ne sera PAS envoyé/);

    await app.handleSendPrepared();
    const log = await newLog();
    expect(log).not.toMatch(/envoyé\(s\) et relu\(s\) identiques/);
    expect(log).toMatch(/Rien n'a été écrit/);
    expect(log).toMatch(/PAS envoyé : 1 changement\(s\) du sens .*ESC 2/);
    expect(bench.writes).toEqual([]);
    expect(countPrepared(findDrone(UID))).toEqual(1);
  });

  it('sens et bip : 4 envoyés, pas 5, et le sens reste préparé', async() => {
    const app = await connect([1, 2, 3, 4].map(() => bluejayBytes()));
    await prepareOffline(app, () => {
      setCommon({ BEEP_STRENGTH: 70 });
      setOwn(2, { MOTOR_DIRECTION: 2 });
    });
    await newLog();
    await app.handleSendPrepared();
    const log = await newLog();
    expect(questions[questions.length - 1]).toMatch(/Envoyer 4 changement/);
    expect(log).toMatch(/^4 changement\(s\) envoyé\(s\) et relu\(s\) identiques$/m);
    expect(log).toMatch(/PAS envoyé : 1 changement\(s\) du sens .*ESC 3/);
    expect([0, 1, 2, 3].map((i) => bench.value(i, 'BEEP_STRENGTH'))).toEqual([70, 70, 70, 70]);
    expect([0, 1, 2, 3].map((i) => bench.value(i, 'MOTOR_DIRECTION'))).toEqual([1, 1, 1, 1]);
    const drone = findDrone(UID);
    expect(countPrepared(drone)).toEqual(1);
    expect(drone.prepared.escs.map((esc) => esc.index)).toEqual([2]);
    expect(drone.backup.escs.map((esc) => esc.settings.BEEP_STRENGTH)).toEqual([70, 70, 70, 70]);

    // Le sens réglé avec les ESC branchés : plus rien à envoyer ensuite
    setOwn(2, { MOTOR_DIRECTION: 2 });
    await app.handleWriteSettings();
    await readButton(app);
    await app.handleSendPrepared();
    expect(await newLog()).toMatch(/1 changement\(s\) préparé\(s\) déjà présent/);
    expect(findDrone(UID).prepared).toBeNull();
  });

  it('valeur hors des limites : dite, pas comptée, gardée', async() => {
    const app = await connect([bluejayBytes()]);
    await prepareOffline(app, () => setCommon({
      BEACON_STRENGTH: 90,
      BEEP_STRENGTH: 300,
    }));
    await newLog();
    await app.handleSendPrepared();
    const log = await newLog();
    expect(log).toMatch(/^1 changement\(s\) envoyé/m);
    expect(log).toMatch(/PAS envoyé, valeur hors des limites : ESC 1/);
    expect(countPrepared(findDrone(UID))).toEqual(1);
  });

  it('AM32 : le mode 3D et le mode voiture préparés ne sont pas dits envoyés', async() => {
    const am32 = {
      displayName: 'BANC_4IN1 - AM32, 2.17, Bootloader v13 (PB4), MCU: G071',
      firmwareName: 'AM32',
      index: 0,
      layoutRevision: '2',
      meta: { available: true },
      settings: {
        BIDIRECTIONAL_MODE: 0,
        BOOT_BYTE: 1,
        LAYOUT: 'BANC_4IN1',
        MAIN_REVISION: 2,
        MOTOR_DIRECTION: 0,
        NAME: 'BANC_4IN1',
        RC_CAR_REVERSING: 0,
        SUB_REVISION: 17,
      },
    };
    const app = await connect([bluejayBytes()]);
    app.serial = { writeSettings: jest.fn() };
    app.handleReadEscs = async() => {
      app.keepEscSettings([am32]);
      store.dispatch(setIndividual([am32]));
    };
    await app.handleReadEscs();
    await app.handleKeepOffline();
    const drone = findDrone(UID);
    keepDrone({
      ...drone,
      prepared: {
        escs: [{
          index: 0,
          settings: {
            ...am32.settings,
            BIDIRECTIONAL_MODE: 1,
            RC_CAR_REVERSING: 1,
          },
        }],
      },
    });
    await newLog();
    await app.handleSendPrepared();
    const log = await newLog();
    expect(log).not.toMatch(/envoyé\(s\) et relu\(s\)/);
    expect(log).toMatch(/PAS envoyé : 2 changement/);
    expect(app.serial.writeSettings).not.toHaveBeenCalled();
    expect(countPrepared(findDrone(UID))).toEqual(2);
  });

  it('un ESC sans rien à écrire mais non relu garde ses changements', async() => {
    const app = await connect([bluejayBytes(), bluejayBytes()]);
    await prepareOffline(app, () => {
      setCommon({ BEEP_STRENGTH: 70 });
      setOwn(1, { MOTOR_DIRECTION: 2 });
    });
    // Pendant l'écriture de l'ESC 1, l'ESC 2 (déjà à 70) ne répond plus
    bench.memories[1][EEPROM + bluejayEeprom.LAYOUT.BEEP_STRENGTH.offset] = 70;
    await readButton(app);
    bench.onWrite = () => {
      bench.silent = [1];
    };
    await app.handleSendPrepared();
    expect(findDrone(UID).prepared.escs.map((esc) => esc.index)).toEqual([1]);
    expect(countPrepared(findDrone(UID))).toEqual(2);
  });
});

describe('E2 : gaz mini, maxi et centre de BLHeli_S', () => {
  const PPM = {
    PPM_CENTER_THROTTLE: 123,
    PPM_MAX_THROTTLE: 209,
    PPM_MIN_THROTTLE: 38,
  };
  const inEsc = () => Object.keys(PPM).map((name) => bench.memories[0][EEPROM + blheliEeprom.LAYOUT[name].offset]);

  it('sont envoyés, écrits et relus', async() => {
    const app = await connect([blheliSBytes()]);
    expect(store.getState().escs.individual[0].firmwareName).toEqual('BLHeli_S');
    await prepareOffline(app, () => setOwn(0, PPM));
    await newLog();
    await app.handleSendPrepared();
    const log = await newLog();
    expect(inEsc()).toEqual(Object.values(PPM));
    expect(log).toMatch(/^3 changement\(s\) envoyé/m);
    expect(log).not.toMatch(/hors des limites/);
    // La question montre les valeurs de l'écran
    expect(questions[questions.length - 1]).toMatch(/1148 μs → 1152 μs/);
  });

  it('sont remis depuis un fichier, bornes comprises', async() => {
    const app = await connect([blheliSBytes(PPM)]);
    const file = JSON.stringify(buildBackup(store.getState().escs.individual));
    bench.memories[0].set(blheliSBytes(), EEPROM);
    await readButton(app);
    await app.handleRestoreSettings(file);
    expect(inEsc()).toEqual(Object.values(PPM));

    // 1504 µs au plus pour le mini : 130 (1520 µs) reste refusé
    await newLog();
    const bad = JSON.parse(file);
    bad.escs[0].settings.PPM_MIN_THROTTLE = 130;
    await app.handleRestoreSettings(JSON.stringify(bad));
    expect(await newLog()).toMatch(/hors des limites.*Gaz minimum PPM/);
    expect(inEsc()).toEqual(Object.values(PPM));
  });
});

describe('E3 et E4 : sauvegarde remise, ou pas', () => {
  const isRestoreQuestion = (text) => /Remettre les réglages sauvegardés/.test(text);
  const isRewriteQuestion = (text) => /sont effacés\. Remettre/.test(text);
  const send = async(change) => {
    const app = await connect([1, 2, 3, 4].map(() => bluejayBytes()));
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    change(app);
    questions = [];
    await newLog();
    await app.handleSendPrepared();

    return app;
  };
  // La première écriture de l'ESC 3 rate, sa page déjà effacée
  const failThird = () => {
    let failed = false;
    bench.onWrite = (index) => {
      if(index === 2 && !failed) {
        failed = true;
        throw new Error('no answer');
      }
    };
  };

  it('USB coupé pendant l\'envoi : aucune remise proposée, aucun succès annoncé', async() => {
    await send((app) => {
      bench.onWrite = (index) => {
        if(index === 1) {
          app.serial = undefined;
          app.lastConnected = 0;
          store.dispatch(setIndividual([]));
          throw new Error('unplugged');
        }
      };
    });
    const log = await newLog();
    expect(bench.value(0, 'BEEP_STRENGTH')).toEqual(70);
    expect(questions.some(isRestoreQuestion)).toBeFalsy();
    expect(log).not.toMatch(/rien n'est perdu|Sauvegarde remise/);
    expect(log).toMatch(/Aucun ESC relu : rien ne peut être remis/);
    expect(countPrepared(findDrone(UID))).toEqual(4);
  });

  it('ESC effacé non réparé : nommé, jamais « remis », récolte gardée', async() => {
    answer = (text) => !isRewriteQuestion(text);
    const app = await send(failThird);
    let log = await newLog();
    expect(bench.bytes(2).every((byte) => byte === 0xFF)).toBeTruthy();
    expect(questions.some(isRestoreQuestion)).toBeTruthy();
    expect([0, 1, 3].map((i) => bench.value(i, 'BEEP_STRENGTH'))).toEqual([40, 40, 40]);
    expect(log).not.toMatch(/rien n'est perdu/);
    expect(log).toMatch(/Sauvegarde PAS remise sur l'ESC 3 /);
    expect(log).toMatch(/ESC 3 : tous ses réglages sont effacés .*NE PAS VOLER/);
    expect(countPrepared(findDrone(UID))).toEqual(4);

    // Ni envoi, ni « refaire la récolte », ni récolte qui remplace la bonne
    const { backup } = findDrone(UID);
    await app.handleSendPrepared();
    await app.handleKeepOffline();
    log = await newLog();
    expect(log).toMatch(/Rien n'a été envoyé : les réglages de l'ESC 3 sont effacés/);
    expect(log).not.toMatch(/refaire la récolte avant/);
    expect(log).toMatch(/Récolte refusée/);
    expect(findDrone(UID).backup).toEqual(backup);

    // Les autres ESC restent réglables, l'effacé est sauté
    await app.handleWriteSettings();
    expect(await newLog()).toMatch(/ESC 3 sauté : tous ses réglages sont effacés/);
    expect(bench.bytes(2).every((byte) => byte === 0xFF)).toBeTruthy();
  });

  it('ESC effacé : remis octet pour octet après la question, puis tout est relu identique', async() => {
    const before = Array.from(bluejayBytes());
    await send(failThird);
    const log = await newLog();
    expect(questions.filter(isRewriteQuestion)).toHaveLength(1);
    expect(questions.find(isRewriteQuestion)).toMatch(/ESC 3/);
    [0, 1, 2, 3].forEach((index) => expect(bench.bytes(index)).toEqual(before));
    expect(log).toMatch(/ESC 3 : réglages d'avant remis et relus identiques/);
    expect(log).toMatch(/Sauvegarde remise et relue identique sur tous les ESC/);
    expect(log).not.toMatch(/PAS remise/);
    expect(countPrepared(findDrone(UID))).toEqual(4);
  });

  it('un BLHeli_S effacé n\'est jamais « relu identique »', async() => {
    const app = await connect([blheliSBytes({ BEEP_STRENGTH: 70 })]);
    const file = JSON.stringify(buildBackup(store.getState().escs.individual));
    bench.memories[0].set(blheliSBytes(), EEPROM);
    await readButton(app);
    bench.onWrite = () => {
      throw new Error('no answer');
    };
    answer = (text) => !isRewriteQuestion(text) && !isRestoreQuestion(text);
    await newLog();
    await app.handleRestoreSettings(file);
    const log = await newLog();
    expect(log).not.toMatch(/ESC 1 : relu, identique/);
    expect(log).toMatch(/ESC 1 : relu différent d'avant/);
  });

  describe('remise d\'un ESC effacé : jamais dans le doute', () => {
    const erase = (index) => bench.memories[index].fill(0xFF, EEPROM, EEPROM + 512);
    const refused = async(app, reason) => {
      questions = [];
      await newLog();
      bench.writes = [];
      await app.handleReadButton();
      expect(bench.writes).toEqual([]);
      expect(await newLog()).toMatch(reason);
    };

    it('pas lu dans cette connexion', async() => {
      const app = await connect([bluejayBytes(), new Uint8Array(255).fill(0xFF)]);
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('autre processeur', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      bench.signatures[1] = 0xE8B1;
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('un autre ESC a changé (autre 4en1)', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      bench.memories[0].set(bluejayBytes({ LAYOUT: '#B_H_30#' }), EEPROM);
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('un ESC non lu', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      bench.silent = [0];
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('après un flash de cet ESC', async() => {
      const { setTargets } = require('../escsSlice');
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      app.serial.flashPreflight = jest.fn();
      app.serial.getLastFlashError = () => 'write';
      app.serial.writeHex = jest.fn(async() => null);
      store.dispatch(setTargets([1]));
      await app.flash('', false, 'same');
      erase(1);
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('après une déconnexion', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      app.serialApi = { getPorts: async() => [] };
      await app.serialDisconnectHandler();
      app.serial = bench.serial;
      app.lastConnected = 2;
      store.dispatch(setConnected(2));
      erase(1);
      await refused(app, /ESC 2 effacé : ce logiciel ne peut pas/);
      expect(questions).toEqual([]);
    });

    it('réponse « Annuler »', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      answer = () => false;
      await refused(app, /ESC 2 : réglages toujours effacés, rien n'a été écrit/);
      expect(questions).toHaveLength(1);
    });

    it('mémoire plus effacée au moment d\'écrire', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      const other = bluejayBytes({ LAYOUT: '#B_H_30#' });
      answer = () => {
        bench.memories[1].set(other, EEPROM);

        return true;
      };
      await refused(app, /ESC 2 : les réglages n'ont pas pu être remis/);
      expect(bench.bytes(1)).toEqual(Array.from(other));
    });

    it('nouvelle écriture ratée : dit, jamais « remis »', async() => {
      const app = await connect([bluejayBytes(), bluejayBytes()]);
      erase(1);
      bench.onWrite = () => {
        throw new Error('no answer');
      };
      await refused(app, /ESC 2 : les réglages n'ont pas pu être remis/);
    });
  });
});

describe('E5 : drone gardé par la v44', () => {
  const WORDS = [0x25003a, 0x5856500a, 0x20383634];

  it('ancien identifiant de 23 chiffres : dit à la lecture, avec les changements à refaire', async() => {
    const old = `0${WORDS.map((word) => word.toString(16)).join('')}`;
    expect(old).toHaveLength(23);
    let app = await connect([bluejayBytes()]);
    app.fcIdentity.uid = old;
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));

    // Reconnecté avec la version actuelle, par la vraie connexion
    app = new App();
    store.dispatch(setOpen(false));
    store.dispatch(setIndividual([]));
    const answers = {
      getApiVersion: { apiVersion: '1.46' },
      getBoardInfo: { boardName: 'SPEEDYBEEF405MINI' },
      getBuildInfo: { buildInfo: '' },
      getCraftName: { craftName: 'Banc' },
      getFcVariant: { flightControllerIdentifier: 'BTFL' },
      getFcVersion: { flightControllerVersion: '4.5' },
      getFeatures: {},
      getMotorData: [1000],
      getUid: { uid: WORDS },
    };
    app.serial = {
      ...bench.serial,
      ...Object.fromEntries(Object.entries(answers).map(([name, value]) => [name, async() => value])),
      close: jest.fn(),
      open: jest.fn(),
      setLogCallback: jest.fn(),
      setMotorStopValue: jest.fn(),
    };
    await app.handleConnect({ preventDefault: () => {} });
    expect(app.fcIdentity.uid).toEqual(UID);
    app.lastConnected = 1;
    store.dispatch(setFourWay(true));
    await newLog();
    await readButton(app);
    const log = await newLog();
    expect(log).toMatch(/Banc \(SPEEDYBEEF405MINI\) est gardé hors ligne dans un ancien format/);
    expect(log).toMatch(/1 changement\(s\) à refaire : ESC 1 .*40 → 70/);

    // Jamais relié : rien n'est envoyé
    await app.handleSendPrepared();
    expect(bench.writes).toEqual([]);
    expect(listDrones()).toHaveLength(1);
  });
});

describe('m2 : deux onglets sur le même drone', () => {
  const openInTab = (app) => {
    store.dispatch(setOffline(null));
    store.dispatch(setOpen(false));
    app.handleOpenKeptDrone(UID);
  };

  it('le second « Écrire » n\'efface pas les changements du premier', async() => {
    const first = await connect([bluejayBytes()]);
    await first.handleKeepOffline();
    const second = new App();
    openInTab(first);
    openInTab(second);

    setCommon({ BEEP_STRENGTH: 70 });
    first.handlePrepareOffline();
    setCommon({
      BEACON_STRENGTH: 90,
      BEEP_STRENGTH: 40,
    });
    await newLog();
    second.handlePrepareOffline();
    expect(await newLog()).toMatch(/Rien n'a été préparé : ces ESC hors ligne ont été changés/);
    const [prepared] = findDrone(UID).prepared.escs;
    expect(prepared.settings.BEEP_STRENGTH).toEqual(70);
    expect(prepared.settings.BEACON_STRENGTH).not.toEqual(90);

    // Le premier onglet peut continuer
    first.handlePrepareOffline();
    expect(await newLog()).toMatch(/changement\(s\) préparé\(s\)/);
  });

  it('un drone supprimé ailleurs est dit, pas recréé', async() => {
    const app = await connect([bluejayBytes()]);
    await app.handleKeepOffline();
    openInTab(app);
    localStorage.clear();
    await newLog();
    app.handlePrepareOffline();
    expect(await newLog()).toMatch(/Rien n'a été préparé/);
    expect(listDrones()).toEqual([]);
  });

  it('des changements préparés ailleurs pendant l\'envoi restent préparés', async() => {
    const app = await connect([bluejayBytes()]);
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    answer = () => {
      const drone = findDrone(UID);
      drone.prepared.escs[0].settings.BEACON_STRENGTH = 90;
      keepDrone(drone);

      return true;
    };
    await app.handleSendPrepared();
    expect(bench.value(0, 'BEEP_STRENGTH')).toEqual(70);
    const drone = findDrone(UID);
    expect(countPrepared(drone)).toEqual(1);
    expect(drone.prepared.escs[0].settings.BEACON_STRENGTH).toEqual(90);
  });

  it('une récolte ne remplace pas des changements préparés ailleurs pendant la question', async() => {
    const app = await connect([bluejayBytes()]);
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    answer = () => {
      const drone = findDrone(UID);
      drone.prepared.escs[0].settings.BEACON_STRENGTH = 90;
      keepDrone(drone);

      return true;
    };
    await app.handleKeepOffline();
    expect(countPrepared(findDrone(UID))).toEqual(2);
  });
});

describe('N1 : sens différent de la récolte (valeurs d\'usine après une coupure)', () => {
  const HARVEST = [bluejayBytes(), bluejayBytes({ MOTOR_DIRECTION: 2 }), bluejayBytes(), bluejayBytes()];
  const DIFFERS = /ESC 2 : sens différent de la récolte \(récolte Reversed, ESC Normal\)/;

  // L'ESC 2 a redémarré avec ses valeurs d'usine
  const backToFactory = () => bench.memories[1].set(bluejayBytes({ MOTOR_DIRECTION: 1 }), EEPROM);

  async function beepPreparedThenFactory() {
    const app = await connect(HARVEST);
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    backToFactory();
    await newLog();
    await readButton(app);

    return app;
  }

  it('dit à la lecture, en premier dans la question, et à la fin de l\'envoi', async() => {
    const app = await beepPreparedThenFactory();
    expect(await newLog()).toMatch(DIFFERS);

    questions = [];
    await app.handleSendPrepared();
    const log = await newLog();
    expect(questions[0]).toMatch(/^ATTENTION, le sens/);
    expect(questions[0]).toMatch(DIFFERS);
    expect(questions[0]).not.toMatch(/récolter à nouveau/);
    expect(log).toMatch(/^4 changement\(s\) envoyé\(s\) et relu\(s\) identiques$/m);
    expect(log.trim().split('\n').pop()).toMatch(/ESC 2 : sens différent .* Ne pas voler avant contrôle au banc/);
    expect(log.match(/sens différent de la récolte/g)).toHaveLength(1);

    // Le sens n'est pas écrit, et la récolte garde celui d'origine
    expect([0, 1, 2, 3].map((i) => bench.value(i, 'MOTOR_DIRECTION'))).toEqual([1, 1, 1, 1]);
    const drone = findDrone(UID);
    expect(drone.backup.escs.map((esc) => esc.settings.MOTOR_DIRECTION)).toEqual([1, 2, 1, 1]);
    expect(drone.backup.escs.map((esc) => esc.settings.BEEP_STRENGTH)).toEqual([70, 70, 70, 70]);
    expect(countPrepared(drone)).toEqual(0);

    // Toujours dit à la lecture suivante, jusqu'à une nouvelle récolte
    await readButton(app);
    expect(await newLog()).toMatch(DIFFERS);
  });

  it('question annulée : rien d\'écrit, tout reste préparé', async() => {
    const app = await beepPreparedThenFactory();
    answer = () => false;
    await app.handleSendPrepared();
    expect(bench.writes).toEqual([]);
    expect(countPrepared(findDrone(UID))).toEqual(4);
  });

  it('changement hors limites gardé : le sens d\'usine ne devient pas un changement préparé', async() => {
    const app = await connect(HARVEST);
    await prepareOffline(app, () => setCommon({
      BEACON_STRENGTH: 90,
      BEEP_STRENGTH: 300,
    }));
    backToFactory();
    await readButton(app);
    await app.handleSendPrepared();
    const drone = findDrone(UID);
    expect(countPrepared(drone)).toEqual(4);
    expect(drone.prepared.escs[1].settings.MOTOR_DIRECTION).toEqual(2);
  });

  it('nouvelle récolte : question d\'abord, l\'annuler garde le bon sens', async() => {
    const app = await connect(HARVEST);
    await app.handleKeepOffline();
    backToFactory();
    await readButton(app);
    await newLog();
    questions = [];
    answer = () => false;
    await app.handleKeepOffline();
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(DIFFERS);
    expect(await newLog()).toMatch(/Récolte annulée/);
    expect(findDrone(UID).backup.escs[1].settings.MOTOR_DIRECTION).toEqual(2);

    answer = () => true;
    await app.handleKeepOffline();
    expect(findDrone(UID).backup.escs[1].settings.MOTOR_DIRECTION).toEqual(1);
    await newLog();
    await readButton(app);
    expect(await newLog()).not.toMatch(/différent de la récolte/);
  });

  it('sens préparé par le pilote et déjà réglé dans l\'ESC : pas un écart', async() => {
    const app = await connect([bluejayBytes(), bluejayBytes()]);
    await prepareOffline(app, () => setOwn(1, { MOTOR_DIRECTION: 2 }));
    setOwn(1, { MOTOR_DIRECTION: 2 });
    await app.handleWriteSettings();
    await newLog();
    await readButton(app);
    await app.handleSendPrepared();
    expect(await newLog()).not.toMatch(/différent de la récolte/);
    expect(findDrone(UID).backup.escs[1].settings.MOTOR_DIRECTION).toEqual(2);
  });

  it('AM32 : mode 3D et mode voiture aussi', () => {
    const esc = (settings) => ({
      firmwareName: 'AM32',
      index: 0,
      layoutRevision: '2',
      settings: {
        MAIN_REVISION: 2,
        SUB_REVISION: 17,
        ...settings,
      },
    });
    const drone = {
      backup: {
        escs: [esc({
          BIDIRECTIONAL_MODE: 1,
          MOTOR_DIRECTION: 0,
          RC_CAR_REVERSING: 1,
        })],
      },
    };
    const names = getRotationDifferences(drone, [esc({
      BIDIRECTIONAL_MODE: 0,
      MOTOR_DIRECTION: 0,
      RC_CAR_REVERSING: 0,
    })]).map((change) => change.name);
    expect(names).toEqual(['BIDIRECTIONAL_MODE', 'RC_CAR_REVERSING']);
  });
});

it('relu différent : le libellé de l\'écran, pas le nom interne', async() => {
  const app = await connect([bluejayBytes()]);
  await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
  bench.serial.writeSettings = async() => {};
  answer = (text) => !/remettre/i.test(text);
  await newLog();
  await app.handleSendPrepared();
  const log = await newLog();
  expect(log).toMatch(/ESC 1 : relu différent de ce qui a été écrit : /);
  expect(log).not.toMatch(/BEEP_STRENGTH/);
});

describe('N2 : ESC effacé dans une nouvelle connexion', () => {
  const BYTES = Array.from(bluejayBytes());
  const isKeptQuestion = (text) => /Remettre ceux gardés le/.test(text);
  const wipe = (index) => bench.memories[index].fill(0xFF, EEPROM, EEPROM + 512);

  // Page d'un ESC redémarré après l'effacement, d'après les sources (Bluejay
  // 0.21 Modules/Eeprom.asm ; BLHeli_S 16.7 BLHeliPgm.inc) : réglages d'usine,
  // modèle, processeur, nom et mélodie laissés vides
  const restart = (index, settings = {}) => {
    const bytes = bluejayBytes(settings);
    bytes.fill(0xFF, 0x40);
    bench.memories[index].fill(0xFF, EEPROM, EEPROM + 512);
    bench.memories[index].set(bytes, EEPROM);
  };

  // Nouvelle page, même drone : rien n'a été lu avant
  async function reconnect(change = () => {}) {
    const app = new App();
    app.serial = bench.serial;
    app.fcIdentity = {
      board: 'SPEEDYBEEF405MINI',
      fcUid: UID,
      name: 'Banc',
      print: PRINT,
      uid: UID,
    };
    app.lastConnected = bench.memories.length;
    store.dispatch(setIndividual([]));
    store.dispatch(setConnected(bench.memories.length));
    store.dispatch(setOpen(true));
    store.dispatch(setFourWay(true));
    change(app);
    questions = [];
    bench.writes = [];
    await newLog();
    await readButton(app);

    return app;
  }

  async function harvested() {
    const app = await connect([1, 2, 3, 4].map(() => bluejayBytes()));
    await app.handleKeepOffline();

    return app;
  }

  [
    ['page vide', wipe],
    ['ESC redémarré, identité vide', (index) => restart(index, { MOTOR_DIRECTION: 2 })],
  ].forEach(([name, erase]) => it(`de bout en bout : coupure, nouvelle connexion, remise, envoi (${name})`, async() => {
    const app = await harvested();
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    let count = 0;
    bench.onWrite = () => {
      count += 1;
      if(count === 3) {
        app.serial = undefined;
        app.lastConnected = 0;
        store.dispatch(setIndividual([]));
        throw new Error('unplugged');
      }
    };
    answer = (text) => !isKeptQuestion(text) && !/Remettre/.test(text);
    await app.handleSendPrepared();
    bench.onWrite = () => {};
    const erased = [0, 1, 2, 3].find((index) => bench.bytes(index).every((byte) => byte === 0xFF));
    expect(erased).toEqual(2);
    erase(erased);

    answer = () => true;
    const again = await reconnect();
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/^Les réglages de l'ESC 3 sont effacés\. Remettre ceux gardés le/);
    expect(questions[0]).toMatch(/J-H-40 - Bluejay, 0\.21/);
    expect(questions[0]).toMatch(/jamais changé ni flashé/);
    let log = await newLog();
    expect(log).toMatch(/ESC 3 : tous ses réglages sont effacés/);
    expect(log).toMatch(/ESC 3 : réglages d'avant remis et relus identiques\. Vérifiez le sens du moteur au banc/);
    expect(bench.bytes(2)).toEqual(BYTES);
    expect(bench.writes).toEqual([2]);

    await again.handleSendPrepared();
    log = await newLog();
    expect([0, 1, 2, 3].map((i) => bench.value(i, 'BEEP_STRENGTH'))).toEqual([70, 70, 70, 70]);
    expect(countPrepared(findDrone(UID))).toEqual(0);
    expect(log).not.toMatch(/Ne pas voler|NE PAS VOLER/);

    // La récolte tient maintenant les octets envoyés : remise encore possible
    const sent = bench.bytes(1);
    erase(1);
    await reconnect();
    expect(bench.bytes(1)).toEqual(sent);
  }));

  it('identité vide : ni récolte, ni envoi, ni écriture', async() => {
    const app = await harvested();
    await prepareOffline(app, () => setCommon({ BEEP_STRENGTH: 70 }));
    const { backup } = findDrone(UID);
    restart(2);
    answer = () => false;
    const again = await reconnect();
    await again.handleKeepOffline();
    await again.handleSendPrepared();
    const log = await newLog();
    expect(log).toMatch(/ESC 3 : réglages toujours effacés, rien n'a été écrit/);
    expect(log).toMatch(/Récolte refusée/);
    expect(log).toMatch(/Rien n'a été envoyé : les réglages de l'ESC 3 sont effacés/);
    expect(log).not.toMatch(/refaire la récolte/);
    expect(bench.writes).toEqual([]);
    expect(findDrone(UID).backup).toEqual(backup);
  });

  it('identité à moitié vide : pas un ESC effacé, rien n\'est proposé', async() => {
    await harvested();
    bench.memories[2].fill(0xFF, EEPROM + 0x40, EEPROM + 0x60);
    await reconnect();
    expect(questions).toEqual([]);
    expect(bench.writes).toEqual([]);
  });

  const change = (update) => {
    const drone = findDrone(UID);
    update(drone);
    keepDrone(drone);
  };
  const first = 0;
  it.each([
    ['récolte sans octets (ancienne)', /n'ont pas été gardés/, () => change((drone) => {
      delete drone.backup.escs[2].raw;
    })],
    ['autre carte de vol', /n'ont pas été gardés/, () => {}, (app) => {
      app.fcIdentity.uid = 'ffffffffffffffffffffffff';
    }],
    ['autre nombre d\'ESC', /nombre d'ESC/, () => change((drone) => {
      drone.backup.count = 3;
      drone.backup.escs = drone.backup.escs.slice(1);
    })],
    ['un ESC non lu', /un ESC n'est pas lu/, () => {
      bench.silent = [first];
    }],
    ['autre processeur', /son processeur n'est pas/, () => {
      bench.signatures[2] = 0xE8B1;
    }],
    ['un autre ESC a changé', /les autres ESC/, () => {
      bench.memories[first].set(bluejayBytes({ LAYOUT: '#B_H_30#' }), EEPROM);
    }],
    ['un autre ESC est effacé aussi', /les autres ESC/, () => wipe(first)],
    ['octets coupés', /abîmés ou incomplets/, () => change((drone) => {
      drone.backup.escs[2].raw.bytes = drone.backup.escs[2].raw.bytes.slice(0, -2);
    })],
    ['octets changés', /abîmés ou incomplets/, () => change((drone) => {
      drone.backup.escs[2].raw.bytes = drone.backup.escs[2].raw.bytes.replace(/^..../, '0014');
    })],
    ['modèle illisible', /abîmés ou incomplets/, () => change((drone) => {
      const { raw } = drone.backup.escs[2];
      raw.bytes = `${raw.bytes.slice(0, 0x80)}${'20'.repeat(16)}${raw.bytes.slice(0xA0)}`;
      drone.backup.escs[2].settings.LAYOUT = '';
    })],
    ['processeur des octets pas d\'accord avec la signature', /abîmés ou incomplets/, () => {
      change((drone) => {
        drone.backup.escs[2].raw.signature = 0xE8B1;
      });
      bench.signatures[2] = 0xE8B1;
    }],
    ['flashé depuis (date gardée)', /flashé depuis/, () => change((drone) => {
      drone.flashed = { 2: '2999-01-01T00:00:00.000Z' };
    })],
    ['flashé depuis (autre version au redémarrage)', /flashé depuis/, () => restart(2, { SUB_REVISION: 20 })],
  ])('refus : %s', async(...row) => {
    const [, reason, prepare, connection] = row;
    await harvested();
    wipe(2);
    prepare();
    const before = bench.memories.map((memory) => Array.from(memory));
    await reconnect(connection);
    expect(questions).toEqual([]);
    expect(await newLog()).toMatch(new RegExp(`ESC 3 effacé : ce logiciel ne peut pas réparer cet ESC .*${reason.source}`));
    expect(bench.memories.map((memory) => Array.from(memory))).toEqual(before);
  });

  it('AM32 effacé : jamais remis', () => {
    const erased = {
      index: 0,
      isArm: true,
      meta: { signature: 0x3506 },
      settingsArray: new Array(48).fill(0xFF),
    };
    expect(getKeptOrigin(erased, null, {}).reason).toEqual('type');
  });

  it('un flash date le drone gardé, et la date suit la nouvelle récolte', async() => {
    const { setTargets } = require('../escsSlice');
    const app = await harvested();
    app.serial.flashPreflight = jest.fn();
    app.serial.getLastFlashError = () => 'write';
    app.serial.writeHex = jest.fn(async() => null);
    store.dispatch(setTargets([1]));
    await app.flash('', false, 'same');
    expect(Object.keys(findDrone(UID).flashed)).toEqual(['1']);
    wipe(1);
    await reconnect();
    expect(questions).toEqual([]);
    expect(await newLog()).toMatch(/ESC 2 effacé .*flashé depuis/);
    bench.memories[1].set(bluejayBytes(), EEPROM);
    const again = await reconnect();
    await again.handleKeepOffline();
    expect(Object.keys(findDrone(UID).flashed)).toEqual(['1']);
  });

  describe('depuis le fichier de sauvegarde', () => {
    const getEscFile = (app) => {
      const inEscs = store.getState().escs.individual.map(app.getEscInEscs);

      return JSON.stringify(withRawPages(buildBackup(inEscs), inEscs, PRINT));
    };

    it('sans récolte : remis, puis plus rien à écrire', async() => {
      const file = getEscFile(await connect([bluejayBytes(), bluejayBytes()]));
      restart(1);
      const app = await reconnect();
      expect(await newLog()).toMatch(/ESC 2 effacé .*n'ont pas été gardés/);
      await app.handleRestoreSettings(file);
      expect(questions.filter(isKeptQuestion)).toHaveLength(1);
      expect(bench.bytes(1)).toEqual(BYTES);
      expect(await newLog()).toMatch(/ESC 2 : réglages d'avant remis/);
    });

    it.each([
      ['fichier sans carte de vol', (file) => delete file.board, /carte de vol/],
      ['fichier d\'une autre carte', (file) => Object.assign(file, { board: 'f'.repeat(64) }), /carte de vol/],
      ['identifiant en clair au lieu de l\'empreinte', (file) => Object.assign(file, { board: UID }), /carte de vol/],
      ['fichier d\'avant, sans octets', (file) => file.escs.forEach((esc) => delete esc.raw), /n'ont pas été gardés/],
    ])('refus : %s', async(name, update, reason) => {
      const file = JSON.parse(getEscFile(await connect([bluejayBytes(), bluejayBytes()])));
      update(file);
      wipe(1);
      const app = await reconnect();
      await newLog();
      await app.handleRestoreSettings(JSON.stringify(file));
      expect(questions.some(isKeptQuestion)).toBeFalsy();
      expect(await newLog()).toMatch(reason);
      expect(bench.bytes(1).every((byte) => byte === 0xFF)).toBeTruthy();
    });
  });
});

describe('l\'identifiant de la carte ne sort jamais du navigateur', () => {
  const WORDS = [0x25003a, 0x5856500a, 0x20383634];
  const { crypto } = window;

  afterEach(() => {
    Object.defineProperty(window, 'crypto', {
      configurable: true,
      value: crypto,
    });
  });

  // Vraie connexion, puis tout ce qui se télécharge ou se copie : fichiers,
  // journal ; rend les fichiers JSON
  async function useEverything(webcrypto) {
    Object.defineProperty(window, 'crypto', {
      configurable: true,
      value: webcrypto,
    });
    global.TextEncoder = global.TextEncoder || require('util').TextEncoder;
    const blobs = [];
    URL.createObjectURL = (blob) => {
      blobs.push(blob);

      return 'blob:x';
    };
    bench = makeBench([bluejayBytes(), bluejayBytes()]);
    const answers = {
      getApiVersion: { apiVersion: '1.46' },
      getBoardInfo: { boardName: 'SPEEDYBEEF405MINI' },
      getBuildInfo: { buildInfo: '' },
      getCraftName: { craftName: 'Banc' },
      getFcVariant: { flightControllerIdentifier: 'BTFL' },
      getFcVersion: { flightControllerVersion: '4.5' },
      getFeatures: {},
      getMotorData: [1000],
      getUid: { uid: WORDS },
    };
    const app = new App();
    app.serial = {
      ...bench.serial,
      ...Object.fromEntries(Object.entries(answers).map(([name, value]) => [name, async() => value])),
      close: jest.fn(),
      open: jest.fn(),
      setLogCallback: jest.fn(),
      setMotorStopValue: jest.fn(),
    };
    await app.handleConnect({ preventDefault: () => {} });
    app.lastConnected = 2;
    store.dispatch(setConnected(2));
    store.dispatch(setFourWay(true));
    await readButton(app);
    await app.handleSaveEscSettings();
    await app.handleKeepOffline();
    store.dispatch(setOpen(false));
    app.handleOpenKeptDrone(UID);
    setCommon({ BEEP_STRENGTH: 70 });
    app.handlePrepareOffline();
    app.handleSaveOffline();
    await app.handleCloseOffline();
    store.dispatch(setOpen(true));
    store.dispatch(setFourWay(true));
    await readButton(app);
    await app.handleSendPrepared();
    await app.handleResetDefaultls();
    expect(blobs.length).toBeGreaterThanOrEqual(4);

    const files = await Promise.all(blobs.map((blob) => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(blob);
    })));
    const log = store.getState().log.logTimestamped.map((line) => line.html).join('\n');
    const words = WORDS.map((word) => word.toString(16));
    [...files, log, ...questions].forEach((text) => {
      expect(text.toLowerCase()).not.toContain(UID);
      // Ancienne forme, et chaque mot de 32 bits assez long pour le reconnaître
      expect(text.toLowerCase()).not.toContain(words.join(''));
      words.slice(1).forEach((word) => expect(text.toLowerCase()).not.toContain(word));
    });

    return files.map((text) => JSON.parse(text));
  }

  it('fichiers, journal et questions : seulement l\'empreinte', async() => {
    const files = await useEverything(require('crypto').webcrypto);
    expect(files[0].board).toEqual(PRINT);
    expect(files.every((file) => [undefined, PRINT].includes(file.board))).toBeTruthy();
  });

  it('navigateur sans calcul d\'empreinte : pas de champ, donc pas de remise depuis le fichier', async() => {
    const files = await useEverything({});
    expect(files.every((file) => !('board' in file))).toBeTruthy();
  });
});

describe('coupure basse tension AM32 activée à la récolte', () => {
  const eeprom = require('../../../sources/AM32/eeprom').default;
  const am32 = (index, settings = {}) => ({
    displayName: 'BANC_4IN1 - AM32, 2.17, Bootloader v13 (PB4), MCU: G071',
    firmwareName: 'AM32',
    index,
    isArm: true,
    layout: eeprom.LAYOUT,
    layoutRevision: '2',
    meta: { available: true },
    settings: {
      BEEP_VOLUME: 5,
      BOOT_BYTE: 1,
      LAYOUT: 'BANC_4IN1',
      LOW_VOLTAGE_CUTOFF: 1,
      MAIN_REVISION: 2,
      MOTOR_DIRECTION: 0,
      MOTOR_KV: 40,
      NAME: 'BANC_4IN1',
      SUB_REVISION: 17,
      ...settings,
    },
  });

  // changed : réglages changés sur l'ESC 1 depuis la récolte
  async function sendBeep(changed = {}) {
    const app = await connect([bluejayBytes()]);
    let escs = [am32(0), am32(1)];
    app.serial = {
      writeSettings: async(index, esc, settings) => {
        escs = escs.map((item) => (item.index === index ? am32(index, settings) : item));
      },
    };
    app.handleReadEscs = async() => {
      app.keepEscSettings(escs);
      store.dispatch(setConnected(escs.length));
      // Copie : le magasin fige ce qu'il reçoit
      store.dispatch(setIndividual([...escs]));
    };
    await app.handleReadEscs();
    await app.handleKeepOffline();
    const drone = findDrone(UID);
    keepDrone({
      ...drone,
      prepared: {
        escs: escs.map((esc) => ({
          index: esc.index,
          settings: {
            ...esc.settings,
            BEEP_VOLUME: 4,
          },
        })),
      },
    });
    escs = [am32(0, changed), escs[1]];
    await app.handleReadEscs();
    await newLog();
    await app.handleSendPrepared();

    return {
      escs,
      log: await newLog(),
    };
  }

  it('la règle TrueGlide est dite, jamais « remis comme à la récolte »', async() => {
    const {
      escs, log, 
    } = await sendBeep();
    expect(escs.map((esc) => [esc.settings.BEEP_VOLUME, esc.settings.LOW_VOLTAGE_CUTOFF])).toEqual([[4, 0], [4, 0]]);
    expect(log).toMatch(/2 changement\(s\) envoyé\(s\) et relu\(s\) identiques/);
    expect(log).toMatch(/^Coupure basse tension désactivée \(règle TrueGlide\) : ESC 1, 2$/m);
    expect(log).not.toMatch(/remis comme à la récolte/);
    expect(log).not.toMatch(/LOW_VOLTAGE/);
  });

  it('un vrai réglage remis reste dit, à part, avec son libellé', async() => {
    const { log } = await sendBeep({ MOTOR_KV: 50 });
    expect(log).toMatch(/Aussi remis comme à la récolte : ESC 1 · /);
    expect(log).toMatch(/Coupure basse tension désactivée .* ESC 1, 2/);
    expect(log).not.toMatch(/MOTOR_KV|LOW_VOLTAGE/);
  });

  // Seuls ces réglages peuvent être écrits depuis une récolte ou un fichier
  it.each(['fr', 'en'])('chaque réglage écrit a un libellé (%s)', (lang) => {
    const sources = require('../../../sources').default;
    const labels = require(`../../../translations/${lang}/common.json`);
    const names = new Set(['STARTUP_MELODY', 'STARTUP_MELODY_WAIT_MS']);
    sources.forEach((source) => {
      for(let revision = 0; revision < 256; revision += 1) {
        [source.getCommonSettings(revision), source.getIndividualSettings(revision)].forEach((settings) => {
          if(settings) {
            [settings.base, ...Object.values(settings.overrides || {})].flat().filter(Boolean)
              .forEach((description) => names.add(description.label || description.name));
          }
        });
      }
    });
    expect(names.size).toBeGreaterThan(60);
    expect([...names].filter((name) => labels[name] === undefined)).toEqual([]);
  });
});
