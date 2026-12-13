import React from 'react';
import PropTypes from 'prop-types';

import './style.scss';

function GenericButton({
  disabled,
  onClick,
  text,
  warning,
}) {
  return (
    <div className="generic-button">
      <button
        className={warning ? 'warning' : undefined}
        disabled={disabled}
        onClick={onClick}
        type="button"
      >
        {text}
      </button>
    </div>
  );
}

GenericButton.defaultProps = {
  disabled: false,
  warning: false,
};
GenericButton.propTypes = {
  disabled: PropTypes.bool,
  onClick: PropTypes.func.isRequired,
  text: PropTypes.string.isRequired,
  warning: PropTypes.bool,
};

export default GenericButton;
