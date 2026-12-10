// Opt-in WebP images: a .png image or atlas image under bin/images/ loads as its .webp twin,
// where the browser decodes WebP but not AVIF (AVIF -> WebP -> PNG).
// Each case imports a fresh loader module: the WebP answer is module-level (once per game).
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? (pass++, console.log('  PASS', name)) : (fail++, console.log('  FAIL', name)); };

const added = [];
let detections = 0;
let avifDetections = 0;
let decodesWebp = true;
let decodesAvif = false;
let getParams = {};

global.PIXI = {
  ExtensionType: { LoadParser: 'load-parser' },
  LoaderParserPriority: { High: 2 },
  extensions: { add: (ext) => { added.push(ext); } },
  detectWebp: { test: async () => { detections++; return decodesWebp; } },
  detectAvif: { test: async () => { avifDetections++; return decodesAvif; } },
};
global.Urso = {
  logger: { warn: () => {}, error: () => {} },
  config: { gamePath: 'g/', useBinPath: true, useWebp: true, useAvifAtlases: false },
  types: { assets: { ATLAS: 1, IMAGE: 6 } },
  helper: { parseGetParams: () => getParams },
  getInstance: () => ({ getQuality: () => 'high' }),
};

let freshCount = 0;
const freshLoader = async () => (await import(`../src/js/lib/loader.js?webp${++freshCount}`)).default;
const reset = ({ useWebp = true, useBinPath = true, decodes = true, useAvifAtlases = false, decodesAvifToo = false, params = {} } = {}) => {
  added.length = 0;
  detections = 0;
  avifDetections = 0;
  decodesWebp = decodes;
  decodesAvif = decodesAvifToo;
  getParams = params;
  Object.assign(global.Urso.config, { useWebp, useBinPath, useAvifAtlases });
};

console.log('\n[1] off by default: nothing asked, nothing changed');
{
  reset({ useWebp: false });
  const Loader = await freshLoader();
  const l = new Loader();
  check('not supported', (await l._detectWebp()) === false);
  check('the detector was not asked', detections === 0);
  check('no parser registered', added.length === 0);
  check('image keeps .png', l._getLoadPath({ type: 6, path: 'images/a.png' }) === 'g/bin/images/high/a.png');
}

console.log('\n[2] opted in and decoded: asked once, parser registered once, images go to .webp');
{
  reset();
  const Loader = await freshLoader();
  const l = new Loader();
  await Promise.all([l._detectWebp(), new Loader()._detectWebp(), new Loader()._detectWebp()]);
  check('supported', (await l._detectWebp()) === true);
  check('the detector ran once per game', detections === 1);
  check('the atlas image parser registered once', added.length === 1 && added[0].name === 'ursoWebpAtlasImage');
  check('png image goes to its .webp twin', l._getLoadPath({ type: 6, path: 'images/sub/a.png' }) === 'g/bin/images/high/sub/a.webp');
  check('jpg image unchanged', l._getLoadPath({ type: 6, path: 'images/a.jpg' }) === 'g/bin/images/high/a.jpg');
  check('atlas json path unchanged', l._getLoadPath({ type: 1, path: 'images/atlas.json' }) === 'g/bin/images/high/atlas.json');
  check('png outside images/ unchanged', l._getLoadPath({ type: 6, path: 'ui/a.png' }) === 'g/bin/ui/a.png');
}

console.log('\n[3] the atlas image parser swaps only a .png image of an atlas under bin/images/');
{
  const parser = added[0];
  const atlas = { frames: { a: {} }, meta: { image: 'atlas-0.png', scale: '0.5' } };
  const binSrc = { src: 'g/bin/images/high/atlas-0.json' };
  check('extension is a high-priority load parser',
    parser.extension.type === 'load-parser' && parser.extension.priority === 2);
  check('atlas with a .png image under bin/images/', (await parser.testParse(atlas, binSrc)) === true);
  check('atlas with a .jpg image skipped', (await parser.testParse({ ...atlas, meta: { image: 'a.jpg' } }, binSrc)) === false);
  check('atlas outside bin/images/ skipped', (await parser.testParse(atlas, { src: 'assets/images/atlas-0.json' })) === false);
  check('plain json skipped', (await parser.testParse({ a: 1 }, binSrc)) === false);
  const parsed = await parser.parse(atlas);
  check('meta.image becomes .webp', parsed.meta.image === 'atlas-0.webp');
  check('other meta kept', parsed.meta.scale === '0.5' && parsed.frames === atlas.frames);
  check('the source json not mutated', atlas.meta.image === 'atlas-0.png');
}

console.log('\n[4] ?webp=0 turns it off for a session');
{
  reset({ params: { webp: '0' } });
  const Loader = await freshLoader();
  check('not supported', (await new Loader()._detectWebp()) === false);
  check('the detector was not asked', detections === 0);
  check('no parser registered', added.length === 0);
}

console.log('\n[5] a browser without WebP keeps the .png');
{
  reset({ decodes: false });
  const Loader = await freshLoader();
  const l = new Loader();
  check('not supported', (await l._detectWebp()) === false);
  check('no parser registered', added.length === 0);
  check('image keeps .png', l._getLoadPath({ type: 6, path: 'images/a.png' }) === 'g/bin/images/high/a.png');
}

console.log('\n[6] assets/ (no bin/) never asks');
{
  reset({ useBinPath: false });
  const Loader = await freshLoader();
  check('not supported', (await new Loader()._detectWebp()) === false);
  check('the detector was not asked', detections === 0);
}

console.log('\n[7] AVIF -> WebP -> PNG: AVIF wins where decoded, WebP is not even asked');
{
  reset({ useAvifAtlases: true, decodesAvifToo: true });
  const Loader = await freshLoader();
  const l = new Loader();
  await l._prepareBinBundles();
  check('AVIF asked', avifDetections === 1);
  check('WebP not asked', detections === 0);
  check('no WebP parser registered', added.length === 0);
  check('png image goes to avif/', l._getLoadPath({ type: 6, path: 'images/a.png' }) === 'g/bin/images/high/avif/a.avif');
  check('atlas goes to avif/', l._getLoadPath({ type: 1, path: 'images/atlas.json' }) === 'g/bin/images/high/avif/atlas.json');
}

console.log('\n[8] AVIF -> WebP -> PNG: no AVIF, WebP decoded');
{
  reset({ useAvifAtlases: true, decodesAvifToo: false });
  const Loader = await freshLoader();
  const l = new Loader();
  await l._prepareBinBundles();
  check('AVIF asked first', avifDetections === 1);
  check('then WebP asked', detections === 1);
  check('WebP parser registered', added.length === 1);
  check('png image goes to .webp', l._getLoadPath({ type: 6, path: 'images/a.png' }) === 'g/bin/images/high/a.webp');
  check('atlas json stays in place', l._getLoadPath({ type: 1, path: 'images/atlas.json' }) === 'g/bin/images/high/atlas.json');
}

console.log('\n[9] AVIF -> WebP -> PNG: neither decoded');
{
  reset({ useAvifAtlases: true, decodesAvifToo: false, decodes: false });
  const Loader = await freshLoader();
  const l = new Loader();
  await l._prepareBinBundles();
  check('png image stays .png', l._getLoadPath({ type: 6, path: 'images/a.png' }) === 'g/bin/images/high/a.png');
  check('no parser registered', added.length === 0);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
