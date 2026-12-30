import React, {
  useCallback,
  useRef,
  useState,
} from 'react';
import { useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import PropTypes from 'prop-types';

import { ask } from '../../utils/Ask';

import {
  dummy as melodyEditorDummy,
  show as showMelodyEditor,
} from '../MelodyEditor/melodiesSlice';
import {
  MAX_DRONES,
  droneLabel,
  findDrone,
  isOldFormat,
  listDrones,
  removeDrone,
} from '../../utils/KeptDrones';
import {
  countPrepared,
  isKeptChanged,
  listPreparedTexts,
  withPrepared,
} from '../../utils/PreparedChanges';
import {
  backupFileName,
  downloadBackup,
} from '../../utils/SettingsBackup';

import bluejay from './images/bluejay_logo.png';
import photoOffline from './images/trueglide_hors_ligne.webp';
import photo3d from './images/trueglide_mode_3d.webp';
import './style.scss';

function Install() {
  const { t } = useTranslation('common');

  const deferredPrompt = useRef(null);
  const [showInstall, setShowInstall]  = useState(false);

  window.addEventListener('beforeinstallprompt', (e) => {
    deferredPrompt.current = e;
    setShowInstall(true);
  });

  const handleInstallToHomescreen = useCallback(() => {
    if(deferredPrompt.current) {
      deferredPrompt.current.prompt();
    }
  }, [deferredPrompt]);

  return(
    <div className={`install-wrapper ${showInstall ? 'active' : ''}`}>
      <div className="install">
        <div className="description">
          <ReactMarkdown linkTarget="_blank">
            {t('homeInstallLine1')}
          </ReactMarkdown>

          <ReactMarkdown linkTarget="_blank">
            {t('homeInstallLine2')}
          </ReactMarkdown>
        </div>

        <div className="default-btn">
          <button
            onClick={handleInstallToHomescreen}
            type="button"
          >
            {t('addToHomeScreen')}
          </button>
        </div>
      </div>
    </div>
  );
}

function HomeColumnLeft() {
  const { t } = useTranslation('common');

  const disclaimerLines = [1, 2, 3, 4, 5, 6].map((index) => {
    const line = `homeDisclaimerTextLine${index}`;

    return (
      <ReactMarkdown
        key={line}
        linkTarget="_blank"
      >
        {t(line)}
      </ReactMarkdown>
    );
  });

  return(
    <div className="column third_left text1">
      <div className="wrap">
        <div className="summary-section">
          <h2>
            {t('homeDisclaimerHeader')}
          </h2>

          <div>
            {disclaimerLines}
          </div>
        </div>

        <div className="summary-section">
          <h2>
            {t('homeAttributionHeader')}
          </h2>

          <div>
            <ReactMarkdown linkTarget="_blank">
              {t('homeAttributionText')}
            </ReactMarkdown>
          </div>
        </div>
      </div>
    </div>
  );
}

function HomeColumnCenter() {
  const { t } = useTranslation('common');
  const dispatch = useDispatch();

  const handleOpenMelodyEditor = useCallback(() => {
    dispatch(melodyEditorDummy());
    dispatch(showMelodyEditor());
  }, [dispatch]);

  return(
    <div className="column third_center text2 tab">
      <div className="wrap">
        <div className="alert">
          <strong>
            {t('bluejayWarningHeader')}
          </strong>

          <br />

          {t('bluejayWarningText')}
        </div>

        <h2>
          {t('homeExperimental')}
        </h2>

        <div>
          {t('homeVersionInfo')}

          <ul>
            <li>
              <a
                href="https://github.com/bitdump/BLHeli"
                rel="noreferrer"
                target="_blank"
              >
                BLHeli_S
              </a>
            </li>

            <li>
              <a
                href="https://github.com/bird-sanctuary/bluejay"
                rel="noreferrer"
                target="_blank"
              >
                Bluejay
              </a>
            </li>

            <li>
              <a
                href="https://github.com/am32-firmware/AM32"
                rel="noreferrer"
                target="_blank"
              >
                AM32
              </a>
            </li>
          </ul>
        </div>

        <div className="summary-section">
          <h3>
            BLHeli_S
          </h3>

          <section>
            <div>
              <ReactMarkdown linkTarget="_blank">
                {t('blhelisTextLine1')}
              </ReactMarkdown>

              <ReactMarkdown linkTarget="_blank">
                {t('blhelisTextLine2')}
              </ReactMarkdown>
            </div>
          </section>
        </div>

        <div className="summary-section">
          <h3>
            Bluejay
          </h3>

          <section>
            <img
              alt="Bluejay"
              src={bluejay}
            />

            <div>
              <div>
                <ReactMarkdown linkTarget="_blank">
                  {t('bluejayTextLine1')}
                </ReactMarkdown>

                <ReactMarkdown linkTarget="_blank">
                  {t('bluejayTextLine2')}
                </ReactMarkdown>
              </div>

              <div className="default-btn melody-editor-button">
                <button
                  onClick={handleOpenMelodyEditor}
                  type="button"
                >
                  {t('openMelodyEditor')}
                </button>
              </div>

              <div>
                <ReactMarkdown linkTarget="_blank">
                  {t('bluejaySupportedHardwareLine1')}
                </ReactMarkdown>

                <ReactMarkdown linkTarget="_blank">
                  {t('bluejaySupportedHardwareLine2')}
                </ReactMarkdown>
              </div>
            </div>
          </section>
        </div>

        <div className="summary-section">
          <h3>
            AM32
          </h3>

          <section>
            <div>
              <ReactMarkdown linkTarget="_blank">
                {t('blheli32ToAM32Line1')}
              </ReactMarkdown>

              <ReactMarkdown linkTarget="_blank">
                {t('blheli32ToAM32Line2')}
              </ReactMarkdown>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function HomeColumnRight() {
  const { t } = useTranslation('common');
  const contributionItems = [1, 2, 3, 4].map((index) => {
    const line = `homeContributionItem${index}`;

    return(
      <ReactMarkdown
        components={{ p: 'li' }}
        key={line}
        linkTarget="_blank"
      >
        {t(line)}
      </ReactMarkdown>
    );
  });

  return(
    <div className="column third_right text3">
      <div className="wrap">
        <div className="summary-section">
          <h2>
            {t('homeContactHeader')}
          </h2>

          <ReactMarkdown
            components={{ p: 'div' }}
            linkTarget="_blank"
          >
            {t('homeContactText')}
          </ReactMarkdown>
        </div>

        <div className="summary-section">
          <h2>
            {t('homeContributionHeader')}
          </h2>

          <div>
            <ReactMarkdown
              components={{ p: 'div' }}
              linkTarget="_blank"
            >
              {t('homeContributionText')}
            </ReactMarkdown>

            <ul>
              {contributionItems}
            </ul>
          </div>
        </div>

        <div className="summary-section">
          <h3>
            {t('whatsNextHeader')}
          </h3>

          <section>
            <ReactMarkdown
              components={{ p: 'div' }}
              linkTarget="_blank"
            >
              {t('whatsNextText')}
            </ReactMarkdown>
          </section>
        </div>
      </div>
    </div>
  );
}

// TrueGlide (25/11/2026): what TrueGlide adds, with pictures (screenshots of this program in offline mode, no ESC)
const TRUEGLIDE_FEATURES = [
  { key: 'Motors' },
  { key: 'Battery' },
  { key: 'Write' },
  {
    key: 'Offline',
    photo: photoOffline,
    alt: 'homeTgPhotoOffline',
  },
  { key: 'Flash' },
  {
    key: '3d',
    photo: photo3d,
    alt: 'homeTgPhoto3d',
  },
  { key: 'Turtle' },
  { key: 'Firmware' },
];

// TrueGlide (v38): a drone whose ESCs are kept in this browser
function KeptDrone({
  drone,
  onOpenKeptDrone,
  onRemoved,
}) {
  const { t } = useTranslation('common');
  const label = droneLabel(drone);
  const firmware = [...new Set(drone.backup.escs.map((esc) => esc.firmwareName))].join(', ');
  let cells = '';
  if(drone.backup.cells) {
    cells = ` · ${drone.backup.cells}S`;
  }

  const handleOpen = useCallback(() => {
    onOpenKeptDrone(drone.uid);
  }, [drone, onOpenKeptDrone]);

  // v43: the file holds the harvest with the prepared changes
  const prepared = countPrepared(drone);
  const handleSave = useCallback(() => {
    const now = new Date();
    let backup = drone.backup;
    let fileName = backupFileName(new Date(drone.date), drone.backup.cells);
    if(prepared > 0) {
      backup = {
        ...withPrepared(drone),
        editedOffline: true,
        editedDate: now.toISOString(),
        benchChecked: false,
      };
      fileName = fileName.replace('.json', '_hors-ligne.json');
    }

    downloadBackup(backup, fileName);
  }, [drone, prepared]);

  const handleRemove = useCallback(async() => {
    // v46 (m2) : l'état gardé maintenant, pas celui de l'affichage. Changé par
    // un autre onglet pendant la question : elle est posée de nouveau.
    let kept = findDrone(drone.uid);
    let asked = null;
    while(kept && (!asked || isKeptChanged(asked, kept))) {
      asked = kept;
      const count = countPrepared(asked);
      let question = t('confirmRemoveDrone', { drone: label });
      if(count > 0) {
        question = t('confirmRemoveDronePending', {
          drone: label,
          count,
        });
      }

      if(!(await ask(question))) {
        return;
      }

      kept = findDrone(drone.uid);
    }

    removeDrone(drone.uid);
    onRemoved();
  }, [drone, label, onRemoved, t]);

  // v46 (E5) : jamais relié à une carte, il faut le dire et donner de quoi refaire
  const oldFormat = isOldFormat(drone);
  const oldChanges = oldFormat ? listPreparedTexts(drone, t) : [];

  return (
    <li>
      <strong>
        {label}
      </strong>

      <span className="tg-drone-line">
        {t('homeTgDronesLine', {
          count: drone.backup.escs.length,
          firmware,
          date: new Date(drone.date).toLocaleString(),
          prepared,
        })}

        {cells}
      </span>

      {oldFormat &&
        <div
          className="tg-drone-old"
          data-testid="drone-old-format"
        >
          {t('homeTgDronesOldFormat')}

          {oldChanges.length > 0 &&
            <>
              {' '}

              {t('homeTgDronesOldChanges')}

              <ul>
                {oldChanges.map((line) => (
                  <li key={line}>
                    {line}
                  </li>
                ))}
              </ul>
            </>}
        </div>}

      <span className="tg-drone-buttons default-btn">
        <button
          onClick={handleOpen}
          type="button"
        >
          {t('homeTgDronesOpen')}
        </button>

        <button
          onClick={handleSave}
          type="button"
        >
          {t('homeTgDronesSave')}
        </button>

        <button
          className="tg-drone-remove"
          onClick={handleRemove}
          type="button"
        >
          {t('homeTgDronesRemove')}
        </button>
      </span>
    </li>
  );
}
KeptDrone.propTypes = {
  drone: PropTypes.shape({
    backup: PropTypes.shape({
      cells: PropTypes.number,
      escs: PropTypes.arrayOf(PropTypes.shape()).isRequired,
    }).isRequired,
    date: PropTypes.string.isRequired,
    uid: PropTypes.string.isRequired,
  }).isRequired,
  onOpenKeptDrone: PropTypes.func.isRequired,
  onRemoved: PropTypes.func.isRequired,
};

// TrueGlide (v38): the drones whose ESCs are kept in this browser, opened offline in one click
function HomeKeptDrones({ onOpenKeptDrone }) {
  const { t } = useTranslation('common');
  const [drones, setDrones] = useState(listDrones);

  const handleRemoved = useCallback(() => {
    setDrones(listDrones());
  }, []);

  const lines = drones.map((drone) => (
    <KeptDrone
      drone={drone}
      key={drone.uid}
      onOpenKeptDrone={onOpenKeptDrone}
      onRemoved={handleRemoved}
    />
  ));

  return (
    <article
      className="tg-feature tg-drones"
      data-testid="kept-drones"
    >
      <h3>
        {t('homeTgDronesHeader')}
      </h3>

      <p>
        {t('homeTgDronesHelp')}
      </p>

      {drones.length === 0 &&
        <p>
          {t('homeTgDronesEmpty')}
        </p>}

      {drones.length > 0 &&
        <>
          <p className="tg-drones-count">
            {t('homeTgDronesKept', {
              count: drones.length,
              max: MAX_DRONES,
            })}
          </p>

          <ul>
            {lines}
          </ul>
        </>}
    </article>
  );
}
HomeKeptDrones.propTypes = { onOpenKeptDrone: PropTypes.func.isRequired };

function HomeTrueGlide({ onOpenKeptDrone }) {
  const { t } = useTranslation('common');

  const cards = TRUEGLIDE_FEATURES.map((feature) => (
    <article
      className={`tg-feature ${feature.photo ? 'with-photo' : ''}`}
      key={feature.key}
    >
      <h3>
        {t(`homeTg${feature.key}Header`)}
      </h3>

      {feature.photo &&
        <a
          href={feature.photo}
          rel="noreferrer"
          target="_blank"
        >
          <img
            alt={t(feature.alt)}
            src={feature.photo}
            title={t(feature.alt)}
          />
        </a>}

      <ReactMarkdown linkTarget="_blank">
        {t(`homeTg${feature.key}Text`)}
      </ReactMarkdown>
    </article>
  ));

  return (
    <div className="content_trueglide">
      <h2>
        {t('homeTgHeader')}
      </h2>

      <p>
        {t('homeTgIntro')}
      </p>

      <div className="tg-features">
        {onOpenKeptDrone &&
          <HomeKeptDrones onOpenKeptDrone={onOpenKeptDrone} />}

        {cards}
      </div>
    </div>
  );
}
HomeTrueGlide.defaultProps = { onOpenKeptDrone: null };
HomeTrueGlide.propTypes = { onOpenKeptDrone: PropTypes.func };

function Home({ onOpenKeptDrone }) {
  const { t } = useTranslation('common');

  return (
    <div id="content">
      <div id="tab-landing">
        <div className="content_wrapper">
          <div className="content_top">
            <div
              align="center"
              className="logowrapper"
            >
              <div
                align="center"
                className="line-1"
              >
                <ReactMarkdown
                  components={{ p: 'span' }}
                  linkTarget="_blank"
                >
                  {t('homeWelcome')}
                </ReactMarkdown>
              </div>

              <Install />

              <div>
                <div align="center">
                  <ReactMarkdown
                    components={{ p: 'div' }}
                    linkTarget="_blank"
                  >
                    {t('betaWarningLine1')}
                  </ReactMarkdown>

                  <br />

                  <ReactMarkdown
                    components={{ p: 'div' }}
                    linkTarget="_blank"
                  >
                    {t('betaWarningLine2')}
                  </ReactMarkdown>
                </div>

                <div align="center">
                  <ReactMarkdown
                    components={{ p: 'div' }}
                    linkTarget="_blank"
                  >
                    {t('findHelp')}
                  </ReactMarkdown>
                </div>
              </div>
            </div>
          </div>

          <HomeTrueGlide onOpenKeptDrone={onOpenKeptDrone} />

          <div className="content_mid">
            <HomeColumnLeft />

            <HomeColumnCenter />

            <HomeColumnRight />
          </div>
        </div>
      </div>
    </div>
  );
}
Home.defaultProps = { onOpenKeptDrone: null };
Home.propTypes = { onOpenKeptDrone: PropTypes.func };

export default Home;
