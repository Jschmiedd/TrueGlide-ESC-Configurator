/**
 * v47 : une réponse en retard, à chaque rang. Vrais Serial, file, protocole et
 * décodeur ; la carte de vol et les quatre ESC sont simulés octet par octet,
 * avec une horloge à elle (un flash entier dure quelques millisecondes).
 *
 * Chaque essai est comparé à celui où tout arrive à l'heure : mêmes mémoires,
 * mêmes réglages lus, même journal.
 */
import { TextDecoder } from 'util';

import am32Eeprom from '../../sources/AM32/eeprom';
import { COMMANDS } from '../FourWayConstants';
import Serial from '../Serial';

global.TextDecoder = TextDecoder;

const fs = require('fs');
const Flash = require('../helpers/Flash').default;

const SILABS_HEX = fs.readFileSync(`${__dirname}/../helpers/__tests__/valid.hex`).toString();
const OFFSET = 0x8000000;
const AM32_EEPROM = 0x7C00;
const ANSWER_MS = 5;

const real = {
  clearInterval: global.clearInterval,
  clearTimeout: global.clearTimeout,
  now: Date.now,
  setImmediate: require('timers').setImmediate,
  setInterval: global.setInterval,
  setTimeout: global.setTimeout,
};

// Horloge simulée : avance d'un minuteur à l'autre
let clock;
function startClock() {
  clock = {
    now: 1000000,
    timers: new Map(),
    next: 1,
  };
  const add = (callback, ms = 0, every = null) => {
    const id = clock.next;
    clock.next += 1;
    clock.timers.set(id, {
      at: clock.now + ms,
      callback,
      every,
    });

    return id;
  };
  global.setTimeout = (callback, ms) => add(callback, ms);
  global.setInterval = (callback, ms) => add(callback, ms, ms);
  global.clearTimeout = (id) => clock.timers.delete(id);
  global.clearInterval = global.clearTimeout;
  Date.now = () => clock.now;
}

function stopClock() {
  global.setTimeout = real.setTimeout;
  global.setInterval = real.setInterval;
  global.clearTimeout = real.clearTimeout;
  global.clearInterval = real.clearInterval;
  Date.now = real.now;
}

async function runClock(promise) {
  let outcome = null;
  promise.then((value) => {
    outcome = { value };
  }, (error) => {
    outcome = { error };
  });
  const end = clock.now + 30 * 60 * 1000;
  for(;;) {
    // Toutes les promesses en cours d'abord
    await new Promise((resolve) => {
      real.setImmediate(resolve);
    });
    if(outcome) {
      break;
    }

    let id = null;
    let timer = null;
    clock.timers.forEach((value, key) => {
      if(!timer || value.at < timer.at) {
        id = key;
        timer = value;
      }
    });
    if(!timer || timer.at > end) {
      throw new Error('Never ends');
    }
    clock.now = timer.at;
    if(timer.every) {
      timer.at += timer.every;
    } else {
      clock.timers.delete(id);
    }
    timer.callback();
  }

  if(outcome.error) {
    throw outcome.error;
  }

  return outcome.value;
}

const CRC = new Uint16Array(256).map((_, byte) => {
  let crc = byte << 8;
  for(let i = 0; i < 8; i += 1) {
    crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
  }

  return crc;
});
const crc16 = (bytes) => bytes.reduce((crc, byte) => ((crc << 8) ^ CRC[((crc >> 8) ^ byte) & 0xFF]) & 0xFFFF, 0);

const KINDS = {
  silabs: {
    init: [0xB2, 0xE8, 0x64, 1],
    hex: SILABS_HEX,
    memory: (index) => {
      const memory = new Uint8Array(0x10000).fill(0xFF);
      memory.set(Flash.fillImage(Flash.parseHex(SILABS_HEX), 0x2000, 0));
      // L'ancien logiciel, et un son différent par ESC
      memory.fill(0x00, 0x0100, 0x0300);
      memory.fill(0xA5, 0x1C00, 0x2000);
      memory[0x1A00 + require('../../sources/Bluejay/eeprom').default.LAYOUT.BEEP_STRENGTH.offset] = 40 + index;

      return memory;
    },
    setting: 'BEEP_STRENGTH',
  },
  am32: {
    init: [0x06, 0x1F, 0x02, 4],
    hex: null,
    memory: (index) => {
      const memory = am32Image(7);
      const layout = am32Eeprom.LAYOUTS[4];
      memory.fill(0, AM32_EEPROM, AM32_EEPROM + layout.LAYOUT_SIZE);
      // Octet de démarrage, disposition 4, bootloader 15, AM32 2.22
      memory.set([1, 4, 15, 2, 22], AM32_EEPROM);
      memory[AM32_EEPROM + layout.LAYOUT.BEEP_VOLUME.offset] = 2 + index;

      return memory;
    },
    setting: 'BEEP_VOLUME',
  },
};

