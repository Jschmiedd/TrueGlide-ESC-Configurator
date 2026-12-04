
import React, { useCallback } from 'react';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import PropTypes from 'prop-types';

import Home from '../Home';
import Flash from '../Flash';
import Buttonbar from '../Buttonbar';
import FirmwareSelector from '../FirmwareSelector';
import Changelog from '../../Components/Changelog';
import MotorControl from '../../Components/MotorControl';

import { selectSupported } from '../MelodyEditor/melodiesSlice';
import {
  selectIsReading,
  selectIsSelecting,
  selectIsSupported,
} from '../../Containers/App/stateSlice';
import {
  selectFourWay,
  selectOffline,
  selectOpen,
} from '../../Containers/App/serialSlice';
import {
  selectIndividual,
  selectTargets,
} from '../../Containers/App/escsSlice';
import { selectFeatures } from '../../Containers/App/mspSlice';

import './style.scss';

function WarningWrapper() {
  const { t } = useTranslation('common');

  // TrueGlide: safety warnings are always shown, they cannot be hidden.
  return (
    <>
      <div className="note warning">
        <span>
          <strong sx={{ color: "red" }}>
            {t('warning')}
          </strong>

          {t('warningRadio')}
        </span>
      </div>

      <div className="note">
        <p>
          <span>
            <strong>
              {t('note')}
            </strong>
          </span>

          <ReactMarkdown components={{ p: 'span' }}>
            {t('notePropsOff')}
          </ReactMarkdown>

          <br />

          <span>
            <strong>
              {t('note')}
            </strong>

            {t('noteConnectPower')}
          </span>
        </p>
      </div>
    </>
  );
}

// TrueGlide (v38): the date of an offline file in local time, as on the watch
function localDate(isoDate) {
  const date = new Date(isoDate);
  if(Number.isNaN(date.getTime())) {
    return isoDate;
  }

  return date.toLocaleString();
}

