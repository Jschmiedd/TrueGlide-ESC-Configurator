import React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';

import AskDialog from '../';
import { ask } from '../../../utils/Ask';

// The real questions, not the answers the other tests give through window.confirm
jest.unmock('../../../utils/Ask');

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));

describe('AskDialog (v45: questions in the window of the app)', () => {
  it('should answer no without a dialog to ask', async() => {
    expect(await ask('Write?')).toBe(false);
  });

  it('should show the text as text, give Cancel the focus, and answer yes only with the accept button', async() => {
    const confirm = jest.fn(() => true);
    window.confirm = confirm;
    render(<AskDialog />);

    let answer;
    await act(async() => {
      answer = ask('<b>ESC 2 · Beep: 9 → 20</b>');
    });
    // the tags are shown as text: never read as HTML
    expect(screen.getByText('<b>ESC 2 · Beep: 9 → 20</b>')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'askCancel' })).toHaveFocus();

    fireEvent.click(screen.getByText('askContinue'));
    expect(await answer).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    // never the window of the browser
    expect(confirm).not.toHaveBeenCalled();
    delete window.confirm;
  });

  it('should answer no on Cancel, Escape, or a click beside the dialog', async() => {
    render(<AskDialog />);
    const cases = [
      () => fireEvent.click(screen.getByText('askCancel')),
      () => fireEvent.keyDown(document, { key: 'Escape' }),
      () => fireEvent.click(screen.getByTestId('ask-backdrop')),
    ];
    for(const answerIt of cases) {
      let answer;
      await act(async() => {
        answer = ask('Write?');
      });
      answerIt();
      expect(await answer).toBe(false);
    }
  });

  it('should ask one question at a time', async() => {
    render(<AskDialog />);
    let first;
    let second;
    await act(async() => {
      first = ask('First?');
      second = ask('Second?');
    });
    expect(screen.getByText('First?')).toBeInTheDocument();
    expect(screen.queryByText('Second?')).toBeNull();
    fireEvent.click(screen.getByText('askCancel'));
    expect(await first).toBe(false);
    expect(await screen.findByText('Second?')).toBeInTheDocument();
    fireEvent.click(screen.getByText('askContinue'));
    expect(await second).toBe(true);
  });
});

describe('AskDialog: audit D2 and D4', () => {
  it('should make the page behind inert and keep Tab in the dialog', async() => {
    const root = document.createElement('div');
    root.id = 'root';
    const pageButton = document.createElement('button');
    pageButton.textContent = 'Write';
    root.appendChild(pageButton);
    document.body.appendChild(root);
    render(<AskDialog />);
    let answer;
    await act(async() => {
      answer = ask('Write?');
    });
    expect(root).toHaveAttribute('inert');
    const cancel = screen.getByRole('button', { name: 'askCancel' });
    const yes = screen.getByRole('button', { name: 'askContinue' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(yes).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document, {
      key: 'Tab',
      shiftKey: true, 
    });
    expect(pageButton).not.toHaveFocus();
    fireEvent.click(cancel);
    expect(await answer).toBe(false);
    expect(root).not.toHaveAttribute('inert');
    root.remove();
  });

  it('should answer no when the dialog goes away with a question shown, and not block the next ones', async() => {
    const { unmount } = render(<AskDialog />);
    let answer;
    await act(async() => {
      answer = ask('Write?');
    });
    unmount();
    expect(await answer).toBe(false);
    // no dialog any more: the next question is answered no at once
    expect(await ask('Again?')).toBe(false);
  });
});

describe('no window of the browser left for a question (v45)', () => {
  it('should not call window.confirm anywhere in the app', () => {
    const fs = require('fs');
    const path = require('path');
    const files = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(dir, entry.name);
      if(entry.isDirectory() && entry.name !== '__tests__') {
        walk(full);
      } else if(/\.jsx?$/.test(entry.name) && !/setupTests/.test(entry.name)) {
        files.push(full);
      }
    });
    walk(path.join(__dirname, '../../..'));
    // window.confirm, confirm(, alert( and prompt( of the browser (audit: bare calls too)
    const browserDialog = /(window|globalThis)\.(confirm|alert|prompt)\b|(^|[^.\w])(confirm|alert|prompt)\(/m;
    const found = files.filter((file) => browserDialog.test(fs.readFileSync(file, 'utf8')));
    expect(found).toEqual([]);
  });
});