// Un logiciel AM32 F051 de la taille d'un vrai, avec son nom à sa place
function am32Image(seed) {
  const memory = new Uint8Array(0x10000).fill(0xFF);
  for(let address = 0x1000; address < 0x6C00; address += 1) {
    memory[address] = (address * seed + (address >> 8)) & 0xFF;
  }
  memory.set([0x00, 0x20, 0x00, 0x20], 0x1000);
  memory.set(Array.from('SEESC_F051\0', (c) => c.charCodeAt(0)), AM32_EEPROM - 32);

  return memory;
}

function am32Hex(image) {
  const record = (address, type, data) => {
    const bytes = [data.length, address >> 8, address & 0xFF, type, ...data];
    const sum = (0x100 - (bytes.reduce((total, byte) => total + byte, 0) & 0xFF)) & 0xFF;

    return `:${[...bytes, sum].map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join('')}`;
  };
  const lines = [record(0, 4, [OFFSET >>> 24, (OFFSET >> 16) & 0xFF])];
  for(let address = 0x1000; address < 0x6C00; address += 16) {
    lines.push(record(address, 0, Array.from(image.subarray(address, address + 16))));
  }
  lines.push(record(AM32_EEPROM - 32, 0, Array.from(image.subarray(AM32_EEPROM - 32, AM32_EEPROM - 16))));
  lines.push(record(0, 1, []));

  return lines.join('\n');
}
KINDS.am32.hex = am32Hex(am32Image(11));

/**
 * La carte de vol (serial_4way.c) : une demande à la fois, dans l'ordre, chaque
 * réponse répète la commande et l'adresse. « late » : rang => retard en ms.
 */
async function connect(kind, late) {
  const {
    init, memory: makeMemory, 
  } = KINDS[kind];
  const memories = [0, 1, 2, 3].map(makeMemory);
  const bench = {
    log: [],
    memories,
    requests: 0,
  };
  let target = 0;
  let busyUntil = 0;
  let pending = [];
  let wanted = null;
  const receive = (bytes) => {
    if(wanted) {
      wanted({ value: bytes });
      wanted = null;
    } else {
      pending.push(bytes);
    }
  };

  const work = (message) => {
    const [, command, high, low, count] = message;
    const address = (high << 8) | low;
    const params = message.slice(5, 5 + (count || 256));
    const memory = memories[target];
    switch(command) {
      case COMMANDS.cmd_DeviceInitFlash: {
        [target] = params;

        return init;
      }

      case COMMANDS.cmd_DeviceRead: {
        return memory.slice(address, address + (params[0] || 256));
      }

      case COMMANDS.cmd_DevicePageErase: {
        memory.fill(0xFF, params[0] * 512, (params[0] + 1) * 512);

        return [0];
      }

      case COMMANDS.cmd_DeviceWrite: {
        // Le bootloader AM32 efface la page en écrivant à son début
        if(kind === 'am32' && address % 1024 === 0) {
          memory.fill(0xFF, address, address + 1024);
        }
        memory.set(params, address);

        return [0];
      }

      default: {
        return [0];
      }
    }
  };

  const write = async(buffer) => {
    const message = new Uint8Array(buffer);
    bench.requests += 1;
    busyUntil = Math.max(busyUntil, clock.now) + (late[bench.requests] || ANSWER_MS);
    setTimeout(() => {
      const params = work(message);
      const [, command, high, low] = message;
      const answer = [0x2E, command, high, low, params.length & 0xFF, ...params, 0];
      const crc = crc16(answer);
      receive(new Uint8Array([...answer, crc >> 8, crc & 0xFF]));
    }, busyUntil - clock.now);
  };

  const serial = new Serial({
    open: async() => {},
    readable: {
      getReader: () => ({
        read: () => new Promise((resolve) => {
          if(pending.length > 0) {
            resolve({ value: pending.shift() });
          } else {
            wanted = resolve;
          }
        }),
      }),
    },
    writable: { getWriter: () => ({ write }) },
  });
  await serial.open();
  serial.setLogCallback((message, params) => bench.log.push([message, {
    ...params,
    // La durée d'un flash, seule chose qui peut changer
    seconds: undefined,
  }]));
  serial.startFourWayInterface();
  bench.serial = serial;

  return bench;
}

