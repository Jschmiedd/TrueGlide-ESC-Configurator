import React from 'react';
import {
  fireEvent,
  render,
  screen,
} from '@testing-library/react';

import Slider from '../';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

describe('Slider', () => {
  it('should display the slider', () => {
    const onChange = jest.fn();

    render(
      <Slider
        label="test"
        name="test"
        onChange={onChange}
      />
    );

    expect(screen.getByText(/test/i)).toBeInTheDocument();
  });

  it('should display out of sync slider', () => {
    const onChange = jest.fn();

    render(
      <Slider
        inSync={false}
        label="test"
        name="test"
        onChange={onChange}
      />
    );

    expect(screen.getByText(/test/i)).toBeInTheDocument();
  });
});

describe('Slider with a factor (bench TGE-V43)', () => {
  const renderTiming = (value, onChange = jest.fn()) => render(
    <Slider
      factor={7.5}
      label="timing"
      max={22.5}
      min={0}
      name="TIMING_ADVANCE"
      onChange={onChange}
      precision={1}
      round={false}
      step={7.5}
      value={value}
    />
  );

  it('should show 22.5 for the AM32 timing advance stored as 3, not 23', () => {
    renderTiming(3);
    expect(screen.getAllByText('22.5').length).toBeGreaterThan(0);
    expect(screen.queryByText('23')).not.toBeInTheDocument();
  });

  it('should give back the value stored after a key press (round trip)', () => {
    jest.useFakeTimers();
    const onChange = jest.fn();
    renderTiming(2, onChange);

    const handle = screen.getByRole('slider');
    fireEvent.keyDown(handle, {
      key: 'ArrowRight',
      keyCode: 39,
    });
    fireEvent.keyUp(handle, {
      key: 'ArrowRight',
      keyCode: 39,
    });
    jest.runAllTimers();

    expect(onChange).toHaveBeenCalledWith('TIMING_ADVANCE', 3);
    jest.useRealTimers();
  });
});
