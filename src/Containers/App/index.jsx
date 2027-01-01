import React, { Component } from 'react';
import i18next from 'i18next';
import { connect } from 'react-redux';
import PropTypes from 'prop-types';

import BinToHex from 'bin-to-hex';
import dateFormat from 'dateformat';
import Rtttl from 'bluejay-rtttl-parse';
import UAParser from 'ua-parser-js';

import AskDialog from '../../Components/AskDialog';
import { ask } from '../../utils/Ask';
import {
  getFcPending, maskUid, 
} from '../../utils/FcLink';

import {
  fetchHexCached,
  fetchHexDirect,
  removeHexCached,
} from '../../utils/Fetch';
import {
  checkFirmware,
  getMirrorUrl,
} from '../../utils/FirmwareIntegrity';
import {
  ROTATION_KEYS,
  backupFileName,
  buildBackup,
  downloadBackup,
  formatSettingValue,
  getBackupCells,
  getBackupCount,
  getMismatchedSettings,
  getRestoredSettings,
  isSameTarget,
  getSettingChanges,
  getWritableChanges,
  isSameCount,
  isSameEscIdentity,
  isSameEscRead,
  isSameSettings,
  isSameValue,
  parseBackup,
  withSavedTypes,
} from '../../utils/SettingsBackup';
import { getDetectedCells } from '../../utils/Battery';
import {
  MAX_DRONES,
  droneLabel,
  findDrone,
  isOldFormat,
  keepDrone,
  listDrones,
  oldUid,
} from '../../utils/KeptDrones';
import {
  countPrepared,
  getPreparedChanges,
  getRotationDifferences,
  getUnsendable,
  isKeptChanged,
  listPreparedTexts,
  withHarvestRotation,
  withPrepared,
} from '../../utils/PreparedChanges';
import {
  getBoardPrint,
  getKeptOrigin,
  getRawPage,
  withRawPages,
} from '../../utils/ErasedOrigin';
import { localDate } from '../../utils/LocalDate';
import {
  disableLowVoltageCut,
  getLowVoltageText,
} from '../../utils/LowVoltage';
import { TimeoutError } from '../../utils/helpers/QueueProcessor';
import {
  getIndividualSettings,
  getMaster,
  getMasterSettings,
  getCommonSettingNames,
  isErased,
  isFlashBlocked,
  isFlashFailed,
  isNotReadSinceFlash,
  isLayoutNotDescribed,
} from '../../utils/helpers/Settings';
import {
  delay,
  getAppSetting,
} from '../../utils/helpers/General';
import MainApp from '../../Components/App';
import { bluejaySource } from '../../sources';
import Serial from '../../utils/Serial';
import { loadSerialApi } from '../../utils/LocalStorage';
import {
  MessageNotOkError,
  MspAnswerError,
} from '../../utils/Errors';
import {
  isEmbedded,
  isParentCommand,
  notifyParent,
} from '../../utils/Embedded';

import { store } from '../../store';

import { set as setMspFeatures } from '../../Containers/App/mspSlice';
import { fetch as fetchConfigs } from './configsSlice';
import {
  reset as resetMelodyEditor,
  updateAll as updatatAllMelodies,
} from '../../Components/MelodyEditor/melodiesSlice';
import {
  add as addLog,
  addMessage as addMessageLog,
} from '../../Components/Log/logSlice';
import {
  reset as resetState,
  setConnecting,
  setDisconnecting,
  setFlashing,
  setReading,
  setSelecting,
  setSendPrepared,
  setWriting,
} from './stateSlice';
import {
  setChecked,
  setConnected,
  setFourWay,
  setHasSerial,
  setOffline,
  setOpen,
  setPortNames,
} from './serialSlice';
import {
  setIndividual,
  setMaster,
  setConnected as setConnectedEscs,
  setIndividualAtIndex,
  setBatteryBeforeRead,
  setBeforeFlash,
  isSameFirmwareVersion,
} from './escsSlice';

// The API version is asked up to 3 times, 250 ms apart, before the flight
// controller is thought to be left in passthrough
const API_VERSION_ATTEMPTS = 3;
const API_VERSION_RETRY_DELAY_MS = 250;
// Bench TGE-V43: the ESCs that did not answer are read again up to 3 times,
// 5 s apart. On AM32 an ESC whose read failed answers again only after a
// few seconds without being asked (bench: fails 2.5 s after, read 3 s after)
const READ_RETRY_ROUNDS = 3;
const READ_RETRY_DELAY_MS = 5000;

/**
 * An ESC whose melody area was never written (all bytes 0xFF): it has no
 * melody (TrueGlide v43, AM32 on the bench).
 */
const isBlankMelody = (melody) => Array.isArray(melody) && melody.length > 0 &&
  melody.every((byte) => byte === 0xFF);

class App extends Component {
  static propTypes = { serial: PropTypes.shape({ checked: PropTypes.bool.isRequired }).isRequired };

  constructor() {
    super();

    this.serialApi = loadSerialApi();
    this.progressReferences = [];

    this.serial = undefined;
    this.lastConnected = 0;
    this.escSettings = {};
    // v46 (E4) : les ESC lus dans cette connexion, avec tous leurs octets
    this.escImages = {};

    // Redefine the console and tee logs
    window.console.debug = (text, ...args) => {
      const msg = [text, args.join(' ')].join(' ');
      store.dispatch(addLog(msg));

      if(getAppSetting('printLogs')) {
        console.log(text, ...args);
      }
    };
  }

  async componentDidMount() {
    this.onMount(async() => {

      const uaParser = new UAParser();
      const browser = uaParser.getBrowser();
      const os = uaParser.getOS();
      this.addLogMessage('browser', {
        ...browser,
        os: os.name,
      });

      if (this.serialApi) {
        /**
         * Fetch configs in the background - some of them are fetched via
         * github API and might take some time to be fetched.
         */
        store.dispatch(fetchConfigs());

        this.serialApi.removeEventListener('connect', this.serialConnectHandler);
        this.serialApi.removeEventListener('disconnect', this.serialDisconnectHandler);

        this.serialApi.addEventListener('connect', this.serialConnectHandler);
        this.serialApi.addEventListener('disconnect', this.serialDisconnectHandler);

        this.serialConnectHandler();
      } else {
        store.dispatch(setChecked(true));
      }

      if(isEmbedded()) {
        window.addEventListener('message', this.parentMessageHandler);
        notifyParent('ready');
      }
    });
  }

  shouldComponentUpdate() {
    return true;
  }

  componentWillUnmount() {
    window.removeEventListener('message', this.parentMessageHandler);
  }

  onMount(cb){
    cb();
  }

  /**
   * In embedded mode the parent page can ask to free the serial port, for
   * example before leaving the ESC tab. This is refused while reading,
   * writing or flashing.
   */
  parentMessageHandler = async(message) => {
    if(!isParentCommand(message, 'disconnect')) {
      return;
    }

    const {
      serial,
      state,
    } = store.getState();
    if(state.isReading || state.isWriting || state.isFlashing || state.isConnecting) {
      notifyParent('busy');
      return;
    }

    if(serial.open) {
      await this.handleDisconnect({ preventDefault: () => {} });
    } else {
      notifyParent('disconnected');
    }
  };

  serialConnectHandler = async() => {
    this.serial = undefined;
    let connected = false;

    const ports = await this.serialApi.getPorts();
    if(ports.length > 0) {
      this.addLogMessage('pluggedIn');
      connected = true;

      // Set the first  serial port as the active one
      this.serial = new Serial(ports[0]);
    }

    const portNames = ports.map((item) => {
      const info = item.getInfo();
      const name = `${info.usbVendorId}:${info.usbProductId}`;

      return name;
    });

    store.dispatch(setChecked(true));
    store.dispatch(setHasSerial(true));
    store.dispatch(setConnected(connected));
    store.dispatch(setPortNames(portNames));

    // A port plugged in does not close a file open offline
    if(!store.getState().serial.offline) {
      store.dispatch(setFourWay(false));
    }
  };

  serialDisconnectHandler = async() => {
    this.addLogMessage('unplugged');
    this.lastConnected = 0;

    const availablePorts = await this.serialApi.getPorts();
    const portNames = availablePorts.map((item) => {
      const info = item.getInfo();
      const name = `${info.usbVendorId}:${info.usbProductId}`;

      return name;
    });

    // No port left: the port picker offers to choose one or to open a file
    store.dispatch(setConnected(availablePorts.length > 0));

    // The port used is the first port left, the one the port picker shows
    const nextSerial = availablePorts.length > 0 ? new Serial(availablePorts[0]) : undefined;

    // With a file open offline no port is open: only the list changes
    if(store.getState().serial.offline) {
      this.serial = nextSerial;
      store.dispatch(setPortNames(portNames));
      return;
    }

    if(this.serial) {
      this.serial.disconnect();
    }
    this.serial = nextSerial;

    store.dispatch(setConnecting(availablePorts.length > 0 ? true : false));
    store.dispatch(setPortNames(portNames));
    store.dispatch(setFourWay(false));
    store.dispatch(setOpen(false));
    store.dispatch(setIndividual([]));
    store.dispatch(setBeforeFlash(null));
    this.escSettings = {};
    this.escImages = {};
    notifyParent('disconnected');
  };

  handleSetPort = async() => {
    try {
      const port = await this.serialApi.requestPort();
      this.serial = new Serial(port);

      this.addLogMessage('portSelected');

      const portNames = [port].map((item) => {
        const info = item.getInfo();
        const name = `${info.usbVendorId}:${info.usbProductId}`;

        return name;
      });

      store.dispatch(setConnected(true));
      store.dispatch(setPortNames(portNames));
    } catch (e) {
      // No port selected, do nothing
      console.debug(e);
    }
  };

  handleChangePort = async(index) => {
    const availablePorts = await this.serialApi.getPorts();
    this.serial = new Serial(availablePorts[index]);

    this.addLogMessage('portChanged');
  };

  /**
   * Ask for the API version, again after a short pause when the flight
   * controller does not answer in time: a single late answer (just after a
   * reconnection for example) must not be taken for a flight controller left
   * in passthrough.
   */
  getApiVersion = async() => {
    for(let attempt = 1; ; attempt += 1) {
      try {
        return await this.serial.getApiVersion();
      } catch(e) {
        if(!(e instanceof TimeoutError) || attempt >= API_VERSION_ATTEMPTS) {
          throw e;
        }

        await delay(API_VERSION_RETRY_DELAY_MS);
      }
    }
  };

