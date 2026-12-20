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
  assert.match(svg.attrs['aria-label'], /Latest 9\.0 to 10\.0% on Oct 2, 2026\. Over all days, 3\.8 to 10\.0%\. Use the arrow keys to read each day\.$/);
  // One band over the two days: high edge left to right, then low edge back
  const bands = svg.all((el) => el.attrs.class === 'band');
  assert.equal(bands.length, 1);
  assert.equal(bands[0].attrs.points.split(' ').length, 4);
  // The daily table carries the share beside the counts
  const cells = p.$('results').all((el) => el.tagName === 'td').map((el) => el.textContent);
  assert.ok(cells.includes('3.8 to 4.9%') && cells.includes('9.0 to 10.0%'));
});

// Section 6 of -02: a count under the provider's smallest bucket comes as a range, "0-1000"
test('a count given as a range is written out whole, and its chart is shaded down to the low', async () => {
  const p = page();
  const day = (d, unwanted) => rep(d, [{ classification: { inbox: 2500, unwanted } }]);
  await p.paste(JSON.stringify([day(0, '0-1000'), day(1, '0-1000'), day(2, 2300)]));
  const unwanted = byName(p, 'unwanted');
  assert.equal(unwanted.kids[1].textContent, '2,300 on Oct 3');
  // The least over the days is the low of a range, not its top
  assert.equal(unwanted.kids[2].textContent, 'Daily range 0 to 2,300');
  const svg = unwanted.all((el) => el.tagName === 'svg')[0];
  // One shape over the three days in a row: along the line left to right, then back along
  // the lows. The axis tops out at 4,000, so 1,000 is at 77, 2,300 at 47.1 and 0 at 100.
  const areas = svg.all((el) => el.attrs.class === 'area');
  assert.deepEqual(areas.map((el) => [el.tagName, el.attrs.points]), [['polygon', '34.0,77.0 163.0,77.0 292.0,47.1 292.0,47.1 163.0,100.0 34.0,100.0']]);
  // The line still runs along the top of the range
  assert.equal(svg.all((el) => el.attrs.class === 'line')[0].attrs.d, 'M34.0,77.0L163.0,77.0L292.0,47.1');
  const tip = unwanted.all((el) => el.className === 'tip')[0];
  const at = (d) => { svg.fire('pointermove', { clientX: 34 + (d / 2) * 258 }); return tip.kids.map((k) => k.textContent); };
  assert.deepEqual(at(0), ['0 to 1,000', 'Oct 1, 2026']);
  assert.deepEqual(at(2), ['2,300', 'Oct 3, 2026']);
  const lines = p.$('results').all((el) => el.tagName === 'li').map((el) => el.textContent);
  assert.ok(lines.includes('LookUnwanted rose from between 0 and 1,000 on Oct 2 to 2,300 on Oct 3, 2026.'), lines.join(' | '));
  const cells = p.$('results').all((el) => el.tagName === 'td').map((el) => el.textContent);
  assert.ok(cells.includes('0 to 1,000') && cells.includes('0.0 to 29.5%'));
  // A count sent as numbers has nothing to shade
  assert.equal(byName(p, 'inbox').all((el) => el.attrs.class === 'area').length, 0);
});

test('one report under the smallest bucket shows the range, with a bar for the one day', async () => {
  const p = page();
  await p.paste(JSON.stringify(rep(0, [{ classification: { inbox: '0-100', unwanted: '0-100' } }])));
  const inbox = byName(p, 'inbox');
  assert.equal(inbox.kids[1].textContent, '0 to 100 on Oct 1');
  assert.equal(inbox.kids[2].textContent, 'One day so far');
  const svg = inbox.all((el) => el.tagName === 'svg')[0];
  assert.match(svg.attrs['aria-label'], /Latest 0 to 100 on Oct 1, 2026\./);
  // One day has no width to shade, so a bar: from the top of the range, 100, to its low, 0
  const bars = svg.all((el) => el.attrs.class === 'area');
  assert.deepEqual(bars.map((el) => [el.tagName, el.attrs.x, el.attrs.y, el.attrs.width, el.attrs.height]), [['rect', '159', '8', '8', '92']]);
  // Anything from none of the mail to all of it
  assert.equal(byName(p, 'unwanted share').kids[1].textContent, '0.0 to 100.0% on Oct 1');
});

test('no share tile without both an inbox and an unwanted count', async () => {
  const p = page();
  await p.paste(JSON.stringify([rep(0, [{ classification: { inbox: 700 } }])]));
  assert.deepEqual(charts(p).map((f) => f.kids[0].textContent), ['inbox']);
});

test('the unwanted share chart reads day by day by tap, keyboard and screen reader', async () => {
  const p = page();
  // Three days with a gap on day 2: shares 3.8 to 4.9%, then 9.0 to 10.0%, then no report
  await p.paste(JSON.stringify([rep(0, [{ classification: { inbox: 10000, unwanted: 500 } }]), rep(1, [{ classification: { inbox: 10000, unwanted: 1100 } }]),
    rep(3, [{ classification: { inbox: 10000, unwanted: 500 } }])]));
  const share = byName(p, 'unwanted share');
  const svg = share.all((el) => el.tagName === 'svg')[0];
  assert.equal(svg.attrs.tabindex, '0');
  const tip = share.all((el) => el.className === 'tip')[0];
  const live = share.all((el) => el.attrs['aria-live'] === 'polite')[0];
  // A tap shows and announces the day
  svg.fire('pointerdown', { clientX: 34 + (1 / 3) * 258 });
  assert.equal(tip.hidden, false);
  assert.deepEqual(tip.kids.map((k) => k.textContent), ['9.0 to 10.0%', 'Oct 2, 2026']);
  assert.equal(live.textContent, 'unwanted share, Oct 2, 2026: 9.0 to 10.0%');
  // The arrow keys step from day to day, skipping the day with no report
  svg.fire('keydown', { key: 'ArrowRight' });
  assert.equal(live.textContent, 'unwanted share, Oct 4, 2026: 3.8 to 4.9%');
  svg.fire('keydown', { key: 'Home' });
  assert.equal(live.textContent, 'unwanted share, Oct 1, 2026: 3.8 to 4.9%');
  // Hovering the gap says so
  svg.fire('pointermove', { clientX: 34 + (2 / 3) * 258 });
  assert.deepEqual(tip.kids.map((k) => k.textContent), ['no report', 'Oct 3, 2026']);
});

test('a stream with no mail says so, not that counts are missing', async () => {
  const p = page();
  await p.paste(JSON.stringify([0, 1, 2].map((d) => rep(d, [{ classification: { inbox: 0, unwanted: 0 } }]))));
  assert.equal(byName(p, 'unwanted share').kids[1].textContent, 'No inbox or unwanted mail on any day that has both counts, so there is no share to show.');
});

test('the steady line names only the counts that were compared', async () => {
  const p = page();
  await p.paste(JSON.stringify([0, 1, 2].map((d) => rep(d, [{ engagement: { negative: 100 } }]))));
  const lines = p.$('results').all((el) => el.tagName === 'li').map((el) => el.textContent);
  assert.ok(lines.includes('SteadyNo big day-to-day moves in negative counts.'), lines.join(' | '));
});
