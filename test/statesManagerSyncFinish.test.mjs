// An action without a run implementation finishes asynchronously, like one with it: a synchronous finish inside
// Race/All's start loop re-ran an action, hung the composite and left the action stuck as running.
import FunctionsStorage from '../src/js/modules/statesManager/functionsStorage.js';

let pass = 0, fail = 0;
const check = (name, cond) => { cond ? (pass++, console.log('  PASS', name)) : (fail++, console.log('  FAIL', name)); };

const runs = new FunctionsStorage();
const terminations = new FunctionsStorage();
const guards = {};
const starts = {};
const errors = [];

global.log = () => {};
global.Urso = {
  events: { MODULES_STATES_MANAGER_ACTION_START: 'start', MODULES_STATES_MANAGER_ACTION_FINISH: 'finish' },
  time: { get: () => 0 },
  logger: { warn: () => {}, error: (...args) => { errors.push(args.join(' ')); } },
  statesManager: {
    runAction: (key, onFinish) => runs.runAndCallbackOnFinish(key, onFinish),
    terminateAction: (key) => terminations.run(key),
  },
};

const { default: Action } = await import('../src/js/modules/statesManager/action.js');
const { default: Race } = await import('../src/js/modules/statesManager/race.js');
const { default: All } = await import('../src/js/modules/statesManager/all.js');

const actionsController = { checkActionGuard: (key) => guards[key] !== false };
Action.prototype.getInstance = () => actionsController;
Action.prototype.emit = function (event) { if (event === 'start') starts[this.name] = (starts[this.name] || 0) + 1; };
const helper = { getActionByConfig: (config) => new Action(config.action) };
Race.prototype.getInstance = () => helper;
All.prototype.getInstance = () => helper;

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const reset = () => {
  for (const key of ['A', 'B']) {
    delete runs._functions[key];
    delete terminations._functions[key];
    delete guards[key];
    delete starts[key];
  }
  errors.length = 0;
};

const runComposite = async (Composite) => {
  const composite = new Composite([{ action: 'A' }, { action: 'B' }]);
  let finished = false;
  composite.run(() => { finished = true; });
  await flush();
  return { finished, B: composite._actions[1] };
};

console.log('\n[1] an action without implementation reports its finish asynchronously');
{
  const storage = new FunctionsStorage();
  let called = false;
  storage.runAndCallbackOnFinish('empty', () => { called = true; });
  check('not called synchronously', called === false);
  await flush();
  check('called afterwards', called === true);
}

console.log('\n[2] race [A without implementation, B without implementation]: B starts once');
{
  reset();
  const { finished, B } = await runComposite(Race);
  check('race finished', finished);
  check('B started once', starts.B === 1);
  check('B is not left running', B._running === false);
}

console.log('\n[3] race [A without implementation, B resolving synchronously]: race finishes, B is clean');
{
  reset();
  runs.add('B', (resolve) => resolve());
  const { finished, B } = await runComposite(Race);
  check('race finished', finished);
  check('B started once', starts.B === 1);
  check('B is not left running', B._running === false);
  check('B is not left terminating', B._terminating === false);
  check('no "already finished" error', errors.length === 0);
}

console.log('\n[4] race [A without implementation, B async finished by its terminate]: race finishes');
{
  reset();
  let resolveB = null;
  runs.add('B', (resolve) => { resolveB = resolve; });
  terminations.add('B', () => resolveB());
  const { finished, B } = await runComposite(Race);
  check('race finished', finished);
  check('B is not left running', B._running === false);
  check('no "already finished" error', errors.length === 0);
}

console.log('\n[5] all [A without implementation, B blocked by its guard]: all finishes');
{
  reset();
  guards.B = false;
  const { finished } = await runComposite(All);
  check('all finished', finished);
  check('B never started', starts.B === undefined);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