  handleConnect = async(e) => {
    e.preventDefault();

    // Offline settings and a real port are never open together
    if(this.isOffline()) {
      return;
    }

    store.dispatch(setConnecting(true));
    store.dispatch(setBeforeFlash(null));
    this.escImages = {};

    const serial = store.getState().serial;
    try {
      await this.serial.open(serial.baudRate);
      this.serial.setLogCallback(this.addLogMessage);
      this.addLogMessage('portOpened');
      this.progressReferences = [];

      /* Send a reset of the 4 way interface, just in case it was not cleanly
       * disconnected before.
       *
       * Unfortunately this convenience feature can not be used, since on EMU
       * it might lead to the ESCs being wiped.
       */
      // await this.serial.exitFourWayInterface();
    } catch (e) {
      console.debug(e);

      try {
        this.serial.close();
      } catch(e) {
        console.debug(e);
      }

      this.addLogMessage('portUsed');

      return;
    }

    try {
      let apiVersion = null;

      try {
        apiVersion = await this.getApiVersion();
      } catch(e) {
        if (e instanceof TimeoutError) {
          let hasResets = false;
          let inPassthrough = false;
          let i = 0;

          try {
            while ((await this.serial.getFourWayInterfaceInfo(i))) {
              await this.serial.resetFourWayInterface(i);
              i += 1;
            }
          } catch (ex) {
            if (ex instanceof MessageNotOkError) {
              // A 4-way answer: the flight controller is in passthrough, only the ESC did not answer (no power)
              inPassthrough = true;
            } else if (!(ex instanceof MspAnswerError)) { // An MSP answer: no passthrough, nothing to reset
              this.addLogMessage('resetEscFailedPowerCycle', { index: i + 1 });
              throw ex;
            }
          } finally {
            hasResets = i > 0;
          }

          if (hasResets || inPassthrough) {
            if (!hasResets) {
              this.addLogMessage('passthroughLeft');
            }

            await this.serial.exitFourWayInterface(true);
          }

          apiVersion = await this.getApiVersion();
        } else {
          throw e;
        }
      }

      this.addLogMessage('mspApiVersion', { version: apiVersion.apiVersion });

      const fcVariant = await this.serial.getFcVariant();
      const fcVersion = await this.serial.getFcVersion();
      this.addLogMessage('mspFcInfo', {
        id: fcVariant.flightControllerIdentifier,
        version: fcVersion.flightControllerVersion,
      });

      const buildInfo = await this.serial.getBuildInfo();
      this.addLogMessage('mspBuildInfo', { info: buildInfo.buildInfo });

      const boardInfo = await this.serial.getBoardInfo();
      this.addLogMessage('mspBoardInfo', {
        identifier: boardInfo.boardIdentifier,
        version: boardInfo.boardVersion,
      });

      const uid = (await this.serial.getUid()).uid;
      // v45 (lot II, audit D8): the unique ID in the form of TrueGlide
      // Configurator, each 32-bit word on 8 hex digits. The former form
      // ("0" then each word without leading zeros) could give the same text
      // for two boards; drones kept under it stay listed, never linked.
      const fcUid = uid.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
      // v46 (E5) : pour dire qu'un drone gardé sous l'ancien format existe
      this.oldFcUid = oldUid(uid);
      // Audit D9: the log can be copied; only the last 4 digits are shown
      this.addLogMessage('mspUid', { id: maskUid(fcUid) });

      // TrueGlide (v38): which drone these ESCs belong to, for « Keep these ESCs offline »
      let craftName = '';
      try {
        const name = await this.serial.getCraftName();
        if(name && name.craftName) {
          craftName = name.craftName;
        }
      } catch(e) {
        // No name: the flight controller names the drone
      }
      this.fcIdentity = {
        // v45 (lot II): the same unique ID as TrueGlide Configurator writes
        // it, to find the board of this drone
        fcUid,
        uid: fcUid,
        // v46 (N2) : la seule trace de cette carte dans les fichiers
        print: await getBoardPrint(fcUid),
        name: craftName,
        board: boardInfo.boardName || boardInfo.targetName || boardInfo.boardIdentifier,
      };

      let motorData = await this.serial.getMotorData();
      motorData = motorData.filter((motor) => motor > 0);

      const features = await this.serial.getFeatures();
      store.dispatch(setMspFeatures(features));
      const motorStopValue = this.getMotorStopValue();
      this.serial.setMotorStopValue(motorStopValue);
      this.addLogMessage('motorStopValue', { value: motorStopValue });


      // A file opened offline during the connection: the port is closed again
      if(store.getState().serial.offline) {
        await this.serial.close();
        this.addLogMessage('offlinePortOpen');
        store.dispatch(setConnecting(false));
        return;
      }

      store.dispatch(setOpen(true));
      store.dispatch(setConnectedEscs(motorData.length));
      notifyParent('connected');
    } catch(e) {
      this.serial.close();
      this.addLogMessage('initializationFailed');

      console.log(e);
    }

    store.dispatch(setConnecting(false));
  };

  handleDisconnect = async(e) => {
    e.preventDefault();

    if(store.getState().serial.offline) {
      this.handleCloseOffline();
      return;
    }

    store.dispatch(setDisconnecting(true));

    const {
      escs,
      msp,
      serial,
    } = store.getState();
    const { individual } = escs;
    if(this.serial) {
      /**
       * Stop every motor first, while the port is still open: a motor test may
       * be running (for example when the ESC tab of TrueGlide Configurator is
       * left), and the flight controller keeps the last speed it received.
       * Not in passthrough (ESCs read): no motor test is possible then.
       */
      if(!serial.fourWay) {
        // Sent directly, with the 3D mode known since the connection: no
        // question to the flight controller first (B4). The port closing
        // below sends a second stop as a safety net.
        await this.handleAllMotorSpeed(msp.features['3D'] ? 1500 : 1000);
      }

      for(let i = 0; i < individual.length; i += 1) {
        try {
          await this.serial.resetFourWayInterface(i);
        } catch(e) {
          this.addLogMessage('resetEscFailed', { index: i + 1 });
        }
      }
      try {
        await this.serial.exitFourWayInterface(serial.fourWay);
      } catch(e) {
        console.debug(e);
      }

      await this.serial.close();
    }

    this.lastConnected = 0;

    store.dispatch(setFourWay(false));
    store.dispatch(setOpen(false));
    store.dispatch(resetState());
    store.dispatch(resetMelodyEditor());
    notifyParent('disconnected');
    store.dispatch(setIndividual([]));
    store.dispatch(setBeforeFlash(null));
    this.escSettings = {};
    this.escImages = {};

    this.addLogMessage('closedPort');
  };

  addLogMessage = async(message, params = {}) => {
    store.dispatch(addMessageLog({
      message,
      params,
    }));
  };

  /**
   * Asks the pilot before an action that changes how the motors turn. Without
   * a dialog (tests, embedded without permission), the action goes on.
   */
  confirmAction = (key, params = {}) => ask(this.translate(key, params));

  /**
   * v45 (audit D1): what the ESCs and the screen were when a question was
   * asked. The question no longer blocks the page: ESCs read again, another
   * port, or a screen change meanwhile must not get an old plan written.
   */
  getEscsSnapshot = () => {
    const {
      escs,
      serial,
    } = store.getState();

    return JSON.stringify({
      individual: escs.individual,
      master: escs.master,
      open: serial.open,
      fourWay: serial.fourWay,
    });
  };

  /**
   * True (with a message) when the ESCs or the screen changed while the
   * question was shown: nothing is written then.
   */
  changedDuringQuestion = (snapshot) => {
    if(this.getEscsSnapshot() === snapshot) {
      return false;
    }

    this.addLogMessage('escsChangedDuringQuestion');

    return true;
  };

  /**
   * v45 (lot II): the ESCs of the kept drone are written or flashed outside
   * the sending of the prepared changes: their last reading no longer tells
   * what they hold. Marked before the write (a write that fails may have
   * changed them too); TrueGlide Configurator then treats them as unknown
   * until they are read and kept again.
   */
  markEscsChanged = () => {
    const drone = this.fcIdentity ? findDrone(this.fcIdentity.uid) : null;
    if(!drone) {
      return;
    }

    const now = new Date().toISOString();
    // v47 : pendant un envoi aussi. La marque s'en va quand l'envoi va au bout ;
    // page fermée ou liaison coupée avant, elle reste, et c'est dit à la lecture
    if(this.sendingPrepared && !drone.sendStarted) {
      keepDrone({
        ...drone,
        escChangedAt: now,
        sendStarted: {
          date: now,
          escChangedAt: drone.escChangedAt || null,
        },
      });
      return;
    }

    if(!this.sendingPrepared) {
      keepDrone({
        ...drone,
        escChangedAt: now,
      });
    }
  };

  /**
   * v47 : l'envoi est allé au bout et les ESC tiennent ce qu'ils tenaient avant
   * lui (rien d'écrit, ou sauvegarde remise et relue).
   */
  markSendUndone = () => {
    const drone = this.fcIdentity ? findDrone(this.fcIdentity.uid) : null;
    if(drone && drone.sendStarted) {
      const {
        sendStarted, ...rest
      } = drone;
      keepDrone({
        ...rest,
        escChangedAt: sendStarted.escChangedAt || undefined,
      });
    }
  };

  /**
   * v47 : le dernier envoi n'est pas allé au bout. Rien n'est supposé fait : les
   * changements préparés sont tous gardés, la lecture dit ce que tient l'ESC.
   */
  warnSendInterrupted = (drone) => {
    if(drone && drone.sendStarted) {
      this.addLogMessage('sendInterrupted', { date: localDate(drone.sendStarted.date) });
    }
  };

  translate = (key, params = {}) => i18next.t(`common:${key}`, params) || `${key} ${Object.values(params).join(' ')}`;

  /**
   * Keeps the settings as they are in the ESCs (just read or written back),
   * apart from the screen: a common change not written yet would otherwise
   * enter the backup (essai TGE-V28: beep 20 on screen, 9 in the ESCs).
   */
  keepEscSettings = (individual) => {
    individual.forEach((esc) => {
      if(esc && esc.settings) {
        this.escSettings[esc.index] = { ...esc.settings };
      }
    });
  };

  /**
   * Saves the settings of the ESCs to a file before anything is flashed (M7)
   * or before the factory settings are restored.
   */
  saveSettingsBackup = (savedMessage = 'settingsBackupSaved') => {
    const { individual } = store.getState().escs;
    const inEscs = individual.map(this.getEscInEscs);
    const backup = withRawPages(buildBackup(inEscs), inEscs, this.fcIdentity ? this.fcIdentity.print : null);
    if(backup.escs.length === 0) {
      return {
        backup: null,
        saved: false,
      };
    }

    const fileName = backupFileName();
    const saved = downloadBackup(backup, fileName);
    if(saved) {
      this.addLogMessage(savedMessage, { fileName });
    } else {
      this.addLogMessage('settingsBackupFailed');
    }

    return {
      backup,
      fileName,
      saved,
    };
  };

  isOffline = () => {
    if(store.getState().serial.offline) {
      this.addLogMessage('offlineNothingWritten');
      return true;
    }

    return false;
  };

  /**
   * Shows the ESCs of a settings file, with no port open. Nothing can be
   * written from there: the file is loaded later on the real ESCs.
   */
  /**
   * Keeps the ESCs read in this browser, under the name of the drone
   * (TrueGlide v38). Nothing is written to the ESCs.
   */
  handleKeepOffline = async() => {
    if(this.isOffline()) {
      return;
    }

    const {
      batteryBeforeRead,
      connected,
      individual,
    } = store.getState().escs;
    if(!this.fcIdentity) {
      return;
    }

    // An ESC not read (no battery, ESC not ready) must not leave a drone kept
    // with fewer ESCs than it has (banc du 13/12 : 1 ESC lu sur 4 gardé),
    // and no ESC read at all is said too
    const read = individual.filter((esc) => esc).length;
    if(read < connected || read === 0) {
      this.addLogMessage('droneKeptEscNotRead', {
        read,
        connected,
      });
      return;
    }

    // v46 (E4) : la bonne récolte n'est jamais remplacée par un ESC effacé
    const erased = individual.filter((esc) => isErased(esc)).map((esc) => esc.index + 1);
    if(erased.length > 0) {
      this.addLogMessage('droneKeptEscErased', { escs: erased.join(', ') });
      return;
    }

    const inEscs = individual.map(this.getEscInEscs);
    const backup = withRawPages(buildBackup(inEscs, new Date(), getDetectedCells(batteryBeforeRead)), inEscs);
    if(backup.escs.length === 0) {
      return;
    }

    // v43: a new harvest replaces the ESCs kept offline, prepared changes
    // included: asked first when some were not sent
    const kept = findDrone(this.fcIdentity.uid);
    const pending = countPrepared(kept);
    if(pending > 0 && !(await this.confirmAction('confirmHarvestDiscard', { count: pending }))) {
      return;
    }

    // v46 (N1) : la récolte est la dernière trace du bon sens
    const rotation = this.getRotationTexts(kept);
    if(rotation.length > 0 && !(await this.confirmAction('confirmHarvestRotation', { changes: rotation.join('\n') }))) {
      this.addLogMessage('harvestCancelledRotation');
      return;
    }

    // v46 (m2) : un autre onglet a préparé des changements pendant la question
    if(isKeptChanged(kept, findDrone(this.fcIdentity.uid))) {
      this.addLogMessage('droneChangedElsewhere');
      return;
    }

    const drone = {
      ...this.fcIdentity,
      backup,
      // v46 (N2) : dates des flashs, pour ne pas remettre des octets d'avant
      flashed: kept ? kept.flashed : undefined,
      prepared: null,
    };
    const label = droneLabel(drone);
    if(!findDrone(drone.uid) && listDrones().length >= MAX_DRONES) {
      this.addLogMessage('droneKeptFull', { max: MAX_DRONES });
      return;
    }

    if(!keepDrone(drone)) {
      this.addLogMessage('droneKeptFailed');
      return;
    }

    this.addLogMessage('droneKept', { drone: label });
    this.updateSendPrepared(false);
  };