function MainContent({
  getBatteryState,
  progress,
  onReadEscs,
  onResetDefaultls,
  onKeepOffline,
  onOfflineSave,
  onOpenKeptDrone,
  onRestoreBeforeFlash,
  onRestoreSettings,
  onSaveEscSettings,
  onWriteSetup,
  onFirmwareDump,
  onFlashUrl,
  onLocalSubmit,
  onAllMotorSpeed,
  onSingleMotorSpeed,
  progressReferences,
}) {
  const { t } = useTranslation('common');
  const showMelodyEditor = useSelector(selectSupported);

  const isSelecting = useSelector(selectIsSelecting);
  const isReading = useSelector(selectIsReading);

  const fourWay = useSelector(selectFourWay);
  const open = useSelector(selectOpen);
  const offline = useSelector(selectOffline);

  const flashTargets = useSelector(selectTargets);
  const escs = useSelector(selectIndividual);

  const unsupported = !useSelector(selectIsSupported);

  const mspFeatures = useSelector(selectFeatures);

  const FlashWrapper = useCallback(() => {
    if(fourWay) {

      return (
        <Flash
          flashProgress={progress}
          onFirmwareDump={onFirmwareDump}
          progressReferences={progressReferences}
          unsupported={unsupported}
        />
      );
    }

    return null;
  }, [
    fourWay,
    progress,
    onFirmwareDump,
    progressReferences,
    unsupported,
  ]);

  const MotorControlWrapper = useCallback(() => {
    if(!fourWay && !isReading) {
      return (
        <MotorControl
          getBatteryState={getBatteryState}
          onAllUpdate={onAllMotorSpeed}
          onSingleUpdate={onSingleMotorSpeed}
          startValue={mspFeatures['3D'] ? 1500 : 1000}
        />
      );
    }

    return null;
  }, [
    fourWay,
    getBatteryState,
    isReading,
    mspFeatures,
    onAllMotorSpeed,
    onSingleMotorSpeed,
  ]);

  if (!open) {
    return (
      <>
        <Home onOpenKeptDrone={onOpenKeptDrone} />

        <Changelog />
      </>
    );
  }

  if (isSelecting) {
    const targetIndex = flashTargets[0];
    const esc = escs.find((esc) => esc.index === targetIndex);
    let warning = null;
    if(esc && esc.actualMake) {
      warning = (
        <>
          <ReactMarkdown>
            {t('mistaggedLine1')}
          </ReactMarkdown>

          <ReactMarkdown>
            {t('mistaggedLine2')}
          </ReactMarkdown>

          <table>
            <tbody>
              <tr>
                <td>
                  {t('mistaggedTagged')}
                </td>

                <td>
                  {esc.make}
                </td>
              </tr>

              <tr>
                <td>
                  {t('mistaggedDetected')}
                </td>

                <td>
                  {esc.actualMake}
                </td>
              </tr>
            </tbody>
          </table>

          <ReactMarkdown>
            {t('mistaggedLine3')}
          </ReactMarkdown>

          <ReactMarkdown>
            {t('mistaggedLine4')}
          </ReactMarkdown>
        </>
      );
    }

    return (
      <div id="content">
        <div className="tab toolbar_fixed_bottom">
          <div className="content_wrapper">
            <FirmwareSelector
              esc={esc}
              onLocalSubmit={onLocalSubmit}
              onSubmit={onFlashUrl}
              warning={warning}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div id="content">
        <div className="tab toolbar_fixed_bottom">
          <div className="content_wrapper">
            {offline &&
              <div
                className="note warning offline-banner"
                data-testid="offline-banner"
              >
                {offline.drone &&
                  t('offlineBannerDrone', {
                    drone: offline.drone,
                    date: localDate(offline.date),
                    count: offline.count,
                  })}

                {!offline.drone &&
                  t('offlineBanner', {
                    fileName: offline.fileName,
                    date: localDate(offline.date),
                    count: offline.count,
                  })}
              </div>}

            <WarningWrapper />

            <FlashWrapper />

            <MotorControlWrapper />
          </div>
        </div>
      </div>

      <Buttonbar
        onKeepOffline={onKeepOffline}
        onOfflineSave={onOfflineSave}
        onReadSetup={onReadEscs}
        onResetDefaults={onResetDefaultls}
        onRestoreBeforeFlash={onRestoreBeforeFlash}
        onRestoreSettings={onRestoreSettings}
        onSaveEscSettings={onSaveEscSettings}
        onWriteSetup={onWriteSetup}
        showMelodyEditor={showMelodyEditor}
      />
    </>
  );
}

MainContent.defaultProps = {
  getBatteryState: undefined,
  onKeepOffline: null,
  onOfflineSave: null,
  onOpenKeptDrone: null,
  onRestoreBeforeFlash: null,
  onRestoreSettings: null,
  onSaveEscSettings: null,
  progress: [],
};
MainContent.propTypes = {
  getBatteryState: PropTypes.func,
  onAllMotorSpeed: PropTypes.func.isRequired,
  onFirmwareDump: PropTypes.func.isRequired,
  onFlashUrl: PropTypes.func.isRequired,
  onKeepOffline: PropTypes.func,
  onLocalSubmit: PropTypes.func.isRequired,
  onOfflineSave: PropTypes.func,
  onOpenKeptDrone: PropTypes.func,
  onReadEscs: PropTypes.func.isRequired,
  onResetDefaultls: PropTypes.func.isRequired,
  onRestoreBeforeFlash: PropTypes.func,
  onRestoreSettings: PropTypes.func,
  onSaveEscSettings: PropTypes.func,
  onSingleMotorSpeed: PropTypes.func.isRequired,
  onWriteSetup: PropTypes.func.isRequired,
  progress: PropTypes.arrayOf(PropTypes.number),
  progressReferences: PropTypes.arrayOf(PropTypes.shape()).isRequired,
};

export default MainContent;
