import React, {
  useCallback,
  useRef,
} from 'react';
import {
  useDispatch,
  useSelector,
} from 'react-redux';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';

import GenericButton from './GenericButton';

import {
  prod,
  show,
  selectSupported,
} from '../MelodyEditor/melodiesSlice';
import {
  selectCanEdit,
  selectCanFlash,
  selectCanRead,
  selectCanWrite,
  selectIsOffline,
  selectSendPrepared,
  setSelecting,
} from '../../Containers/App/stateSlice';
import { selectOffline } from '../../Containers/App/serialSlice';
import {
  selectBatteryBeforeRead,
  selectBeforeFlash,
  selectIndividual,
  setTargets,
} from '../../Containers/App/escsSlice';
import { getDetectedCells } from '../../utils/Battery';

import './style.scss';

function Buttonbar({
  onReadSetup,
  onWriteSetup,
  onResetDefaults,
  onOfflineSave,
  onRestoreBeforeFlash,
  onRestoreSettings,
  onKeepOffline,
  onSaveEscSettings,
  onSendPrepared,
}) {
  const { t } = useTranslation('common');
  const dispatch = useDispatch();
  const fileInput = useRef(null);

  const showMelodyEditor = useSelector(selectSupported);

  const canFlash = useSelector(selectCanFlash);
  const canRead = useSelector(selectCanRead);
  const canWrite = useSelector(selectCanWrite);
  const canEdit = useSelector(selectCanEdit);

  const escs = useSelector(selectIndividual);
  const beforeFlash = useSelector(selectBeforeFlash);
  const offline = useSelector(selectIsOffline);
  // v43: on ESCs kept offline, « Écrire » prepares the changes
  const offlineState = useSelector(selectOffline);
  const canPrepare = Boolean(offline && offlineState && offlineState.drone) && canEdit;
  const sendPrepared = useSelector(selectSendPrepared);
  // Offline (v42) the melodies only change on the screen, like other settings
  const canOpenMelodies = offline ? canEdit : canRead;
  const cells = getDetectedCells(useSelector(selectBatteryBeforeRead));

  const onSeletFirmwareForAll = useCallback(() => {
    const targets = [];
    for (let i = 0; i < escs.length; i += 1) {
      const esc = escs[i];
      targets.push(esc.index);
    }

    dispatch(setSelecting(true));
    dispatch(setTargets(targets));
  }, [dispatch, escs]);

  const handleRestoreClick = useCallback(() => {
    if(fileInput.current) {
      fileInput.current.click();
    }
  }, []);

  const handleRestoreFile = useCallback((e) => {
    const file = e.target.files && e.target.files[0];
    if(!file) {
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      onRestoreSettings(event.target.result);
    };
    reader.readAsText(file);

    // The same file can be chosen again
    e.target.value = '';
  }, [onRestoreSettings]);

  const handleOpenMelodyEditor = useCallback(() => {
    dispatch(prod());
    dispatch(show());
  }, [dispatch]);

  return (
    <div className="button-bar">
      <div className="buttons-bottom mobile-show">
        {showMelodyEditor &&
          <GenericButton
            disabled={!canOpenMelodies}
            onClick={handleOpenMelodyEditor}
            text={t('escButtonOpenMelodyEditor')}
          />}
      </div>

      <div className="buttons-left">
        <div className="mobile-show">
          <GenericButton
            disabled={!canWrite}
            onClick={onResetDefaults}
            text={t('resetDefaults')}
          />
        </div>
      </div>

      <div className="buttons-right">
        <GenericButton
          disabled={!canRead}
          onClick={onReadSetup}
          text={t('escButtonRead')}
        />

        <GenericButton
          disabled={!canWrite && !canPrepare}
          onClick={onWriteSetup}
          text={t('escButtonWrite')}
        />

        <GenericButton
          disabled={!canFlash}
          onClick={onSeletFirmwareForAll}
          text={t('escButtonFlashAll')}
        />

        <GenericButton
          disabled={!canWrite}
          onClick={onResetDefaults}
          text={t('resetDefaults')}
        />

        {onOfflineSave && offline &&
          <GenericButton
            onClick={onOfflineSave}
            text={t('offlineSave')}
          />}

        {onSaveEscSettings && !offline &&
          <GenericButton
            disabled={!canWrite}
            onClick={onSaveEscSettings}
            text={t('escButtonSaveSettings')}
          />}

        {onSendPrepared && !offline && sendPrepared &&
          <>
            <div className="cells-proposal">
              {t('sendPreparedLine', { count: sendPrepared.count })}
            </div>

            <GenericButton
              disabled={!canWrite}
              onClick={onSendPrepared}
              text={t('escButtonSendPrepared')}
              warning
            />
          </>}

        {onKeepOffline && !offline &&
          <GenericButton
            disabled={!canWrite}
            onClick={onKeepOffline}
            text={t('escButtonKeepOffline')}
          />}

        {onRestoreBeforeFlash && beforeFlash &&
          <GenericButton
            disabled={!canWrite}
            onClick={onRestoreBeforeFlash}
            text={t('escButtonRestoreBeforeFlash')}
          />}

        {onRestoreSettings &&
          <>
            <GenericButton
              disabled={!canWrite}
              onClick={handleRestoreClick}
              text={t('escButtonRestoreBackup')}
            />

            <input
              accept=".json,application/json"
              data-testid="restore-settings-file"
              hidden
              onChange={handleRestoreFile}
              ref={fileInput}
              type="file"
            />

            {!offline && escs.length > 0 && cells &&
              <div className="cells-proposal">
                {t('batteryCellsProposal', { cells })}
              </div>}
          </>}

        {showMelodyEditor &&
          <GenericButton
            disabled={!canOpenMelodies}
            onClick={handleOpenMelodyEditor}
            text={t('escButtonOpenMelodyEditor')}
          />}
      </div>
    </div>
  );
}

Buttonbar.defaultProps = {
  onKeepOffline: null,
  onOfflineSave: null,
  onRestoreBeforeFlash: null,
  onRestoreSettings: null,
  onSaveEscSettings: null,
  onSendPrepared: null,
};

Buttonbar.propTypes = {
  onKeepOffline: PropTypes.func,
  onOfflineSave: PropTypes.func,
  onReadSetup: PropTypes.func.isRequired,
  onResetDefaults: PropTypes.func.isRequired,
  onRestoreBeforeFlash: PropTypes.func,
  onRestoreSettings: PropTypes.func,
  onSaveEscSettings: PropTypes.func,
  onSendPrepared: PropTypes.func,
  onWriteSetup: PropTypes.func.isRequired,
};

export default Buttonbar;