  /**
   * Opens offline the ESCs of a drone kept in this browser.
   *
   * @param {string} uid
   */
  handleOpenKeptDrone = (uid) => {
    const drone = findDrone(uid);
    if(!drone) {
      return;
    }

    this.handleOpenOffline(JSON.stringify(withPrepared(drone)), droneLabel(drone), drone);
    if(isOldFormat(drone)) {
      this.addLogMessage('offlineOldFormat');
    }
  };

  handleOpenOffline = (text, fileName, keptDrone = null) => {
    const {
      serial,
      state,
    } = store.getState();
    if(serial.open || state.isConnecting) {
      this.addLogMessage('offlinePortOpen');
      return;
    }

    // v47 : USB débranché pendant une lecture ou une écriture : sa fin
    // remplacerait l'écran hors ligne, ou le prendrait pour les ESC relus
    if(state.isReading || state.isWriting || state.isFlashing) {
      this.addLogMessage('offlineBusy');
      return;
    }

    let backup = null;
    try {
      backup = parseBackup(text);
    } catch(e) {
      this.addLogMessage('settingsRestoreInvalid');
      return;
    }

    const individual = backup.escs.map((saved) => {
      const esc = {
        index: saved.index,
        firmwareName: saved.firmwareName,
        displayName: saved.displayName,
        layoutRevision: saved.layoutRevision,
        settings: { ...saved.settings },
        meta: { available: true },
      };
      esc.individualSettings = getIndividualSettings(esc);

      return esc;
    });

    this.offlineFile = backup;
    this.keptDrone = keptDrone;
    // No battery offline: the one measured before the last reading is not shown
    store.dispatch(setBatteryBeforeRead(null));
    store.dispatch(setIndividual(individual));
    store.dispatch(setMaster(getMasterSettings(individual)));
    // Only the melodies of this file (TrueGlide v42)
    store.dispatch(resetMelodyEditor());
    this.showEscMelodies(individual);
    const offline = {
      fileName,
      date: backup.date,
      count: getBackupCount(backup),
    };
    if(keptDrone) {
      offline.drone = fileName;
      offline.prepared = countPrepared(keptDrone);
    }
    store.dispatch(setOffline(offline));
    store.dispatch(setFourWay(true));
    store.dispatch(setOpen(true));
    this.offlineSavedSettings = this.getScreenSettings();
    this.addLogMessage('offlineOpened', {
      fileName,
      count: individual.length,
    });
  };

  /**
   * Gives the melody editor the melodies of the ESCs, when their firmware has
   * one (read from the ESCs, or from a file opened offline).
   */
  showEscMelodies = (individual) => {
    const master = getMasterSettings(individual);
    if(master && master.STARTUP_MELODY) {
      const melodies = individual.map((esc) => {
        if(esc.individualSettings.STARTUP_MELODY) {
          const melody = esc.individualSettings.STARTUP_MELODY;
          // An AM32 ESC that never got a melody (bench TGE-V43): shown empty
          if(isBlankMelody(melody)) {
            return '';
          }

          return Rtttl.fromBluejayStartupMelody(melody);
        }

        return "";
      });

      store.dispatch(updatatAllMelodies(melodies));
    }
  };

  /**
   * The settings each ESC would get from the screen, as a file saved offline
   * holds them.
   */
  getScreenSettings = () => {
    const { escs } = store.getState();

    return escs.individual.map((esc) => this.getMergedSettings(esc, escs.master, getMaster(escs.individual)));
  };

  /**
   * A list gives back « 0 » for the number 0: values are compared as text,
   * so only a real change counts.
   */
  hasUnsavedOfflineChanges = () => this.getScreenSettings()
    .some((settings, index) => !isSameSettings(settings, this.offlineSavedSettings[index]));

  /**
   * Saves the settings changed offline to a new file. The mark « edited
   * offline » is only shown again when the file is loaded, it allows nothing.
   */
  /**
   * The ESCs of the file or of the drone opened offline, with the settings of
   * the screen, as a file saved offline holds them.
   */
  getOfflineScreenEscs = () => {
    const { escs } = store.getState();
    const opened = this.offlineFile;

    return escs.individual.map((esc) => {
      const saved = opened.escs.find((item) => item.index === esc.index);

      // Its layout is not described: the file keeps the settings it holds
      if(this.skipUndescribedLayout(esc)) {
        return {
          ...esc,
          settings: saved.settings,
        };
      }

      return {
        ...esc,
        settings: withSavedTypes(this.getMergedSettings(esc, escs.master, getMaster(escs.individual)), saved.settings),
      };
    });
  };

  /**
   * v43: « Écrire » offline on ESCs kept in this browser prepares the
   * changes of the screen, as TrueGlide Configurator does for a flight
   * controller. They are kept at once, nothing goes to an ESC.
   */
  handlePrepareOffline = () => {
    const { serial } = store.getState();
    if(!serial.offline || !this.keptDrone) {
      this.isOffline();
      return;
    }

    // v46 (m2) : un autre onglet a changé ou supprimé ce drone. L'écran vient
    // de l'ancienne version : l'écrire effacerait les changements de l'autre.
    const current = findDrone(this.keptDrone.uid);
    if(!current || isKeptChanged(this.keptDrone, current)) {
      this.addLogMessage('offlineChangedElsewhere');
      return;
    }

    const drone = {
      ...current,
      prepared: {
        escs: this.getOfflineScreenEscs()
          .filter((esc) => !this.skipUndescribedLayout(esc))
          .map((esc) => ({
            index: esc.index,
            settings: esc.settings,
          })),
      },
    };
    if(!keepDrone(drone)) {
      this.addLogMessage('droneKeptFailed');
      return;
    }

    this.keptDrone = drone;
    const count = countPrepared(drone);
    this.offlineSavedSettings = this.getScreenSettings();
    store.dispatch(setOffline({
      ...serial.offline,
      prepared: count,
    }));
    this.addLogMessage('offlinePrepared', { count });
    this.warnUnsendable(drone);
    if(isOldFormat(drone)) {
      this.addLogMessage('offlineOldFormat');
    }
  };

  /**
   * v46 (E1) : dit, dès la préparation, ce qui ne sera pas envoyé et pourquoi.
   */
  warnUnsendable = (drone) => {
    const unsendable = getUnsendable(drone);
    const rotation = unsendable.filter((change) => change.reason === 'rotation');
    const range = unsendable.filter((change) => change.reason === 'range');
    if(rotation.length > 0) {
      this.addLogMessage('preparedRotationNotSendable', { escs: this.listEscs(rotation) });
    }

    if(range.length > 0) {
      this.addLogMessage('preparedOutOfRange', { names: this.listChanges(range) });
    }
  };

  /**
   * v46 (N1) : les écarts de sens (3D, mode voiture) entre la récolte et les
   * ESC lus, un texte par écart.
   */
  getRotationTexts = (drone) => {
    const escs = store.getState().escs.individual.filter((esc) => esc && !isErased(esc)).map(this.getEscInEscs);
    const text = (change, raw) => formatSettingValue(change.description, raw, (name) => i18next.t(`common:${name}`));

    return getRotationDifferences(drone, escs).map((change) => this.translate('rotationDiffers', {
      index: change.index + 1,
      name: change.name === 'MOTOR_DIRECTION' ? this.translate('rotationDirection') : this.translate(change.label),
      harvest: text(change, change.rawBefore),
      esc: text(change, change.rawAfter),
    }));
  };

  // Au journal : à contrôler au banc avant tout vol
  warnRotation = (drone) => this.getRotationTexts(drone)
    .forEach((text) => this.addLogMessage('escRotationDiffers', { text }));

  // Libellés de l'écran pour ces noms de réglages : « Force du bip, … »
  listLabels = (esc, names) => getSettingChanges(
    esc,
    {},
    Object.fromEntries(names.map((name) => [name, name]))
  ).map((change) => i18next.t(`common:${change.label}`, { defaultValue: change.label }) || change.label).join(', ');

  // Numéros des ESC de ces changements, sans doublon : « 1, 3 »
  listEscs = (changes) => [...new Set(changes.map((change) => change.index + 1))].join(', ');

  // « ESC 1 · Nom du réglage, ESC 2 · … »
  listChanges = (changes) => changes
    .map((change) => `ESC ${change.index + 1} · ${i18next.t(`common:${change.label}`, { defaultValue: change.label }) || change.label}`)
    .join(', ');

  // « ESC 2 · Puissance du bip = 30 » (une mélodie : son nom seulement)
  describeTarget = (change) => {
    const value = Array.isArray(change.rawAfter) ? '' :
      ` = ${formatSettingValue(change.description, change.rawAfter, (key) => i18next.t(`common:${key}`))}`;

    return `${this.listChanges([change])}${value}`;
  };

  handleSaveOffline = () => {
    const { serial } = store.getState();
    if(!serial.offline) {
      return;
    }

    const opened = this.offlineFile;
    const individual = this.getOfflineScreenEscs();
    // A direction changed offline has not been checked on the bench
    const rotationChanged = individual.some((esc) => {
      const saved = opened.escs.find((item) => item.index === esc.index);

      return ROTATION_KEYS.some((key) => esc.settings[key] !== undefined &&
        String(esc.settings[key]) !== String(saved.settings[key]));
    });
    const benchChecked = opened.benchChecked === true && !rotationChanged;

    const now = new Date();
    const cells = getBackupCells(opened);
    const backup = {
      ...buildBackup(individual, now, cells),
      count: getBackupCount(opened),
      date: serial.offline.date,
      editedOffline: true,
      editedDate: now.toISOString(),
      benchChecked,
    };
    if(benchChecked) {
      backup.benchCheckedDate = opened.benchCheckedDate;
    }

    const fileName = backupFileName(now, cells).replace('.json', '_hors-ligne.json');
    if(downloadBackup(backup, fileName)) {
      // v43: for ESCs kept offline, only « Écrire » prepares changes; the
      // file is a copy, it changes nothing kept in this browser
      if(!this.keptDrone) {
        this.offlineSavedSettings = this.getScreenSettings();
      }
      this.addLogMessage('offlineSaved', { fileName });
    } else {
      this.addLogMessage('settingsBackupFailed');
    }
  };

  /**
   * Saves the settings of the ESCs read (not the screen) to a file. The user
   * says whether the order and direction of the motors were checked on the
   * bench: only then may the file write a direction later.
   */
  handleSaveEscSettings = async() => {
    if(this.isOffline()) {
      return;
    }

    const {
      batteryBeforeRead,
      individual,
    } = store.getState().escs;
    if(individual.length === 0) {
      return;
    }

    const benchChecked = await ask(this.translate('confirmBenchChecked'));
    const now = new Date();
    const cells = getDetectedCells(batteryBeforeRead);
    const inEscs = individual.map(this.getEscInEscs);
    const backup = {
      ...withRawPages(buildBackup(inEscs, now, cells), inEscs, this.fcIdentity ? this.fcIdentity.print : null),
      benchChecked,
    };
    if(benchChecked) {
      backup.benchCheckedDate = now.toISOString();
    }

    const fileName = backupFileName(now, cells);
    let message = 'escSettingsSaved';
    if(benchChecked) {
      message = 'escSettingsSavedBench';
    }

    if(downloadBackup(backup, fileName)) {
      this.addLogMessage(message, { fileName });
    } else {
      this.addLogMessage('settingsBackupFailed');
    }
  };

  handleCloseOffline = async() => {
    const question = this.keptDrone ? 'confirmCloseOfflinePrepared' : 'confirmCloseOffline';
    if(this.hasUnsavedOfflineChanges() && !(await this.confirmAction(question))) {
      return;
    }

    store.dispatch(setOpen(false));
    store.dispatch(setFourWay(false));
    store.dispatch(setOffline(null));
    store.dispatch(setIndividual([]));
    store.dispatch(setMaster({}));
    store.dispatch(resetMelodyEditor());
    this.addLogMessage('offlineClosed');
  };

