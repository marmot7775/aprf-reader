// app.js: rendering and file handling only. Reading and summarising live in
// src/aprf.js, which the tests hold to the command line's output.
'use strict';
(function () {
  const APRF = window.APRF;
  const VERSION = window.APRF_VERSION;
  const $ = (id) => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  let current = null; // { loaded, name }

  // Elements are built with text nodes only; report text never becomes markup.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
    return el;
  }
  function s(tag, attrs) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    return el;
  }
  const icon = (d) => { const svg = s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }); svg.append(s('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); return svg; };
  const ICON = {
    look: 'M8 2.5 14.5 13.5h-13zM8 6.5v3M8 11.6v.1',
    ok: 'M3 8.5 6.5 12 13 4.5',
    none: 'M4 8h8',
    copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
    save: 'M8 2.5v8m0 0-3-3m3 3 3-3M2.5 11v2.5h11V11',
  };

  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const DATE_Y = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const when = (day, year) => (year ? DATE_Y : DATE).format(new Date(day + 'T00:00:00Z'));
  const range = (a, b) => (a === b ? when(a, true) : (a.slice(0, 4) === b.slice(0, 4) ? when(a) : when(a, true)) + ' to ' + when(b, true));

  // ---- reading files ----

  function status(text, error) {
    const el = $('status');
    el.textContent = text;
    el.hidden = !text;
    el.classList.toggle('error', !!error);
  }

  // Only a file this large is taken to have failed for its size; any other failure is reported
  const BIG_FILE = 256 * 1024 * 1024;
  async function readAll(entries) {
    // entries: [{ name, file }]; read in name order so results never depend on drop order
    const files = [];
    for (const { name, file } of entries) {
      let bytes = null;
      // A file past what the browser can hold in memory (about 2 GB) fails here. It is
      // passed on with no bytes and skipped with a reason, so the other files are still read.
      try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { if (!(file.size > BIG_FILE)) throw e; }
      files.push({ name, bytes });
    }
    return APRF.sortFiles(files);
  }

  // A read that gave no summary. Whatever summary is on screen belongs to earlier files, so
  // it is taken away, or it would pass for a reading of these; and the message is brought
  // into view, since on a phone the status line is far above the results.
  function failed(text) {
    current = null;
    $('results').hidden = true;
    $('results').replaceChildren();
    status(text, true);
    $('status').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  }

  async function run(entries, label) {
    if (!entries.length) { failed('No report files found there.'); return; }
    status('Reading ' + APRF.plural(entries.length, 'file') + '...');
    try {
      const loaded = await APRF.load(await readAll(entries));
      if (!loaded.reports.length) {
        failed('No APRF reports found in ' + APRF.plural(entries.length, 'file') + '. ' + (loaded.skipped[0] ? 'First problem: ' + loaded.skipped[0][1] + '.' : ''));
        note(loaded, label === 'sample', 'none');
        return;
      }
      status('');
      current = { loaded, sample: label === 'sample' };
      render();
      note(loaded, label === 'sample', loaded.skipped.length ? 'partial' : 'ok');
    } catch (e) {
      failed('Something went wrong reading those files: ' + e.message);
      note(null, label === 'sample', 'error');
    }
  }

  // Where the visitor came from, host only; a link within the site is not a source
  function referrerHost() {
    try { const h = new URL(document.referrer).hostname; if (h && h !== location.hostname) return h; } catch (e) { /* no referrer */ }
    return undefined;
  }

  // Notes go to dns-audit.com, so its owner can see the page is used.
  // Counts only: never report contents, domains or addresses (CLAUDE.md).
  // text/plain needs no CORS preflight; the reply is not read, and a failure is ignored.
  function send(body) {
    try {
      fetch('https://dns-audit.com/api/usage', { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) }).catch(() => {});
    } catch (e) { /* never let the note break the page */ }
  }

  // One visit note per page load, before anything is read, so a visitor who
  // leaves without dropping a file still shows. It carries the linking host only.
  send({ tool: 'aprf-reader', visit: true, ref: referrerHost() });

  // One usage note per run.
  // outcome is 'ok', 'partial' (read, but something was skipped), 'none' (files
  // held no report) or 'error' (the read threw). A note is sent for all four, so
  // a failure is as visible in the log as a success; loaded is null for 'error'.
  function note(loaded, sample, outcome) {
    const ss = loaded ? APRF.streams(loaded.reports) : [];
    // Skips as one count per reason code. The total is the sum of these, so it
    // is not sent again as its own field.
    const skips = {};
    if (loaded) for (const [, reason] of loaded.skipped) {
      const code = APRF.skipCode(reason);
      skips[code] = (skips[code] || 0) + 1;
    }
    // copies is not sent: this note fires once, right after the read, before the
    // visitor has had the chance to copy anything, so it was always zero.
    send({ tool: 'aprf-reader', status: outcome,
      reports: loaded ? loaded.reports.length : 0, streams: ss.length,
      warnings: loaded ? loaded.warnings.length : 0, skips, sample, ref: referrerHost() });
  }

  // A dropped folder is walked like the command line walks one: report suffixes only
  function walk(entry, prefix, out) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((file) => { if (APRF.wanted(entry.name)) out.push({ name: prefix + entry.name, file }); resolve(); }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const next = () => reader.readEntries(async (list) => {
          if (!list.length) return resolve();
          for (const e of list) await walk(e, prefix + entry.name + '/', out);
          next();
        }, () => resolve());
        next();
      } else resolve();
    });
  }

  async function fromDrop(dt) {
    const out = [];
    const items = [...(dt.items || [])].filter((i) => i.kind === 'file');
    const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
    if (entries.length && entries.every(Boolean)) {
      for (let i = 0; i < entries.length; i++) {
        // A file dropped on its own is read whatever its name, as when named on the command line
        if (entries[i].isFile) out.push({ name: entries[i].name, file: items[i].getAsFile() });
        else await walk(entries[i], '', out);
      }
    } else {
      for (const file of dt.files) out.push({ name: file.name, file });
    }
    return out;
  }

  // ---- charts ----

  function nice(max) {
    if (max <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(max)));
    // Steps whose half is also a round number, so the middle gridline reads cleanly
    for (const m of [1, 2, 4, 5, 10]) if (m * p >= max) return m * p;
    return 10 * p;
  }
  const short = (v) => {
    const f = (n, unit) => n.toLocaleString('en-US', { maximumFractionDigits: 1 }) + unit;
    return v >= 1e9 ? f(v / 1e9, 'B') : v >= 1e6 ? f(v / 1e6, 'M') : v >= 1000 ? f(v / 1000, 'k') : String(v);
  };

  // Hover, tap and keys on a chart: a crosshair on the nearest day and its value in a tip, and
  // the day picked by key or tap read out by a screen reader. pts are [day offset, ...] in day
  // order, x(offset) and y(point) place them, value(point, day) is the text for a day, and
  // name starts what is read out. Returns the tip and the live region, to go after the svg.
  function readable(svg, stream, pts, geo) {
    const { x, y, value, name, T, H, B, W, L, R } = geo;
    const oneDay = stream.first === stream.last;
    const span = Math.max(1, APRF.dayOffset(stream.first, stream.last));
    svg.setAttribute('tabindex', '0');
    const cross = s('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
    const dot = s('circle', { class: 'dot', r: 4, visibility: 'hidden' });
    svg.append(cross, dot);
    const tip = h('div', { class: 'tip', hidden: true });
    // The day picked by key or tap, read out by a screen reader; hovering does not announce
    const said = h('p', { class: 'sr-only', 'aria-live': 'polite' });
    let at = null;
    function show(dx, announce) {
      at = Math.max(0, Math.min(span, dx));
      const p = pts.find((q) => q[0] === at);
      const day = APRF.addDays(stream.first, at);
      cross.setAttribute('x1', x(at)); cross.setAttribute('x2', x(at)); cross.setAttribute('visibility', 'visible');
      if (p) { dot.setAttribute('cx', x(at)); dot.setAttribute('cy', y(p)); dot.setAttribute('visibility', 'visible'); } else dot.setAttribute('visibility', 'hidden');
      const text = value(p, day);
      tip.replaceChildren(h('b', {}, text), h('span', {}, when(day, true)));
      if (announce) said.textContent = name + ', ' + when(day, true) + ': ' + text;
      tip.hidden = false;
      const box = svg.getBoundingClientRect();
      const host = svg.parentElement.getBoundingClientRect();
      const px = box.left - host.left + (x(at) / W) * box.width;
      tip.style.top = (box.top - host.top - 8) + 'px';
      tip.style.left = Math.min(Math.max(4, px - tip.offsetWidth / 2), host.width - tip.offsetWidth - 4) + 'px';
      tip.style.transform = 'translateY(-100%)';
    }
    function hide() { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; }
    const nearest = (clientX) => {
      const box = svg.getBoundingClientRect();
      const vx = ((clientX - box.left) / box.width) * W;
      const raw = oneDay ? 0 : ((vx - L) / (W - L - R)) * span;
      return Math.round(raw);
    };
    svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
    // A tap sends no move, so a press shows the day too; touch-action pan-y keeps scrolling
    svg.addEventListener('pointerdown', (e) => show(nearest(e.clientX), true));
    // A finger lifting also leaves, which would hide the tip a tap just showed
    svg.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hide(); });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      const i = pts.findIndex((p) => p[0] === at);
      let next = null;
      if (e.key === 'ArrowRight') next = i < 0 ? pts[pts.length - 1] : pts[Math.min(pts.length - 1, i + 1)];
      else if (e.key === 'ArrowLeft') next = i < 0 ? pts[0] : pts[Math.max(0, i - 1)];
      else if (e.key === 'Home') next = pts[0];
      else if (e.key === 'End') next = pts[pts.length - 1];
      else if (e.key === 'Escape') { hide(); return; }
      if (!next) return;
      e.preventDefault();
      show(next[0], true);
    });
    return [tip, said];
  }

  function chart(stream, col) {
    const name = stream.titles[col];
    const pts = stream.trend(col);
    // No day to draw: on every day some segment left the count out (aprf.js series)
    if (!pts.length) return h('figure', { class: 'chart', style: 'margin:0' }, h('p', { class: 'name' }, name), h('p', { class: 'sub' }, 'No day has this count from every segment, so there is no daily sum to show.'));
    // The chart covers the stream's days, first to last, not only the days that carry this count
    const oneDay = stream.first === stream.last;
    const span = Math.max(1, APRF.dayOffset(stream.first, stream.last));
    const W = 300; const H = 120; const L = 34; const R = 8; const T = 8; const B = 20;
    const top = nice(Math.max(...pts.map((p) => p[1])));
    const x = (d) => L + (oneDay ? (W - L - R) / 2 : (d / span) * (W - L - R));
    const y = (v) => T + (1 - v / top) * (H - T - B);
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img' });
    // A day that came as a range, the provider's lowest bucket, is drawn at the top of the range
    // and written out whole: "0 to 1,000"
    const lows = stream.lows(col);
    const low = ([dx, v]) => (lows.has(dx) ? lows.get(dx) : v);
    const text = (p) => APRF.countText(p[1], low(p));
    const latest = text(pts[pts.length - 1]);
    // The day the latest value belongs to, which is not the stream's last day when the count
    // stopped being reported
    const latestDay = APRF.addDays(stream.first, pts[pts.length - 1][0]);
    const stopped = latestDay !== stream.last;
    svg.setAttribute('aria-label', name + ' per day from ' + range(stream.first, stream.last) + '. ' + (stopped ? 'Last reported ' : 'Latest ') + latest + ' on ' + when(latestDay, true) + '. Use the arrow keys to read each day.');

    for (const v of [0, top / 2, top]) {
      svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      const t = s('text', { class: 'axis', x: L - 6, y: y(v) + 3, 'text-anchor': 'end' });
      t.textContent = short(v);
      svg.append(t);
    }
    // Days with no report: a shaded band, and the line breaks across it
    for (let i = 1; i < pts.length; i++) {
      if (pts[i][0] - pts[i - 1][0] > 1) {
        svg.append(s('rect', { class: 'gapband', x: x(pts[i - 1][0] + 0.5), y: T, width: Math.max(1, x(pts[i][0] - 0.5) - x(pts[i - 1][0] + 0.5)), height: H - T - B }));
      }
    }
    // The range itself is shaded, between each day's low and the line: one shape per run of
    // days in a row, and a bar for a day by itself, which would have no width
    let run = [];
    const shade = () => {
      if (run.some((p) => lows.has(p[0]))) {
        const edge = (list, end) => list.map((p) => x(p[0]).toFixed(1) + ',' + y(end(p)).toFixed(1));
        svg.append(run.length > 1
          ? s('polygon', { class: 'area', points: edge(run, (p) => p[1]).concat(edge([...run].reverse(), low)).join(' ') })
          : s('rect', { class: 'area', x: x(run[0][0]) - 4, y: y(run[0][1]), width: 8, height: y(low(run[0])) - y(run[0][1]) }));
      }
      run = [];
    };
    pts.forEach((p, i) => { if (i && p[0] - pts[i - 1][0] > 1) shade(); run.push(p); });
    shade();
    let d = '';
    pts.forEach(([dx, v], i) => { d += (i && dx - pts[i - 1][0] === 1 ? 'L' : 'M') + x(dx).toFixed(1) + ',' + y(v).toFixed(1); });
    if (pts.length === 1 || pts.some((p, i) => i && p[0] - pts[i - 1][0] > 1)) {
      // Lone points (one-day runs) would be invisible as a path
      pts.forEach(([dx, v], i) => {
        const alone = (i === 0 || dx - pts[i - 1][0] > 1) && (i === pts.length - 1 || pts[i + 1][0] - dx > 1);
        if (alone) svg.append(s('circle', { class: 'dot', cx: x(dx), cy: y(v), r: 3.5 }));
      });
    }
    svg.append(s('path', { class: 'line', d }));
    for (const c of stream.changeList.filter((c) => c.col === col)) {
      const dx = APRF.dayOffset(stream.first, c.day);
      const v = pts.find((p) => p[0] === dx)[1];
      const ring = s('circle', { class: 'flag', cx: x(dx), cy: y(v), r: 5 });
      svg.append(ring);
    }
    for (const [label, anchor, at] of [[when(stream.first), 'start', L], [when(stream.last), 'end', W - R]]) {
      if (stream.first === stream.last && anchor === 'end') continue;
      const t = s('text', { class: 'axis', x: at, y: H - 5, 'text-anchor': stream.first === stream.last ? 'middle' : anchor });
      if (stream.first === stream.last) t.setAttribute('x', W / 2);
      t.textContent = label;
      svg.append(t);
    }

    // A day can have a report that does not carry this count
    const [tip, said] = readable(svg, stream, pts, { x, y: (p) => y(p[1]), T, H, B, W, L, R, name,
      value: (p, day) => (p ? text(p) : stream.byDay.has(day) ? 'no count' : 'no report') });

    // "Daily" only when every report carries the count
    const reports = stream.days.length;
    const carried = pts.length === reports ? '' : ', on ' + pts.length + ' of ' + APRF.plural(reports, 'report');
    const sub = pts.length > 1 ? (carried ? 'Range ' : 'Daily range ') + APRF.fmt(Math.min(...pts.map(low))) + ' to ' + APRF.fmt(Math.max(...pts.map((p) => p[1]))) + carried
      : reports > 1 ? 'One day' + carried : 'One day so far';
    return h('figure', { class: 'chart', style: 'margin:0' },
      h('p', { class: 'name' }, name),
      h('p', { class: 'latest' }, latest, ' ', h('small', {}, (stopped ? 'last reported ' : 'on ') + when(latestDay))),
      h('p', { class: 'sub' }, sub),
      svg, tip, said);
  }

  // The unwanted share per day as a band from its low to its high: buckets leave a range, and
  // a line would claim a figure nobody has. Exact counts draw as a line, the band closed up.
  function shareChart(stream) {
    const pts = stream.shareTrend;
    const head = h('p', { class: 'name' }, APRF.SHARE);
    if (!pts.length) {
      // Every day that has both counts had no mail, or no day has both from every segment
      const why = stream.shareNoMail ? 'No inbox or unwanted mail on any day that has both counts, so there is no share to show.'
        : 'No day has both an inbox and an unwanted count from every segment, so there is no share to show.';
      return h('figure', { class: 'chart', style: 'margin:0' }, head, h('p', { class: 'sub' }, why));
    }
    const oneDay = stream.first === stream.last;
    const span = Math.max(1, APRF.dayOffset(stream.first, stream.last));
    const W = 300; const H = 120; const L = 34; const R = 8; const T = 8; const B = 20;
    // Tenths of a percent; the axis tops out at a round percent at or above the highest high
    const most = Math.max(...pts.map((p) => p[1][1]));
    const top = [10, 20, 50, 100, 200, 500, 1000].find((v) => v >= most);
    const x = (d) => L + (oneDay ? (W - L - R) / 2 : (d / span) * (W - L - R));
    const y = (v) => T + (1 - v / top) * (H - T - B);
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img' });
    const [lastX, last] = pts[pts.length - 1];
    const latestDay = APRF.addDays(stream.first, lastX);
    const stopped = latestDay !== stream.last;
    const all = [Math.min(...pts.map((p) => p[1][0])), most];
    svg.setAttribute('aria-label', 'Unwanted mail as a share of inbox plus unwanted, per day from ' + range(stream.first, stream.last) + '. ' + (stopped ? 'Last reported ' : 'Latest ') + APRF.shareText(last) + ' on ' + when(latestDay, true) + (pts.length > 1 ? '. Over all days, ' + APRF.shareText(all) + '.' : '.') + ' Use the arrow keys to read each day.');
    for (const v of [0, top / 2, top]) {
      svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      const label = s('text', { class: 'axis', x: L - 6, y: y(v) + 3, 'text-anchor': 'end' });
      label.textContent = (v / 10) + '%';
      svg.append(label);
    }
    // One band per run of days in a row; a day by itself also gets a dot, or it would not show
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const edge = (list, i) => list.map(([dx, v]) => x(dx).toFixed(1) + ',' + y(v[i]).toFixed(1));
      svg.append(s('polygon', { class: 'band', points: edge(run, 1).concat(edge([...run].reverse(), 0)).join(' ') }));
      if (run.length === 1) svg.append(s('circle', { class: 'dot', cx: x(run[0][0]), cy: y((run[0][1][0] + run[0][1][1]) / 2), r: 3.5 }));
      run = [];
    };
    pts.forEach((p, i) => {
      if (i && p[0] - pts[i - 1][0] > 1) {
        flush();
        svg.append(s('rect', { class: 'gapband', x: x(pts[i - 1][0] + 0.5), y: T, width: Math.max(1, x(p[0] - 0.5) - x(pts[i - 1][0] + 0.5)), height: H - T - B }));
      }
      run.push(p);
    });
    flush();
    for (const [label, anchor, at] of [[when(stream.first), 'start', L], [when(stream.last), 'end', W - R]]) {
      if (oneDay && anchor === 'end') continue;
      const text = s('text', { class: 'axis', x: oneDay ? W / 2 : at, y: H - 5, 'text-anchor': oneDay ? 'middle' : anchor });
      text.textContent = label;
      svg.append(text);
    }
    // Each day's share by tap or key, as the count charts have it; the dot sits mid-band.
    // A report day with no share is a day whose counts do not give one.
    const [tip, said] = readable(svg, stream, pts, { x, y: (p) => y((p[1][0] + p[1][1]) / 2), T, H, B, W, L, R, name: APRF.SHARE,
      value: (p, day) => (p ? APRF.shareText(p[1]) : stream.byDay.has(day) ? 'no share' : 'no report') });
    const sub = 'Unwanted, of inbox plus unwanted' + (pts.length > 1 ? '. All days ' + APRF.shareText(all) : '');
    return h('figure', { class: 'chart', style: 'margin:0' },
      head,
      h('p', { class: 'latest' }, APRF.shareText(last), ' ', h('small', {}, (stopped ? 'last reported ' : 'on ') + when(latestDay))),
      h('p', { class: 'sub' }, sub),
      svg, tip, said);
  }

  // ---- results ----

  function streamCard(st) {
    const cols = APRF.headers(st);
    const charts = st.columns.map((_, i) => chart(st, i));
    if (st.shareCols) charts.splice(st.shareAt, 0, shareChart(st));
    const meta = [
      h('span', {}, st.source),
      h('span', {}, range(st.first, st.last)),
      h('span', {}, APRF.plural(st.days.length, 'report')),
      st.missing ? h('span', { class: 'gapcount' }, APRF.plural(st.missing, 'day') + ' with no report') : null,
    ];
    const look = (bold, rest) => h('li', {}, h('span', { class: 'chip look' }, icon(ICON.look), 'Look'), h('span', {}, h('b', {}, bold), rest));
    const cap = (name) => name[0].toUpperCase() + name.slice(1);
    const changes = st.changeList.length || st.weekList.length
      ? h('ul', { class: 'changes' },
          st.changeList.map((c) => look(cap(c.name) + ' ' + c.verb, ' from ' + c.from + ' on ' + when(c.prev) + ' to ' + c.to + ' on ' + when(c.day, true) + '.')),
          st.weekList.map((c) => look(cap(c.name) + ' ran ' + c.way, ' over the 7 days to ' + when(c.day, true) + ' than the 7 days before: the median day was ' + c.to + ', against ' + c.from + '.')))
      // No changes is only steady when something was compared
      : st.notCompared ? h('ul', { class: 'changes' }, h('li', {}, h('span', { class: 'chip none' }, icon(ICON.none), 'Not checked'), h('span', {}, st.notCompared)))
      : h('ul', { class: 'changes' }, h('li', {}, h('span', { class: 'chip ok' }, icon(ICON.ok), 'Steady'), h('span', {}, st.allClear)));
    const table = h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Day'), h('th', { scope: 'col' }, 'Segment'), cols.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, st.rows.map((row) => row.segment === null
        ? h('tr', { class: 'gaprow' }, h('td', {}, APRF.rowDay(row)), h('td', { colspan: cols.length + 1 }, 'no report'))
        : h('tr', {}, h('td', {}, row.day), h('td', {}, row.segment), APRF.cells(st, row).map((c) => h('td', {}, c))))));
    return h('article', { class: 'card stream results-enter' },
      h('div', { class: 'stream-head' },
        h('h3', {}, st.heading, ' ', h('span', { class: 'sel' }, 'selector ' + st.selector)),
        h('p', { class: 'meta' }, meta)),
      h('div', { class: 'charts' }, charts),
      h('div', {}, h('p', { class: 'eyebrow', style: 'margin-bottom:8px' }, 'Changes worth a look'), changes),
      st.notes.length ? h('ul', { class: 'notes' }, st.notes.map((t) => h('li', {}, t))) : null,
      h('details', { class: 'table', open: st.rows.length <= 14 }, h('summary', {}, 'Daily table, ' + APRF.plural(st.rows.length, 'row')), h('div', { class: 'tablewrap' }, table)));
  }

  // Warnings and skips as plain lines, each with its draft section, for a review of the draft
  function reviewText(loaded) {
    const lines = ['APRF Report Reader ' + VERSION + ', checked against ' + APRF.DRAFT, ''];
    if (loaded.warnings.length) lines.push('Warnings (read anyway):', ...APRF.grouped(loaded.warnings).map((g) => '- ' + APRF.warningText(g)), '');
    if (loaded.skipped.length) lines.push('Skipped:', ...loaded.skipped.map(([w, r]) => '- ' + w + ': ' + r), '');
    return lines.join('\n');
  }

  function review(loaded) {
    if (!loaded.warnings.length && !loaded.skipped.length) return null;
    const groups = APRF.grouped(loaded.warnings);
    const copyBtn = h('button', { class: 'btn', type: 'button', onclick: (e) => copy(reviewText(loaded), e.currentTarget) }, icon(ICON.copy), h('span', {}, 'Copy for a draft review'));
    return h('section', { class: 'card skipped' },
      h('div', { class: 'toolbar' }, h('p', { class: 'eyebrow' }, 'Against the draft'), copyBtn),
      h('p', { class: 'caveat-note', style: 'margin-top:8px' }, APRF.WARNINGS_NOTE + ' Skipped reports below give the section they break.'),
      groups.length ? h('ul', {}, groups.map(([w, times, where, detail]) => h('li', {},
        h('b', {}, w), '. ' + APRF.plural(times, 'time') + ', first in ', h('span', { class: 'mono' }, where), detail ? ': ' + detail : ''))) : h('p', {}, 'No warnings.'));
  }

  function save(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); } catch (e) {
      const ta = h('textarea', { class: 'sr-only' }, text);
      document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    const label = btn.lastChild.textContent;
    btn.lastChild.textContent = 'Copied';
    setTimeout(() => { btn.lastChild.textContent = label; }, 1600);
  }

  function render() {
    const { loaded, sample } = current;
    const ss = APRF.streams(loaded.reports);
    const first = ss.map((x) => x.first).sort()[0];
    const last = ss.map((x) => x.last).sort().pop();
    const stamp = new Date().toISOString().slice(0, 10);
    const copyBtn = h('button', { class: 'btn', type: 'button', onclick: (e) => copy(APRF.toMarkdown(loaded, VERSION), e.currentTarget) }, icon(ICON.copy), h('span', {}, 'Copy summary'));
    const out = $('results');
    // replaceChildren turns a null into the text null, so drop the optional parts first
    out.replaceChildren(...[
      h('div', { class: 'toolbar' },
        h('div', {}, h('h2', { id: 'results-title', tabindex: '-1' }, 'Summary'), h('p', {}, APRF.plural(loaded.reports.length, 'report') + ' in ' + APRF.plural(ss.length, 'stream') + ', ' + range(first, last))),
        h('div', { class: 'actions' },
          copyBtn,
          h('button', { class: 'btn', type: 'button', onclick: () => save('aprf-summary-' + stamp + '.html', APRF.toHtml(loaded, VERSION), 'text/html') }, icon(ICON.save), 'Save page'),
          h('button', { class: 'btn', type: 'button', onclick: () => save('aprf-summary-' + stamp + '.json', JSON.stringify(APRF.toDict(loaded), null, 2) + '\n', 'application/json') }, icon(ICON.save), 'Save JSON'),
          h('button', { class: 'link-btn', type: 'button', onclick: clear }, 'Start over'))),
      sample ? h('p', { class: 'sample-note' }, 'This is made-up sample data for example.com: six weeks, two selectors, two days with no report, and a jump in unwanted mail on Sep 25.') : null,
      h('p', { class: 'caveat-note' }, APRF.CAVEAT),
      ...ss.map(streamCard),
      review(loaded),
      loaded.skipped.length ? h('section', { class: 'card skipped' }, h('p', { class: 'eyebrow' }, 'Skipped, ' + loaded.skipped.length), h('ul', {}, loaded.skipped.map(([w, r]) => h('li', {}, h('span', { class: 'mono' }, w), ': ' + r)))) : null,
      loaded.copies ? h('p', { class: 'caveat-note' }, APRF.copiesLine(loaded.copies)) : null,
    ].filter(Boolean));
    out.hidden = false;
    $('results-title').focus({ preventScroll: true });
    out.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  function clear() {
    current = null;
    $('results').hidden = true;
    $('results').replaceChildren();
    $('files').value = '';
    $('folder').value = '';
    status('');
    $('pick-files').focus();
  }

  // ---- wiring ----

  $('pick-files').addEventListener('click', () => $('files').click());
  $('pick-folder').addEventListener('click', () => $('folder').click());
  $('files').addEventListener('change', (e) => run([...e.target.files].map((file) => ({ name: file.name, file })), 'files'));
  $('folder').addEventListener('change', (e) => run([...e.target.files].filter((f) => APRF.wanted(f.name)).map((file) => ({ name: file.webkitRelativePath || file.name, file })), 'folder'));
  // A paste is read like a file named by what it looks like: JSON, or a whole email
  const pasted = (text) => {
    const bytes = new TextEncoder().encode(text);
    run([{ name: APRF.pastedName(bytes), file: new Blob([bytes]) }], 'paste');
  };
  // Theme switch, as dns-audit.com's static/theme.js: a click sets
  // data-theme on <html> and saves it under the localStorage key theme. The
  // head script applies a saved choice before first paint. When storage is
  // blocked the choice lasts for the visit.
  const toggle = $('theme-toggle');
  if (toggle) {
    const root = document.documentElement;
    const light = matchMedia('(prefers-color-scheme: light)');
    const current = () => root.getAttribute('data-theme') || (light.matches ? 'light' : 'dark');
    const relabel = () => { const next = current() === 'dark' ? 'light' : 'dark'; toggle.setAttribute('aria-label', 'Switch to ' + next + ' theme'); toggle.title = 'Switch to ' + next + ' theme'; };
    relabel();
    toggle.addEventListener('click', () => {
      const next = current() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* storage blocked */ }
      relabel();
    });
    if (light.addEventListener) light.addEventListener('change', () => { if (!root.getAttribute('data-theme')) relabel(); });
  }

  $('paste-read').addEventListener('click', () => { if ($('paste-box').value.trim()) pasted($('paste-box').value); });
  // Ctrl+V or Cmd+V anywhere on the page reads what was copied, text or files
  document.addEventListener('paste', (e) => {
    if (e.target.closest && e.target.closest('textarea, input')) return;
    const files = [...(e.clipboardData && e.clipboardData.files || [])];
    const text = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (files.length) { e.preventDefault(); run(files.map((file) => ({ name: file.name, file })), 'paste'); }
    else if (text.trim()) { e.preventDefault(); pasted(text); }
  });
  $('sample').addEventListener('click', () => run([{ name: 'sample.json', file: new Blob([window.APRF_SAMPLE]) }], 'sample'));

  // ---- the setup check ----
  // Looks up the APRF record for a typed domain. src/setup.js holds the rules
  // and writes every word; nothing is looked up until the button is pressed,
  // and a newer press replaces an older answer still on its way.
  const Setup = window.APRFSetup;
  let setupRun = 0;
  function setupSay(said) {
    const out = $('setup-out');
    const chip = said.word ? h('span', { class: 'chip ' + (said.state === 'bad' ? 'look' : said.state) }, said.state === 'none' ? icon(ICON.none) : icon(said.state === 'ok' ? ICON.ok : ICON.look), said.word) : null;
    out.replaceChildren(...[
      h('p', { class: 'headline' }, chip, h('span', {}, said.headline)),
      said.records && said.records.length ? h('dl', {}, said.records.flatMap((r) => [h('dt', {}, Setup.UI.published + ' ', h('span', { class: 'mono' }, r.name)), h('dd', {}, r.record)])) : null,
      said.lines && said.lines.length ? h('ul', {}, said.lines.map((l) => h('li', { class: l.state }, l.text))) : null].filter(Boolean));
  }
  async function setupCheck() {
    const typed = Setup.parseInput($('setup-domain').value, $('setup-selector').value);
    if (!typed.domain) { setupRun++; setupSay({ state: 'none', headline: Setup.UI.noDomain }); $('setup-domain').focus(); return; }
    if (!typed.selectorOk) { setupRun++; setupSay({ state: 'none', headline: Setup.UI.badSelector }); $('setup-selector').focus(); return; }
    const mine = ++setupRun;
    setupSay({ state: 'none', headline: Setup.UI.working });
    let said;
    try { said = Setup.describe(await Setup.check(typed.domain, typed.selector, (url, init) => fetch(url, init))); }
    catch (e) { said = Setup.describe({ failed: '_aprf._domainkey.' + typed.domain }); }
    if (mine !== setupRun) return;
    setupSay(said);
    // One note per check that reached an answer: how it ended, as one word. Never the
    // domain, the selector or the record.
    send({ tool: 'aprf-reader', check: true, status: said.code, ref: referrerHost() });
  }
  if ($('setup-go')) {
    $('setup-go').addEventListener('click', setupCheck);
    for (const id of ['setup-domain', 'setup-selector']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); setupCheck(); } });
  }

  const zone = $('input');
  // Text dragged onto the paste box goes into the box, as the browser does by itself
  const textIntoBox = (e) => e.target.closest && e.target.closest('textarea') && !Array.from(e.dataTransfer.types).includes('Files');
  let depth = 0;
  zone.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; zone.classList.remove('over'); } });
  zone.addEventListener('dragover', (e) => { if (!textIntoBox(e)) e.preventDefault(); });
  zone.addEventListener('drop', async (e) => {
    if (textIntoBox(e)) { depth = 0; zone.classList.remove('over'); return; }
    e.preventDefault();
    depth = 0;
    zone.classList.remove('over');
    run(await fromDrop(e.dataTransfer), 'drop');
  });
  // A file dropped outside the box should not navigate away from the page
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { if (!zone.contains(e.target)) e.preventDefault(); });
})();
