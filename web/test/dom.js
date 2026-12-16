// A stand-in for the browser, just large enough to run ui/app.js under Node: elements that
// keep their children, attributes and listeners, and a fetch that records what was sent
// and sends nothing. A DNS lookup from the setup check is recorded apart, in asked, and
// answered from the zone the test hands to page(). Not a browser: nothing is laid out or drawn.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class El {
  constructor(doc, tag) {
    this.doc = doc; this.tagName = tag; this.attrs = {}; this.kids = []; this.listeners = {};
    this.hidden = false; this.className = ''; this.style = {}; this.value = ''; this.parentElement = null;
    this.scrolled = 0;
    const el = this;
    this.classList = {
      toggle(name, on) { const has = el.className.split(' ').includes(name); if (on === undefined ? !has : on) { if (!has) el.className = (el.className + ' ' + name).trim(); } else el.className = el.className.split(' ').filter((c) => c !== name).join(' '); },
      add(name) { this.toggle(name, true); },
      remove(name) { this.toggle(name, false); },
      contains: (name) => el.className.split(' ').includes(name),
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.doc.byId[v] = this; if (k === 'hidden') this.hidden = true; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { for (const fn of this.listeners[type] || []) fn(Object.assign({ target: this, currentTarget: this, preventDefault() {} }, event || {})); }
  append(...kids) { for (const k of kids) { if (k instanceof El) k.parentElement = this; this.kids.push(k); } }
  replaceChildren(...kids) { this.kids = []; this.append(...kids); }
  remove() { if (this.parentElement) this.parentElement.kids = this.parentElement.kids.filter((k) => k !== this); }
  set textContent(t) { this.kids = t === '' ? [] : [String(t)]; }
  get textContent() { return this.kids.map((k) => (k instanceof El ? k.textContent : k)).join(''); }
  get lastChild() { const el = this; const i = this.kids.length - 1; const k = this.kids[i]; return k instanceof El ? k : { get textContent() { return el.kids[i]; }, set textContent(t) { el.kids[i] = t; } }; }
  focus() { this.doc.focused = this; }
  click() { this.fire('click'); }
  select() {}
  scrollIntoView() { this.scrolled++; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 120 }; }
  closest() { return null; }
  // Every element below this one, depth first
  all(pred) { const out = []; for (const k of this.kids) if (k instanceof El) { if (pred(k)) out.push(k); out.push(...k.all(pred)); } return out; }
}

// Builds the page's scripts into a fresh sandbox. Returns { $, document, sent, asked, settle }:
// $ finds an element by id, sent lists every body handed to fetch, with its URL, and asked
// lists every DNS name looked up. zone is { name: [txt, ...] }; any other name does not exist.
function page(zone) {
  const doc = { byId: {}, focused: null, listeners: {}, referrer: '' };
  const make = (tag) => new El(doc, tag);
  doc.createElement = make;
  doc.createElementNS = (ns, tag) => make(tag);
  doc.getElementById = (id) => doc.byId[id] || null;
  doc.addEventListener = (type, fn) => { (doc.listeners[type] = doc.listeners[type] || []).push(fn); };
  doc.documentElement = make('html');
  doc.body = make('body');
  doc.execCommand = () => true;
  // The elements ui/page.html gives an id that app.js looks up
  for (const id of ['status', 'results', 'files', 'folder', 'pick-files', 'pick-folder', 'paste-read', 'paste-box', 'sample', 'input', 'theme-toggle', 'setup-go', 'setup-domain', 'setup-selector', 'setup-out']) make('div').setAttribute('id', id);
  doc.byId.status.hidden = true;
  doc.byId.results.hidden = true;
  const sent = [];
  const asked = [];
  const sandbox = {
    document: doc, console, URL, Blob, AbortController, TextEncoder, TextDecoder, Intl, setTimeout, clearTimeout, DecompressionStream, atob, btoa,
    crypto: require('crypto').webcrypto,
    fetch: (url, init) => {
      if (String(url).startsWith('https://cloudflare-dns.com/')) {
        const name = new URL(url).searchParams.get('name');
        asked.push(name);
        const hit = (zone || {})[name];
        return Promise.resolve({ ok: true, json: async () => (hit ? { Status: 0, Answer: hit.map((txt) => ({ type: 16, data: '"' + txt + '"' })) } : { Status: 3 }) });
      }
      sent.push({ url, body: JSON.parse(init.body) });
      return Promise.resolve({});
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    location: { hostname: 'aprf.dns-audit.com' },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  vm.runInContext(read('src/aprf.js'), sandbox);
  vm.runInContext(read('src/setup.js'), sandbox);
  sandbox.APRF_VERSION = 'test';
  sandbox.APRF_SAMPLE = fs.readFileSync(path.join(__dirname, '../../tests/fixtures/sample_six_weeks.json'), 'utf8');
  vm.runInContext(read('ui/app.js'), sandbox);
  const $ = (id) => doc.byId[id];
  // Reading is asynchronous and nothing hands back its promise: wait until the status line
  // stops saying "Reading" and one usage note per read has gone out
  const settle = async (notes) => {
    for (let i = 0; i < 400; i++) {
      await new Promise((r) => setTimeout(r, 5));
      if (!/^Reading /.test($('status').textContent) && sent.length >= notes) return;
    }
    throw new Error('the page did not finish reading');
  };
  // Paste text into the box and press Read
  const paste = async (text) => {
    const notes = sent.length + 1;
    $('paste-box').value = text;
    $('paste-read').click();
    await settle(notes);
  };
  return { $, document: doc, sent, asked, settle, paste };
}

module.exports = { page, El };
