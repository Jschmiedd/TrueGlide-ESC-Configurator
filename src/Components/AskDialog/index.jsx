// TrueGlide (v45, audit du protocole hors ligne) : the question asked before
// anything is written. « Cancel » has the focus; Escape and a click beside the
// dialog mean Cancel. The text is shown as text, never as HTML.
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { setAskHandler } from '../../utils/Ask';

import './style.scss';

function AskDialog() {
  const { t } = useTranslation('common');
  const [question, setQuestion] = useState(null);
  const cancelRef = useRef(null);

  useEffect(() => {
    setAskHandler((text) => new Promise((resolve) => {
      setQuestion({
        resolve,
        text,
      });
    }));

    return () => setAskHandler(null);
  }, []);

  useEffect(() => {
    if(!question) {
      return undefined;
    }

    if(cancelRef.current) {
      cancelRef.current.focus();
    }

    // Escape means Cancel, wherever the focus is
    const onKey = (e) => {
      if(e.key === 'Escape') {
        setQuestion(null);
        question.resolve(false);
      }
    };
    document.addEventListener('keydown', onKey);

    return () => document.removeEventListener('keydown', onKey);
  }, [question]);

  const handleNo = useCallback(() => {
    setQuestion(null);
    question.resolve(false);
  }, [question]);
  const handleYes = useCallback(() => {
    setQuestion(null);
    question.resolve(true);
  }, [question]);

  if(!question) {
    return null;
  }

  return (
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
            type="button"
          >
            {t('askContinue')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default AskDialog;
