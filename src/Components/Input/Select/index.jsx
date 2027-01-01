import React, { useCallback } from 'react';
import PropTypes from 'prop-types';

import Info from '../Info';

import './style.scss';

const UNKNOWN = '-1';

function Select({
  name,
  value,
  disabled,
  label,
  options,
  onChange,
  inSync,
  hint,
}) {
  // v47 : « ??? » seulement quand la valeur n'est pas dans la liste, ou pas la
  // même sur tous les ESC ; il ne peut pas être choisi
  const known = inSync && options.some((option) => String(option.value) === String(value));

  const handleChange = useCallback((e) => {
    if(e.target.value !== UNKNOWN) {
      onChange(e);
    }
  }, [onChange]);

  const Select = useCallback(() => {
    const optionElements = options.map((option) => (
      <option
        key={option.value}
        value={option.value}
      >
        {option.label}
      </option>
    ));

    return (
      <select
        aria-label={name}
        disabled={disabled}
        name={name}
        onChange={handleChange}
        value={known ? value : UNKNOWN}
      >
        {!known && (
          <option
            className="hidden"
            disabled
            value={UNKNOWN}
          >
            ???
          </option>
        )}

        {optionElements}
      </select>
    );
  }, [options, disabled, name, handleChange, known, value]);

  return (
    <div className="select">
      <label>
        <div className="input-wrapper">
          <Select />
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

Select.defaultProps = {
  disabled: false,
  hint: null,
  inSync: true,
  value: -1,
};
Select.propTypes = {
  disabled: PropTypes.bool,
  hint: PropTypes.string,
  inSync: PropTypes.bool,
  label: PropTypes.oneOfType([
    PropTypes.string,
    PropTypes.number,
  ]).isRequired,
  name: PropTypes.oneOfType([
    PropTypes.string,
    PropTypes.number,
  ]).isRequired,
  onChange: PropTypes.func.isRequired,
  options: PropTypes.arrayOf(PropTypes.shape({
    label: PropTypes.string.isRequired,
    value: PropTypes.oneOfType([
      PropTypes.string,
      PropTypes.number,
    ]),
  })).isRequired,
  value: PropTypes.oneOfType([
    PropTypes.string,
    PropTypes.number,
  ]),
};

export default Select;
