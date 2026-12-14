// ui/app.js, run against a stand-in for the browser (dom.js): what the page shows after a
// read, and what it sends.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rep } = require('./helpers.js');
const { page } = require('./dom.js');

const charts = (p) => p.$('results').all((el) => el.tagName === 'figure');
const byName = (p, name) => charts(p).find((f) => f.kids[0].textContent === name);

// Ten daily reports; inbox and unwanted are carried on the first three days only
const stopped = () => [5000, 4000, 3000].map((inbox, d) => rep(d, [{ classification: { inbox, unwanted: 100 }, engagement: { negative: 100 } }]))
  .concat([3, 4, 5, 6, 7, 8, 9].map((d) => rep(d, [{ engagement: { negative: 100 } }])));

test('a count that stopped being reported is dated with the day it was last reported', async () => {
  const p = page();
  await p.paste(JSON.stringify(stopped()));
  const inbox = byName(p, 'inbox');
  assert.equal(inbox.kids[1].textContent, '3,000 last reported Oct 3');
  const svg = inbox.all((el) => el.tagName === 'svg')[0];
  assert.match(svg.attrs['aria-label'], /^inbox per day from Oct 1 to Oct 10, 2026\. Last reported 3,000 on Oct 3, 2026\./);
  // The line ends at day 3 of 10, two ninths of the way across, not at the right edge
  const line = svg.all((el) => el.attrs.class === 'line')[0].attrs.d;
  assert.equal(line.split(/[ML]/).pop().split(',')[0], (34 + (2 / 9) * 258).toFixed(1));
  // A count on 3 of 10 reports has no "daily" range
  assert.equal(byName(p, 'unwanted').kids[2].textContent, 'Range 100 to 100, on 3 of 10 reports');
  // A count every report carries reads as before
  const negative = byName(p, 'negative');
  assert.equal(negative.kids[1].textContent, '100 on Oct 10');
  assert.equal(negative.kids[2].textContent, 'Daily range 100 to 100');
  assert.match(negative.all((el) => el.tagName === 'svg')[0].attrs['aria-label'], /Latest 100 on Oct 10, 2026\./);
});

test('the tip tells a day with no count from a day with no report', async () => {
  const p = page();
  // Six days with a gap on day 3; only the last day carries inbox
  const days = [0, 1, 3, 4].map((d) => rep(d, [{ engagement: { negative: 1 } }])).concat([rep(5, [{ classification: { inbox: 700 } }])]);
  await p.paste(JSON.stringify(days));
  const inbox = byName(p, 'inbox');
  const svg = inbox.all((el) => el.tagName === 'svg')[0];
  const tip = inbox.kids.find((k) => k.attrs && k.attrs.class === 'tip') || inbox.all((el) => el.className === 'tip')[0];
  // The chart is 300 wide here and the plot runs from 34 to 292
  const at = (day) => { svg.fire('pointermove', { clientX: 34 + (day / 5) * 258 }); return tip.kids.map((k) => k.textContent); };
  assert.deepEqual(at(5), ['700', 'Oct 6, 2026']);
  assert.deepEqual(at(0), ['no count', 'Oct 1, 2026']);
  assert.deepEqual(at(2), ['no report', 'Oct 3, 2026']);
  // The one point sits on its own day, at the right edge, not in the middle
  const dot = svg.all((el) => el.attrs.class === 'dot' && el.attrs.r === '3.5')[0];
  assert.equal(Number(dot.attrs.cx), 292);
});

test('a single report still draws its one point in the middle', async () => {
  const p = page();
  await p.paste(JSON.stringify(rep(0)));
  const inbox = byName(p, 'inbox');
  assert.equal(inbox.kids[1].textContent, '1,000 on Oct 1');
  assert.equal(inbox.kids[2].textContent, 'One day so far');
  const dot = inbox.all((el) => el.attrs.class === 'dot' && el.attrs.r === '3.5')[0];
  assert.equal(Number(dot.attrs.cx), 34 + 258 / 2);
});

test('a count no day has from every segment gets a line, not a chart', async () => {
  const p = page();
  const seg = (name, inbox) => Object.assign({ segment: [name], engagement: { negative: 1 } }, inbox ? { classification: { inbox } } : {});
  await p.paste(JSON.stringify([rep(0, [seg('A', 10), seg('B')]), rep(1, [seg('A'), seg('B', 20)])]));
  const inbox = byName(p, 'inbox');
  assert.equal(inbox.kids[1].textContent, 'No day has this count from every segment, so there is no daily sum to show.');
  assert.equal(inbox.all((el) => el.tagName === 'svg').length, 0);
});

