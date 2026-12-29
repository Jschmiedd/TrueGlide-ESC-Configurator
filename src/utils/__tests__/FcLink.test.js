import { getFcPending } from '../FcLink';

const memory = (value) => ({ getItem: () => value });

describe('FcLink (v45, lot II): the board of the same drone, read only', () => {
  const uid = '0000002500000a000000003f';
  it('should count the changes prepared for the board', () => {
    const state = JSON.stringify({
      slots: [null, {
        carte: { uid },
        writes: [{ cli: 'set p_roll = 50' }],
      }],
    });
    expect(getFcPending(uid, memory(state))).toEqual(1);
    const simulated = JSON.stringify({
      slots: [{
        carte: { uid },
        writes: [],
        simulee: { commandes: ['a', 'b', 'c'] },
      }],
    });
    expect(getFcPending(uid, memory(simulated))).toEqual(3);
  });

  it('should say unknown for another board, nothing kept, or an unreadable value', () => {
    const state = JSON.stringify({ slots: [{ carte: { uid } }] });
    expect(getFcPending('other', memory(state))).toBeNull();
    expect(getFcPending(uid, memory(null))).toBeNull();
    expect(getFcPending(uid, memory('{oops'))).toBeNull();
    expect(getFcPending('', memory(state))).toBeNull();
    expect(getFcPending(uid, memory(state))).toEqual(0);
  });
});