  /**
   * Writes back the settings of a backup file. Each ESC only gets the
   * settings saved for the same position, firmware and layout.
   */
  handleRestoreSettings = async(text) => {
    let backup = null;
    try {
      backup = parseBackup(text);
    } catch(e) {
      this.addLogMessage('settingsRestoreInvalid');
      return;
    }

    if(!this.canWriteBackup(backup, 'settingsRestoreCountMismatch')) {
      return;
    }

    // v46 (N2) : un ESC effacé d'abord, avec les octets du fichier
    if(store.getState().escs.individual.some((esc) => isErased(esc))) {
      await this.repairErasedEscs(null, backup);
      if(!this.canWriteBackup(backup, 'settingsRestoreCountMismatch')) {
        return;
      }
    }

    await this.writeBackup(backup, false, true, backup.benchChecked === true);
  };

  /**
   * Nothing is written while an ESC is not read, nor to another number of
   * ESCs than the backup was made with.
   */
  canWriteBackup = (backup, countMessage) => {
    const {
      connected,
      individual,
    } = store.getState().escs;
    const read = individual.filter((esc) => esc).length;
    if(read < connected) {
      this.addLogMessage('settingsRestoreEscNotRead', {
        read,
        connected,
      });
      return false;
    }

    if(!isSameCount(backup, individual)) {
      this.addLogMessage(countMessage, {
        saved: getBackupCount(backup),
        connected: read,
      });
      return false;
    }

    return true;
  };

  /**
   * Writes back the settings kept in memory during the last flash: they may go
   * to the new version of the same firmware, as long as the ESCs are the same.
   */
  handleRestoreBeforeFlash = async() => {
    const {
      beforeFlash,
      individual,
    } = store.getState().escs;
    if(!beforeFlash || !this.canWriteBackup(beforeFlash, 'settingsBeforeFlashEscsChanged')) {
      return;
    }

    const sameEscs = beforeFlash.escs.every((saved) => individual.some((esc) => esc &&
      esc.index === saved.index &&
      isSameTarget(saved, esc)));
    if(!sameEscs) {
      this.addLogMessage('settingsBeforeFlashEscsChanged');
      return;
    }

    await this.writeBackup(beforeFlash, true, true, true);
  };

  /**
   * One line per setting that changes, ESC by ESC, with the value in the ESC
   * and the value to write. A melody only says that it changes.
   */
  describeChanges = (esc, changes, ruleNames = []) => changes.map((change) => {
    if(ruleNames.includes(change.name)) {
      return this.translate('restorePreviewLowVoltageRule', {
        index: esc.index + 1,
        before: getLowVoltageText(change.name, change.before),
        after: getLowVoltageText(change.name, change.after),
      });
    }

    const label = i18next.t(`common:${change.label}`, { defaultValue: change.label }) || change.label;
    if(Array.isArray(change.after)) {
      return this.translate('restorePreviewMelody', {
        index: esc.index + 1,
        label,
      });
    }

    // Shown as on the screen, never the number stored in the ESC
    const text = (raw, fallback) => (change.description ?
      formatSettingValue(change.description, raw, (key) => i18next.t(`common:${key}`)) :
      fallback);

    return this.translate('restorePreviewLine', {
      index: esc.index + 1,
      label,
      before: text(change.rawBefore, change.before),
      after: text(change.rawAfter, change.after),
    });
  });

  /**
   * The settings are taken from the ESCs, not from the screen: a change on the
   * screen that was not written must not leave with the backup.
   */
  getEscInEscs = (esc) => {
    const settings = this.escSettings[esc.index];
    if(!settings) {
      return esc;
    }

    return {
      ...esc,
      settings,
    };
  };

  /**
   * The direction (and 3D mode) of a file is only written when the file says
   * it was checked on the bench: otherwise each ESC keeps its own. Even then
   * the question on the direction is asked.
   */
  keepRotation = (esc, settings, inEscs, noteKey = 'restorePreviewRotationNotWritten') => {
    const kept = { ...settings };
    const notes = [];
    ROTATION_KEYS.forEach((key) => {
      if(kept[key] === undefined || String(kept[key]) === String(inEscs.settings[key])) {
        return;
      }

      const [change] = getSettingChanges(inEscs, { [key]: inEscs.settings[key] }, { [key]: kept[key] });
      notes.push(this.translate(noteKey, {
        index: esc.index + 1,
        file: change.after,
        esc: change.before,
      }));
      kept[key] = inEscs.settings[key];
    });

    return {
      kept,
      notes,
    };
  };

  /**
   * Line shown at the top of the confirmation when the file was saved with
   * another battery than the one read before the ESCs, or when that battery
   * is unknown or doubtful. It never stops the load: the user confirms.
   * A file without a cell count gives none.
   *
   * @param {object} backup
   * @returns {string|null}
   */
  getCellsWarning = (backup) => {
    const file = getBackupCells(backup);
    if(!file) {
      return null;
    }

    const battery = getDetectedCells(store.getState().escs.batteryBeforeRead);
    if(!battery) {
      return this.translate('restorePreviewCellsUnknown', { file });
    }

    if(battery !== file) {
      return this.translate('restorePreviewCellsMismatch', {
        file,
        battery,
      });
    }

    return null;
  };

  /**
   * Writes a backup to the ESCs read. With « send » (v43), it sends the
   * changes prepared offline: other texts, and the settings were already
   * saved before the questions. Returns { cancelled, done } where done holds
   * the ESCs that hold the backup now (written and read back the same, or
   * nothing to change), tried the ESCs a write was sent to, and plans what was
   * in each ESC and what had to be written.
   */
  writeBackup = async(backup, otherVersion, canRestore = true, trustRotation = false, send = null) => {
    const result = {
      cancelled: true,
      done: [],
      plans: [],
      restoreTried: false,
      restored: false,
      tried: [],
    };
    if(this.isOffline()) {
      return result;
    }

    this.updateSendPrepared(false);

    const cellsWarning = this.getCellsWarning(backup);
    if(cellsWarning) {
      this.addLogMessage('settingsRestoreCells', { text: cellsWarning });
    }

    const { individual } = store.getState().escs;
    const plans = individual.map((esc) => {
      const inEscs = this.getEscInEscs(esc);
      const rejected = [];
      const fromBackup = getRestoredSettings(inEscs, backup, rejected, otherVersion);
      let settings = fromBackup;
      let ruleNames = [];
      if(fromBackup) {
        // What the ESC will really hold (TrueGlide rule on the low voltage cut)
        settings = disableLowVoltageCut(esc, fromBackup).settings;
        ruleNames = Object.keys(settings).filter((name) => settings[name] !== fromBackup[name]);
      }

      let notes = [];
      if(settings && !trustRotation) {
        const kept = this.keepRotation(esc, settings, inEscs, send ? 'sendPreviewRotationNotWritten' : undefined);
        settings = kept.kept;
        notes = kept.notes;
      }

      return {
        esc,
        inEscs,
        notes,
        rejected,
        ruleNames,
        settings,
      };
    });

    result.plans = plans;

    const changed = [];
    const lines = [];
    const notes = [];
    let beforeWrite = null;
    let beforeWriteFile = send ? send.fileName : '';
    plans.forEach((plan) => {
      plan.notes.forEach((note) => {
        notes.push(note);
        this.addLogMessage('settingsRestoreRotationNotWritten', { text: note });
      });

      if(!plan.settings) {
        return;
      }

      const rotationChanged = ROTATION_KEYS.some((key) => plan.settings[key] !== undefined &&
        String(plan.settings[key]) !== String(plan.inEscs.settings[key]));
      if(rotationChanged) {
        changed.push(plan.esc.index + 1);
      }

      const changes = getSettingChanges(plan.inEscs, plan.inEscs.settings, plan.settings);
      lines.push(...this.describeChanges(plan.esc, changes, plan.ruleNames));
    });

    let sendCount = 0;
    if(send) {
      const planOf = (change) => plans.find((plan) => plan.esc.index === change.index && plan.settings);
      // v46 (E1) : seulement ce qui partira vraiment
      sendCount = send.changes.filter((change) => {
        const plan = planOf(change);

        return plan && isSameValue(plan.settings[change.name], change.rawAfter) &&
          !isSameValue(plan.inEscs.settings[change.name], change.rawAfter);
      }).length;
      const outOfRange = send.changes.filter((change) => {
        const plan = planOf(change);

        return plan && plan.rejected.includes(change.name);
      });
      if(outOfRange.length > 0) {
        notes.push(this.translate('sendPreviewOutOfRange', { names: this.listChanges(outOfRange) }));
      }
    }

    if(lines.length > 0) {
      lines.unshift(...notes);
      if(backup.editedOffline) {
        lines.unshift(this.translate('restorePreviewEditedOffline', { date: localDate(backup.editedDate) }));
      }

      let text = this.translate('confirmRestorePreview', { changes: lines.join('\n') });
      if(send) {
        const shown = lines.slice(0, 40);
        if(lines.length > shown.length) {
          shown.push(this.translate('sendPreviewMore', { count: lines.length - shown.length }));
        }
        text = this.translate('confirmSendPrepared', {
          count: sendCount,
          changes: shown.join('\n'),
        });
        // v45 (lot II): the board of the same drone, reminded
        const fcPending = this.fcIdentity ? getFcPending(this.fcIdentity.fcUid) : null;
        let fcLine = this.translate('sendFcUnknown');
        if(fcPending !== null) {
          fcLine = fcPending > 0 ? this.translate('sendFcPending', { count: fcPending }) : this.translate('sendFcNothing');
        }
        text = `${text}\n\n${fcLine}`;
      }
      if(changed.length > 0) {
        text = `${this.translate('confirmRotationChange', { escs: changed.join(', ') })}\n\n${text}`;
      }

      if(cellsWarning) {
        text = `${cellsWarning}\n\n${text}`;
      }

      // Without a way to ask, nothing is written
      const snapshot = this.getEscsSnapshot();
      if(!(await ask(text))) {
        this.addLogMessage(send ? 'sendCancelled' : 'settingsRestoreCancelled');
        return result;
      }

      if(this.changedDuringQuestion(snapshot)) {
        return result;
      }

      if(send) {
        beforeWrite = send.beforeWrite;
      } else {
        const saved = this.saveSettingsBackup('settingsBackupSavedRestore');
        if(!saved.saved) {
          this.addLogMessage('settingsRestoreNoBackup');
          return result;
        }

        beforeWrite = saved.backup;
        beforeWriteFile = saved.fileName;
      }
    }

    result.cancelled = false;

    const written = [];

    store.dispatch(setWriting(true));
    try {
      for(let i = 0; i < plans.length; i += 1) {
        const {
          esc,
          inEscs,
          rejected,
          settings,
        } = plans[i];
        if(this.skipUndescribedLayout(esc)) {
          continue;
        }

        if(!settings) {
          this.addLogMessage('settingsRestoreSkipped', { index: esc.index + 1 });
          continue;
        }

        if(rejected.length > 0) {
          this.addLogMessage('settingsRestoreOutOfRange', {
            index: esc.index + 1,
            names: this.listLabels(inEscs, rejected),
          });
        }

        if(isSameSettings(settings, inEscs.settings)) {
          this.addLogMessage('settingsRestoreNothingToWrite', { index: esc.index + 1 });
          result.done.push(esc.index);
          continue;
        }

        try {
          written.push({
            before: inEscs,
            index: esc.index,
            settings,
          });
          this.markEscsChanged();
          await this.serial.writeSettings(esc.index, esc, settings);
          // TrueGlide v43: when sending, what is written is the prepared changes
          this.addLogMessage(send ? 'sendEscWritten' : 'settingsRestoreDone', { index: esc.index + 1 });
        } catch(e) {
          this.addLogMessage('writeSettingsFailed', { index: esc.index + 1 });
          console.debug(e);
        }
      }
    } finally {
      store.dispatch(setWriting(false));
    }

    result.tried = written.map((item) => item.index);

    await this.handleReadEscs();
    if(written.length > 0) {
      await this.repairErasedEscs(result.tried);
    }

    const checked = await this.checkWritten(written, beforeWrite, canRestore, beforeWriteFile);
    result.restoreTried = checked.restoreTried;
    if(checked.restoreTried) {
      // The settings saved before were written back: no ESC is taken as
      // holding what was written (audit v43)
      result.restored = checked.notRestored.length === 0;
      result.done = [];
      if(!result.restored) {
        this.addLogMessage('restoreIncomplete', {
          escs: checked.notRestored.join(', '),
          fileName: beforeWriteFile,
        });
      } else if(!send) {
        this.addLogMessage('restoreComplete', { fileName: beforeWriteFile });
      }
    } else {
      result.done.push(...checked.verified);
    }
    if(written.length > 0) {
      this.addLogMessage('checkMotorsOnBench');
    }

    return result;
  };

