// TrueGlide (v45, audit du protocole hors ligne) : questions dans la fenêtre du
// logiciel (AskDialog), à la place de la fenêtre « confirm » du navigateur, où
// « OK » est le bouton par défaut. Une seule question à la fois ; sans fenêtre
// pour la poser, la réponse est non.

let handler = null;
let chain = Promise.resolve();

/**
 * The dialog registers here; null when it is not shown (the answer is then no).
 *
 * @param {Function|null} show (text, info) => Promise<boolean>
 */
function setAskHandler(show) {
  handler = show;
}

function queued(run) {
  const next = chain.then(run, run);
  chain = next.catch(() => undefined);

  return next;
}

/**
 * Asks the pilot. True only when the accept button is clicked; Cancel, Escape,
 * a click beside the dialog, or no dialog at all: false.
 *
 * @param {string} text shown as text, never as HTML
 * @returns {Promise<boolean>}
 */
function ask(text) {
  return queued(async() => {
    if(!handler) {
      return false;
    }

    try {
      return (await handler(String(text), false)) === true;
    } catch(e) {
      return false;
    }
  });
}

export {
  ask,
  setAskHandler,
};
