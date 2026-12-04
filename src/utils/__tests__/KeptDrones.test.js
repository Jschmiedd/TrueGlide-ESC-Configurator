import {
  MAX_DRONES,
  droneLabel,
  findDrone,
  keepDrone,
  listDrones,
  removeDrone,
} from '../KeptDrones';

const backup = (date) => ({
  date,
  escs: [{
    index: 0,
    settings: {},
  }],
});

describe('KeptDrones', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('should keep one entry per flight controller, the latest first', () => {
    keepDrone({
      uid: 'a',
      name: 'Old',
      board: 'F4',
      backup: backup('2026-12-01T10:00:00.000Z'),
    });
    keepDrone({
      uid: 'b',
      name: '',
      board: 'H7',
      backup: backup('2026-12-03T10:00:00.000Z'),
    });
    keepDrone({
      uid: 'a',
      name: 'New',
      board: 'F4',
      backup: backup('2026-12-02T10:00:00.000Z'),
    });

    expect(listDrones().map((drone) => drone.uid)).toEqual(['b', 'a']);
    expect(findDrone('a').name).toEqual('New');
  });

  it('should refuse a new drone when all places are taken, but replace a kept one', () => {
    for(let i = 0; i < MAX_DRONES; i += 1) {
      expect(keepDrone({
        uid: `d${i}`,
        board: 'F4',
        backup: backup('2026-12-01T10:00:00.000Z'),
      })).toBeTruthy();
    }

    expect(keepDrone({
      uid: 'new',
      board: 'F4',
      backup: backup('2026-12-01T10:00:00.000Z'),
    })).toBeFalsy();
    expect(keepDrone({
      uid: 'd0',
      board: 'F4',
      backup: backup('2026-12-05T10:00:00.000Z'),
    })).toBeTruthy();
    expect(listDrones()).toHaveLength(MAX_DRONES);
  });

  it('should remove a drone and ignore what cannot be read', () => {
    keepDrone({
      uid: 'a',
      board: 'F4',
      backup: backup('2026-12-01T10:00:00.000Z'),
    });
    removeDrone('a');
    expect(listDrones()).toEqual([]);
    expect(findDrone('a')).toBeNull();

    localStorage.setItem('trueglide-esc-drones', '{broken');
    expect(listDrones()).toEqual([]);

    localStorage.setItem('trueglide-esc-drones', JSON.stringify([
      null,
      { uid: 'x' },
      {
        uid: 'y',
        board: 'F4',
        backup: { escs: [] },
      },
      {
        uid: 'z',
        board: 'F4',
        date: '2026-12-01T10:00:00.000Z',
        backup: { escs: 'no' },
      },
    ]));
    expect(listDrones()).toEqual([]);
  });

  it('should say when the browser cannot store', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    expect(keepDrone({
      uid: 'a',
      board: 'F4',
      backup: backup('2026-12-01T10:00:00.000Z'),
    }, storage)).toBeFalsy();
  });

  it('should name a drone by its name, then its flight controller', () => {
    expect(droneLabel({
      name: 'Mini',
      board: 'F4',
    })).toEqual('Mini (F4)');
    expect(droneLabel({
      name: '',
      board: 'F4',
    })).toEqual('F4');
  });
});