  /**
   * Each ESC written is read back and compared with what was written. On a
   * difference, the settings saved just before can be written back:
   * restoreTried is then true, and notRestored holds the ESCs (1, 2…) that do
   * not hold them, read back.
   */
  checkWritten = async(written, beforeWrite, canRestore, fileName) => {
    const { individual } = store.getState().escs;
    const different = [];
    const verified = [];
    written.forEach((item) => {
      const read = individual.find((esc) => esc && esc.index === item.index);
      if(!read) {
        this.addLogMessage('settingsRestoreNotReadBack', { index: item.index + 1 });
        different.push(item.index + 1);
        return;
      }

      // v46 (E3) : effacé, ou plus le même ESC : jamais « identique »
      if(!isSameEscRead(item.before, read)) {
        this.addLogMessage('settingsRestoreNotSameEsc', { index: item.index + 1 });
        different.push(item.index + 1);
        return;
      }

      const names = getMismatchedSettings(read, item.settings, read.settings);
      if(names.length > 0) {
        this.addLogMessage('settingsRestoreMismatch', {
          index: item.index + 1,
          names: this.listLabels(read, names),
        });
        different.push(item.index + 1);
      } else {
        this.addLogMessage('settingsRestoreVerified', { index: item.index + 1 });
        verified.push(item.index);
      }
    });

    const result = {
      notRestored: [],
      restoreTried: false,
      verified,
    };
    if(different.length === 0 || !canRestore || !beforeWrite) {
      return result;
    }

    // v46 (E3) : aucun ESC lu, rien ne peut être remis
    if(!individual.some((esc) => esc)) {
      this.addLogMessage('restoreNoEscRead', { fileName });
      return result;
    }

    if(!(await ask(this.translate('confirmRestoreAfterMismatch', { escs: different.join(', ') })))) {
      return result;
    }

    await this.writeBackup(beforeWrite, false, false, true);

    return {
      notRestored: this.getNotRestored(beforeWrite, written),
      restoreTried: true,
      verified: [],
    };
  };

  /**
   * v46 (E3) : les ESC (1, 2…) qui, relus, ne tiennent pas exactement les
   * réglages de la sauvegarde. Non lu, effacé ou absent de la sauvegarde
   * compte comme « pas remis ».
   */
  getNotRestored = (backup, written) => {
    const { individual } = store.getState().escs;
    const indexes = new Set([...backup.escs, ...written].map((item) => item.index));

    return [...indexes].filter((index) => {
      const saved = backup.escs.find((item) => item.index === index);
      const esc = individual.find((item) => item && item.index === index);
      if(!saved || !isSameEscRead(saved, esc)) {
        return true;
      }

      // La coupure basse tension n'est jamais remise (règle TrueGlide)
      const expected = disableLowVoltageCut(esc, saved.settings).settings;

      return !isSameSettings(expected, this.getEscInEscs(esc).settings);
    }).sort((a, b) => a - b)
      .map((index) => index + 1);
  };

  /**
   * v46 (E4) : garde l'ESC lu avec tous ses octets, tant que le port reste
   * ouvert. Seulement SiLabs (BLHeli_S, Bluejay) : dans un ESC AM32, remettre
   * les réglages remettrait aussi la marque « firmware complet ».
   */
  keepEscImage = (esc) => {
    const image = this.escImages[esc.index];
    // Un autre ESC à cette place : plus aucun ESC gardé n'est sûr
    if(image && (!isSameEscRead(image, esc) || image.meta.signature !== esc.meta.signature)) {
      this.escImages = {};
    }

    if(esc.isSiLabs && esc.settingsArray && !isFlashFailed(esc)) {
      this.escImages[esc.index] = esc;
    }
  };

  /**
   * v46 (E4) : l'ESC lu plus tôt à cette place, si c'est sûrement le même :
   * lu dans cette connexion, jamais flashé depuis, même processeur, et tous
   * les autres ESC lus maintenant sont ceux d'avant. Sinon null.
   */
  getErasedOrigin = (erased) => {
    const {
      connected,
      individual,
    } = store.getState().escs;
    const sameMcu = (esc) => {
      const image = this.escImages[esc.index];

      return Boolean(image && esc.meta && image.meta.signature === esc.meta.signature &&
        image.meta.interfaceMode === esc.meta.interfaceMode);
    };
    if(individual.length < connected || !individual.every(sameMcu)) {
      return null;
    }

    const othersSame = individual.every((esc) => isErased(esc) || isSameEscRead(this.escImages[esc.index], esc));

    return othersSame ? this.escImages[erased.index] : null;
  };

  /**
   * v46 (E4) : propose de remettre les réglages d'un ESC effacé, ceux lus dans
   * ce même ESC avant l'écriture ratée. Toujours une question, puis relecture.
   *
   * v46 (N2) : dans une nouvelle connexion, avec les octets de la récolte de ce
   * drone, ou ceux du fichier ouvert (file).
   *
   * @param {Array<number>|null} indexes seulement ces ESC
   * @param {object|null} file sauvegarde ouverte par le pilote
   */
  repairErasedEscs = async(indexes = null, file = null) => {
    const erased = store.getState().escs.individual
      .filter((esc) => isErased(esc) && (!indexes || indexes.includes(esc.index)));
    const tried = [];
    for(let i = 0; i < erased.length; i += 1) {
      const { index } = erased[i];
      let origin = this.getErasedOrigin(erased[i]);
      let question = 'confirmRewriteErased';
      let date = '';
      if(!origin) {
        const kept = this.getKeptPages(file);
        const found = getKeptOrigin(erased[i], kept, {
          connected: store.getState().escs.connected,
          individual: store.getState().escs.individual.map(this.getEscInEscs),
        });
        if(!found.origin) {
          this.addLogMessage('escErasedNoOrigin', {
            index: index + 1,
            reason: this.translate(`erasedReason_${found.reason}`),
          });
          continue;
        }

        ({ origin } = found);
        question = 'confirmRewriteErasedKept';
        date = localDate(kept.backup.date);
      }

      const snapshot = this.getEscsSnapshot();
      if(!(await this.confirmAction(question, {
        date,
        index: index + 1,
        name: origin.displayName,
      }))) {
        this.addLogMessage('escErasedNotRewritten', { index: index + 1 });
        continue;
      }

      if(this.changedDuringQuestion(snapshot)) {
        break;
      }

      store.dispatch(setWriting(true));
      try {
        this.markEscsChanged();
        await this.serial.rewriteErasedSettings(index, origin);
      } catch(e) {
        console.debug('Erased settings not written back', e);
      } finally {
        store.dispatch(setWriting(false));
      }
      tried.push(origin);
    }

    if(tried.length === 0) {
      return;
    }

    // Seule la relecture dit si les réglages sont remis
    await this.handleReadEscs();
    const { individual } = store.getState().escs;
    tried.forEach((origin) => {
      const read = individual.find((esc) => esc && esc.index === origin.index);
      const same = isSameEscRead(origin, read) && read.settingsArray &&
        JSON.stringify(Array.from(read.settingsArray)) === JSON.stringify(Array.from(origin.settingsArray));
      this.addLogMessage(same ? 'escErasedRewritten' : 'escErasedRewriteFailed', { index: origin.index + 1 });
    });
  };

  // v46 (N2) : les octets gardés, du fichier ouvert ou de la récolte
  getKeptPages = (file) => {
    const drone = this.fcIdentity ? findDrone(this.fcIdentity.uid) : null;
    const flashed = drone ? drone.flashed : null;
    if(file) {
      return {
        backup: file,
        flashed,
        sameBoard: Boolean(file.board && this.fcIdentity && file.board === this.fcIdentity.print),
      };
    }

    return drone ? {
      backup: drone.backup,
      flashed,
      sameBoard: true,
    } : null;
  };

  // Bouton « Lire les paramètres »
  handleReadButton = async() => {
    await this.handleReadEscs();
    await this.repairErasedEscs();
    if(!this.isOffline() && this.fcIdentity) {
      this.warnSendInterrupted(findDrone(this.fcIdentity.uid));
      this.warnRotation(findDrone(this.fcIdentity.uid));
    }
  };

  /**
   * v43: the ESCs of this drone as harvested differ from the ESCs read
   * (number, position, firmware, version or layout): text of the first
   * difference, or null.
   */
  getHarvestMismatch = (drone, individual) => {
    const read = individual.filter((esc) => esc);
    if(read.length !== drone.backup.escs.length) {
      return this.translate('sendMismatchCount', {
        harvest: drone.backup.escs.length,
        read: read.length,
      });
    }

    for(let i = 0; i < drone.backup.escs.length; i += 1) {
      const harvest = drone.backup.escs[i];
      const esc = read.find((item) => item.index === harvest.index);
      // v45: the processor too (MCU, AM32 target), output by output
      if(!isSameEscIdentity(harvest, esc)) {
        return this.translate('sendMismatchEsc', {
          index: harvest.index + 1,
          harvest: harvest.displayName || harvest.firmwareName,
          read: esc ? esc.displayName || esc.firmwareName : '—',
        });
      }
    }

    return null;
  };

  /**
   * v43: sends the changes prepared offline to the same ESCs of the same
   * drone, as TrueGlide Configurator does for a flight controller: checks,
   * a backup, the ESCs changed since the harvest, one question, then each
   * ESC written, read back and compared. Nothing prepared is lost on a
   * failure.
   */
  handleSendPrepared = async() => {
    if(this.isOffline()) {
      return;
    }

    const { escs } = store.getState();
    const uid = this.fcIdentity ? this.fcIdentity.uid : null;
    const drone = uid ? findDrone(uid) : null;
    const prepared = getPreparedChanges(drone);
    const count = prepared.length;
    if(!drone || count === 0) {
      return;
    }

    const read = escs.individual.filter((esc) => esc).length;
    if(read < escs.connected) {
      this.addLogMessage('sendEscNotRead', {
        read,
        connected: escs.connected,
      });
      return;
    }

    // v46 (E4) : refaire la récolte remplacerait la bonne par des réglages vides
    const erased = escs.individual.filter((esc) => isErased(esc)).map((esc) => esc.index + 1);
    if(erased.length > 0) {
      this.addLogMessage('sendEscErased', { escs: erased.join(', ') });
      return;
    }

    const mismatch = this.getHarvestMismatch(drone, escs.individual);
    if(mismatch) {
      this.addLogMessage('sendOtherEscs', {
        count,
        detail: mismatch,
      });
      return;
    }

    // The settings of the ESCs are saved before any question or write
    const saved = this.saveSettingsBackup('settingsBackupSavedSend');
    if(!saved.saved) {
      this.addLogMessage('settingsRestoreNoBackup');
      return;
    }

    const { fileName } = saved;
    // Changed on the ESCs since the harvest: the send would replace it
    const preparedEscs = withPrepared(drone).escs;
    const changes = drone.backup.escs.flatMap((harvest, i) => {
      const esc = escs.individual.find((item) => item && item.index === harvest.index);
      const inEscs = this.getEscInEscs(esc);
      // v47 : déjà la valeur préparée (envoi coupé avant sa fin) : pas un
      // changement venu d'ailleurs, rien ne serait remplacé
      const toReplace = getWritableChanges(harvest, preparedEscs[i].settings, inEscs.settings)
        .map((change) => change.name);

      return this.describeChanges(harvest, getWritableChanges(harvest, harvest.settings, inEscs.settings)
        .filter((change) => !ROTATION_KEYS.includes(change.name) && toReplace.includes(change.name)));
    });
    // v46 (N1) : le sens d'abord, et jamais le conseil de récolter à nouveau
    const rotation = this.getRotationTexts(drone);
    changes.unshift(...rotation);
    const snapshot = this.getEscsSnapshot();
    if(changes.length > 0 && !(await this.confirmAction(rotation.length > 0 ? 'confirmSendRotationDiffers' : 'confirmSendEscsChanged', {
      count: changes.length,
      changes: changes.slice(0, Math.max(10, rotation.length)).join('\n'),
      fileName,
    }))) {
      this.addLogMessage('sendCancelled');
      return;
    }

    // v45 (audit D1): the ESCs checked above are still the ones connected
    if(changes.length > 0 && this.changedDuringQuestion(snapshot)) {
      return;
    }

    this.sendingPrepared = true;
    let result = null;
    try {
      result = await this.writeBackup({
        ...withPrepared(drone),
        benchChecked: false,
      }, false, true, false, {
        beforeWrite: saved.backup,
        changes: prepared,
        fileName,
      });
    } finally {
      this.sendingPrepared = false;
    }

    if(!result || result.cancelled) {
      this.updateSendPrepared(true);
      return;
    }

    // The settings saved before the send were written back: everything
    // prepared stays prepared, nothing is lost (audit v43)
    if(result.restoreTried) {
      if(result.restored) {
        this.markSendUndone();
        this.addLogMessage('sendRestored', { fileName });
      } else {
        // The ESCs are no longer what the harvest says
        this.markSendUndone();
        this.markEscsChanged();
        this.addLogMessage('sendPreparedKept', { count });
      }
      this.warnRotation(drone);
      this.updateSendPrepared(true);
      return;
    }

    this.finishSend(drone, result, fileName);
    this.updateSendPrepared(true);
  };

