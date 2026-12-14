import React, {
  useCallback,
  useState,
  useEffect,
  useRef,
} from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import InputRange from 'react-input-range';

import Info from '../Info';

import 'react-input-range/lib/css/index.css';
import './style.scss';

function Slider({
  name,
  value,
  disableValue,
  step,
  min,
  max,
  label,
  suffix,
  onChange,
  inSync,
  offset,
  factor,
  round,
  precision,
  hint,
  disabled,
}) {
  const { t } = useTranslation('common');

  const [currentValue, setCurrentValue] = useState(value);
  const wrapper = useRef(null);

  // The handle does not take the focus when clicked: the arrow keys did
  // nothing (bench TGE-V43). A click gives it the focus, the arrows then move
  // it one step at a time.
  const focusHandle = useCallback(() => {
    const handle = wrapper.current && wrapper.current.querySelector('.input-range__slider');
    if(handle && !disabled) {
      handle.focus();
    }
  }, [disabled]);
  useEffect(() => {
    setCurrentValue(value);
  }, [value]);

  const getDisplayValue = () => {
    let value = factor * currentValue + offset;

    // TrueGlide v43 (bench TGE-V43): « round={false} » rounded too, so the
    // AM32 timing advance 22.5° showed 23. Only the text is rounded, to the
    // precision of the setting; the value written stays the one chosen.
    if (round === true) {
      value = Math.round(value);
    } else if (precision !== null) {
      const scale = 10 ** precision;
      value = Math.round(value * scale) / scale;
    }

    return value;
  };

  /* istanbul ignore next */
  const updateValue = useCallback((value) => {
    value = Math.floor((value - offset) / factor);
    setCurrentValue(value);
  }, [offset, factor]);

  // Makes no sense to test, component has its own test, we just assume that
  // the slider actually slides.
  /* istanbul ignore next */
  const handleUpdate = useCallback((value) => {
    value = Math.floor((value - offset) / factor);

    // Timout needed for individual settings
    setTimeout(() => {
      onChange(name, value);
    }, 100);
  }, [onChange, offset, factor, name]);

  const format = useCallback((value) => {
    let label = `${value}${suffix}`;

    if (value === disableValue) {
      label = t("disabled");
    }

    return label;
  }, [suffix, disableValue, t]);

  return (
    <div className="number">
      <label>
        <div
          className="input-wrapper"
          onMouseUp={focusHandle}
          ref={wrapper}
          role="presentation"
        >
          <InputRange
            disabled={disabled}
            formatLabel={format}
            labelSuffix={suffix}
            maxValue={max}
            minValue={min}
            name={name}
            onChange={updateValue}
            onChangeComplete={handleUpdate}
            step={step}
            value={inSync ? getDisplayValue() : min}
          />
        </div>

        <Info
          hint={hint}
          inSync={inSync}
          label={label}
          name={name}
        />
      </label>
    </div>
  );
}

Slider.defaultProps = {
  disableValue: null,
  disabled: false,
  factor: 1,
  hint: null,
  inSync: true,
  max: 100,
  min: 0,
  offset: 0,
  precision: null,
  round: null,
  step: 1,
  suffix: '',
  value: 0,
};
Slider.propTypes = {
  disableValue: PropTypes.number,
  disabled: PropTypes.bool,
  factor: PropTypes.number,
  hint: PropTypes.string,
  inSync: PropTypes.bool,
  label: PropTypes.string.isRequired,
  max: PropTypes.number,
  min: PropTypes.number,
  name: PropTypes.string.isRequired,
  offset: PropTypes.number,
  onChange: PropTypes.func.isRequired,
  precision: PropTypes.number,
  round: PropTypes.bool,
  step: PropTypes.number,
  suffix: PropTypes.string,
  value: PropTypes.number,
};

export default Slider;
