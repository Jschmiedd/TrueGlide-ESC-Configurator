/**
 * v46 (m1) : le journal lit log.json, les questions common.json. Une clé rangée
 * dans le mauvais fichier s'affiche telle quelle.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../..');

function listSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if(entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : listSources(file);
    }

    return /\.jsx?$/.test(entry.name) ? [fs.readFileSync(file, 'utf8')] : [];
  });
}

// Clés écrites en toutes lettres dans le premier argument de ces appels, les
// deux branches d'un « a ? 'x' : 'y' » comprises
function findKeys(source, call) {
  return [...source.matchAll(call)].flatMap((found) => {
    const rest = source.slice(found.index + found[0].length);
    const argument = rest.match(/^(?:'[^']*'|[^,{'])*/)[0].split('\n')[0];
    const branches = argument.includes('?') ? argument.slice(argument.indexOf('?')) : argument;
    if(!argument.includes('?') && !/^'/.test(argument)) {
      return [];
    }

    return [...branches.matchAll(/'([A-Za-z0-9]+)'/g)].map((key) => key[1]);
  });
}

const sources = listSources(SRC);
const read = (lang, file) => JSON.parse(fs.readFileSync(path.join(SRC, `translations/${lang}/${file}.json`), 'utf8'));

describe('clés de traduction', () => {
  const logKeys = sources.flatMap((source) => [
    ...findKeys(source, /addLogMessage\(/g),
    ...findKeys(source, /\bmessage: (?=')/g),
    ...findKeys(source, /\bmessage = (?=')/g),
  ]);
  // Les réglages de l'application ont leur propre fichier de textes
  const commonKeys = sources.filter((source) => !source.includes("useTranslation('settings')")).flatMap((source) => [
    ...findKeys(source, /this\.translate\(/g),
    ...findKeys(source, /confirmAction\(/g),
    ...findKeys(source, /\bt\(/g),
  ]);

  it.each(['fr', 'en'])('le journal trouve toutes ses clés dans log.json (%s)', (lang) => {
    expect(logKeys.length).toBeGreaterThan(100);
    const texts = read(lang, 'log');
    expect([...new Set(logKeys)].filter((key) => texts[key] === undefined)).toEqual([]);
  });

  it.each(['fr', 'en'])('l\'écran et les questions trouvent les leurs dans common.json (%s)', (lang) => {
    expect(commonKeys.length).toBeGreaterThan(100);
    const texts = read(lang, 'common');
    expect([...new Set(commonKeys)].filter((key) => texts[key] === undefined)).toEqual([]);
  });

  it('chaque texte anglais existe en français', () => {
    ['log', 'common'].forEach((file) => {
      const fr = read('fr', file);
      expect(Object.keys(read('en', file)).filter((key) => fr[key] === undefined)).toEqual([]);
    });
  });
});
