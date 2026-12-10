// An HTML asset loads through PIXI's text parser: PIXI 8 has no parser for .html and failed the whole batch.
import Loader from '../src/js/lib/loader.js';

let pass = 0, fail = 0;
const check = (name, cond) => { cond ? (pass++, console.log('  PASS', name)) : (fail++, console.log('  FAIL', name)); };

const added = [];
const stored = {};

global.PIXI = {
  Assets: {
    resolver: { hasKey: () => false, setDefaultSearchParams: () => {} },
    add: (entries) => { added.push(...entries); },
    load: async (aliases) => Object.fromEntries(aliases.map((alias) => [alias, `<p>${alias}</p>`])),
  },
};
global.Urso = {
  logger: { warn: () => {}, error: () => {} },
  config: { appVersion: 0, gamePath: '', useBinPath: false },
  types: { assets: { JSON: 7, ATLAS: 1, JSONATLAS: 8, SPINE: 10, IMAGE: 6, HTML: 11 } },
  cache: { getJsonAtlases: () => ({}), addFile: (key, data) => { stored[key] = data; }, addJson: () => {} },
  setTimeout: () => ({ kill: () => {} }),
};

console.log('\n[1] an HTML asset is loaded by the text parser, other assets keep PIXI\'s own choice');
{
  const l = new Loader();
  l.addAsset({ type: 11, key: 'rules', path: 'html/rules.html' });
  l.addAsset({ type: 7, key: 'config', path: 'configs/config.json' });
  let done = false;
  await l.start(() => { done = true; });
  const html = added.find((e) => e.alias === 'rules');
  const json = added.find((e) => e.alias === 'config');
  check('the batch completed', done);
  check('html goes to the text parser', html && html.parser === 'text');
  check('json gets no forced parser', json && json.parser === undefined);
  check('the html text is stored as a file', stored.rules === '<p>rules</p>');
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
