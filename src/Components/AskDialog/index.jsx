// TrueGlide (v45, audit du protocole hors ligne) : the question asked before
// anything is written. « Cancel » has the focus; Escape and a click beside the
// dialog mean Cancel. The text is shown as text, never as HTML. While it is
// shown, the page behind is inert: Tab stays in the dialog, no other button
// can be reached (audit D2). Gone with a question shown: the answer is no
// (audit D4).
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';

import { setAskHandler } from '../../utils/Ask';

import './style.scss';

function AskDialog() {
  const { t } = useTranslation('common');
  const [question, setQuestion] = useState(null);
  const pending = useRef(null);
  const cancelRef = useRef(null);
  const yesRef = useRef(null);

  const answer = useCallback((value) => {
    const current = pending.current;
    pending.current = null;
    setQuestion(null);
    if(current) {
      current.resolve(value);
    }
  }, []);

  useEffect(() => {
    setAskHandler((text) => new Promise((resolve) => {
      const next = {
        resolve,
        text,
      };
      pending.current = next;
      setQuestion(next);
    }));

    return () => {
      setAskHandler(null);
      // The dialog is gone: a question still shown is answered no
      if(pending.current) {
        pending.current.resolve(false);
        pending.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if(!question) {
      return undefined;
    }

    // The page behind can not be used while the question is shown
    const root = document.getElementById('root');
    if(root) {
      root.setAttribute('inert', '');
      root.setAttribute('aria-hidden', 'true');
    }

    if(cancelRef.current) {
      cancelRef.current.focus();
    }

    const onKey = (e) => {
      if(e.key === 'Escape') {
        e.preventDefault();
        answer(false);
      } else if(e.key === 'Tab') {
        // Tab goes from one button of the dialog to the other, never out
        e.preventDefault();
        const next = document.activeElement === cancelRef.current ? yesRef.current : cancelRef.current;
        if(next) {
          next.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      if(root) {
        root.removeAttribute('inert');
        root.removeAttribute('aria-hidden');
      }
    };
  }, [answer, question]);

  const handleNo = useCallback(() => answer(false), [answer]);
  const handleYes = useCallback(() => answer(true), [answer]);

  if(!question) {
    return null;
  }

  return ReactDOM.createPortal(
    <div className="ask-dialog">
      <div
        className="ask-dialog__backdrop"
        data-testid="ask-backdrop"
        onClick={handleNo}
      />

      <div
        aria-modal="true"
        className="ask-dialog__box"
        role="dialog"
      >
        <p className="ask-dialog__text">
          {question.text}
        </p>

        <div className="ask-dialog__buttons">
          <button
            onClick={handleNo}
            ref={cancelRef}
            type="button"
          >
            {t('askCancel')}
          </button>

          <button
            className="ask-dialog__yes"
            onClick={handleYes}
            ref={yesRef}
            type="button"
          >
            {t('askContinue')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default AskDialog;
