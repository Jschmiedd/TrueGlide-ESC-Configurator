import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  useDispatch,
  useSelector,
} from 'react-redux';
import { useTranslation } from 'react-i18next';
import PropTypes from 'prop-types';

import CompatibilityWarning from './CompatibilityWarning';

import {
  droneLabel,
  listDrones,
} from '../../utils/KeptDrones';

import {
  selectConnected,
  selectHasSerial,
  selectOffline,
  selectOpen,
  selectPortNames,
  setBaudRate,
} from '../../Containers/App/serialSlice';

import './style.scss';

function BaudRates({
  handleChange,
  disabled,
}) {
  const { t } = useTranslation('common');
  const baudRates = [115200, 57600, 38400, 28800, 19200, 14400, 9600, 4800, 2400, 1200];

  const rateElements = baudRates.map((rate) => (
    <option
      key={rate}
      value={rate}
    >
      {rate}
    </option>
  ));

  return (
    <select
      className="dropdown__select"
      defaultValue="115200"
      disabled={disabled}
      id="baud"
      name={t('baudRate')}
      onChange={handleChange}
      title={t('baudRate')}
    >
      {rateElements}
    </select>
  );
}

BaudRates.propTypes = {
  disabled: PropTypes.bool.isRequired,
  handleChange: PropTypes.func.isRequired,
};

const KEPT = 'kept:';

/**
 * v43: the drones whose ESCs are harvested in this browser, chosen like a
 * port (« ESC hors ligne : NOM (CARTE) »), as TrueGlide Configurator lists
 * its offline flight controllers.
 */
function keptOptions(drones, t) {
  return drones.map((drone) => (
    <option
      key={`${KEPT}${drone.uid}`}
      value={`${KEPT}${drone.uid}`}
    >
      {t('offlineKeptPort', { drone: droneLabel(drone) })}
    </option>
  ));
}

function PermissionOverlay({
  handleOpenFile,
  handleOpenKept,
  handleSetPort,
  keptDrones,
  show,
}) {
  const { t } = useTranslation('common');

  if(!show) {
    return(
      <div id="serial-permission-overlay">
        <button
          onClick={handleSetPort}
          type="button"
        >
          {t('serialPermission')}
        </button>

        {handleOpenFile &&
          <button
            onClick={handleOpenFile}
            type="button"
          >
            {t('offlineOpenFile')}
          </button>}

        {handleOpenKept && keptDrones.length > 0 &&
          <select
            className="kept-drones"
            data-testid="kept-drones-port"
            onChange={handleOpenKept}
            value=""
          >
            <option
              disabled
              value=""
            >
              {t('offlineKeptPort', { drone: '…' })}
            </option>

            {keptOptions(keptDrones, t)}
          </select>}
      </div>
    );
  }

  return null;
}

PermissionOverlay.defaultProps = {
  handleOpenFile: null,
  handleOpenKept: null,
  keptDrones: [],
};

PermissionOverlay.propTypes = {
  handleOpenFile: PropTypes.func,
  handleOpenKept: PropTypes.func,
  handleSetPort: PropTypes.func.isRequired,
  keptDrones: PropTypes.arrayOf(PropTypes.shape({ uid: PropTypes.string.isRequired })),
  show: PropTypes.bool.isRequired,
};

const OFFLINE_FILE = 'offline-file';

function Ports({
  canOpenFile,
  disabled,
  keptDrones,
  ports,
  handleChange,
  value,
}) {
  const { t } = useTranslation('common');

  const portOptions = ports.map((name, index) => (
    <option
      key={name}
      value={index}
    >
      {name}
    </option>
  ));

  // No port: an empty choice, so « open a file » is a change when chosen
  let shown = value;
  if(ports.length === 0) {
    shown = '';
    portOptions.push(
      <option
        disabled
        hidden
        key="no-port"
        value=""
      />
    );
  }

  if(canOpenFile) {
    portOptions.push(
      <option
        key={OFFLINE_FILE}
        value={OFFLINE_FILE}
      >
        {t('offlineOpenFile')}
      </option>
    );
  }

  portOptions.push(...keptOptions(keptDrones, t));

  return(
    <select
      className="dropdown__select"
      disabled={disabled}
      id="port"
      name={t('port')}
      onChange={handleChange}
      title={t('port')}
      value={shown}
    >
      {portOptions}
    </select>
  );
}

Ports.defaultProps = {
  canOpenFile: false,
  keptDrones: [],
};

Ports.propTypes = {
  canOpenFile: PropTypes.bool,
  disabled: PropTypes.bool.isRequired,
  handleChange: PropTypes.func.isRequired,
  keptDrones: PropTypes.arrayOf(PropTypes.shape({ uid: PropTypes.string.isRequired })),
  ports: PropTypes.arrayOf(PropTypes.string.isRequired).isRequired,
  value: PropTypes.string.isRequired,
};

