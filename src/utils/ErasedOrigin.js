/**
 * TrueGlide v46 (N2) : remise des réglages d'un ESC SiLabs effacé dans une
 * nouvelle connexion, avec les octets gardés à la récolte ou dans le fichier de
 * sauvegarde. Le firmware de l'ESC n'est jamais touché. Dans le doute, rien.
 */
import Convert from './helpers/Convert';
import { sha256 } from './FirmwareIntegrity';
import { getSource } from './helpers/General';
import {
  isErased, isFlashFailed, 
} from './helpers/Settings';
import {
  isSameEscIdentity, isSameValue, 
} from './SettingsBackup';

// Nom du processeur écrit dans les réglages, pour chaque signature lue
const MCU_TAGS = {
  0xE8B1: '#BLHELI$EFM8B10#',
  0xE8B2: '#BLHELI$EFM8B21#',
  0xE8B5: '#BLHELI$EFM8B51#',
};

const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const fromHex = (text) => Uint8Array.from(text.match(/../g) || [], (byte) => parseInt(byte, 16));

/**
 * Les octets de la page des réglages, à garder avec les réglages : ceux que
 * tient l'ESC avec ces réglages. Rien pour un ESC AM32 (remettre sa page
 * remettrait aussi la marque « firmware complet »).
 *
 * @param {object} esc
 * @returns {object|null}
 */
function getRawPage(esc) {
  if(!esc.isSiLabs || !esc.meta || !esc.settingsArray || isErased(esc) || isFlashFailed(esc)) {
    return null;
  }

  const source = getSource(esc.firmwareName);
  if(!source || esc.settingsArray.length !== source.getLayoutSize()) {
    return null;
  }

  try {
    return {
      bytes: toHex(Convert.objectToSettingsArray(
        esc.settings,
        source.getLayout(),
        source.getLayoutSize(),
        esc.settingsArray
      )),
      interfaceMode: esc.meta.interfaceMode,
      signature: esc.meta.signature,
    };
  } catch(e) {
    return null;
  }
}

/**
 * Empreinte de la carte de vol pour les fichiers, qui se partagent : son
 * identifiant n'y est jamais. Null si le navigateur ne sait pas la calculer.
 *
 * @param {string} uid
 * @returns {Promise<string|null>}
 */
async function getBoardPrint(uid) {
  try {
    return await sha256(`TrueGlide-ESC carte de vol 1:${uid}`);
  } catch(e) {
    return null;
  }
}

/**
 * La sauvegarde avec les octets de chaque ESC qui en a, et l'empreinte de la
 * carte de vol (board) où elle est faite, si elle est connue.
 */
function withRawPages(backup, individual, board = null) {
  const escs = backup.escs.map((saved) => {
    const esc = individual.find((item) => item && item.index === saved.index);
    const raw = esc ? getRawPage(esc) : null;

    return raw ? {
      ...saved,
      raw,
    } : saved;
  });

  return {
    ...backup,
    ...(board ? { board } : {}),
    escs,
  };
}

/**
 * L'ESC gardé, prêt à être remis, ou null si ses octets ne sont pas sûrs :
 * bonne longueur, modèle connu, processeur d'accord avec la signature, et les
 * mêmes réglages que ceux gardés en clair.
 */
function readRawPage(saved) {
  const { raw } = saved;
  const source = getSource(saved.firmwareName);
  if(!source || typeof raw.bytes !== 'string' || !/^([0-9a-f]{2})+$/.test(raw.bytes)) {
    return null;
  }

  const bytes = fromHex(raw.bytes);
  const layoutSize = source.getLayoutSize();
  if(bytes.length !== layoutSize) {
    return null;
  }

  const settings = Convert.arrayToSettingsObject(bytes, source.getLayout());
  if(!source.isValidLayout(settings.LAYOUT) || !MCU_TAGS[raw.signature] || settings.MCU !== MCU_TAGS[raw.signature] ||
    !Object.keys(settings).every((name) => isSameValue(settings[name], saved.settings[name]))) {
    return null;
  }

  return {
    displayName: saved.displayName,
    firmwareName: saved.firmwareName,
    index: saved.index,
    isSiLabs: true,
    layoutRevision: saved.layoutRevision,
    layoutSize,
    meta: {
      interfaceMode: raw.interfaceMode,
      signature: raw.signature,
    },
    settings,
    settingsArray: Array.from(bytes),
  };
}

/**
 * Les octets gardés pour cet ESC effacé, ou la raison du refus.
 *
 * @param {object} erased ESC lu, effacé
 * @param {object} kept { backup, sameBoard, flashed } : récolte ou fichier,
 * fait avec cette carte de vol ou non, dates des flashs connus par ESC
 * @param {object} now { connected, individual } : la connexion en cours
 * @returns {object} { origin } ou { reason }
 */
function getKeptOrigin(erased, kept, now) {
  const refuse = (reason) => ({ reason });
  if(!erased.isSiLabs || !erased.meta) {
    return refuse('type');
  }

  const saved = kept && kept.backup ? kept.backup.escs.find((esc) => esc.index === erased.index) : null;
  if(!saved || !saved.raw) {
    return refuse('noBytes');
  }

  if(!kept.sameBoard) {
    return refuse('board');
  }

  const { escs } = kept.backup;
  if(now.individual.length !== now.connected || escs.length !== now.connected || kept.backup.count !== now.connected) {
    return refuse('count');
  }

  const flashed = kept.flashed ? kept.flashed[erased.index] : null;
  if(flashed && !(kept.backup.date > flashed)) {
    return refuse('flashed');
  }

  if(saved.raw.signature !== erased.meta.signature || saved.raw.interfaceMode !== erased.meta.interfaceMode) {
    return refuse('mcu');
  }

  const isKnown = (esc) => !isErased(esc) && isSameEscIdentity(escs.find((item) => item.index === esc.index), esc);
  if(!now.individual.every((esc) => esc.index === erased.index || isKnown(esc))) {
    return refuse('others');
  }

  const origin = readRawPage(saved);
  // ESC redémarré : son firmware a réécrit sa version ; une autre = flashé
  // depuis. Page vide : 255 partout
  const revisions = ['MAIN_REVISION', 'SUB_REVISION', 'LAYOUT_REVISION'];
  const isBlank = revisions.every((name) => erased.settings[name] === 0xFF);
  if(origin && !isBlank && !revisions.every((name) => isSameValue(erased.settings[name], origin.settings[name]))) {
    return refuse('flashed');
  }

  return origin ? { origin } : refuse('invalid');
}

export {
  getBoardPrint,
  getKeptOrigin,
  getRawPage,
  withRawPages,
};