  /**
   * v46 (E1) : après un envoi, compte ce qui est écrit et relu, dit ce qui
   * n'est pas parti et pourquoi. Seuls les changements relus dans l'ESC
   * quittent la liste des changements préparés.
   */
  finishSend = (drone, result, fileName) => {
    const { individual } = store.getState().escs;
    const planOf = (index) => result.plans.find((plan) => plan.esc.index === index);
    // Réglages relus d'un ESC dont l'envoi est fini, ou null
    const readSettings = (index) => {
      const plan = planOf(index);
      const esc = individual.find((item) => item && item.index === index);
      if(!plan || !result.done.includes(index) || !isSameEscRead(plan.inEscs, esc)) {
        return null;
      }

      return this.getEscInEscs(esc).settings;
    };
    const isInEsc = (change) => {
      const settings = readSettings(change.index);

      return settings !== null && isSameValue(settings[change.name], change.rawAfter);
    };

    const prepared = getPreparedChanges(drone);
    const inEscs = prepared.filter(isInEsc);
    const already = inEscs.filter((change) => isSameValue(planOf(change.index).inEscs.settings[change.name], change.rawAfter));
    const sent = inEscs.length - already.length;
    const notPrepared = result.plans
      .filter((plan) => result.tried.includes(plan.esc.index) && readSettings(plan.esc.index))
      .flatMap((plan) => getSettingChanges(plan.inEscs, plan.inEscs.settings, plan.settings)
        .filter((change) => !prepared.some((item) => item.index === plan.esc.index && item.name === change.name))
        .map((change) => ({
          ...change,
          byRule: plan.ruleNames.includes(change.name),
          index: plan.esc.index,
        })));
    // Réglages changés sur l'ESC depuis la récolte, remis comme à la récolte
    const others = notPrepared.filter((change) => !change.byRule);
    const lowVoltage = notPrepared.filter((change) => change.byRule);

    // Relu dans le navigateur : un autre onglet a pu préparer d'autres changements
    const current = findDrone(drone.uid) || drone;
    const left = getPreparedChanges(current).filter((change) => !isInEsc(change));
    const oldPrepared = current.prepared && Array.isArray(current.prepared.escs) ? current.prepared.escs : [];
    const remaining = oldPrepared.flatMap((item) => {
      const settings = readSettings(item.index);
      if(!settings) {
        return [item];
      }

      const own = left.filter((change) => change.index === item.index);

      return own.length === 0 ? [] : [{
        index: item.index,
        settings: {
          ...withHarvestRotation(current, item.index, settings),
          ...Object.fromEntries(own.map((change) => [change.name, change.rawAfter])),
        },
      }];
    });
    const allRead = current.backup.escs.every((harvest) => readSettings(harvest.index));
    const updated = {
      ...current,
      // Un ESC écrit mais pas relu identique : la récolte ne dit plus ce qu'il tient
      escChangedAt: allRead ? undefined : new Date().toISOString(),
      sendStarted: undefined,
      backup: {
        ...current.backup,
        date: remaining.length === 0 ? new Date().toISOString() : current.backup.date,
        escs: current.backup.escs.map((harvest) => {
          const read = readSettings(harvest.index);
          if(!read) {
            return harvest;
          }

          const settings = withHarvestRotation(current, harvest.index, read);

          return {
            ...harvest,
            raw: getRawPage({
              ...individual.find((esc) => esc.index === harvest.index),
              settings,
            }) || undefined,
            settings,
          };
        }),
      },
      prepared: remaining.length === 0 ? null : { escs: remaining },
    };
    if(!keepDrone(updated)) {
      this.addLogMessage('droneKeptFailed');
    }

    if(sent > 0) {
      this.addLogMessage('sendDone', { count: sent });
    } else if(result.tried.length === 0) {
      this.addLogMessage('sendNothing');
    }

    if(already.length > 0) {
      this.addLogMessage('sendAlready', { count: already.length });
    }

    if(others.length > 0) {
      this.addLogMessage('sendOthersWritten', { names: this.listChanges(others) });
    }

    if(lowVoltage.length > 0) {
      this.addLogMessage('sendLowVoltageRule', { escs: this.listEscs(lowVoltage) });
    }

    const kept = left.filter((change) => readSettings(change.index));
    const rotation = kept.filter((change) => ROTATION_KEYS.includes(change.name));
    const range = kept.filter((change) => !rotation.includes(change) && planOf(change.index).rejected.includes(change.name));
    const elsewhere = kept.filter((change) => !rotation.includes(change) && !range.includes(change));
    if(rotation.length > 0) {
      this.addLogMessage('sendNotSentRotation', {
        count: rotation.length,
        escs: this.listEscs(rotation),
      });
    }

    if(range.length > 0) {
      this.addLogMessage('sendNotSentOutOfRange', { names: this.listChanges(range) });
    }

    if(elsewhere.length > 0) {
      this.addLogMessage('sendNotSentOther', { names: this.listChanges(elsewhere) });
    }

    // v47 : chaque changement pas confirmé, avec son ESC et sa valeur
    const failed = left.filter((change) => !readSettings(change.index));
    if(failed.length > 0) {
      this.addLogMessage('sendPartial', {
        changes: failed.map((change) => this.describeTarget(change)).join(', '),
        count: failed.length,
        fileName,
      });
    }

    this.warnRotation(updated);
  };

  flash = async(text, force, migration) => {
    try {
      if(this.isOffline()) {
        return;
      }

      this.updateSendPrepared(false);
      store.dispatch(setBeforeFlash(this.saveSettingsBackup().backup));
      await this.flashTargets(text, force, migration);
    } finally {
      // Never leave the interface locked in "flashing", whatever happened
      const { individual } = store.getState().escs;
      store.dispatch(setMaster(getMasterSettings(individual)));
      store.dispatch(setFlashing(false));
    }
  };

  flashTargets = async(text, force, migration) => {
    const {
      individual,
      targets,
    } = store.getState().escs;

    const port = this.serial;
    const isCut = this.watchPort();
    let failed = false;
    for(let i = 0; i < targets.length; i += 1) {
      if(isCut()) {
        this.addLogMessage('portCut');
        break;
      }

      const target = targets[i];
      const esc = individual.find((esc) => esc.index === target);

      // Decided for each ESC: a drone can mix ESCs (B1)
      if(isFlashBlocked(esc)) {
        this.addLogMessage('flashingEscSkippedUnsupported', { index: target + 1 });
        continue;
      }

      // The preflight throws when the file does not suit this ESC: nothing
      // has been written then.
      try {
        await port.flashPreflight(esc, text, force);
      } catch(e) {
        console.debug('Preflight refused', e);
        this.addLogMessage('flashingEscRefused', { index: target + 1 });
        continue;
      }

      const updateProgress = async(percent) => {
        const ref = this.progressReferences[target];
        if(ref && ref.current) {
          ref.current.setProgress((percent));
        }
      };

      this.addLogMessage('flashingEsc', { index: target + 1 });
      let result = null;
      try {
        this.markEscsChanged();
        // v46 (E4) : après un flash, les octets lus avant ne valent plus
        delete this.escImages[target];
        this.markEscFlashed(target);
        result = await port.writeHex(target, esc, text, force, migration, updateProgress);
      } catch(e) {
        // ESC type that can not be flashed here (Atmel, unknown): nothing written (audit N3)
        console.debug('Flash not possible', e);
        updateProgress(0);
        this.addLogMessage('flashingEscTypeUnsupported', { index: target + 1 });
        this.markNotReadSinceFlash(target);
        continue;
      }
      updateProgress(0);

      if(result) {
        // The result can be the ESC from the store itself (refused flash),
        // which is read-only: never change it in place.
        const updated = {
          ...result,
          index: target,
          notReadSinceFlash: false,
        };
        this.keepEscSettings([updated]);

        store.dispatch(setIndividualAtIndex({
          // v47 : le numéro de l'ESC, pas sa place dans la liste (un ESC peut
          // ne pas être lu : chaque résultat allait alors à un autre ESC)
          index: target,
          settings: updated,
        }));

        // The ESC itself comes back when the flash was refused before
        // anything was written: it is read again before any write all the same
        if(result === esc) {
          this.markNotReadSinceFlash(target);
        }
      } else {
        const stage = port.getLastFlashError ? port.getLastFlashError() : null;
        if(stage === 'check') {
          // Refused before anything was written (audit N2)
          this.addLogMessage('flashingEscRefused', { index: target + 1 });
        } else if(stage === 'settings') {
          this.addLogMessage('flashingEscSettingsNotRestored', { index: target + 1 });
        } else {
          this.addLogMessage('flashingEscFailed', { index: target + 1 });
          failed = true;
        }

        // Whatever the stage: nothing is written to this ESC again until the
        // ESCs are read again (TrueGlide v44: always read again after a flash that did not end well)
        this.markNotReadSinceFlash(target);
      }
    }

    if(failed) {
      this.addLogMessage('flashRecoveryHelp');
    }
  };

  /**
   * v46 (N2) : date du flash de cet ESC, gardée avec le drone : les octets
   * d'une récolte ou d'un fichier plus anciens ne sont plus remis.
   */
  markEscFlashed = (target) => {
    const drone = this.fcIdentity ? findDrone(this.fcIdentity.uid) : null;
    if(drone) {
      keepDrone({
        ...drone,
        flashed: {
          ...drone.flashed,
          [target]: new Date().toISOString(),
        },
      });
    }
  };

  /**
   * After a flash that did not end well, the settings read before it stay on
   * the screen but may no longer be what the ESC holds: the ESC is marked, and
   * every write, restore and sending of prepared changes skips it until the
   * ESCs are read again.
   *
   * @param {number} target
   */
  markNotReadSinceFlash = (target) => {
    store.dispatch(setIndividualAtIndex({
      index: target,
      settings: { notReadSinceFlash: true },
    }));
    this.addLogMessage('flashEscMustRead', { index: target + 1 });
  };

  /**
   * True (with a message) for an ESC in FLASH*FAILED: its settings are read
   * with the wrong layout, so nothing is written to it until it is flashed
   * again. The healthy ESCs are still written, melodies included.
   *
   * @param {object} esc
   * @returns {boolean}
   */
  skipFailedFlash = (esc) => {
    if(!isFlashFailed(esc)) {
      return false;
    }

    let message = 'writeSettingsBlockedFlashFailed';
    if(isNotReadSinceFlash(esc)) {
      message = 'writeSettingsBlockedNotRead';
    } else if(isErased(esc)) {
      message = 'writeSettingsBlockedErased';
    }
    this.addLogMessage(message, { index: esc.index + 1 });

    return true;
  };

  /**
   * True (with a message) for an AM32 ESC whose layout is not described:
   * nothing is written to it, as for an ESC in FLASH*FAILED. The other ESCs
   * are still written.
   *
   * @param {object} esc
   * @returns {boolean}
   */
  skipUndescribedLayout = (esc) => {
    if(!isLayoutNotDescribed(esc)) {
      return false;
    }

    this.addLogMessage('writeSettingsBlockedLayout', {
      index: esc.index + 1,
      revision: esc.layoutRevision,
    });

    return true;
  };

