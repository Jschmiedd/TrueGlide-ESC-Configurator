import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import PropTypes from 'prop-types';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';

import {
  getMaster,
  isFlashFailed,
  supportsLeds,
} from '../../../utils/helpers/Settings';
import { getSource } from '../../../utils/helpers/General';
import { isLowVoltageCutActive } from '../../../utils/LowVoltage';
import Checkbox from '../../Input/Checkbox';
import Select from '../../Input/Select';
import Slider from '../../Input/Slider';
import Number from '../../Input/Number';

import {
  isSameFirmwareVersion,
  selectIndividual,
  selectMaster,
  setMaster,
  updateIndividual,
} from '../../../Containers/App/escsSlice';
import { selectSettingsObject } from '../../AppSettings/settingsSlice';
import { selectCanEdit } from '../../../Containers/App/stateSlice';
import { useDispatch } from 'react-redux';

import './style.scss';

function CommonSettings({ unsupported }) {
  const {
    t,
    i18n,
  } = useTranslation(['common', 'groups', 'hints']);

  const dispatch = useDispatch();

  const { directInput } = useSelector(selectSettingsObject);

  const availableSettings = useSelector(selectMaster);
  const escs = useSelector(selectIndividual);
  const disabled = !useSelector(selectCanEdit);

  // No master when no ESC can be trusted (the only ESC read is in
  // FLASH*FAILED, for example): no common settings to show then
  const master = getMaster(escs);
  const source = master ? getSource(master.firmwareName) : null;

  const hasLeds = escs.some(supportsLeds);
  const groupOrder = source ? source.getGroupOrder() : [];
  const settingsDescriptions = source ? source.getCommonSettings(master.layoutRevision) : null;

  const mainRevision = availableSettings.MAIN_REVISION;
  const subRevision = availableSettings.SUB_REVISION;
  const revision = `${mainRevision}.${subRevision}`;

  const [settings, setSettings] = useState(null);

  const commonNamesRef = useRef([]);
  commonNamesRef.current = [];
  if(settingsDescriptions) {
    commonNamesRef.current = settingsDescriptions.base.map((description) => description.name);
  }

  // Read when the settings change, not a dependency: updating the ESCs gives
  // a new master object, which would update them again
  const masterRef = useRef(master);
  masterRef.current = master;

  const onSettingsUpdate = useCallback((settings) => {
    dispatch(setMaster(settings));
    dispatch(updateIndividual({
      names: commonNamesRef.current,
      reference: masterRef.current,
    }));
  }, [dispatch]);

  useEffect(() => {
    if(settings) {
      onSettingsUpdate(settings);
    }
  }, [settings, onSettingsUpdate]);

  const handleCheckboxChange = useCallback((e) => {
    const newSettings = { ...availableSettings };
    const {
      name,
      checked,
    } = e.target;
    newSettings[name] = checked ? 1 : 0;
    setSettings(newSettings);
  }, [availableSettings]);

  const handleSelectChange = useCallback((e) => {
    const newSettings = { ...availableSettings };
    const {
      name,
      value,
    } = e.target;
    newSettings[name] = value;
    setSettings(newSettings);
  }, [availableSettings]);

  const handleNumberChange = useCallback((name, value) => {
    const newSettings = { ...availableSettings };

    newSettings[name] = value;
    setSettings(newSettings);
  }, [availableSettings]);

  if (!master) {
    return null;
  }

  if (!settingsDescriptions) {
    const version = `${availableSettings.MAIN_REVISION}.${availableSettings.SUB_REVISION}`;

    let unsupportedText = (
      <>
        <p>
          {t('common:versionUnsupportedLine1', {
            version: version,
            name: availableSettings.NAME,
            layout: master.layoutRevision,
          })}
        </p>

        <ReactMarkdown>
          {t('common:versionUnsupportedLine2')}
        </ReactMarkdown>

        <ReactMarkdown>
          {t('common:versionUnsupportedLine3')}
        </ReactMarkdown>
      </>
    );

    if (unsupported) {
      unsupportedText = (
        <p>
          { t('common:useDedicatedConfigurator', { name: availableSettings.NAME }) }
        </p>
      );
    }

    if (availableSettings.NAME === 'AM32-PIN') {
      unsupportedText = (
        <ReactMarkdown>
          {t('common:am32PinUnsupported', { pin: availableSettings.BOOT_PIN })}
        </ReactMarkdown>
      );
    }

    if (availableSettings.NAME === 'BLHeli_32') {
      unsupportedText = (
        <div className="blheli32-guide">
          <ReactMarkdown>
            {t('common:blheli32Line1')}
          </ReactMarkdown>

          <ReactMarkdown>
            {t('common:blheli32Line2')}
          </ReactMarkdown>

          <ol>
            <li>
              <ReactMarkdown>
                {t('common:blheli32Step1')}
              </ReactMarkdown>
            </li>

            <li>
              <ReactMarkdown>
                {t('common:blheli32Step2')}
              </ReactMarkdown>
            </li>

            <li>
              <ReactMarkdown>
                {t('common:blheli32Step3')}
              </ReactMarkdown>
            </li>
          </ol>
        </div>
      );
    }

    return (
      <div className="gui-box grey">
        <div className="gui-box-titlebar">
          <div className="spacer-box-title">
            {t('unsupportedFirmware')}
          </div>
        </div>

        <div className="spacer-box">
          {unsupportedText}
        </div>
      </div>
    );
  }

  let { overrides } = settingsDescriptions;
  if (overrides) {
    overrides = overrides[revision];
  }

  const base = settingsDescriptions.base;
  const groups = { 'general': [] };

  for(let i = 0; i < base.length; i += 1) {
    const item = base[i];

    if (item.group) {
      if(!groups[item.group]) {
        groups[item.group] = [];
      }

      groups[item.group].push(item);
    } else {
      groups['general'].push(item);
    }
  }

  // Order available groups by source order. Append unknown groups at the end
  const groupKeys = Object.keys(groups);
  const orderedGroupKeys = groupOrder.filter((group) => groupKeys.includes(group));
  for(let i = 0; i < groupKeys.length; i += 1) {
    const key = groupKeys[i];
    if(!orderedGroupKeys.includes(key)) {
      orderedGroupKeys.push(key);
    }
  }

  // Order items in groups based on their order value
  for( let i = 0; i < orderedGroupKeys.length; i += 1) {
    const group = orderedGroupKeys[i];
    const items = groups[group];

    let orderedItems = items.filter((item) => Object.prototype.hasOwnProperty.call(item, "order"));
    const unorderedItems = items.filter((item) => !Object.prototype.hasOwnProperty.call(item, "order"));
    orderedItems.sort((a, b) => a.order - b.order );

    groups[group] = [...orderedItems, ...unorderedItems];
  }

  const groupedSettingElements = orderedGroupKeys.map((group) => {
    let settings = { ...availableSettings };
    const groupItems = groups[group];

    groupItems.forEach((description) => {
      if (description.sanitize) {
        const sanitizedSettings = description.sanitize(settings);
        settings = {
          ...settings,
          ...sanitizedSettings,
        };
      }
    });

    const settingElements = groupItems.map((description) => {
      let setting = description;
      const value = settings[setting.name];

      if (description.visibleIf && !description.visibleIf(settings)) {
        return null;
      }

      // Check all settings against each other, only between ESCs running
      // the firmware version of the first one
      let inSync = true;
      const reference = master.settings;
      for(let i = 0; i < escs.length; i += 1) {
        const current = escs[i].settings;
        if(isSameFirmwareVersion(escs[i], master) && reference[description.name] !== current[description.name]) {
          inSync = false;
          break;
        }
      }

      if (overrides) {
        const settingOverride = overrides.find((override) => override.name === description.name);
        if(settingOverride) {
          setting = settingOverride;
        }
      }

      /* istanbul ignore next */
      const hint = i18n.exists(`hints:${setting.name}`) ? t(`hints:${setting.name}`) : null;

      let disableValue = description.disableValue || null;

      switch (setting.type) {
        case 'bool': {
          return (
            <Checkbox
              disabled={disabled}
              hint={hint}
              inSync={inSync}
              key={setting.name}
              label={t(setting.label)}
              name={setting.name}
              onChange={handleCheckboxChange}
              value={value}
            />
          );
        }

        case 'enum': {
          const { options } = setting;
          return (
            <Select
              disabled={disabled}
              hint={hint}
              inSync={inSync}
              key={setting.name}
              label={t(setting.label)}
              name={setting.name}
              onChange={handleSelectChange}
              options={options}
              value={value}
            />
          );
        }

        case 'number': {
          if(directInput) {
            return (
              <Number
                disabled={disabled}
                factor={setting.displayFactor}
                hint={hint}
                inSync={inSync}
                key={setting.name}
                label={t(setting.label)}
                max={setting.max}
                min={setting.min}
                name={setting.name}
                offset={setting.displayOffset}
                onChange={handleNumberChange}
                round={false}
                step={setting.step}
                value={value}
              />
            );
          }

          return (
            <Slider
              disableValue={disableValue}
              disabled={disabled}
              factor={setting.displayFactor}
              hint={hint}
              inSync={inSync}
              key={setting.name}
              label={t(setting.label)}
              max={setting.max}
              min={setting.min}
              name={setting.name}
              offset={setting.displayOffset}
              onChange={handleNumberChange}
              precision={setting.displayPrecision === undefined ? 1 : setting.displayPrecision}
              round={false}
              step={setting.step}
              value={value}
            />
          );
        }

        /* istanbul ignore next */
        default: return null;
      }
    });

    return (
      <fieldset key={group}>
        <legend>
          {t(`groups:${group}`)}
        </legend>

        { settingElements }
      </fieldset>
    );
  });

  const lowVoltageEscs = escs.filter((esc) => isLowVoltageCutActive(esc)).map((esc) => esc.index + 1);
  const otherVersionEscs = escs
    .filter((esc) => esc.meta.available && !isFlashFailed(esc) && !isSameFirmwareVersion(esc, master))
    .map((esc) => esc.index + 1);

  return (
    <div className="gui-box grey">
      <div className="gui-box-titlebar">
        <div className="spacer-box-title">
          {t('commonParameters')}
        </div>
      </div>

      <div className="spacer-box">
        {lowVoltageEscs.length > 0 &&
          <div className="low-voltage-alert">
            <strong>
              {t('common:lowVoltageCutHeader')}
            </strong>

            <ReactMarkdown>
              {t('common:lowVoltageCutText', { list: lowVoltageEscs.join(', ') })}
            </ReactMarkdown>
          </div>}

        {otherVersionEscs.length > 0 &&
          <div className="note">
            <ReactMarkdown>
              {t('common:mixedFirmwareVersions', {
                list: otherVersionEscs.join(', '),
                master: master.index + 1,
              })}
            </ReactMarkdown>
          </div>}

        {groupedSettingElements}

        {hasLeds &&
          <div className="note">
            <p>
              {t('ledsIndividualNote')}
            </p>
          </div>}
      </div>
    </div>
  );
}

CommonSettings.propTypes = { unsupported: PropTypes.bool.isRequired };

export default React.memo(CommonSettings);
