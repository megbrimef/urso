// Smoke test: a spine flagged noAtlas loads in the same batch as the rest of its group, against the real assets service.
import Service from '../src/js/modules/assets/service.js';

const loaders = [];
global.Urso = {
  logger: { error: () => {}, warn: () => {} },
  events: { MODULES_ASSETS_GROUP_LOADED: 'group.loaded' },
  types: { assets: { ATLAS: 1, JSONATLAS: 8, SPINE: 10, SPINEATLAS: 11, IMAGE: 6, JSON: 7 } },
  cache: { getFile: () => undefined },
  // a fresh fake Lib.Loader per call, like the real factory (Lib.Loader is not a singleton)
  getInstance: (path) => {
    if (path !== 'Lib.Loader') return {};
    const loader = {
      added: [], progress: () => {}, starts: 0,
      addAsset(asset) { this.added.push(asset.key); },
      setOnLoadUpdate(cb) { this.progress = cb; },
      async start(cb) { this.starts++; this.progress({ progress: 100 }); await cb(); },
    };
    loaders.push(loader);
    return loader;
  },
};

let pass = 0, fail = 0;
const check = (name, cond) => { cond ? (pass++, console.log('  PASS', name)) : (fail++, console.log('  FAIL', name)); };

console.log('\n[1] a noAtlas spine goes into the group\'s one load batch, before the group is reported loaded');
{
  const s = new Service();
  const emitted = [];
  s.emit = (e, group) => emitted.push({ e, group, loadedSoFar: loaders.flatMap(l => l.added) });

  const space = { bonus: [
    { type: Urso.types.assets.IMAGE, key: 'bg', path: 'images/bg.png' },
    { type: Urso.types.assets.SPINE, key: 'hero', path: 'spine/hero.json', noAtlas: true },
    { type: Urso.types.assets.SPINE, key: 'coin', path: 'spine/coin.json' },
  ] };
  const progress = [];
  let done = false;

  await new Promise(resolve => s._loadGroupRestAssets(space, 'bonus', () => { done = true; resolve(); }, p => progress.push(p)));

  check('one loader was used', loaders.length === 1);
  check('it was started once', loaders[0].starts === 1);
  check('the noAtlas spine is in that batch', loaders[0].added.includes('hero'));
  check('with the other assets', ['bg', 'coin'].every(key => loaders[0].added.includes(key)));
  check('group loaded emitted once', emitted.length === 1 && emitted[0].e === 'group.loaded' && emitted[0].group === 'bonus');
  check('emitted after the noAtlas spine was loaded', emitted[0].loadedSoFar.includes('hero'));
  check('callback called', done);
  check('progress reached 100 only for the whole batch', progress.length === 1 && progress[0] === 100);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