  handleResetDefaultls = async() => {
    if(this.isOffline()) {
      return;
    }

    this.updateSendPrepared(false);

    // Audit 07/11 B1 : asked first, settings saved first, rotation kept
    if(!(await this.confirmAction('confirmResetDefaults'))) {
      return;
    }
    if(!this.saveSettingsBackup('settingsBackupSavedDefaults').saved) {
      this.addLogMessage('settingsRestoreNoBackup');
      return;
    }

    store.dispatch(setWriting(true));
    const { escs } = store.getState();
    for(let i = 0; i < escs.individual.length; i += 1) {
      const esc = escs.individual[i];
      const target = esc.index;

      if(this.skipFailedFlash(esc) || this.skipUndescribedLayout(esc)) {
        continue;
      }

      // Nothing is ever written to a BLHeli_32 ESC (audit N1)
      if(isFlashBlocked(esc)) {
        this.addLogMessage('writeSettingsSkippedUnsupported', { index: target + 1 });
        continue;
      }

      const currentEscSettings = esc.settings;
      const defaultSettings = esc.defaultSettings;
      const mergedSettings = {
        ...currentEscSettings,
        ...defaultSettings,
      };

      // The direction (and the 3D mode) depend on how the drone is built:
      // never taken from the factory values.
      ROTATION_KEYS.forEach((key) => {
        if(currentEscSettings[key] !== undefined) {
          mergedSettings[key] = currentEscSettings[key];
        }
      });

      try {
        this.markEscsChanged();
        await this.serial.writeSettings(target, esc, mergedSettings);
      } catch(e) {
        this.addLogMessage('restoreSettingsFailed', { index: target + 1 });
        console.debug(e);
      }
    }
    store.dispatch(setWriting(false));

    this.handleReadButton();
  };

  /**
   * v47 : le port de maintenant. La fonction rendue dit s'il n'est plus là (USB
   * débranché, même rebranché depuis) : la lecture, l'écriture ou le flash en
   * cours ne touche alors plus ni l'écran, ni les ESC branchés ensuite.
   *
   * @returns {function}
   */
  watchPort = () => {
    const port = this.serial;

    return () => this.serial !== port;
  };

  handleReadEsc = async(target) => {
    const settings = await this.serial.getFourWayInterfaceInfo(target);

    return settings;
  };

  /**
   * Stores the battery seen just before the read, with the time it was
   * measured. A missing answer never stops the read: the battery is unknown.
   */
  measureBatteryBeforeRead = async() => {
    let battery = null;
    try {
      const state = await this.serial.getBatteryState();
      battery = {
        cellCount: state.cellCount,
        voltage: state.voltage,
      };
    } catch(e) {
      console.debug('Could not get the battery before reading', e);
      battery = { status: 'unknown' };
    }
    battery.time = dateFormat(new Date(), 'HH:MM:ss');

    store.dispatch(setBatteryBeforeRead(battery));

    if(battery.cellCount === 0) {
      this.addLogMessage('batteryMissingBeforeRead');
    }
  };

  handleReadEscs = async() => {
    if(this.isOffline()) {
      return;
    }

    this.updateSendPrepared(false);

    const isCut = this.watchPort();
    const { escs } = store.getState();
    const individual = [];

    let fourWay = true;
    let connected = 0;

    /**
     * A motor test may be running: stop it and wait for the answer before
     * anything else. Sent later, the stop would cross the switch to the
     * passthrough and get no answer (essai du 08/11, « MSP command failed »).
     */
    const { serial: serialState } = store.getState();

    // Block first: from now on no motor speed leaves the screen or this class
    store.dispatch(setReading(true));

    // Then stop, directly (the block above also refuses the stop)
    if(this.serial && serialState.open && !serialState.fourWay) {
      try {
        await this.serial.spinAllMotors(this.getMotorStopValue());
      } catch(e) {
        console.debug('Could not stop the motors before reading', e);
      }
    }

    // Prevent reading if radio is detected to be on and not connected yet
    if(!escs.connected) {
      let status = null;
      try {
        status = await this.serial.getStatus();
      } catch(e) {
        // No answer from the board: the screen must not stay locked
        console.debug('Could not get the status', e);
        this.addLogMessage('readEscsFailed');
        store.dispatch(setReading(false));

        return;
      }

      if(!status.armingDisableFlagsReasons.RX_FAILSAFE) {
        this.addLogMessage('radioOn');
        store.dispatch(setReading(false));

        return;
      }
    }

    // Only possible before the passthrough: in 4-way MSP gets no answer, the
    // value of the first read is kept
    if(this.serial && serialState.open && !serialState.fourWay) {
      await this.measureBatteryBeforeRead();
    }

    // A new passthrough: the ESCs may need more time the first time
    const freshPassthrough = this.lastConnected === 0;
    try {
      if(this.lastConnected === 0) {
        const escs = await this.serial.enable4WayInterface();
        connected = escs.connectedESCs;

        await this.serial.startFourWayInterface();

        /* Give the ESCs some time to boot - it might take longer if they
         * are playing a startup melody.
         */
        await delay(1200);
      } else {
        connected = this.lastConnected;
      }
    } catch(e) {
      fourWay = false;

      this.addLogMessage('fourWayFailed');
      console.debug(e);
    }

    this.addLogMessage('readEscs', { connected });

    // Create progress references once
    if(this.progressReferences.length < 1) {
      for (let i = 0; i < connected; i += 1) {
        this.progressReferences[i] = React.createRef();
      }
    }

    const failed = [];
    const readOne = async(i) => {
      if(isCut()) {
        return false;
      }

      try {
        const settings = await this.handleReadEsc(i);
        if(isCut()) {
          return false;
        }

        settings.index = i;
        individual.push(settings);

        this.addLogMessage('readEsc', {
          index: i + 1,
          name: settings.displayName,
        });

        if(bluejaySource.isTGlide8Name(settings.settings.NAME)) {
          this.addLogMessage('tglide8Read', { index: i + 1 });
        }

        if(isErased(settings)) {
          this.addLogMessage('escErased', { index: i + 1 });
        } else {
          this.keepEscImage(settings);
        }

        return true;
      } catch(e) {
        this.addLogMessage('readEscFailed', { index: i + 1 });
        console.debug(e);

        return false;
      }
    };

    for (let i = 0; i < connected; i += 1) {
      if(!await readOne(i)) {
        failed.push(i);
      }
    }

    /**
     * Bench TGE-V43: on AM32 the first read after the passthrough fails, a
     * later one works. The ESCs that did not answer are read again, 5 s
     * later, up to READ_RETRY_ROUNDS times; the log says so each time.
     */
    if(fourWay && freshPassthrough) {
      let missing = failed;
      for (let round = 1; round <= READ_RETRY_ROUNDS && missing.length > 0 && !isCut(); round += 1) {
        this.addLogMessage('readEscsRetry', {
          count: missing.length,
          round,
          rounds: READ_RETRY_ROUNDS,
        });
        await delay(READ_RETRY_DELAY_MS);
        const stillMissing = [];
        for (const i of missing) {
          if(!await readOne(i)) {
            stillMissing.push(i);
          }
        }
        missing = stillMissing;
      }

      individual.sort((a, b) => a.index - b.index);
    }

    // v47 : les ESC d'une lecture coupée ne sont plus affichés, l'écran a déjà
    // été vidé par le débranchement
    if(isCut()) {
      this.addLogMessage('readEscsCut');
      store.dispatch(setReading(false));

      return;
    }

    if(individual.length > 0) {
      this.addLogMessage('readEscsSuccess');
    }

    // Only a proposal: the user chooses the settings file, nothing is loaded
    const cells = getDetectedCells(store.getState().escs.batteryBeforeRead);
    if(individual.length > 0 && cells) {
      this.addLogMessage('batteryCellsProposal', { cells });
    }

    this.lastConnected = connected;
    // v46 : le mode ESC d'abord. Dans l'autre ordre, l'onglet Moteurs était
    // affiché puis retiré aussitôt, à chaque lecture.
    store.dispatch(setFourWay(fourWay));
    store.dispatch(setReading(false));

    // Set flashed melodies if available
    const master = getMasterSettings(individual);
    this.showEscMelodies(individual);

    store.dispatch(setConnectedEscs(connected));
    this.keepEscSettings(individual);
    store.dispatch(setIndividual(individual));
    store.dispatch(setMaster(master));
    this.updateSendPrepared(true);
  };

  /**
   * v43: the changes prepared offline for this drone can be sent only right
   * after a read of its ESCs in this connection. Flashing, writing or a new
   * read hides the button until the next read.
   */
  updateSendPrepared = (afterRead) => {
    // While sending, the read back must not show the old count
    if(this.sendingPrepared) {
      store.dispatch(setSendPrepared(null));
      return;
    }

    const {
      escs,
      serial,
    } = store.getState();
    const drone = afterRead && this.fcIdentity && !serial.offline ? findDrone(this.fcIdentity.uid) : null;
    const count = countPrepared(drone);
    // Only once every ESC is read (bench TGE-V43: shown after a failed read)
    const read = escs.individual.filter((esc) => esc).length;
    if(afterRead && read > 0) {
      this.warnOldFormat(drone);
    }

    // v46 (E4) : rien n'est envoyé avec un ESC effacé (déjà dit à la lecture)
    const erased = escs.individual.some((esc) => isErased(esc));
    if(!drone || count === 0 || read === 0 || read < escs.connected || erased) {
      store.dispatch(setSendPrepared(null));
      return;
    }

    store.dispatch(setSendPrepared({
      count,
      drone: droneLabel(drone),
      read,
    }));
    this.addLogMessage('sendPreparedPending', { count });
    this.warnUnsendable(drone);
  };

  /**
   * v46 (E5) : ce drone est peut-être gardé sous l'ancien format de
   * l'identifiant de la carte. Il n'est jamais relié à la carte, mais il faut
   * le dire, avec la liste des changements à refaire.
   */
  warnOldFormat = (drone) => {
    const old = this.oldFcUid && this.fcIdentity && this.oldFcUid !== this.fcIdentity.uid ? findDrone(this.oldFcUid) : null;
    const changes = getPreparedChanges(old);
    if(!old || (drone && changes.length === 0)) {
      return;
    }

    this.addLogMessage('oldFormatDrone', { drone: droneLabel(old) });
    if(changes.length > 0) {
      this.addLogMessage('oldFormatChanges', {
        changes: listPreparedTexts(old, this.translate).join(' ; '),
        count: changes.length,
      });
    }
  };

  getMergedSettings = (esc, master, reference) => {
    const commonEscSettings = esc.settings;
    let commonOverrides = {};
    // An ESC running another firmware or version than the reference ESC (the
    // first one) keeps its own common settings: the same value can mean
    // something else there
    if(getAppSetting('disableCommon') || !isSameFirmwareVersion(esc, reference)) {
      commonOverrides = commonEscSettings;
    }

    /**
     * Only the common settings described for this ESC are taken from the
     * first ESC. Other values stay as they are on this ESC: for example the
     * PWM frequency of Bluejay 0.19, which only displays the frequency built
     * into the flashed file (essai M6: an ESC flashed in 24 kHz showed
     * 48 kHz after its settings were written).
     */
    const names = getCommonSettingNames(esc);
    const common = names ?
      Object.fromEntries(Object.entries(master || {}).filter(([key]) => names.includes(key))) :
      master;

    return {
      ...commonEscSettings,
      ...common,
      ...commonOverrides,
      ...esc.individualSettings,
    };
  };

