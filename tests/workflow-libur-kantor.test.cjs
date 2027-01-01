'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadWorkflowModule(curYM, daysMap) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'workflow.js'), 'utf8');
  const store = {};
  store['calm_workflow_payroll_' + curYM] = JSON.stringify({
    mapsBefore: 1268,
    mapsAfter: 1269,
    bonusUnitCount: 0,
    bonusBon: 0,
    bonusAngsuran: 0,
    disciplineTier: 'auto',
    days: daysMap || {}
  });

  const noop = () => {};
  const mockEl = () => ({
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    readOnly: false,
    tabIndex: 0,
    style: {},
    dataset: {},
    firstChild: null,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    addEventListener: noop,
    appendChild: noop,
    removeChild: noop,
    querySelector: () => null,
    querySelectorAll: () => []
  });

  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
      key: (i) => Object.keys(store)[i] || null,
      get length() { return Object.keys(store).length; }
    },
    document: {
      readyState: 'loading',
      activeElement: null,
      body: { appendChild: noop, classList: { add: noop, remove: noop, toggle: noop } },
      getElementById: () => mockEl(),
      querySelector: () => mockEl(),
      querySelectorAll: () => [],
      createElement: () => mockEl(),
      addEventListener: noop
    },
    navigator: { onLine: true, clipboard: { writeText: () => Promise.resolve() } },
    location: { origin: 'https://example.test', href: 'https://example.test/', search: '', pathname: '/' },
    URLSearchParams,
    addEventListener: noop,
    removeEventListener: noop,
    fetch: () => Promise.reject(new Error('offline')),
    App: { toast: noop, go: noop, sheet: noop, closeSheet: noop },
    TG: { haptic: noop, isTelegram: false }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(code, sandbox, { filename: 'workflow.js' });
  // Trigger init-like load on curYM
  if (sandbox.WorkflowUI && typeof sandbox.WorkflowUI.init === 'function') {
    // Patch today date via month picker helper if available
    sandbox.WorkflowUI.init();
  }
  return sandbox;
}

function makeDays(ym, spec) {
  const days = {};
  for (const [dayNum, val] of Object.entries(spec)) {
    const k = `${ym}-${String(dayNum).padStart(2, '0')}`;
    if (typeof val === 'string') {
      days[k] = { status: val, time: val === 'masuk' ? '09:00' : (val === 'terlambat' ? '09:20' : ''), lateMin: val === 'terlambat' ? 20 : 0 };
    } else {
      days[k] = val;
    }
  }
  return days;
}

test('libur_kantor tidak dihitung libur pribadi, tidak dapat gaji harian, dan tier FULL tetap aktif bila 27 hadir', () => {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const spec = {};
  for (let d = 1; d <= 27; d++) spec[d] = 'masuk';
  spec[28] = 'libur_kantor';
  spec[29] = 'libur_kantor';

  const sb = loadWorkflowModule(ym, makeDays(ym, spec));
  const sum = sb.WorkflowUI.calculateSummary();

  assert.equal(sum.countHadir, 27);
  assert.equal(sum.countLibur, 0);
  assert.equal(sum.countLiburKantor, 2);
  assert.equal(sum.countTerlambat, 0);
  assert.equal(sum.gajiHarian, 27 * 135000);
  assert.equal(sum.tunjanganSyarat, true);
  assert.equal(sum.tierPossible.full_clean, true);
  assert.equal(sum.rateDisiplinPerHari, 15000);
  assert.equal(sum.tunjanganDisiplin, 27 * 15000);
  assert.equal(sum.dendaTerlambat, 0);
  assert.equal(sum.potonganJam, 0);
});

test('libur pribadi (libur) tetap menggagalkan tier FULL meskipun hadir >= 27', () => {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const spec = {};
  for (let d = 1; d <= 27; d++) spec[d] = 'masuk';
  spec[28] = 'libur';

  const sb = loadWorkflowModule(ym, makeDays(ym, spec));
  const sum = sb.WorkflowUI.calculateSummary();

  assert.equal(sum.countHadir, 27);
  assert.equal(sum.countLibur, 1);
  assert.equal(sum.countLiburKantor, 0);
  assert.equal(sum.tierPossible.full_clean, false);
  assert.equal(sum.tierPossible.min_clean, true);
  assert.equal(sum.rateDisiplinPerHari, 10000);
});

test('syarat tunjangan tetap wajib 27 hari hadir (libur_kantor tidak mengurangi ambang 27 hari)', () => {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const spec = {};
  for (let d = 1; d <= 26; d++) spec[d] = 'masuk';
  spec[27] = 'libur_kantor';
  spec[28] = 'libur_kantor';

  const sb = loadWorkflowModule(ym, makeDays(ym, spec));
  const sum = sb.WorkflowUI.calculateSummary();

  assert.equal(sum.countHadir, 26);
  assert.equal(sum.countLibur, 0);
  assert.equal(sum.countLiburKantor, 2);
  assert.equal(sum.gajiHarian, 26 * 135000);
  assert.equal(sum.tunjanganSyarat, false);
  assert.equal(sum.tunjanganDisiplin, 0);
});
