// The summary the page builds from reports: what is compared, and what is said about it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { APRF, rep, file, load, read } = require('./helpers.js');

const NOTHING_COMPARED = 'Nothing to compare: no two reports in a row carry an inbox, unwanted or negative count.';

for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
  test('a count named ' + name + ' is not one of the watched counts', async () => {
    const day = (n, v) => rep(n, [{ classification: JSON.parse('{"' + name + '": ' + v + '}') }]);
    const loaded = await load(file('r.json', [day(0, 100), day(1, 900)]));
    const [s] = APRF.streams(loaded.reports);
    assert.deepEqual(s.columns, [['classification', name]]);
    assert.deepEqual(s.changes, []);
    // Not an all-clear: the page shows "Steady" only when notCompared is null
    assert.equal(s.notCompared, NOTHING_COMPARED);
    assert.equal(APRF.toDict(loaded).streams[0].not_compared, NOTHING_COMPARED);
  });
}

test('a stream that does carry a watched count is compared', async () => {
  const doc = await read(file('r.json', [rep(0), rep(1)]));
  assert.equal(doc.streams[0].not_compared, null);
});

// Section 5.2.1: version lets the provider mark a deviation from previous versions. A field
// that appears or goes missing is not that, and has its own warning.
test('a version that appears or goes missing is not called a version change', async () => {
  const CHANGED = 'Report version changed from 1 to 2 on 2026-10-04: the provider may have changed what a category counts.';
  const cases = [
    [[null, '1'], ['Reports carry a version from 2026-10-02: 1.']],
    [['1', null], ['Report version is missing on 2026-10-02.']],
    [['1', null, '1'], ['Report version is missing on 2026-10-02.']],
    [['1', null, null, '2'], ['Report version is missing on 2026-10-02.', CHANGED]],
    [['1', '1', '1', '2'], [CHANGED]],
    [[null, null], []],
  ];
  for (const [versions, notes] of cases) {
    const doc = await read(file('r.json', versions.map((v, i) => rep(i, undefined, { version: v }))));
    assert.deepEqual(doc.streams[0].notes, notes, JSON.stringify(versions));
  }
});

// Section 5.2.2 lets a generator leave classification or engagement out of a segment
const seg = (name, inbox) => Object.assign({ segment: [name], engagement: { negative: 0 } }, inbox === null ? {} : { classification: { inbox, unwanted: 0 } });

test('a segment that leaves a count out is not summed as zero', async () => {
  const loaded = await load(file('r.json', [
    rep(0, [seg('A', 1000), seg('B', 1000), seg('C', 1000)]),
    rep(1, [seg('A', 1000), seg('B', null), seg('C', null)])]));
  const [s] = APRF.streams(loaded.reports);
  assert.deepEqual(s.changes, []);
  // Day two carries inbox for one segment of three, so it has no comparable sum
  assert.deepEqual(s.trend(0), [[0, 3000]]);
  assert.equal(s.notCompared, null);
});

test('a segment that never carries a count, or is absent that day, does not hide the day', async () => {
  let loaded = await load(file('r.json', [rep(0, [seg('A', 1000), seg('B', null)]), rep(1, [seg('A', 400), seg('B', null)])]));
  let [s] = APRF.streams(loaded.reports);
  assert.deepEqual(s.trend(0), [[0, 1000], [1, 400]]);
  assert.deepEqual(s.changes, ['inbox fell from 1,000 on 2026-10-01 to 400 on 2026-10-02.']);
  loaded = await load(file('r.json', [rep(0, [seg('A', 1000), seg('B', 1000)]), rep(1, [seg('A', 1000)])]));
  [s] = APRF.streams(loaded.reports);
  assert.deepEqual(s.trend(0), [[0, 2000], [1, 1000]]);
});
