import Convert from './helpers/Convert';
import Flash from './helpers/Flash';
import {
  BufferLengthMismatchError,
  EscInitError,
  FlashStalledError,
  InvalidHexFileError,
  LayoutMismatchError,
  LayoutNotDescribedError,
  MessageNotOkError,
  MspAnswerError,
  SettingsVerificationError,
  TooManyParametersError,
  UnknownInterfaceError,
  UnknownPlatformError,
} from './Errors';

import {
  am32Source,
  blheliAtmelSource as blheliSource,
  blheliSSource,
  bluejaySource,
  classes as sources,
} from '../sources';

import {
  canMigrate,
  getIndividualSettings,
  isBootBlocked,
  isErased,
  isFlashBlocked,
  isLayoutNotDescribed,
  MIGRATION,
} from './helpers/Settings';

import {
  delay,
  getAppSetting,
  retry,
  compare,
  isValidFlash,
  getSource,
} from './helpers/General';

import FourWayHelper from './helpers/FourWay';
import {
  disableLowVoltageCut,
  isLowVoltageCutActive,
} from './LowVoltage';

import MCU from './Hardware/MCU';
import Silabs from './Hardware/Silabs';
import Arm from './Hardware/Arm';

import {
  ACK,
  COMMANDS,
  MODES,
} from './FourWayConstants';
import { NotEnoughDataError } from './helpers/QueueProcessor';

import { store } from '../store';
import { incrementByAmount as incrementPacketErrorsByAmount } from '../Components/Statusbar/statusSlice';

const blheliEeprom = blheliSSource.getEeprom();
const blheliSettingsDescriptions = blheliSSource.getSettingsDescriptions();
const bluejayEeprom = bluejaySource.getEeprom();
const bluejaySettingsDescriptions = bluejaySource.getSettingsDescriptions();
const am32Eeprom = am32Source.getEeprom();
const am32SettingsDescriptions = am32Source.getSettingsDescriptions();

/**
 * Find the AM32 file name (e.g. AM32_BOARD_F051) in a parsed hex file
 *
 * The file name is stored right before the settings, so it is only found if
 * the hex file was built for the same flash layout as the ESC.
 *
 * @param {object} parsedHex
 * @param {number} eepromOffset
 * @returns {string|null}
 */
function findAm32FileName(parsedHex, eepromOffset) {
  const offset = 0x8000000;
  const fileNamePlaceOffset = 30;

  const block = parsedHex.data.find((d) =>
    (eepromOffset - fileNamePlaceOffset) > (d.address - offset) &&
    (eepromOffset - fileNamePlaceOffset) < (d.address - offset + d.bytes)
  );

  if (!block) {
    return null;
  }

  return new TextDecoder().decode(new Uint8Array(block.data).slice(0, block.data.indexOf(0x00)));
}

/**
 * @typedef Response
 * @property {number} ack
 * @property {number} address
 * @property {number} checksum
 * @property {number} command
 * @property {Uint8Array} params
 */

// A flash that makes no progress for this long is given up
const FLASH_STALL_MS = 30000;

// First AM32 write of a flash (marker in the settings): a multiple of 8 bytes
const AM32_MARKER_LENGTH = 24;

// Cortex-M SRAM region: the initial stack pointer of an AM32 firmware lies in it
const ARM_RAM_START = 0x20000000;
const ARM_RAM_END = 0x20100000;

class FourWay {
  /**
   * Wrapper class to communicate with the four way interface via an established
   * serial connection.
   *
   * @param {function} serial
   */
  constructor(serial) {
    this.serial = serial;

    this.lastCommandTimestamp = 0;

    this.totalBytes = 0;
    this.bytesWritten = 0;
    this.progressCallback = null;
    this.flashAbort = null;
    this.flashAbortPromise = null;
    this.flashLastActivity = 0;

    this.logCallback = null;
    this.packetErrorsCallback = null;

    // v47 : une réponse n'est pas arrivée à temps, elle peut encore arriver
    this.answerMissing = false;
    this.syncAddress = 0;

    this.parseMessage = this.parseMessage.bind(this);
  }

  /**
   * v47 : ne prend que la réponse à cette demande. La carte de vol répète la
   * commande et l'adresse ; une réponse en retard, d'une demande d'avant, est
   * passée (avant : elle était prise, et toutes les suivantes étaient décalées).
   * La carte change elle-même l'adresse pour effacer une page.
   *
   * @param {number} command
   * @param {number} address
   * @returns {function} parseMessage pour cette demande
   */
  parseAnswerTo(command, address) {
    const isAnswer = (message) => message.command === command &&
      (command === COMMANDS.cmd_DevicePageErase || message.address === address);

    return (buffer, resolve, reject) => {
      const parse = (bytes) => this.parseMessage(bytes, (message) => {
        if(isAnswer(message)) {
          return resolve(message);
        }

        // en-tête (5 octets), données, accusé et contrôle (3 octets)
        const rest = bytes.slice(message.params.length + 8);

        return rest.length > 0 ? parse(rest) : reject(new NotEnoughDataError());
      }, reject);

      return parse(new Uint8Array(buffer));
    };
  }

  /**
   * v47 : après une réponse manquée, demande un signe de vie à une adresse
   * jamais utilisée deux fois de suite. La carte répond dans l'ordre : quand ce
   * signe revient, plus aucune réponse d'avant ne peut arriver, même à la même
   * demande faite à l'ESC d'avant.
   *
   * @param {number} retries Autant d'essais que la demande qui attend
   */
  async syncAnswers(retries) {
    this.syncAddress = (this.syncAddress % 0xFFFF) + 1;
    const address = this.syncAddress;
    const { cmd_InterfaceTestAlive: command } = COMMANDS;
    const message = this.createMessage(command, [0], address);
    await retry(async(resolve) => resolve(
      await this.untilFlashAbort(this.serial(message, this.parseAnswerTo(command, address)))
    ), retries, 250);
    this.answerMissing = false;
  }

  /**
   * Setter for log callback
   *
   * @param {function} logCallback
   */
  setLogCallback(logCallback) {
    this.logCallback = logCallback;
  }

  /**
   * Invoke log callback if available
   *
   * @param {string} message
   * @param {array} params
   */
  addLogMessage(message, params) {
    if(this.logCallback) {
      this.logCallback(message, params);
    }
  }

  /**
   * Invoke packet error callback with count
   *
   * @param {number} count Packet error count
   */
  increasePacketErrors(count) {
    store.dispatch(incrementPacketErrorsByAmount(count));
  }

  /**
   * Triggers sending a keep alive command if enough time has past between now
   * and the last command.
   */
  start() {
    this.interval = setInterval(async() => {
      if (Date.now() - this.lastCommandTimestamp > 900) {
        try {
          await this.testAlive();
        } catch (error) {
          console.debug('Alive Test failed');
        }
      }
    }, 800);
  }

  /**
   * Calculate a X-Modem checksum
   *
   * @param {number} crc
   * @param {number} byte
   * @returns {number}
   */
  crc16XmodemUpdate(crc, byte) {
    const polynomic = 0x1021;
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      if (crc & 0x8000) {
        crc = (crc << 1) ^ polynomic;
      } else {
        crc <<= 1;
      }
    }