const SCENARIOS = {
  lecture: async({ serial }) => {
    const read = [];
    for(let index = 0; index < 4; index += 1) {
      read.push(await serial.getFourWayInterfaceInfo(index));
    }

    return read;
  },
  // Tous les ESC, chacun sa valeur, puis tous relus
  ecriture: async(bench, kind) => {
    const { serial } = bench;
    const escs = bench.read;
    const { setting } = KINDS[kind];
    for(let index = 0; index < 4; index += 1) {
      await serial.writeSettings(index, escs[index], {
        ...escs[index].settings,
        [setting]: 9 - index,
      });
    }

    return SCENARIOS.lecture(bench);
  },
  // Les ESC 2 et 3, puis tous relus
  flash: async(bench, kind) => {
    const { serial } = bench;
    const flashed = [];
    for(let index = 1; index < 3; index += 1) {
      await serial.flashPreflight(bench.read[index], KINDS[kind].hex, false);
      flashed.push(await serial.writeHex(index, bench.read[index], KINDS[kind].hex, false, false, () => {}));
      flashed.push(serial.getLastFlashError());
    }

    return [flashed, await SCENARIOS.lecture(bench)];
  },
};

// Rangs comptés après la première lecture, toujours à l'heure
async function run(scenario, kind, late = {}) {
  startClock();
  try {
    const shifted = {};
    const bench = await connect(kind, shifted);
    bench.read = await runClock(SCENARIOS.lecture(bench));
    const before = bench.requests;
    bench.log = [];
    Object.entries(late).forEach(([rank, ms]) => {
      shifted[before + Number(rank)] = ms;
    });
    const result = await runClock(SCENARIOS[scenario](bench, kind));
    const requests = bench.requests - before;
    bench.serial.fourWay.stopKeepAlive();

    return {
      state: JSON.stringify({
        log: bench.log,
        result,
      }),
      memories: bench.memories.map((memory) => Buffer.from(memory).toString('base64')),
      log: bench.log,
      result,
      requests,
    };
  } catch(error) {
    return { error: error.message };
  } finally {
    stopClock();
  }
}

// 1,3 s : pendant la demande répétée ; 2,4 s : deux demandes répétées
const DELAYS = [1300, 2400];

describe.each(['silabs', 'am32'])('une réponse en retard, à chaque rang (%s)', (kind) => {
  beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['lecture', 'ecriture', 'flash'])('%s : comme si tout arrivait à l\'heure', async(scenario) => {
    const onTime = await run(scenario, kind);
    expect(onTime.error).toBe(undefined);

    // L'essai de référence fait bien ce qu'il dit
    const last = scenario === 'flash' ? onTime.result[1] : onTime.result;
    const flashed = scenario === 'flash' ? onTime.result[0] : [];
    const count = (name) => onTime.log.filter(([message]) => message === name).length;
    const before = [0, 1, 2, 3].map((index) => (kind === 'silabs' ? 40 : 2) + index);
    expect({
      failed: flashed.filter((value, index) => (index % 2 ? value !== null : !value)).length,
      flashed: count('escFlashedInTime'),
      values: last.map((esc) => esc.settings[KINDS[kind].setting]),
    }).toEqual({
      failed: 0,
      flashed: scenario === 'flash' ? 2 : 0,
      values: scenario === 'ecriture' ? [9, 8, 7, 6] : before,
    });

    const wrong = [];
    for(let rank = 1; rank <= onTime.requests; rank += 1) {
      for(const delay of DELAYS) {
        const late = await run(scenario, kind, { [rank]: delay });
        if(late.error) {
          wrong.push(`${rank} (${delay} ms) : ${late.error}`);
        } else if(late.state !== onTime.state) {
          wrong.push(`${rank} (${delay} ms) : lu ou dit autrement`);
        } else if(late.memories.join() !== onTime.memories.join()) {
          wrong.push(`${rank} (${delay} ms) : mémoire`);
        }
      }
    }
    expect({
      count: wrong.length,
      wrong: wrong.slice(0, 8),
    }).toEqual({
      count: 0,
      wrong: [],
    });
  }, 600000);
});