// ---- a read that fails ----

const shown = (p) => !p.$('results').hidden && p.$('results').kids.length > 0;

test('a failed read clears the earlier summary and brings the message into view', async () => {
  const p = page();
  await p.paste(JSON.stringify([rep(0), rep(1)]));
  assert.ok(shown(p));
  assert.equal(p.$('status').textContent, '');
  await p.paste('{"not": "a report"}');
  // The summary of the earlier files is gone, so it cannot pass for a reading of these
  assert.ok(!shown(p));
  assert.equal(p.$('results').hidden, true);
  assert.equal(p.$('status').textContent, 'No APRF reports found in 1 file. First problem: no header object (section 5.2.1).');
  assert.ok(p.$('status').classList.contains('error'));
  assert.equal(p.$('status').scrolled, 1);
  // A good read afterwards shows a summary again and clears the message
  await p.paste(JSON.stringify(rep(0)));
  assert.ok(shown(p));
  assert.equal(p.$('status').textContent, '');
});

test('a read that throws clears the earlier summary too', async () => {
  const p = page();
  await p.paste(JSON.stringify(rep(0)));
  assert.ok(shown(p));
  // A file that cannot be read at all, as when it was deleted after being picked
  const notes = p.sent.length + 1;
  p.$('files').fire('change', { target: { files: [{ name: 'gone.json', size: 10, arrayBuffer: () => Promise.reject(new Error('could not be read')) }] } });
  await p.settle(notes);
  assert.ok(!shown(p));
  assert.equal(p.$('status').textContent, 'Something went wrong reading those files: could not be read');
  assert.equal(p.$('status').scrolled, 1);
});

test('the page sends one visit note and one note per read, to dns-audit.com only, with counts only', async () => {
  const p = page();
  await p.paste(JSON.stringify(rep(0, undefined, { dkim_domain: 'secret.example', source: 'Hidden Provider' })));
  await p.paste('{"not": "a report"}');
  assert.deepEqual(p.sent.map((s) => s.url), new Array(3).fill('https://dns-audit.com/api/usage'));
  assert.deepEqual(p.sent.map((s) => s.body.status), [undefined, 'ok', 'none']);
  assert.ok(!/secret|Hidden/.test(JSON.stringify(p.sent)));
});

test('the unwanted share gets its own tile, a range for bucketed counts', async () => {
  const p = page();
  await p.paste(JSON.stringify([rep(0, [{ classification: { inbox: 10000, unwanted: 500 } }]), rep(1, [{ classification: { inbox: 10000, unwanted: 1100 } }])]));
  // After the placement counts
  assert.deepEqual(charts(p).map((f) => f.kids[0].textContent), ['inbox', 'unwanted', 'unwanted share']);
  const share = byName(p, 'unwanted share');
  assert.equal(share.kids[1].textContent, '9.0 to 10.0% on Oct 2');
  assert.equal(share.kids[2].textContent, 'Unwanted, of inbox plus unwanted. All days 3.8 to 10.0%');
  const svg = share.all((el) => el.tagName === 'svg')[0];
  assert.match(svg.attrs['aria-label'], /Latest 9\.0 to 10\.0% on Oct 2, 2026\. Over all days, 3\.8 to 10\.0%\.$/);
  // One band over the two days: high edge left to right, then low edge back
  const bands = svg.all((el) => el.attrs.class === 'band');
  assert.equal(bands.length, 1);
  assert.equal(bands[0].attrs.points.split(' ').length, 4);
  // The daily table carries the share beside the counts
  const cells = p.$('results').all((el) => el.tagName === 'td').map((el) => el.textContent);
  assert.ok(cells.includes('3.8 to 4.9%') && cells.includes('9.0 to 10.0%'));
});

test('no share tile without both an inbox and an unwanted count', async () => {
  const p = page();
  await p.paste(JSON.stringify([rep(0, [{ classification: { inbox: 700 } }])]));
  assert.deepEqual(charts(p).map((f) => f.kids[0].textContent), ['inbox']);
});
