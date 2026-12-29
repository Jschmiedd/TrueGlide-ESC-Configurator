/*
 * Jest-dom adds custom jest matchers for asserting on DOM nodes.
 * allows you to do things like:
 * expect(element).toHaveTextContent(/react/i)
 * learn more: https://github.com/testing-library/jest-dom
 */
import '@testing-library/jest-dom';

/*
 * TrueGlide (v45): the questions go through the window of the app (utils/Ask,
 * AskDialog). The tests of the screens answer them as before, through
 * window.confirm; the dialog itself is tested on its own (AskDialog tests).
 */
jest.mock('./utils/Ask', () => ({
  ask: (text) => Promise.resolve(typeof globalThis.confirm === 'function' ? Boolean(globalThis.confirm(text)) : false),
  setAskHandler: () => {},
}));