  handleWriteSettings = async() => {
    if(store.getState().serial.offline) {
      this.handlePrepareOffline();
      return;
    }

    this.updateSendPrepared(false);

    const { escs } = store.getState();
    const reference = getMaster(escs.individual);

    // Audit 07/11 M3 : a new direction or 3D mode is confirmed first
    const changed = escs.individual
      .filter((esc) => !isFlashBlocked(esc) && !isFlashFailed(esc) && !isLayoutNotDescribed(esc) && esc.settings)
      .filter((esc) => {
        const merged = this.getMergedSettings(esc, escs.master, reference);
        return ROTATION_KEYS.some((key) => esc.settings[key] !== undefined &&
          String(merged[key]) !== String(esc.settings[key]));
      })
      .map((esc) => esc.index + 1);
    const snapshot = this.getEscsSnapshot();
    if(changed.length > 0 && !(await this.confirmAction('confirmRotationChange', { escs: changed.join(', ') }))) {
      return;
    }

    if(changed.length > 0 && this.changedDuringQuestion(snapshot)) {
      return;
    }

    store.dispatch(setWriting(true));

    const isCut = this.watchPort();
    const individual = [ ...escs.individual ];
    for(let i = 0; i < individual.length && !isCut(); i += 1) {
      const esc = individual[i];
      const target = esc.index;

      if(this.skipFailedFlash(esc) || this.skipUndescribedLayout(esc)) {
        continue;
      }

      // Nothing is ever written to a BLHeli_32 ESC, melodies included (audit N1)
      if(isFlashBlocked(esc)) {
        this.addLogMessage('writeSettingsSkippedUnsupported', { index: target + 1 });
        continue;
      }

      if(!isSameFirmwareVersion(esc, reference)) {
        this.addLogMessage('writeSettingsOtherVersion', { index: target + 1 });
      }

      const mergedSettings = this.getMergedSettings(esc, escs.master, reference);

      try {
        this.markEscsChanged();
        await this.serial.writeSettings(target, esc, mergedSettings);

        const newInfo = await this.handleReadEsc(target);
        this.keepEscImage({
          ...newInfo,
          index: target,
        });
        individual[i] = {
          ...individual[i],
          settingsArray: newInfo.settingsArray,
          settings: newInfo.settings,
          displayName: newInfo.displayName,
        };
      } catch(e) {
        this.addLogMessage('writeSettingsFailed', { index: target + 1 });
        console.debug(e);
      }
    }
    store.dispatch(setWriting(false));
    if(isCut()) {
      this.addLogMessage('portCut');
      return;
    }

    this.keepEscSettings(individual);
    store.dispatch(setIndividual(individual));
    this.addLogMessage('checkMotorsOnBench');
  };

  handleFirmwareDump = async (target) => {
    if(this.isOffline()) {
      return;
    }

    const { escs } = store.getState();
    const esc = escs.individual.find((esc) => esc.index === target);

    // Nothing is ever read from a BLHeli_32 ESC (B1)
    if(isFlashBlocked(esc)) {
      this.addLogMessage('flashingEscSkippedUnsupported', { index: target + 1 });
      return;
    }

    const updateProgress = async(percent) => {
      if(esc.ref && esc.ref.current) {
        esc.ref.current.setProgress((percent));
      }
    };

    store.dispatch(setFlashing(true));

    this.addLogMessage('dumpingEsc', { index: target + 1 });
    let dataBin = null;
    try {
      dataBin = await this.serial.readFirmware(target, esc, updateProgress);
    } catch(e) {
      // v47 : l'écran restait bloqué en « flash »
      console.debug('Could not read the firmware', e);
      this.addLogMessage('readEscFailed', { index: target + 1 });
      updateProgress(0);
      store.dispatch(setFlashing(false));

      return;
    }
    const binToHex = new BinToHex(16, 0x00, 0xFF);
    const dataHex = binToHex.convert(dataBin);
    updateProgress(0);

    store.dispatch(setFlashing(false));

    const element = document.createElement("a");
    const file = new Blob([dataHex], { type: 'text/plain' });
    element.href = URL.createObjectURL(file);
    element.download = "dump.hex";
    document.body.appendChild(element);
    element.click();
  };

  handleLocalSubmit = (e, force, migration) => {
    e.preventDefault();

    store.dispatch(setFlashing(true));
    store.dispatch(setSelecting(false));

    const reader = new FileReader();
    reader.onload = async (e) => {
      console.debug('Flashing local file');

      const text = (e.target.result);
      try {
        const integrity = await checkFirmware(null, text);
        this.addLogMessage(integrity === 'valid' ? 'firmwareLocalValidated' : 'firmwareLocalNotValidated');
        if(integrity !== 'valid' && !(await this.confirmAction('confirmUnvalidatedFirmware'))) {
          this.addLogMessage('flashCancelled');
          store.dispatch(setFlashing(false));

          return;
        }
        await this.flash(text, force, migration);
      } catch(e) {
        console.error(e);
        store.dispatch(setFlashing(false));
      }
    };
    reader.readAsText(e.target.files[0]);
  };

  /**
   * Acquires the hex file from an URL. Before doing so, the local storage is
   * checked if the file already exists there, it is used, otherwise it is
   * downloaded and put into local storage for later use.
   */
  handleFlashUrl = async(url, layout, name, version, pwm, force, migration) => {
    store.dispatch(setFlashing(true));
    store.dispatch(setSelecting(false));

    console.debug(`Chosen firmware: ${url}`);

    let text = null;

    // A validated firmware is first taken from the TrueGlide copy (M1)
    const mirrorUrl = getMirrorUrl(url);
    if(mirrorUrl) {
      try {
        const mirrorText = await fetchHexDirect(mirrorUrl);
        if(await checkFirmware(url, mirrorText) === 'valid') {
          text = mirrorText;
          console.debug('Firmware taken from the TrueGlide copy');
        }
      } catch(e) {
        console.debug('TrueGlide copy not available', e);
      }
    }

    if(!text) {
      try {
        text = await fetchHexCached(url);
      } catch(e) {
        console.debug('Failed fetching firmware');
      }
    }

    if(text) {
      const integrity = await checkFirmware(url, text);
      if(integrity === 'mismatch') {
        this.addLogMessage('firmwareIntegrityFailed');
        await removeHexCached(url);
        store.dispatch(setFlashing(false));

        return;
      }
      this.addLogMessage(integrity === 'valid' ? 'firmwareIntegrityOk' : 'firmwareNotValidated');
      // Audit 07/11 M4 : a file TrueGlide did not validate needs an explicit yes
      if(integrity !== 'valid' && !(await this.confirmAction('confirmUnvalidatedFirmware'))) {
        this.addLogMessage('flashCancelled');
        store.dispatch(setFlashing(false));

        return;
      }


      try {
        await this.flash(text, force, migration);
      } catch(e) {
        console.error(e);
      }
    } else {
      this.addLogMessage('getFileFailed');
      store.dispatch(setFlashing(false));
    }
  };

  /**
   * Last check before a speed reaches the flight controller, whatever the
   * screen sent: the motor test range (1000-1300, or 1350-1650 in 3D mode).
   */
  clampMotorSpeed = (speed) => {
    const is3D = Boolean(store.getState().msp.features['3D']);
    const center = is3D ? 1500 : 1000;
    const range = is3D ? 150 : 300;

    return Math.min(Math.max(speed, Math.max(1000, center - range)), center + range);
  };

  /**
   * A motor may only be started while the motor test can be seen and used:
   * port open, no passthrough, nothing else running. During a disconnection
   * (which can take seconds), a read, a write or a flash, only the stop value
   * goes through, whatever the screen still sends (audit public 08/11).
   */
  getMotorStopValue = () => (store.getState().msp.features['3D'] ? 1500 : 1000);

  isMotorSpeedAllowed = (speed) => {
    const {
      serial,
      state,
    } = store.getState();

    // Reading: the stop was sent before, the board goes to the passthrough
    if(state.isReading) {
      return false;
    }

    const stop = this.getMotorStopValue();
    if(speed === stop) {
      return true;
    }

    return Boolean(serial.open && !serial.fourWay &&
      !state.isDisconnecting && !state.isConnecting && !state.isReading &&
      !state.isWriting && !state.isFlashing);
  };

  handleAllMotorSpeed = async(speed) => {
    if(this.isOffline()) {
      return;
    }

    const clamped = this.clampMotorSpeed(speed);
    if(!this.isMotorSpeedAllowed(clamped)) {
      console.debug('Motor speed ignored', clamped);
      return;
    }

    // Also used to stop the motors when the page or the tab is left: the port
    // may already be closed then.
    try {
      await this.serial.spinAllMotors(clamped);
    } catch(e) {
      console.debug('Could not set motor speed', e);
    }
  };

  handleSingleMotorSpeed = async(index, speed) => {
    if(this.isOffline()) {
      return;
    }

    const clamped = this.clampMotorSpeed(speed);
    if(!this.isMotorSpeedAllowed(clamped)) {
      console.debug('Motor speed ignored', clamped);
      return;
    }

    await this.serial.spinMotor(index, clamped);
  };

  /**
   * Online the melodies are written to the ESCs. Offline (TrueGlide v42) they
   * only change on the screen, like any other setting: « Enregistrer le
   * fichier » puts them in the new file, nothing is sent to an ESC.
   */
  handleMelodyWrite = (melodies) => {
    const {
      escs,
      serial,
    } = store.getState();
    let individual = [ ...escs.individual ];
    // A melody left empty on an ESC that has none (0xFF, bench TGE-V43) stays
    // as it is: it never becomes a change, nothing is written for it
    const untouched = melodies.map((melody, i) => Boolean(individual[i]) &&
      isBlankMelody(individual[i].individualSettings.STARTUP_MELODY) &&
      !String(melody || '').trim());
    const converted = melodies.map((melody, i) => (untouched[i] ? null : Array.from(Rtttl.toBluejayStartupMelody(melody).data)));

    // Set wait time after melody to synchronize playback on all ESCs
    const melodyDurations = melodies.map((melody, i) => (untouched[i] ? 0 : Rtttl.parse(melody).melody.reduce((a, b) => a + b.duration, 0)));
    const maxMelodyDuration = Math.max(...melodyDurations);

    for(let i = 0; i < converted.length; i += 1) {
      if(untouched[i]) {
        continue;
      }

      const newIndividualSettings = {
        ...individual[i].individualSettings,
        STARTUP_MELODY: converted[i],
        STARTUP_MELODY_WAIT_MS: Math.ceil(maxMelodyDuration - melodyDurations[i]),
      };

      individual[i] = {
        ...individual[i],
        individualSettings: newIndividualSettings,
      };
    }

    // Update individual settings, then write them (online only).
    store.dispatch(setIndividual(individual));
    store.dispatch(updatatAllMelodies(melodies));
    if(serial.offline) {
      // v43: on ESCs kept offline, the melodies become prepared changes
      if(this.keptDrone) {
        this.handlePrepareOffline();
      } else {
        this.addLogMessage('offlineMelodiesChanged');
      }
      return;
    }

    this.handleWriteSettings();
  };

  render() {
    const { serial } = this.props;

    if (!serial.checked) {
      return false;
    }

    return (
      <>
        <AskDialog />

        <MainApp
          getBatteryState={this.serial ? this.serial.getBatteryState : null}
          getUtilization={this.serial ? this.serial.getUtilization : null}
          onAllMotorSpeed={this.handleAllMotorSpeed}
          onEscDump={this.handleFirmwareDump}
          onEscsFlashFile={this.handleLocalSubmit}
          onEscsFlashUrl={this.handleFlashUrl}
          onEscsRead={this.handleReadButton}
          onEscsRestoreBeforeFlash={this.handleRestoreBeforeFlash}
          onEscsRestoreSettings={this.handleRestoreSettings}
          onEscsWriteDefaults={this.handleResetDefaultls}
          onEscsWriteSettings={this.handleWriteSettings}
          onKeepOffline={this.handleKeepOffline}
          onMelodyWrite={this.handleMelodyWrite}
          onOfflineOpen={this.handleOpenOffline}
          onOfflineSave={this.handleSaveOffline}
          onOpenKeptDrone={this.handleOpenKeptDrone}
          onSaveEscSettings={this.handleSaveEscSettings}
          onSendPrepared={this.handleSendPrepared}
          onSerialConnect={this.handleConnect}
          onSerialDisconnect={this.handleDisconnect}
          onSerialPortChange={this.handleChangePort}
          onSerialSetPort={this.handleSetPort}
          onSingleMotorSpeed={this.handleSingleMotorSpeed}
          progressReferences={this.progressReferences}
        />
      </>
    );
  }
}

function mapStateToProps(state) {
  const serial = state.serial;

  return { serial };
}

export {
  App,
};
export default connect(mapStateToProps)(App);
