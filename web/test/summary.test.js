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