function PortPicker({
  isIdle,
  onSetPort,
  onConnect,
  onDisconnect,
  onChangePort,
  onOfflineOpen,
  onOpenKeptDrone,
}) {
  const { t } = useTranslation('common');

  const dispatch = useDispatch();
  const fileInput = useRef(null);

  const hasPort = useSelector(selectConnected);
  const hasSerial = useSelector(selectHasSerial);
  const open = useSelector(selectOpen);
  const offline = useSelector(selectOffline);
  const ports = useSelector(selectPortNames);

  /**
   * The port shown is the port used: the application takes the first port
   * again each time the list changes (port plugged, unplugged or allowed).
   * Choosing « open a file » never stays selected, so it can be chosen again.
   */
  const [selectedPort, setSelectedPort] = useState('0');
  useEffect(() => {
    setSelectedPort('0');
  }, [ports]);

  const handleBaudRateChange = useCallback((e) => {
    dispatch(setBaudRate(e.target.value));
  }, [dispatch]);

  const handleOpenFile = useCallback(() => {
    if(fileInput.current) {
      fileInput.current.click();
    }
  }, []);

  // v43: choosing offline ESCs opens them at once, as in TrueGlide
  const handleOpenKept = useCallback((e) => {
    const { value } = e.target;
    if(onOpenKeptDrone && value.startsWith(KEPT)) {
      onOpenKeptDrone(value.slice(KEPT.length));
    }
  }, [onOpenKeptDrone]);

  const handlePortChange = useCallback((e) => {
    if(e.target.value === OFFLINE_FILE) {
      handleOpenFile();
      return;
    }

    if(e.target.value.startsWith(KEPT)) {
      handleOpenKept(e);
      return;
    }

    setSelectedPort(e.target.value);
    onChangePort(e.target.value);
  }, [handleOpenFile, handleOpenKept, onChangePort]);

  const handleOfflineFile = useCallback((e) => {
    const file = e.target.files && e.target.files[0];
    if(!file) {
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      onOfflineOpen(event.target.result, file.name);
    };
    reader.readAsText(file);

    // The same file can be chosen again
    e.target.value = '';
  }, [onOfflineOpen]);

  // No offline file while a port is opening or open
  let openFile = null;
  if(onOfflineOpen && isIdle) {
    openFile = handleOpenFile;
  }

  // Read each time: a harvest or a removal changes the list
  let keptDrones = [];
  if(onOpenKeptDrone && isIdle && !open) {
    keptDrones = listDrones();
  }

  let connectText = t('connect');
  if(offline) {
    connectText = t('disconnectOffline');
  } else if(open) {
    connectText = t('disconnect');
  }

  if(!hasSerial) {
    return <CompatibilityWarning />;
  }

  return (
    <div className="port-picker">
      <PermissionOverlay
        handleOpenFile={openFile}
        handleOpenKept={onOpenKeptDrone ? handleOpenKept : null}
        handleSetPort={onSetPort}
        keptDrones={keptDrones}
        show={hasPort || Boolean(offline)}
      />

      <div id="portsinput">
        <div
          className={`dropdown dark ${open ? 'disabled' : ''}`}
          disabled={open}
        >
          <Ports
            canOpenFile={Boolean(openFile)}
            disabled={open}
            handleChange={handlePortChange}
            keptDrones={keptDrones}
            ports={ports}
            value={selectedPort}
          />

          {onOfflineOpen &&
            <input
              accept=".json,application/json"
              data-testid="offline-file"
              hidden
              onChange={handleOfflineFile}
              ref={fileInput}
              type="file"
            />}
        </div>

        <div
          className={`dropdown dark ${open ? 'disabled' : ''}`}
          disabled={open}
        >
          <BaudRates
            disabled={open}
            handleChange={handleBaudRateChange}
          />
        </div>

        <div className="button button--dark">
          <button
            disabled={open}
            onClick={onSetPort}
            type="button"
          >
            {t('openPortSelection')}
          </button>
        </div>
      </div>

      <div id="connect-button-wrapper">
        <button
          className={`${open ? 'active' : ''}`}
          disabled={!isIdle}
          name="connect"
          onClick={open ? onDisconnect : onConnect}
          type="button"
        >
          <span className="icon connect" />

          <span className="connect-state">
            {connectText}
          </span>
        </button>
      </div>
    </div>
  );
}

PortPicker.defaultProps = {
  isIdle: false,
  onOfflineOpen: null,
  onOpenKeptDrone: null,
};
PortPicker.propTypes = {
  isIdle: PropTypes.bool,
  onChangePort: PropTypes.func.isRequired,
  onConnect: PropTypes.func.isRequired,
  onDisconnect: PropTypes.func.isRequired,
  onOfflineOpen: PropTypes.func,
  onOpenKeptDrone: PropTypes.func,
  onSetPort: PropTypes.func.isRequired,
};

export default React.memo(PortPicker);
