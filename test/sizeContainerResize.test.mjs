// The size container (Urso.config.sizeContainerSelector) is watched: when its size changes while the window keeps its
// own (a host page's side panel), the scene resizes through the browser events as on a window resize; a callback with
// the size unchanged (the observer's first one) does nothing; another element found later is watched instead.
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? (pass++, console.log('  PASS', name)) : (fail++, console.log('  FAIL', name)); };

const observers = [];
global.ResizeObserver = class {
  constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this); }
  observe(target) { this.targets.push(target); }
  disconnect() { this.disconnected = true; }
  fire() { this.callback([]); }
};

let resizes = 0;
const element = (width, height) => ({ offsetWidth: width, offsetHeight: height });
let container = element(1600, 900);
global.document = { querySelector: () => container };
global.window = { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1 };
global.Urso = { config: { sizeContainerSelector: '.game-container' }, browserEvents: { resizeHandler: () => { resizes++; } } };

const { default: Resolutions } = await import('../src/js/modules/scenes/resolutions.js');
const resolutions = Object.create(Resolutions.prototype);
Object.assign(resolutions, { _sizeContainer: null, _sizeContainerObserver: null, _sizeContainerSize: null });

const size = resolutions._getWindowSize();
check('the size is the container\'s', size.width === 1600 && size.height === 900);
check('the container is observed', observers.length === 1 && observers[0].targets[0] === container);

resolutions._getWindowSize();
check('observed once', observers.length === 1);

observers[0].fire();
check('the first callback (size unchanged) does not resize', resizes === 0);

container.offsetWidth = 1350;
observers[0].fire();
check('a narrower container resizes the scene', resizes === 1);

observers[0].fire();
check('the same size again does not', resizes === 1);

const first = observers[0];
container = element(800, 600);
resolutions._getWindowSize();
check('another container: the old observer disconnected', first.disconnected);
check('another container: it is observed', observers.length === 2 && observers[1].targets[0] === container);

container = null;
const windowSize = resolutions._getWindowSize();
check('no container: the window\'s size', windowSize.width === 1920 && windowSize.height === 1080);
check('no container: nothing observed', observers[1].disconnected && resolutions._sizeContainer === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
