import React from 'react';
import {
  render, screen, act,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';

import Home from '../';

import melodiesReducer from '../../MelodyEditor/melodiesSlice';

const mockTexts = {};
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => mockTexts[key] || key }) }));

function setupTestStore() {
  const refObj = {};

  beforeEach(() => {
    const store = configureStore({ reducer: { melodies: melodiesReducer } });
    refObj.store = store;
    refObj.wrapper = ({ children }) => (
      <Provider store={store}>
        {children}
      </Provider>
    );
  });

  return refObj;
}

describe('Home', () => {
  it('should never show an e-mail address: contact goes through GitHub', () => {
    const fs = jest.requireActual('fs');
    const path = jest.requireActual('path');
    ['fr', 'en'].forEach((lang) => {
      const text = fs.readFileSync(path.join(__dirname, `../../../translations/${lang}/common.json`), 'utf8');
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
      expect(text).not.toMatch(/mailto:/);
    });
  });

  const storeRef = setupTestStore();

  it('should show what TrueGlide adds, with offline, 3D and turtle modes', () => {
    render(<Home />, { wrapper: storeRef.wrapper });

    expect(screen.getByText('homeTgHeader')).toBeInTheDocument();
    ['Motors', 'Battery', 'Write', 'Offline', 'Flash', '3d', 'Turtle', 'Firmware'].forEach((key) => {
      expect(screen.getByText(`homeTg${key}Header`)).toBeInTheDocument();
      expect(screen.getByText(`homeTg${key}Text`)).toBeInTheDocument();
    });
    expect(screen.getByAltText('homeTgPhotoOffline')).toBeInTheDocument();
    expect(screen.getByAltText('homeTgPhoto3d')).toBeInTheDocument();
  });

  it('should open the contact link in a new tab, so it also works inside TrueGlide Configurator', () => {
    mockTexts.homeContactText = '[signalement sur GitHub](https://github.com/Jschmiedd/TrueGlide-ESC-Configurator/issues/new)';
    render(<Home />, { wrapper: storeRef.wrapper });
    delete mockTexts.homeContactText;

    expect(screen.getByRole('link', { name: 'signalement sur GitHub' })).toHaveAttribute('target', '_blank');
  });

  it('should list the kept drones, open one and remove one', async () => {
    const { keepDrone } = require('../../../utils/KeptDrones');
    localStorage.clear();
    keepDrone({
      uid: 'abc',
      name: 'Mini',
      board: 'SPEEDYBEEF405MINI',
      backup: {
        date: '2026-12-04T10:50:00.000Z',
        cells: 4,
        escs: [{
          index: 0,
          firmwareName: 'Bluejay',
          settings: {},
        }],
      },
    });
    const onOpenKeptDrone = jest.fn();
    render(<Home onOpenKeptDrone={onOpenKeptDrone} />, { wrapper: storeRef.wrapper });

    expect(screen.getByText('Mini (SPEEDYBEEF405MINI)')).toBeInTheDocument();
    // Always first, top left, whatever the width of the window
    expect(screen.getByTestId('kept-drones').compareDocumentPosition(screen.getByText('homeTgMotorsHeader')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    userEvent.click(screen.getByText('homeTgDronesOpen'));
    expect(onOpenKeptDrone).toHaveBeenCalledWith('abc');

    window.confirm = jest.fn(() => true);
    userEvent.click(screen.getByText('homeTgDronesRemove'));
    expect(await screen.findByText('homeTgDronesEmpty')).toBeInTheDocument();
    delete window.confirm;
  });

  describe('drones gardés (v46)', () => {
    const esc = (beep) => ({
      index: 0,
      firmwareName: 'Bluejay',
      layoutRevision: '208',
      settings: {
        BEEP_STRENGTH: beep,
        MAIN_REVISION: 0,
        NAME: 'Bluejay',
        SUB_REVISION: 21,
      },
    });
    const drone = (uid, beep = null) => ({
      uid,
      name: 'Mini',
      board: 'SPEEDYBEEF405MINI',
      backup: {
        date: '2026-12-04T10:50:00.000Z',
        escs: [esc(40)],
      },
      prepared: beep === null ? null : { escs: [esc(beep)] },
    });
    const NEW = '0025003a5856500a20383634';

    beforeEach(() => {
      localStorage.clear();
    });

    afterEach(() => {
      delete window.confirm;
    });

    it('should say that a drone kept by v44 is no longer linked, with its changes (E5)', () => {
      const { keepDrone } = require('../../../utils/KeptDrones');
      keepDrone(drone('025003a5856500a20383634', 70));
      const { unmount } = render(<Home onOpenKeptDrone={jest.fn()} />, { wrapper: storeRef.wrapper });
      expect(screen.getByTestId('drone-old-format')).toHaveTextContent('homeTgDronesOldFormat homeTgDronesOldChangesrestorePreviewLine');
      unmount();

      localStorage.clear();
      keepDrone(drone(NEW, 70));
      render(<Home onOpenKeptDrone={jest.fn()} />, { wrapper: storeRef.wrapper });
      expect(screen.queryByTestId('drone-old-format')).not.toBeInTheDocument();
    });

    it('should ask again when another tab prepares changes before the removal (m2)', async () => {
      const {
        findDrone, keepDrone,
      } = require('../../../utils/KeptDrones');
      keepDrone(drone(NEW));
      render(<Home onOpenKeptDrone={jest.fn()} />, { wrapper: storeRef.wrapper });

      window.confirm = jest.fn((text) => {
        if(text === 'confirmRemoveDrone') {
          keepDrone(drone(NEW, 70));

          return true;
        }

        return false;
      });
      userEvent.click(screen.getByText('homeTgDronesRemove'));
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });
      expect(window.confirm.mock.calls.map((call) => call[0])).toEqual(['confirmRemoveDrone', 'confirmRemoveDronePending']);
      expect(findDrone(NEW).prepared.escs).toHaveLength(1);
    });
  });

  it('should render home screen', async () => {
    const onChangePort = jest.fn();
    const onConnect = jest.fn();
    const onDisconnect = jest.fn();
    const onSetPort = jest.fn();
    const prompt = jest.fn();

    render(
      <Home
        onChangePort={onChangePort}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
        onSetPort={onSetPort}
      />,
      { wrapper: storeRef.wrapper }
    );

    expect(screen.getByText('homeWelcome')).toBeInTheDocument();
    expect(screen.getByText('homeInstallLine1')).toBeInTheDocument();
    expect(screen.getByText('homeInstallLine2')).toBeInTheDocument();
    expect(screen.getByText('addToHomeScreen')).toBeInTheDocument();
    expect(screen.getByText('betaWarningLine1')).toBeInTheDocument();
    expect(screen.getByText('betaWarningLine2')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerHeader')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine1')).toBeInTheDocument();
    expect(screen.getByText('homeAttributionHeader')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine1')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine2')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine3')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine4')).toBeInTheDocument();
    expect(screen.getByText('homeDisclaimerTextLine5')).toBeInTheDocument();
    expect(screen.getByText('homeAttributionHeader')).toBeInTheDocument();
    expect(screen.getByText('homeAttributionText')).toBeInTheDocument();
    expect(screen.getByText('homeExperimental')).toBeInTheDocument();
    expect(screen.getByText('homeVersionInfo')).toBeInTheDocument();
    expect(screen.getByText('blhelisTextLine1')).toBeInTheDocument();
    expect(screen.getByText('bluejayTextLine1')).toBeInTheDocument();
    expect(screen.getByText('openMelodyEditor')).toBeInTheDocument();
    expect(screen.getByText('blheli32ToAM32Line1')).toBeInTheDocument();
    expect(screen.getByText('homeContactHeader')).toBeInTheDocument();
    expect(screen.queryByText('homeDiscordHeader')).not.toBeInTheDocument();
    expect(screen.queryByText('homeChinaHeader')).not.toBeInTheDocument();
    expect(screen.queryByText('homeContributionItem5')).not.toBeInTheDocument();
    expect(screen.getByText('homeContributionHeader')).toBeInTheDocument();
    expect(screen.getByText('homeContributionText')).toBeInTheDocument();
    expect(screen.getByText('whatsNextHeader')).toBeInTheDocument();
    expect(screen.getByText('whatsNextText')).toBeInTheDocument();

    userEvent.click(screen.getByText(/addToHomeScreen/i));

    class BeforeInstallPromptEvent extends Event {
      prompt = () => prompt();
    }

    act(() => {
      const event = new BeforeInstallPromptEvent('beforeinstallprompt');
      window.dispatchEvent(event);
    });

    userEvent.click(screen.getByText(/addToHomeScreen/i));
    expect(prompt).toHaveBeenCalled();
  });
});
