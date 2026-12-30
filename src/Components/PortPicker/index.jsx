import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import PropTypes from 'prop-types';

import CompatibilityWarning from './CompatibilityWarning';

import {
  droneLabel,
  isOldFormat,
  listDrones,
} from '../../utils/KeptDrones';

import {
  selectConnected,
  selectHasSerial,
  selectOffline,
  selectOpen,
  selectPortNames,
} from '../../Containers/App/serialSlice';

import './style.scss';

const KEPT = 'kept:';
const OFFLINE_FILE = 'offline-file';
const ALLOW_PORT = 'allow-port';

/**
 * TrueGlide v43 (bench TGE-V43, asked by Johann): one list next to
 * « Connecter », as in TrueGlide Configurator and Betaflight: the USB ports,
 * « allow another port », the drones whose ESCs are harvested in this
 * browser and « open a settings file ». The speed is always 115200 for the
 * ESCs: it is no longer shown.
 */
function Ports({
  canAllowPort,
  canOpenFile,
  current,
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

  if(canAllowPort) {
    portOptions.push(
      <option
        key={ALLOW_PORT}
        value={ALLOW_PORT}
      >
        {t('portAllow')}
      </option>
    );
  }

  // No port: an empty choice, so each entry is a change when chosen
  let shown = value;
  let placeholder = null;
  if(current) {
    // Offline: the list names the ESCs or the file open
    shown = 'current';
    placeholder = (
      <option
        disabled
        key="current"
        value="current"
      >
        {current}
      </option>
    );
  } else if(ports.length === 0) {
    shown = '';
    placeholder = (
      <option
        disabled
        hidden
        key="no-port"
        value=""
      >
        {t('portChoose')}
      </option>
    );
  }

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
      {placeholder}

      <optgroup label={t('portGroupUsb')}>
        {portOptions}
      </optgroup>

      {keptDrones.length > 0 &&
        <optgroup
          data-testid="kept-drones-port"
          label={t('portGroupKept')}
        >
          {keptDrones.map((drone) => (
            <option
              key={`${KEPT}${drone.uid}`}
              value={`${KEPT}${drone.uid}`}
            >
              {isOldFormat(drone) ? t('droneOldFormat', { drone: droneLabel(drone) }) : droneLabel(drone)}
            </option>
          ))}
        </optgroup>}

      {canOpenFile &&
        <optgroup label={t('portGroupFile')}>
          <option value={OFFLINE_FILE}>
            {t('offlineOpenFile')}
          </option>
        </optgroup>}
    </select>
  );
}

Ports.defaultProps = {
  canAllowPort: false,
  canOpenFile: false,
  current: null,
  keptDrones: [],
};

Ports.propTypes = {
  canAllowPort: PropTypes.bool,
  canOpenFile: PropTypes.bool,
  current: PropTypes.string,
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
    if(e.target.value === ALLOW_PORT) {
      onSetPort();
      return;
    }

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
  }, [handleOpenFile, handleOpenKept, onChangePort, onSetPort]);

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

  let current = null;
  if(offline) {
    current = offline.drone ?
      t('offlineKeptPort', { drone: offline.drone }) :
      t('offlineFilePort', { fileName: offline.fileName });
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
      <div id="portsinput">
        <div
          className={`dropdown dark ${open ? 'disabled' : ''}`}
          disabled={open}
        >
          <Ports
            canAllowPort={!open}
            canOpenFile={Boolean(openFile)}
            current={current}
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
      </div>

      <div id="connect-button-wrapper">
        <button
          className={`${open ? 'active' : ''}`}
          // No port allowed yet: nothing to connect to
          disabled={!isIdle || (!open && !hasPort)}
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
