import { createSlice } from '@reduxjs/toolkit';

const unsupportedNames = ['JESC', 'BLHeli_M', 'BLHeli_32', 'AM32-PIN'];

const initialState = {
  isReading: false,
  isWriting: false,
  isSelecting: false,
  isFlashing: false,
  isConnecting: false,
  isDisconnecting: false,
  // TrueGlide v43: changes prepared offline for the drone connected, shown
  // only right after a read of all its ESCs ({ count, drone } or null)
  sendPrepared: null,
};

export const stateSlice = createSlice({
  name: 'state',
  initialState,
  reducers: {
    setReading: (state, action) => {
      state.isReading = action.payload;
    },
    setWriting: (state, action) => {
      state.isWriting = action.payload;
    },
    setSelecting: (state, action) => {
      state.isSelecting = action.payload;
    },
    setFlashing: (state, action) => {
      state.isFlashing = action.payload;
    },
    setConnecting: (state, action) => {
      state.isConnecting = action.payload;
    },
    setDisconnecting: (state, action) => {
      state.isDisconnecting = action.payload;
    },
    setSendPrepared: (state, action) => {
      state.sendPrepared = action.payload;
    },
    reset: () => initialState,
  },
});

export const {
  reset,
  setReading,
  setWriting,
  setSelecting,
  setFlashing,
  setConnecting,
  setDisconnecting,
  setSendPrepared,
} = stateSlice.actions;

export const selectState = (state) => state.state;
export const selectIsReading = (state) => state.state.isReading;
export const selectIsWriting = (state) => state.state.isWriting;
export const selectIsSelecting = (state) => state.state.isSelecting;
export const selectIsFlashing = (state) => state.state.isFlashing;
export const selectIsConnecting = (state) => state.state.isConnecting;
export const selectIsDisconnecting = (state) => state.state.isDisconnecting;
export const selectSendPrepared = (state) => state.state.sendPrepared;

// Idle: no action running. sendPrepared is not an action: it must not block
// « Déconnecter » or the port picker (bench TGE-V43, 13/12)
export const selectIsIdle = (state) => !Object.entries(state.state).some(
  ([key, value]) => key.startsWith('is') && value);

// Settings opened from a file: nothing may be read, written or flashed
const isOffline = (state) => Boolean(state.serial && state.serial.offline);

export const selectCanFlash = (state) => {
  const {
    individual,
    master,
  } = state.escs;
  const {
    isReading,
    isSelecting,
    isFlashing,
    isWriting,
  } = state.state;

  const disableFlashingNames = ['BLHeli_32', 'AM32-PIN'];
  const disableFlashing = disableFlashingNames.includes(master.NAME);

  return (
    !isOffline(state) &&
    (individual.length > 0) &&
    !isReading &&
    !isSelecting &&
    !isFlashing &&
    !isWriting &&
    !disableFlashing
  );
};

export const selectIsOffline = (state) => isOffline(state);

/**
 * Settings can be changed on the screen when they can be written, and with a
 * file open offline (they are only saved to a file there).
 */
export const selectCanEdit = (state) => {
  if(isOffline(state)) {
    return !state.state.isWriting;
  }

  return selectCanFlash(state);
};

export const selectIsSupported = (state) => {
  const unsupported = unsupportedNames.includes(state.escs.master.NAME);

  return !unsupported;
};

export const selectCanWrite = (state) => {
  const { individual } = state.escs;
  const {
    isReading,
    isSelecting,
    isFlashing,
    isWriting,
  } = state.state;

  return (
    !isOffline(state) &&
    (individual.length > 0) &&
    !isReading &&
    !isSelecting &&
    !isFlashing &&
    !isWriting &&
    selectIsSupported(state)
  );
};

export const selectCanRead = (state) => {
  const {
    isReading,
    isSelecting,
    isFlashing,
    isWriting,
  } = state.state;

  return (
    !isOffline(state) &&
    !isReading &&
    !isSelecting &&
    !isFlashing &&
    !isWriting
  );
};

export default stateSlice.reducer;