    return crc & 0xffff;
  }

  /**
   * Create a message ready to be sent to the four way interface
   *
   * @param {number} command
   * @param {Array.<number>} params
   * @param {number} address
   * @returns {ArrayBuffer}
   */
  createMessage(command, params, address) {
    const pc = 0x2f;

    // Ensure parameters are correctly set
    if (params.length === 0) {
      params.push(0);
    } else if (params.length > 256) {
      throw new TooManyParametersError(params.length);
    }

    const bufferOut = new ArrayBuffer(7 + params.length);
    const bufferView = new Uint8Array(bufferOut);

    // Fill header
    bufferView[0] = pc;
    bufferView[1] = command;
    bufferView[2] = (address >> 8) & 0xff;
    bufferView[3] = address & 0xff;
    bufferView[4] = params.length === 256 ? 0 : params.length;

    // Copy params
    const outParams = bufferView.subarray(5);
    for (let i = 0; i < params.length; i += 1) {
      outParams[i] = params[i];
    }

    // Calculate checksum
    const msgWithoutChecksum = bufferView.subarray(0, -2);
    const checksum = msgWithoutChecksum.reduce(this.crc16XmodemUpdate, 0);

    bufferView[5 + params.length] = (checksum >> 8) & 0xff;
    bufferView[6 + params.length] = checksum & 0xff;

    return bufferOut;
  }

  /**
   * Parse a message and invoke either resolve or reject callback
   *
   * @param {ArrayBuffer} buffer
   * @param {function} resolve
   * @param {function} reject
   * @returns {Promise}
   */
  parseMessage(buffer, resolve, reject) {
    const fourWayIf = 0x2e;

    let view = new Uint8Array(buffer);
    // « $ »: the flight controller answers in MSP, it is not in passthrough
    if (view[0] === 36) {
      return reject(new MspAnswerError('MSP answer instead of a 4-way message'));
    }

    if (view[0] !== fourWayIf) {
      const error = `invalid message start: ${view[0]}`;
      return reject(new Error(error));
    }

    if (view.length < 9) {
      return reject(new NotEnoughDataError());
    }

    let paramCount = view[4];
    if (paramCount === 0) {
      paramCount = 256;
    }

    if (view.length < 8 + paramCount) {
      return reject(new NotEnoughDataError());
    }

    const message = {
      command: view[1],
      address: (view[2] << 8) | view[3],
      ack: view[5 + paramCount],
      checksum: (view[6 + paramCount] << 8) | view[7 + paramCount],
      params: view.slice(5, 5 + paramCount),
    };

    const msgWithoutChecksum = view.subarray(0, 6 + paramCount);
    const checksum = msgWithoutChecksum.reduce(this.crc16XmodemUpdate, 0);

    if (checksum !== message.checksum) {
      this.increasePacketErrors(1);

      const error = `checksum mismatch, received: ${message.checksum}, calculated: ${checksum}`;
      console.debug(error);
      return reject(new Error(error));
    }

    return resolve(message);
  }

  /**
   * Send a message
   *
   * If it does not succees, sending the command is retried a given amount of
   * times before it is finally rejected.
   *
   * @param {number} command
   * @param {Array.<number>} params
   * @param {number} address
   * @param {number} retries
   * @returns {Promise}
   */
  sendMessagePromised(command, params = [0], address = 0, retries = 10) {
    const process = async (resolve, reject) => {
      this.lastCommandTimestamp = Date.now();
      const message = this.createMessage(command, params, address);

      // Debug print all messages except the keep alive messages
      if (getAppSetting('extendedDebug') && command !== COMMANDS.cmd_InterfaceTestAlive) {
        const paramsHex = Array.from(params).map((param) => `0x${param.toString(0x10).toUpperCase()}`);
        console.debug(`TX: ${FourWayHelper.commandToString(command)}${address ? ' @ 0x' + address.toString(0x10).toUpperCase() : ''} - ${paramsHex}`);
      }

      const processMessage = async(resolve, reject) => {
        // The flash was given up (no progress): nothing more is sent
        if (this.flashAbort) {
          return reject(this.flashAbort);
        }

        /**
         * Immediately resolve the exit command since it will not produce any
         * processable output.
         */
        try {
          if (command === COMMANDS.cmd_InterfaceExit) {
            await this.serial(message, null);
            return resolve();
          }

          const msg = await this.untilFlashAbort(this.serial(message, this.parseAnswerTo(command, address)));
          if (msg && msg.ack === ACK.ACK_OK) {
            // An answer of the ESC is progress for a flash in progress (the
            // keep alive is answered by the flight controller, not the ESC)
            if (command !== COMMANDS.cmd_InterfaceTestAlive) {
              this.flashLastActivity = Date.now();
            }

            if (getAppSetting('extendedDebug') && command !== COMMANDS.cmd_InterfaceTestAlive) {
              const paramsHex = Array.from(msg.params).map((param) => `0x${param.toString(0x10).toUpperCase()}`);
              console.debug(`RX: ${FourWayHelper.commandToString(msg.command)}${msg.address ? ' @ 0x' + address.toString(0x10).toUpperCase() : ''} - ${paramsHex}`);
            }
            return resolve(msg);
          }
        } catch(e) {
          console.debug(`Command ${FourWayHelper.commandToString(command)} failed: ${e.message}`);
          // Trop tard, ou illisible : la vraie réponse peut encore arriver
          this.answerMissing = true;
          return reject(e);
        }

        return reject(new MessageNotOkError('Message not OK'));
      };

      try {
        if(this.answerMissing && command !== COMMANDS.cmd_InterfaceExit && !this.flashAbort) {
          await this.syncAnswers(retries);
        }
        const result = await retry(processMessage, retries, 250);
        return resolve(result);
      } catch(e) {
        console.debug(`Failed processing command ${FourWayHelper.commandToString(command)} after ${retries} retries.`);
        reject(e);
      }
    };

    return new Promise((resolve, reject) => process(resolve, reject));
  }

  /**
   * Flash preflight for making sure that the provided hex works with the current esc hardware
   *
   * @param {object} esc
   * @param {object} hex
   * @param {boolean} force
   *
   * @throws {Error} if the firmware file does not match the MCU type or filename
   */
  async flashPreflight(esc, hex, force) {
    const info = await this.getInfo(esc.index);
    const meta = info.meta;

    /**
     * AM32: the MCU type is always checked, "force" only allows another
     * layout. The type comes from the name stored by the current firmware or,
     * when there is none (empty ESC, firmware older than 1.93), from the
     * bootloader signature. Some signatures cover a whole flash family
     * (ARM64K): then only the family can be checked, through the position of
     * the file name in the hex file.
     */
    if (info.isArm) {
      const am32 = meta.am32 || {};
      const mcu = new MCU(esc.meta.interfaceMode, esc.meta.signature);
      const eepromOffset = mcu.getEepromOffset();

      const hexFileName = findAm32FileName(Flash.parseHex(hex), eepromOffset);
      if (hexFileName === null) {
        this.addLogMessage('flashingEscMissmatchFileNameMissing', { index: esc.index + 1 });
        throw new InvalidHexFileError('File name not found in hex file.');
      }

      const signatureMcu = Arm.getMcu(esc.meta.signature);
      const mcuType = am32.mcuType || (signatureMcu && signatureMcu.mcu_type) || null;
      if (mcuType) {
        if (!hexFileName.endsWith(mcuType)) {
          this.addLogMessage('flashingEscMissmatchMcuType', { index: esc.index + 1 });
          throw new InvalidHexFileError('Invalid MCU type in hex file.');
        }
      } else {
        this.addLogMessage('flashingEscMcuFamilyOnly', {
          index: esc.index + 1,
          name: hexFileName,
        });
      }

      if (force) {
        return;
      }

      /**
       * No target name stored in the ESC (empty ESC, AM32 older than 1.93):
       * the MCU is checked, but not that the file matches the pins of this
       * ESC. Only allowed with the layout override (advanced mode), an
       * explicit choice of the pilot (audit 07/11 M5).
       */
      if (!am32.fileName) {
        this.addLogMessage('flashingEscTargetUnknown', { index: esc.index + 1 });
        throw new LayoutMismatchError('unknown', hexFileName);
      }

      const currentFileName = hexFileName.slice(0, hexFileName.lastIndexOf('_'));
      const expectedFileName = am32.fileName.slice(0, am32.fileName.lastIndexOf('_'));
      if ( currentFileName !== expectedFileName) {
        this.addLogMessage('flashingEscMissmatchFileName', { index: esc.index + 1 });
        throw new LayoutMismatchError(expectedFileName, currentFileName);
      }
    }
  }

  /**
   * Get information of a certain ESC
   *
   * @param {number} target
   * @returns {object}
   */
  async getInfo(target) {
    const flash = await this.initFlash(target, 5);
    const info = Flash.getInfo(flash);

    /**
     * AM32 bootloader on a signal pin that is not handled yet: name it
     * correctly, but do not read it.
     */
    const unsupportedPin = info.isArm && Object.entries(am32Eeprom.BOOT_LOADER_PINS_UNSUPPORTED)
      .find(([, value]) => value === info.meta.input);
    if(unsupportedPin) {
      const pin = unsupportedPin[0];
      this.addLogMessage('am32PinUnsupported', {
        index: target + 1,
        pin,
      });

      return {
        ...info,
        displayName: `AM32 (${pin})`,
        firmwareName: 'AM32-PIN',
        individualSettings: {},
        layoutRevision: null,
        make: null,
        settings: {
          NAME: 'AM32-PIN',
          BOOT_PIN: pin,
        },
        supported: false,
      };
    }

    /**
     * An ARM ESC whose bootloader does not answer like the AM32 bootloader is
     * very likely running BLHeli_32. Nothing is read from it: BLHeli_32
     * settings are neither read nor written by this configurator.
     */
    if(info.isArm && !Object.values(am32Eeprom.BOOT_LOADER_PINS).includes(info.meta.input)) {
      this.addLogMessage('blheli32Detected', { index: target + 1 });

      return {
        ...info,
        displayName: 'BLHeli_32 (probable)',
        firmwareName: 'BLHeli_32',
        individualSettings: {},
        layoutRevision: null,
        make: null,
        settings: { NAME: 'BLHeli_32' },
        supported: false,
      };
    }

    try {
      let mcu = null;
      try {
        mcu = new MCU(info.meta.interfaceMode, info.meta.signature);
        if (!mcu.class) {
          console.debug('Unknown MCU class.');
          throw new UnknownPlatformError('Neither SiLabs nor Arm');
        }
      } catch(e) {
        console.log('Unknown interface', e);
        throw new UnknownPlatformError('Neither SiLabs nor Arm');
      }

      let source = null;
      if (mcu.class === Silabs) {
        // Assume BLHeli_S to be the default
        source = blheliSSource;

        const eepromOffset = mcu.getEepromOffset();

        info.layout = source.getLayout();
        info.layoutSize = source.getLayoutSize();

        let settingsArray = (await this.read(eepromOffset, info.layoutSize)).params;
        info.settingsArray = Array.from(settingsArray);
        info.settings = Convert.arrayToSettingsObject(settingsArray, info.layout);

        // Check if Bluejay
        if(bluejaySource.isValidName(info.settings.NAME)) {
          source = bluejaySource;

          info.layout = source.getLayout();
          info.layoutSize = bluejaySource.getLayoutSize();

          settingsArray = (await this.read(eepromOffset, info.layoutSize)).params;
          info.settingsArray = Array.from(settingsArray);
          info.settings = Convert.arrayToSettingsObject(settingsArray, info.layout);
        }
      }

      if (mcu.class === Arm) {
        // Assume AM32 to be the default
        source = am32Source;

        const eepromOffset = mcu.getEepromOffset();

        //Attempt reading filename
        try {
          const fileNameRead = await this.read(eepromOffset - 32, 16);
          const end = fileNameRead.params.indexOf(0x00);
          const fileName = new TextDecoder().decode(fileNameRead.params.slice(0, end === -1 ? fileNameRead.params.length : end));

          /**
           * Only a complete name "TARGET_MCU" is trusted (letters, digits and
           * "_", MCU not empty). Otherwise the MCU type comes from the
           * bootloader signature.
           */
          if (/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(fileName)) {
            info.meta.am32.fileName = fileName;
            info.meta.am32.mcuType = fileName.slice(fileName.lastIndexOf('_') + 1);
          }
        } catch(e) {
          // Failed reading filename - could be old version of AM32
        }

        info.layout = source.getLayout();
        info.layoutSize = source.getLayoutSize();

        let settingsArray = (await this.read(eepromOffset, info.layoutSize)).params;
        info.settingsArray = Array.from(settingsArray);
        info.settings = Convert.arrayToSettingsObject(settingsArray, info.layout);

        // A layout of its own (no name, longer): read again with it
        const revisionLayout = am32Eeprom.LAYOUTS[info.settings.LAYOUT_REVISION];
        if(revisionLayout && !isFlashBlocked(info)) {
          info.layout = revisionLayout.LAYOUT;
          info.layoutSize = revisionLayout.LAYOUT_SIZE;

          settingsArray = (await this.read(eepromOffset, info.layoutSize)).params;
          info.settingsArray = Array.from(settingsArray);
          info.settings = Convert.arrayToSettingsObject(settingsArray, info.layout);
        }
      }

      /**
       * Try to guess firmware type if it was not properly set in the EEPROM
       */
      if(info.settings.NAME === '') {
        const start = 0x80;
        const amount = 0x80;
        const data = (await this.read(start, amount)).params;
        for (let i = 0; i < amount - 5; i += 1) {
          if (
            data[i] === 0x4A &&
            data[i + 1] === 0x45 &&
            data[i + 2] === 0x53 &&
            data[i + 3] === 0x43
          ) {
            info.settings.NAME = 'JESC';
            info.layout = null;

            break;
          }
        }

        /*
          * If still no name, it might be BLHeli_M - this can unfortunately
          * only be guessed based on the version - if it is 16.8 or higher,
          * then it _might_ be BLHeli_M with a high probability.
          *
          * This needs to be updated in case BLHeli_S ever gets an update.
          */
        if(info.settings.NAME === '') {
          if(
            info.settings.MAIN_REVISION === 16 &&
            (
              info.settings.SUB_REVISION === 8 ||
              info.settings.SUB_REVISION === 9
            )
          ) {
            info.settings.NAME = 'BLHeli_M';
            info.layout = null;
          }
        }
      }

      const layoutRevision = info.settings.LAYOUT_REVISION.toString();
      info.layoutRevision = layoutRevision;
      if(isLowVoltageCutActive(info)) {
        this.addLogMessage('lowVoltageCutActive', { index: target + 1 });
      }
      if(source) {
        info.defaultSettings = source.getDefaultSettings(layoutRevision);
      }

      if(!info.defaultSettings) {
        this.addLogMessage('layoutNotSupported', { revision: layoutRevision });
      }

      const layoutName = (info.settings.LAYOUT || '').trim();
      let make = null;

      // SiLabs EFM8 based
      if (info.isSiLabs) {
        /**
         * If we don't have a valid layout, something is wrong with the current
         * firmware. It means the ESC can still be flashed, but we can't say
         * for sure which firmware it is running
         */
        const layouts = source.getEscLayouts();
        const layout = layouts[layoutName];
        if(!layout) {
          source = null;

          info.layout = {};

          /**
           * Keep whatever the ESC reported. This way an unknown layout - eg.
           * one we deliberately do not support - can still be told apart from
           * an ESC we could not read at all, both in the log and in the UI.
           */
          if(layoutName) {
            make = layoutName;
            info.displayName = `${layoutName} - Unsupported/Unrecognized`;
          }

          // v46 (E4) : « ÿÿÿ… » ne disait pas que les réglages sont effacés
          if(isErased(info)) {
            make = null;
            info.displayName = 'Settings erased (0xFF)';
          }
        } else {
          make = layout.name;
        }

        if (source instanceof sources.BluejaySource) {
          info.displayName = source.buildDisplayName(info, make);
          info.firmwareName = source.getName();
        }

        /**
         * Check if firmware is mistagged
         *
         * This will only work for BLHeli_S, not JESC or BLHeli_M, if either of
         * those is detected we don't even attempt it.
         */
        if (
          source instanceof sources.BLHeliSSource &&
          info.settings.NAME !== 'JESC' &&
          info.settings.NAME !== 'BLHeli_M'
        ) {
          const splitMake =  make.split('-');
          const taggedTiming = splitMake[2];
          const mcuType = splitMake[1];

          /**
           * Some manufacturers mistag their firmware so that the actual
           * deadtime is higher than the reported one. Try to read the timing
           * from the currently flashed hex.
           *
           * Read bytes of data in 128 byte increments starting at address 0x250
           * - 16.7:  0x300 bytes are enough
           * - 16.71: 0x500 bytes are enough
           */
          const start = 0x250;
          const amount = 0x500;
          const data = new Uint8Array(amount);
          let pos = 0;
          for (let address = start; address < start + amount; address += 0x80) {
            const currentData = (await this.read(address, 0x80)).params;
            data.set(currentData, pos);
            pos += 0x80;
          }

          /* Scan the gathered data to find the actual deadtime - looking for
            * a section that looks like this in asm:
            *
            * MOV R1, A
            * CLR C
            * MOV A, R0
            * SUBB A, #data (#data being data[i + 4])
            *
            * This is the relevant section in BLHeli_S source code:
            * https://github.com/bitdump/BLHeli/blob/467834db443a887534c1f2c9fb0ff61fd6b40e3e/BLHeli_S%20SiLabs/BLHeli_S.asm#L1433
            */
          let timing = 0;
          for (var i = 0; i < amount - 5; i += 1) {
            if (
              data[i] === 0xf9 &&
              data[i + 1] === 0xc3 &&
              data[i + 2] === 0xe8 &&
              data[i + 3] === 0x94
            ) {
              timing = data[i + 4];

              // If an H or X type MCU is detected, half the timing.
              if(mcuType === 'H' || mcuType === 'X') {
                timing /= 2;
              }

              break;
            }
          }

          if(timing) {
            timing = String(timing);

            if(taggedTiming !== timing) {
              splitMake[2] = timing;
              const actualMake = splitMake.join('-');
              this.addLogMessage('timingMismatch', {
                tagged: make,
                actual: actualMake,
              });

              info.actualMake = actualMake;
            }
          }

          info.displayName = source.buildDisplayName(info, make);
          info.firmwareName = source.getName();
        }

        if (
          info.settings.NAME === 'JESC' ||
          info.settings.NAME === 'BLHeli_M'
        ) {
          const settings = info.settings;
          let revision = 'Unsupported/Unrecognized';
          if(
            settings.MAIN_REVISION !== undefined &&
            settings.SUB_REVISION !== undefined
          ) {
            revision = `${settings.MAIN_REVISION}.${settings.SUB_REVISION}`;
          }

          info.displayName = `${make} - ${info.settings.NAME}, ${revision}`;
          info.firmwareName = info.settings.NAME;

          info.supported = false;
        }
      }

      // Arm
      if (info.isArm) {
        if (
          info.settings.NAME === 'BLHeli_32'
        ) {
          let revision = 'Unsupported/Unrecognized';
          make = 'Unknown';

          info.displayName = `${make} - ${info.settings.NAME}, ${revision}`;
          info.firmwareName = info.settings.NAME;

          info.supported = false;
        } else if (source instanceof sources.AM32Source) {
          info.bootloader = {};
          if(info.meta.input) {
            info.bootloader.input = info.meta.input;
            info.bootloader.valid = false;
          }

          /* Bootloader input pins are limited. If something different is set,
            * then the user probably has an old fw flashed.
            */
          for(let [key, value] of Object.entries(am32Eeprom.BOOT_LOADER_PINS)) {
            if(value === info.bootloader.input) {
              info.bootloader.valid = true;
              info.bootloader.pin = key;
              info.bootloader.version = info.settings.BOOT_LOADER_REVISION;
            }
          }

          info.settings.LAYOUT = info.settings.NAME;

          info.displayName = am32Source.buildDisplayName(info, info.meta.am32.fileName ? info.meta.am32.fileName.slice(0, info.meta.am32.fileName.lastIndexOf('_')) : info.settings.NAME);
          info.firmwareName = am32Source.getName();

          if(isBootBlocked(info)) {
            this.addLogMessage('escBootBlocked', {
              index: target + 1,
              value: info.settings.BOOT_BYTE,
            });

            if(info.bootloader.valid && info.bootloader.version < am32Eeprom.BOOT_BYTE_CHECKED_FROM) {
              this.addLogMessage('escBootBlockedOldBootloader', {
                index: target + 1,
                version: info.bootloader.version,
              });
            }
          }
        }
      }

      info.make = make;
    } catch (e) {
      console.debug(`ESC ${target + 1} read settings failed ${e.message}`, e);
      throw new Error(e);
    }

    try {
      info.individualSettings = getIndividualSettings(info);
    } catch(e) {
      console.debug('Could not get individual settings');
      throw new Error(e);
    }

    return info;
  }

  /**
   * Write settings to selected ESC if they changed
   *
   * @param {number} target
   * @param {object} esc
   * @param {Array} settings
   * @returns {Array}
   */
  async writeSettings(target, esc, settings) {
    // Last barrier, whatever the caller: nothing is sent to this ESC
    if(isLayoutNotDescribed(esc)) {
      throw new LayoutNotDescribedError(esc.layoutRevision);
    }

    const flash = await this.sendMessagePromised(COMMANDS.cmd_DeviceInitFlash, [target]);

    if (flash) {
      const safeSettings = disableLowVoltageCut(esc, settings);
      if(safeSettings.changed) {
        this.addLogMessage('lowVoltageCutDisabled', { index: target + 1 });
      }
      settings = safeSettings.settings;

      const newSettingsArray = Convert.objectToSettingsArray(settings, esc.layout, esc.layoutSize, esc.settingsArray);
      if(newSettingsArray.length !== esc.settingsArray.length) {
        throw new BufferLengthMismatchError(newSettingsArray.length, esc.settingsArray.length);
      }

      const oldSettingsArray = new Uint8Array(esc.settingsArray);
      if(compare(newSettingsArray, oldSettingsArray)) {
        this.addLogMessage('escSettingsNoChange', { index: target + 1 });
      } else {
        const mcu = new MCU(esc.meta.interfaceMode, esc.meta.signature);
        const eepromOffset = mcu.getEepromOffset();
        const pageSize = mcu.getPageSize();

        let readbackSettings = null;

        if(esc.isSiLabs) {
          const lockbyteAddress = mcu.getLockByteAddress();

          let pageMultiplier = 1;
          if(pageSize !== 512) {
            pageMultiplier = 4;
          }

          const mcuName = esc.settings.MCU;
          if (mcuName && mcuName.startsWith('#BLHELI$EFM8')) {
            const codeLockByte = (await this.read(lockbyteAddress, 1)).params[0];
            if (codeLockByte !== 0xFF) {
              this.addLogMessage('escLocked', {
                index: target + 1,
                codeLockByte,
              });
            }
          }

          await this.erasePage(eepromOffset / pageSize * pageMultiplier);
          await this.write(eepromOffset, newSettingsArray);
          readbackSettings = (await this.read(eepromOffset, esc.layoutSize)).params;
        } else if (esc.isArm) {
          await this.write(eepromOffset, newSettingsArray);
          readbackSettings = (await this.read(eepromOffset, esc.layoutSize)).params;
        } else {
          // write only changed bytes for Atmel
          for (var pos = 0; pos < newSettingsArray.byteLength; pos += 1) {
            var offset = pos;

            // find the longest span of modified bytes
            while (newSettingsArray[pos] !== esc.settingsArray[pos]) {
              pos += 1;
            }

            // byte unchanged, continue
            if (offset === pos) {
              continue;
            }

            // write span
            await this.writeEEprom(offset, newSettingsArray.subarray(offset, pos));
            readbackSettings = (await this.readEEprom(0, esc.layoutSize)).params;
          }
        }

        if(!compare(newSettingsArray, readbackSettings)) {
          throw new SettingsVerificationError(newSettingsArray, readbackSettings);
        }

        this.addLogMessage('escUpdateSuccess', { index: target + 1 });
      }

      return newSettingsArray;
    }

    throw new EscInitError();
  }

  /**
   * v46 (E4) : remet, octet pour octet, les réglages lus plus tôt dans le même
   * ESC (« esc »), quand sa mémoire de réglages est effacée (vide, ou identité vide).
   * Seulement SiLabs (BLHeli_S, Bluejay). Tout est contrôlé ici, juste avant
   * d'écrire : même processeur (signature du bootloader) et mémoire effacée.
   *
   * @param {number} target
   * @param {object} esc ESC lu avant l'effacement, avec tous ses octets
   */
  async rewriteErasedSettings(target, esc) {
    if(!esc || esc.index !== target || !esc.isSiLabs || isErased(esc) ||
      !esc.settingsArray || esc.settingsArray.length !== esc.layoutSize) {
      throw new Error('No settings to write back');
    }

    const now = await this.getInfo(target);
    if(!now.isSiLabs || now.meta.interfaceMode !== esc.meta.interfaceMode || now.meta.signature !== esc.meta.signature) {
      throw new Error('Not the same MCU');
    }

    const mcu = new MCU(esc.meta.interfaceMode, esc.meta.signature);
    const eepromOffset = mcu.getEepromOffset();
    const pageSize = mcu.getPageSize();
    const image = Uint8Array.from(esc.settingsArray);

    const current = (await this.read(eepromOffset, esc.layoutSize)).params;
    if(current.length !== image.length || !isErased({
      isSiLabs: true,
      settingsArray: current,
    })) {
      throw new Error('The settings are not erased');
    }

    // Comme writeSettings : le BB51 efface par blocs de 512 octets
    await this.erasePage(eepromOffset / pageSize * (pageSize === 512 ? 1 : 4));
    await this.write(eepromOffset, image);
    const readback = (await this.read(eepromOffset, esc.layoutSize)).params;
    if(!compare(image, readback)) {
      throw new SettingsVerificationError(image, readback);
    }

    this.addLogMessage('escUpdateSuccess', { index: target + 1 });
  }

  /**
   * Read firmware from a selected ESC
   *
   * @param {number} target
   * @param {object} esc
   * @param {function} cbProgress
   * @returns {Uint8Array}
   */
  async readFirmware(target, esc, cbProgress) {
    const {
      interfaceMode, signature,
    } = esc.meta;

    this.progressCallback = cbProgress;

    const mcu = new MCU(interfaceMode, signature);
    let flashSize = mcu.getFlashSize();
    const firmwareStart = mcu.getFirmwareStart();
    const chunkSize = 0x80;
    const name = mcu.getName();

    /**
     * This cutoff is needed for dumping the firmware on BLHeli_S based
     * firmware since the bootloader is not (yet) able to read above
     * this address space.
     */
    const hardCutoff = 0x3800;
    if(name.startsWith("EFM8BB") && flashSize > hardCutoff) {
      flashSize = hardCutoff;
    }

    this.totalBytes = flashSize - firmwareStart;
    this.bytesWritten = 0;

    const data = new Uint8Array(this.totalBytes);
    let pos = 0;

    await this.initFlash(target);
    for (let address = firmwareStart; address < flashSize; address += chunkSize) {
      const currentData = (await this.read(address, chunkSize)).params;
      data.set(currentData, pos);
      pos += chunkSize;

      this.bytesWritten += chunkSize;
      this.progressCallback((this.bytesWritten / this.totalBytes) * 100);
    }

    return data;
  }

  /**
   * Flash a hex file to an ESC, giving it up when nothing progresses for
   * FLASH_STALL_MS (essai M6: with the power of the ESC cut at the wrong
   * moment, the flash could wait for minutes or for ever). Progress is any
   * answer of the ESC, or the progress bar moving: a healthy flash, even a
   * slow one, gets an answer at least every second. The ESC is then left as
   * after any failed flash: marked **FLASH*FAILED** and repairable by
   * flashing it again.
   *
   * @param {number} target
   * @param {object} esc
   * @param {object} hex
   * @param {boolean} force
   * @param {string} migration
   * @param {function} cbProgress
   * @returns
   */
  async writeHex(target, esc, hex, force, migration, cbProgress) {
    this.flashLastActivity = Date.now();
    const progress = (value) => {
      this.flashLastActivity = Date.now();
      if(cbProgress) {
        cbProgress(value);
      }
    };

    this.flashAbort = null;
    let abort = null;
    this.flashAbortPromise = new Promise((resolve, reject) => {
      abort = reject;
    });
    // Only rejected when the flash is given up, by then awaited if at all
    this.flashAbortPromise.catch(() => {});

    const watch = setInterval(() => {
      if(!this.flashAbort && Date.now() - this.flashLastActivity > FLASH_STALL_MS) {
        this.flashAbort = new FlashStalledError(`No progress for ${FLASH_STALL_MS} ms`);
        this.addLogMessage('flashingEscStalled', {
          index: target + 1,
          seconds: Math.round(FLASH_STALL_MS / 1000),
        });
        abort(this.flashAbort);
      }
    }, 1000);

    try {
      return await this.writeHexInner(target, esc, hex, force, migration, progress);
    } finally {
      clearInterval(watch);
      this.flashAbort = null;
      this.flashAbortPromise = null;
    }
  }

  /**
   * The promise, or a rejection as soon as the flash in progress is given up:
   * a command still waiting for an answer then stops waiting.
   *
   * @param {Promise} promise
   * @returns {Promise}
   */
  untilFlashAbort(promise) {
    if(!this.flashAbortPromise) {
      return promise;
    }

    return Promise.race([promise, this.flashAbortPromise]);
  }

  /**
   * Write hex to MCU
   *
   * @param {number} target
   * @param {object} esc
   * @param {object} hex
   * @param {boolean} force
   * @param {string} migration
   * @param {function} cbProgress
   * @returns
   */
  async writeHexInner(target, esc, hex, force, migration, cbProgress) {
    const {
      interfaceMode,
      signature,
    } = esc.meta;
    const source = getSource(esc.firmwareName);

    this.progressCallback = cbProgress;

    /**
     * Where a failed flash stopped (audit N2):
     * - 'check': before anything was written, the ESC is unchanged
     * - 'write': while writing, the ESC must be flashed again
     * - 'settings': the firmware is written, the settings were not restored
     */
    let stage = 'check';
    this.lastFlashError = null;

    const mcu = new MCU(interfaceMode, signature);
    const flashSize = mcu.getFlashSize();
    const flashOffset = mcu.getFlashOffset();
    const firmwareStart = mcu.getFirmwareStart();

    const migrateSettings = async(oldEsc, newEsc) => {
      /**
       * Migrate settings from the previous firmware if possible.
       */
      const newSettings = { ...newEsc.settings };
      const oldSettings = esc.settings;

      let settingsDescriptions = null;
      let individualSettingsDescriptions = null;
      switch(newEsc.layout) {
        case blheliEeprom.LAYOUT: {
          console.debug('BLHELI layout found');
          settingsDescriptions = blheliSettingsDescriptions.COMMON;
          individualSettingsDescriptions = blheliSettingsDescriptions.INDIVIDUAL;
        } break;

        case bluejayEeprom.LAYOUT: {
          console.debug('Bluejay layout found');
          settingsDescriptions = bluejaySettingsDescriptions.COMMON;
          individualSettingsDescriptions = bluejaySettingsDescriptions.INDIVIDUAL;
        } break;

        case am32Eeprom.LAYOUT:
        case am32Eeprom.LAYOUTS[4].LAYOUT: {
          console.debug('AM32 layout found');
          settingsDescriptions = am32SettingsDescriptions.COMMON;
          individualSettingsDescriptions = am32SettingsDescriptions.INDIVIDUAL;
        } break;

        default: {
          console.log('Unknown layout', newEsc.layout);
        }
      }

      /**
       * Try migrating settings if possible - this ensures that the motor
       * direction is saved between flashes.
       */
      const saveMigrations = ['MOTOR_DIRECTION', 'BEEP_STRENGTH', 'BEACON', 'TEMPERATURE_PROTECTION'];
      const skipMigrations = source.getSkipSettings(parseInt(oldEsc.layoutRevision, 10), parseInt(newEsc.layoutRevision, 10));
      if(settingsDescriptions && individualSettingsDescriptions) {
        if(newSettings.MODE === oldSettings.MODE) {
          for (var prop in newSettings) {
            if (Object.prototype.hasOwnProperty.call(newSettings, prop) &&
                Object.prototype.hasOwnProperty.call(oldSettings, prop)
            ) {
              if(
                canMigrate(prop, oldSettings, newSettings, settingsDescriptions, individualSettingsDescriptions) &&
                !skipMigrations.includes(prop)
              ) {
                // With a proper migration path
                newSettings[prop] = oldSettings[prop];

                console.debug(`Migrated setting ${prop}`);
              } else {
                if (saveMigrations.includes(prop) && !skipMigrations.includes(prop)) {
                  // Settings that are save to migrate because they are the
                  // same on all firmwares.
                  newSettings[prop] = oldSettings[prop];

                  console.debug(`Migrated setting ${prop}`);
                }
              }
            }
          }

          /**
           * The wait after the startup melody belongs to the melody (the
           * melody editor writes both). Without it, a new firmware keeps its
           * erased value (0xFFFF: about 65 s of silence after the melody).
           */
          if(
            newSettings.STARTUP_MELODY === oldSettings.STARTUP_MELODY &&
            oldSettings.STARTUP_MELODY_WAIT_MS !== undefined &&
            newSettings.STARTUP_MELODY_WAIT_MS !== undefined &&
            !skipMigrations.includes('STARTUP_MELODY_WAIT_MS')
          ) {
            newSettings.STARTUP_MELODY_WAIT_MS = oldSettings.STARTUP_MELODY_WAIT_MS;
            console.debug('Migrated setting STARTUP_MELODY_WAIT_MS');
          }
        }
      } else {
        console.debug('Can not migrate settings');
      }

      await this.writeSettings(target, newEsc, newSettings);
      newEsc.settings = newSettings;
      newEsc.individualSettings = getIndividualSettings(newEsc);

      return newEsc;
    };

    const flashSiLabs = async(flash, mcu) => {
      /**
       * The size of the Flash is larger(full flash size) than the pages we write.
       * This is why we need to calculate the total Bytes by page size
       * and actual pages we write, which in case of BB1 and BB2 is 14 and 7 on
       * the BB51.
       *
       * We then double that since we are also tracking the bytes read back
       * and update the progress bar accordingly.
       */
      const eepromOffset = mcu.getEepromOffset();
      const pageSize = mcu.getPageSize();
      const bootloaderAddress = mcu.getBootloaderAddress();
      let pageCount = 14;

      // Bigger pages on BB51
      if(pageSize === 2048) {
        pageCount = 7;
      }

      this.totalBytes = pageSize * pageCount * 2;
      this.bytesWritten = 0;

      const message = await this.read(eepromOffset, blheliSource.getLayoutSize());

      // checkESCAndMCU
      const escSettingArrayTmp = message.params;
      const target_layout = escSettingArrayTmp.subarray(
        blheliEeprom.LAYOUT.LAYOUT.offset,
        blheliEeprom.LAYOUT.LAYOUT.offset + blheliEeprom.LAYOUT.LAYOUT.size);

      const settings_image = flash.subarray(eepromOffset);
      const fw_layout = settings_image.subarray(
        blheliEeprom.LAYOUT.LAYOUT.offset,
        blheliEeprom.LAYOUT.LAYOUT.offset + blheliEeprom.LAYOUT.LAYOUT.size);

      if (!compare(target_layout, fw_layout)) {
        var target_layout_str = Convert.bufferToAscii(target_layout).trim();
        if (target_layout_str.length === 0) {
          target_layout_str = 'EMPTY';
        }

        if(!force) {
          this.addLogMessage('escSettingsLayoutMismatch');
          return false;
        }
      }

      const target_mcu = escSettingArrayTmp.subarray(
        blheliEeprom.LAYOUT.MCU.offset,
        blheliEeprom.LAYOUT.MCU.offset + blheliEeprom.LAYOUT.MCU.size);
      const fw_mcu = settings_image.subarray(
        blheliEeprom.LAYOUT.MCU.offset,
        blheliEeprom.LAYOUT.MCU.offset + blheliEeprom.LAYOUT.MCU.size);
      if (!compare(target_mcu, fw_mcu)) {
        // Never overridden by "force": another MCU would brick the ESC.
        // A blank EEPROM (erased: 0xFF, or zeros, or spaces) has no MCU name
        const isBlank = target_mcu.every((byte) => byte === 0xFF || byte === 0x00 || byte === 0x20);
        this.addLogMessage(isBlank ? 'escSettingsMcuUnknown' : 'escSettingsMcuMismatch');
        return false;
      }

      if(pageSize === 512) {
        // Erase 0x0D and only write **FLASH*FAILED** as ESC NAME.
        // This will be overwritten in case of sussessfull flash.
        console.debug("### Step 1: Erasing EEPROM and writing safeguards");
        stage = 'write';
        await this.erasePage(0x0D);
        await this.writeEEpromSafeguard(escSettingArrayTmp, eepromOffset);

        // write `LJMP bootloader` to avoid bricking
        console.debug("### Step 2: Writing bootloader failsafe (brick protection)");
        await this.writeBootoaderFailsafe(pageSize, bootloaderAddress);

        // Skip first two pages with bootloader failsafe
        // 0x02 - 0x0D: erase, write, verify
        console.debug("### Step 3: Erase, write and verify Pages 0x02-0x0D");
        await this.erasePages(0x02, 0x0D);
        await this.writePages(0x02, 0x0D, pageSize, flash);
        await this.verifyPages(0x02, 0x0D, pageSize, flash);

        // Override first two pages that had bootloader failsafe
        // 0x00 - 0x02: erase, write, verify
        console.debug("### Step 4: Erase, write and verify Pages 0x00-0x02");
        await this.erasePages(0x00, 0x02);
        await this.writePages(0x00, 0x02, pageSize, flash);
        await this.verifyPages(0x00, 0x02, pageSize, flash);

        // 14th page: erase, write, verify (EEprom)
        console.debug("### Step 5: Write EEPROM section");
        await this.erasePage(0x0D);
        await this.writePage(0x0D, pageSize, flash);
        await this.verifyPage(0x0D, pageSize, flash);
      }

      if(pageSize === 2048) {
        /**
         * Mutliplier is needed to properly erase pages since the bootloader
         * does not account for the bigger pages of the BB51.
         */
        const multiplier = 4;

        // Erase 0x06 and only write **FLASH*FAILED** as ESC NAME.
        // This will be overwritten in case of sussessfull flash.
        console.debug("### Step 1: Erasing EEPROM and writing safeguards");
        stage = 'write';
        await this.erasePage(0x06 * multiplier);
        await this.writeEEpromSafeguard(escSettingArrayTmp, eepromOffset);

        // write `LJMP bootloader` to avoid bricking
        console.debug("### Step 2: Writing bootloader failsafe (brick protection)");
        await this.writeBootoaderFailsafe(pageSize, bootloaderAddress, multiplier);

        // Skipp first two pages with bootloader failsafe
        // 0x02 - 0x06: erase, write, verify
        console.debug("### Step 3: Erase, write and verify Pages 0x02-0x0D");
        await this.erasePages(0x02 * multiplier, 0x06 * multiplier);
        await this.writePages(0x02, 0x06, pageSize, flash);
        await this.verifyPages(0x02, 0x06, pageSize, flash);

        // Override first two pages that had bootloader failsafe
        // 0x00 - 0x02: erase, write, verify
        console.debug("### Step 4: Erase, write and verify Pages 0x00-0x02");
        await this.erasePages(0x00, 0x02 * multiplier);
        await this.writePages(0x00, 0x02, pageSize, flash);
        await this.verifyPages(0x00, 0x02, pageSize, flash);

        // 6th page: erase, write, verify (EEprom)
        console.debug("### Step 5: Write EEPROM section");
        await this.erasePage(0x06 * multiplier);
        await this.writePage(0x06, pageSize, flash);
        await this.verifyPage(0x06, pageSize, flash);
      }
    };

    const flashArm = async(flash, mcu) => {
      const eepromOffset = mcu.getEepromOffset();
      const pageSize = mcu.getPageSize();
      const firmwareStart = mcu.getFirmwareStart();

      this.totalBytes = (flash.byteLength - firmwareStart) * 2;
      this.bytesWritten = 0;

      if(esc.bootloader && esc.bootloader.valid && esc.bootloader.version < am32Eeprom.BOOT_BYTE_CHECKED_FROM) {
        this.addLogMessage('flashingOldBootloader', {
          index: target + 1,
          version: esc.bootloader.version,
        });
      }

      let originalSettings = (await this.read(eepromOffset, am32Eeprom.LAYOUT_SIZE)).params;

      /**
       * A layout of its own (layout 4) is read and written back whole, and
       * holds settings where the older ones hold the name: the name markers
       * below are only written where there is a name.
       */
      const revisionLayout = am32Eeprom.LAYOUTS[originalSettings[1]];
      if(revisionLayout) {
        originalSettings = (await this.read(eepromOffset, revisionLayout.LAYOUT_SIZE)).params;
      }

      /**
       * Length a multiple of 8: the G071 bootloader refuses any write whose
       * address or length is not on an 8 byte boundary (save_flash_nolib in
       * Mcu/g071/Src/eeprom.c, bench TGE-V43 C2: 18 bytes refused, nothing
       * written), recent AM32 bootloaders refuse odd lengths.
       * Bytes 1, 2 and 5 to 23 keep the current values from the ESC, apart
       * from the name. Byte 0 is what keeps a half-written firmware from
       * starting, on every layout: the bootloader only jumps to it when byte 0
       * is 1 (jump() in bootloader/main.c), and the pages are only written
       * after byte 0 is 0. The names are only read by this configurator.
       * This only holds from bootloader v12 on every MCU
       * (BOOT_BYTE_CHECKED_FROM).
       */
      const eepromInfo = Uint8Array.from(originalSettings.subarray(0, AM32_MARKER_LENGTH));
      eepromInfo[0] = 0x00;
      eepromInfo.fill(0x00, 3, 5);
      if(!revisionLayout) {
        eepromInfo.set(Convert.asciiToBuffer('FLASH FAIL  '), 5);
      }

      stage = 'write';
      await this.write(eepromOffset, eepromInfo);

      await this.writePages(0x04, 0x40, pageSize, flash);
      try {
        await this.verifyPages(0x04, 0x40, pageSize, flash);
      } catch(error) {
        /**
         * Stop here: byte 0 stays 0 and the ESC is not reset, so its
         * bootloader never starts the broken firmware, and the next read shows
         * it as failed (with "FLASH FAIL" as its name below layout 4). The
         * flash is reported as failed.
         */
        this.addLogMessage('flashingVerificationFailed');
        throw error;
      }

      originalSettings[0] = am32Eeprom.BOOT_BYTE_READY;
      originalSettings.fill(0x00, 3, 5);
      if(!revisionLayout) {
        originalSettings.set(Convert.asciiToBuffer('NOT READY   '), 5);
      }

      await this.write(eepromOffset, originalSettings);
    };

    const flashTarget = async(target, flash) => {
      const startTimestamp = Date.now();

      const message = await this.initFlash(target);
      const interfaceMode = message.params[3];
      const signature = (message.params[1] << 8) | message.params[0];
      const mcu = new MCU(interfaceMode, signature);

      switch (interfaceMode) {
        case MODES.SiLBLB: {
          // Refused before anything was written: the ESC is unchanged
          if(await flashSiLabs(flash, mcu) === false) {
            this.addLogMessage('flashingEscRefused', { index: target + 1 });
            return esc;
          }
        } break;

        case MODES.ARMBLB: {
          await flashArm(flash, mcu);

          // Reset after flashing to update name and settings
          await this.reset(target);
          await delay(am32Eeprom.RESET_DELAY);
        } break;

        default: throw new UnknownInterfaceError(interfaceMode);
      }

      const elapsedSec = (Date.now() - startTimestamp) / 1000;
      const rounded = Math.round(elapsedSec * 10) / 10;
      this.addLogMessage('escFlashedInTime', {
        index: target + 1,
        seconds: rounded,
      });
      stage = 'settings';

      let newEsc = await this.getInfo(target);

      // An AM32 layout that is not described, before or after the flash: its
      // settings are neither taken nor written
      const undescribed = [esc, newEsc].find(isLayoutNotDescribed);

      const source = getSource(esc.firmwareName);
      const sameFirmware = (
        esc.individualSettings &&
        newEsc.individualSettings &&
        source &&
        source.canMigrateTo(newEsc.individualSettings.NAME)
      );

      /**
       * Only migrate settings if new and old Firmware are the same or if the
       * user asked for migration between different firmware. When the firmware
       * defaults are requested, they are written explicitly: AM32 keeps the
       * previous settings in its EEPROM across a flash. Not on a layout that
       * is not described after the flash, even if defaults exist for it.
       */
      if(migration === MIGRATION.DEFAULTS && !isLayoutNotDescribed(newEsc)) {
        if(newEsc.defaultSettings && newEsc.settings) {
          const defaultSettings = {
            ...newEsc.settings,
            ...newEsc.defaultSettings,
          };
          await this.writeSettings(target, newEsc, defaultSettings);
          newEsc = await this.getInfo(target);
        } else {
          this.addLogMessage('flashingDefaultsNotWritten', { index: target + 1 });
        }
      } else if(undescribed) {
        this.addLogMessage('flashingSettingsBlockedLayout', {
          index: target + 1,
          revision: undescribed.layoutRevision,
        });
      } else if(migration === MIGRATION.ALL || sameFirmware) {
        newEsc = await migrateSettings(esc, newEsc);
      }

      /**
       * Whatever was written (or not, for an ESC flashed from empty), the low
       * voltage cutoff must end up disabled: writing the read settings back
       * disables it. Not on a layout that is not described, where nothing is
       * written.
       */
      if(newEsc && newEsc.settings && !isLayoutNotDescribed(newEsc) && isLowVoltageCutActive(newEsc)) {
        await this.writeSettings(target, newEsc, newEsc.settings);
        newEsc = await this.getInfo(target);
      }

      return newEsc;
    };

    if(esc.isArm) {
      try {
        const parsed = Flash.parseHex(hex);
        const endAddress = parsed.data[parsed.data.length - 1].address + parsed.data[parsed.data.length - 1].bytes;
        const flash = Flash.fillImage(parsed, endAddress - flashOffset, flashOffset);

        // Always checked, even when forced: the vector table identifies the MCU.
        {
          /**
           * Compare the first 4 bytes of the vector table (the initial stack
           * pointer, i.e. the end of RAM) of the file against the current
           * firmware. This only proves that both are built for the same RAM
           * size, not for the same MCU: the MCU itself is checked in the
           * preflight through the MCU type in the file name.
           */
          //call initFlash before call to read, or the read will read from the last (the 4th) esc
          await this.initFlash(target);
          const newVectorStartBytes = flash.subarray(firmwareStart, firmwareStart + 4);
          const currentVectorStartBytes = (await this.read(firmwareStart, 4, 10)).params;

          /**
           * An ESC with only the AM32 bootloader (for example right after
           * replacing BLHeli_32) has no firmware to compare against. Check
           * instead that the file was built for this flash layout and fits.
           */
          const isEmpty = currentVectorStartBytes.every((byte) => byte === 0xFF);
          if (isEmpty) {
            const hexFileName = findAm32FileName(parsed, mcu.getEepromOffset());
            if (hexFileName === null || flash.byteLength > flashSize) {
              this.addLogMessage('flashingEscEmptyMismatch', { index: target + 1 });
              throw new InvalidHexFileError('Hex file not built for this flash layout');
            }

            this.addLogMessage('flashingEscEmpty', {
              index: target + 1,
              name: hexFileName,
            });
          } else if (!compare(newVectorStartBytes, currentVectorStartBytes)) {
            /**
             * Bench TGE-V43 (C2): from AM32 2.21 on, the file for an MCU may
             * use another amount of RAM than an older firmware (G071: stack
             * at 0x20004000 instead of 0x20009000). Accepted only when both
             * are RAM addresses and the file is built for the MCU type of
             * this ESC (both ways, so going back stays possible). MCU type
             * unknown: refused as before.
             */
            const toWord = (bytes) => (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
            const isRam = (address) => address > ARM_RAM_START && address <= ARM_RAM_END && address % 4 === 0;
            const newStack = toWord(newVectorStartBytes);
            const currentStack = toWord(currentVectorStartBytes);
            const mcuType = esc.meta && esc.meta.am32 ? esc.meta.am32.mcuType : null;
            const hexFileName = findAm32FileName(parsed, mcu.getEepromOffset());
            const sameMcuType = !!(mcuType && hexFileName && hexFileName.endsWith(mcuType));
            if (!isRam(newStack) || !isRam(currentStack) || !sameMcuType) {
              this.addLogMessage('flashingEscVectorMismatch', { index: target + 1 });
              throw new InvalidHexFileError('Invalid hex file');
            }
          }
        }

        if (firmwareStart) {
          flash.firmwareStart = firmwareStart;
        }

        return await flashTarget(target, flash);
      } catch(e) {
        console.debug('Failed flashing Arm:', e);
        this.lastFlashError = stage;
        return null;
      }
    }

    if(esc.isSiLabs) {
      try {
        const parsed = Flash.parseHex(hex);
        const flash = Flash.fillImage(parsed, flashSize, flashOffset);

        // Check pseudo-eeprom page for BLHELI signature
        const eepromOffset = mcu.getEepromOffset();
        const mcuType = Convert.bufferToAscii(
          flash.subarray(eepromOffset)
            .subarray(blheliEeprom.LAYOUT.MCU.offset)
            .subarray(0, blheliEeprom.LAYOUT.MCU.size));

        if(!isValidFlash(mcuType, flash)) {
          throw new InvalidHexFileError('Invalid hex file');
        }

        if (firmwareStart) {
          flash.firmwareStart = firmwareStart;
        }

        return await flashTarget(target, flash);
      } catch(e) {
        console.debug('Failed flashing SiLabs:', e);
        this.lastFlashError = stage;
        return null;
      }
    }

    if(!esc.isArm || !esc.isSiLabs) {
      throw new UnknownInterfaceError(interfaceMode);
    }
  }

  /**
   * Write bootloader failsafe
   *
   * The booloader failsafe helps in recovering from a failed flash, attempting
   * to jump from address 0x00 into the bootloader.
   *
   * pageMultiplier is a workaround for BB51 MCU since the BLHeli_S bootloader
   * does not account for bigger page sizes.
   *
   * @param {number} pageSize
   * @param {number} bootloaderAddress
   * @param {number} pageMultiplier
   */
  async writeBootoaderFailsafe(pageSize, bootloaderAddress, pageMultiplier = 1) {
    const bootloaderByteHi = (bootloaderAddress >> 8) & 0xFF;
    const bootloaderByteLo = bootloaderAddress & 0xFF;

    const ljmpAsm = 0x02;
    const ljmpBootloader = new Uint8Array([ljmpAsm, bootloaderByteHi, bootloaderByteLo]);

    // Erase page 1 and write the jump instruction to the beginning of page 1
    await this.erasePage(0x01 * pageMultiplier);
    await this.write(pageSize, ljmpBootloader);

    const verifyBootloader = async (resolve, reject) => {
      const response = await this.read(pageSize, ljmpBootloader.byteLength);

      if(!compare(ljmpBootloader, response.params)) {
        reject(new Error('failed to verify `LJMP bootloader` write'));
      }

      resolve();
    };

    await retry(verifyBootloader, 10);

    // Erase page 0
    await this.erasePage(0x00 * pageMultiplier);
    const beginAddress = 0x00;
    const endAddress = pageSize;
    const step = 0x80;

    for (let address = beginAddress; address < endAddress; address += step) {
      const verifyErased = async(resolve, reject) => {
        const message = await this.read(address, step);
        const erased = message.params.every((x) => x === 0xFF);

        if(!erased) {
          reject(new Error('failed to verify erasure of the first page'));
        }

        resolve();
      };

      await retry(verifyErased, 10);
    }
  }

  /**
   * Write the EEprom safeguard
   *
   * This writes in the area that will be read when infos are being fetched.
   * This info is then used to indicate that the flash failed. When in this
   * state, flashing is still possible, although MCU layout ignore box has to
   * be checked.
   *
   * @param {Uint8Array} settings
   * @param {number} eepromOffset
   */
  async writeEEpromSafeguard(settings, eepromOffset) {
    settings.set(Convert.asciiToBuffer('**FLASH*FAILED**'), blheliEeprom.LAYOUT.NAME.offset);
    const response = await this.write(eepromOffset, settings);

    const verifySafeguard = async (resolve, reject) => {
      const message = await this.read(response.address, blheliSource.getLayoutSize());

      if (!compare(settings, message.params)) {
        reject(new Error('failed to verify write **FLASH*FAILED**'));
      }

      resolve();
    };

    await retry(verifySafeguard, 10);
  }

  /**
   * Verify multiple pages up to (but not including) end page
   *
   * @param {number} begin
   * @param {number} end
   * @param {number} pageSize
   * @param {Uint8Array} data
   */
  async verifyPages(begin, end, pageSize, data) {
    const beginAddress = begin * pageSize;
    const end_address = end * pageSize;
    const step = 0x80;

    for (let address = beginAddress; address < end_address && address < data.length; address += step) {
      const verifyPages = async (resolve, reject) => {
        const message = await this.read(address, Math.min(step, data.length - address));
        const reference = data.subarray(message.address, message.address + message.params.byteLength);

        if (!compare(message.params,reference)) {
          console.debug('Verification failed - retry');
          reject(new Error(`failed to verify write at address 0x${message.address.toString(0x10)}`));
        } else {
          this.bytesWritten += step;
          this.progressCallback((this.bytesWritten / this.totalBytes) * 100);

          resolve();
        }
      };

      // Verification might not always succeed the first time
      await retry(verifyPages, 10);
    }
  }

  /**
   * Verify a single page against given data
   *
   * @param {number} page
   * @param {number} pageSize
   * @param {Uint8Array} data
   */
  verifyPage(page, pageSize, data) {
    return this.verifyPages(page, page + 1, pageSize, data);
  }

  /**
   * Write data to multiple pages up to (but not including) end page
   *
   * @param {number} begin
   * @param {number} end
   * @param {number} pageSize
   * @param {Uint8Array} data
   */
  async writePages(begin, end, pageSize, data) {
    const beginAddress = begin * pageSize;
    const endAddress = end * pageSize;
    const step = 0x100;

    for (let address = beginAddress; address < endAddress && address < data.length; address += step) {
      await this.write(
        address,
        data.subarray(address, Math.min(address + step, data.length)));

      this.bytesWritten += step;
      this.progressCallback((this.bytesWritten / this.totalBytes) * 100);
    }
  }

  /**
   * Write a page with a given size
   *
   * @param {number} page
   * @param {number} pageSize
   * @param {Uint8Array} data
   */
  writePage(page, pageSize, data) {
    return this.writePages(page, page + 1, pageSize, data);
  }

  /**
   * Erase multiple pages up till (but not including) stop page
   *
   * @param {number} startPage
   * @param {number} stopPage
   */
  async erasePages(startPage, stopPage) {
    for(let page = startPage; page < stopPage; page += 1) {
      await this.erasePage(page);
    }
  }

  /**
   * The following functions send commands directly to the four way interface
   * and thus the bootloader. All other functions rely on this functions or
   * wrap them in some way.
   *
   * All of this functions will return a Promise that resolves to a Response
   * object.
   */

  /**
   * Clear TestAlive interval and send Exit command
   *
   * In passthrough the flight controller answers the Exit command. When the
   * port is closed before that answer is read, it is only read on the next
   * connection: with waitForAnswer the answer is awaited (1 s at most).
   *
   * @param {boolean} waitForAnswer
   * @returns {Promise<Response>}
   */
  exit(waitForAnswer = false) {
    this.stopKeepAlive();

    if(waitForAnswer) {
      const message = this.createMessage(COMMANDS.cmd_InterfaceExit, [0], 0);

      return this.serial(message, this.parseAnswerTo(COMMANDS.cmd_InterfaceExit, 0));
    }

    return this.sendMessagePromised(COMMANDS.cmd_InterfaceExit);
  }

  /**
   * Stop sending TestAlive commands
   */
  stopKeepAlive() {
    clearInterval(this.interval);
  }

  /**
   * Send TestAlive command
   *
   * @returns {Promise<Response>}
   */
  testAlive() {
    return this.sendMessagePromised(COMMANDS.cmd_InterfaceTestAlive);
  }

  /**
   * Reset a target
   *
   * Depending on the exact firmware different things might happen during
   * the reset process.
   *
   * @param {number} target
   * @returns {Promise<Response>}
   */
  reset(target) {
    return this.sendMessagePromised(COMMANDS.cmd_DeviceReset, [target], 0);
  }

  /**
   * Initialize the flash
   *
   * @param {number} target
   * @param {number} retries
   * @returns {Promise<Response>}
   */
  async initFlash(target, retries = 10) {
    return this.sendMessagePromised(COMMANDS.cmd_DeviceInitFlash, [target], 0, retries);
  }

  /**
   * Erase a single page
   *
   * @param {number} page
   * @returns {Promise<Response>}
   */
  erasePage(page) {
    return this.sendMessagePromised(COMMANDS.cmd_DevicePageErase, [page]);
  }

  /**
   * Read a specified amount of bytes from a starting address
   *
   * @param {number} address
   * @param {number} bytes
   * @param {number} retries
   * @returns {Promise<Response>}
   */
  read(address, bytes, retries = 10) {
    return this.sendMessagePromised(
      COMMANDS.cmd_DeviceRead,
      [bytes === 256 ? 0 : bytes],
      address,
      retries
    );
  }

  /**
   * Read a number of bytes from a given address
   *
   * @param {number} address
   * @param {number} bytes
   * @returns {Promise<Response>}
   */
  readEEprom(address, bytes) {
    return this.sendMessagePromised(
      COMMANDS.cmd_DeviceReadEEprom,
      [bytes === 256 ? 0 : bytes],
      address
    );
  }

  /**
   * Write data to address
   *
   * @param {number} address
   * @param {Array<number>} data
   * @returns {Promise<Response>}
   */
  write(address, data) {
    return this.sendMessagePromised(COMMANDS.cmd_DeviceWrite, data, address);
  }

  /**
   * Write data to EEprom address
   *
   * @param {number} address
   * @param {Array<number>} data
   * @returns {Promise<Response>}
   */
  writeEEprom(address, data) {
    return this.sendMessagePromised(COMMANDS.cmd_DeviceWriteEEprom, data, address);
  }
}

export default FourWay;
