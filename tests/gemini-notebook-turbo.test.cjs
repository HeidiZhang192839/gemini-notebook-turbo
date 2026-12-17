const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'gemini-notebook-turbo.user.js'), 'utf8');
const script = new vm.Script(source, { filename: 'gemini-notebook-turbo.user.js' });
function auditSinks() {
  const safeDescriptor = "Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')";
  assert.equal(source.split('innerHTML').length - 1, 1);
  assert.ok(source.includes(safeDescriptor));
  assert.doesNotMatch(source.replace(safeDescriptor, ''), /innerHTML|outerHTML|insertAdjacentHTML|document\s*\.\s*write/);
  assert.doesNotMatch(source, /\.\s*innerHTML\s*=/);
}

class FakeEvent {
  constructor(type, options = {}) { Object.assign(this, { type, bubbles: false, defaultPrevented: false }, options); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

function splitSelector(selector, delimiter) {
  const parts = [];
  let bracket = 0;
  let quote = '';
  let start = 0;
  for (let position = 0; position < selector.length; position++) {
    const character = selector[position];
    if (quote) { if (character === quote) quote = ''; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (character === '[') bracket++;
    if (character === ']') bracket--;
    if (!bracket && character === delimiter) {
      if (selector.slice(start, position).trim()) parts.push(selector.slice(start, position).trim());
      start = position + 1;
    }
  }
  if (selector.slice(start).trim()) parts.push(selector.slice(start).trim());
  return parts;
}

function compoundMatches(element, selector) {
  if (element.nodeType !== 1) return false;
  const attributes = [...selector.matchAll(/\[([^\]\s=*]+)(?:(\*=|=)["']?([^"'\]]*?)["']?(\s+i)?)?\]/g)];
  for (const [, name, operator, expected, insensitive] of attributes) {
    let actual = element.getAttribute(name);
    if (actual === null) return false;
    let value = expected;
    if (insensitive) { actual = actual.toLowerCase(); value = value.toLowerCase(); }
    if (operator === '=' && actual !== value) return false;
    if (operator === '*=' && !actual.includes(value)) return false;
  }
  selector = selector.replace(/\[[^\]]*\]/g, '');
  const tag = selector.match(/^[\w-]+|^\*/)?.[0];
  if (tag && tag !== '*' && element.tagName !== tag.toUpperCase()) return false;
  for (const match of selector.matchAll(/\.([\w-]+)/g)) if (!element.classList.contains(match[1])) return false;
  for (const match of selector.matchAll(/#([\w-]+)/g)) if (element.id !== match[1]) return false;
  return true;
}

function matches(element, selector) {
  return splitSelector(selector, ',').some(part => {
    const chain = splitSelector(part, ' ');
    if (!compoundMatches(element, chain.pop())) return false;
    let parent = element.parentElement;
    while (chain.length) {
      const expected = chain.pop();
      while (parent && !compoundMatches(parent, expected)) parent = parent.parentElement;
      if (!parent) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

class Style {
  constructor() { this.priorities = {}; this.props = {}; }
  setProperty(key, value, priority = '') {
    this.props[key] = String(value);
    this[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    this.priorities[key] = priority;
  }
  getPropertyValue(key) { return this.props[key] || ''; }
  removeProperty(key) {
    const prev = this.props[key] || '';
    delete this.props[key];
    delete this.priorities[key];
    delete this[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())];
    return prev;
  }
  getPropertyPriority(key) { return this.priorities[key] || ''; }
  get minHeight() { return this._minHeight || ''; }
  set minHeight(value) { this._minHeight = value; }
  get height() { return this._height || ''; }
  set height(value) { this._height = value; }
}

class FakeNode {
  constructor(tag, document, nodeType = 1) {
    this.tagName = tag.toUpperCase(); this.ownerDocument = document; this.nodeType = nodeType;
    this.childNodes = []; this.parentNode = null; this.attributes = {}; this.style = new Style();
    this.listeners = []; this.hidden = false; this.disabled = false; this.clicks = 0;
    this.rect = { top: 0, bottom: 100, left: 0, height: 100, width: 600 };
    this.scrollHeight = 80; this.offsetWidth = 600; this._text = '';
    this.dataset = new Proxy({}, {
      get: (_, key) => this.attributes['data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())],
      set: (_, key, value) => { this.setAttribute('data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), value); return true; },
      deleteProperty: (_, key) => { this.removeAttribute('data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())); return true; }
    });
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => { const on = force === undefined ? !this.classList.contains(name) : Boolean(force); if (on) this.classList.add(name); else this.classList.remove(name); return on; },
      [Symbol.iterator]: () => this.className.split(/\s+/).filter(Boolean)[Symbol.iterator]()
    };
  }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; }
  get nodeValue() { return this.nodeType === 3 || this.nodeType === 8 ? this._text : null; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get id() { return this.attributes.id || ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.attributes.class || ''; }
  set className(value) { this.setAttribute('class', value); }
  get textContent() { return this.nodeType === 3 || this.nodeType === 8 ? this._text : this.childNodes.filter(node => node.nodeType !== 8).map(node => node.textContent).join(''); }
  set textContent(value) {
    if (this.nodeType === 3 || this.nodeType === 8) { this._text = String(value); return; }
    this.replaceChildren();
    if (value) this.appendChild(this.ownerDocument.createTextNode(String(value)));
  }
  get isConnected() { let root = this; while (root.parentNode) root = root.parentNode; return root.nodeType === 9; }
  get offsetHeight() { return this.rect.height; }
  get clientHeight() { return this.rect.height; }
  getBoundingClientRect() { return { ...this.rect }; }
  getClientRects() { return this.hidden ? [] : [this.rect]; }
  setAttribute(key, value) { this.attributes[key] = String(value); if (key === 'hidden') this.hidden = true; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  appendChild(node) {
    if (node.nodeType === 11) { while (node.firstChild) this.appendChild(node.firstChild); return node; }
    node.remove(); node.parentNode = this; this.childNodes.push(node); return node;
  }
  insertBefore(node, nextSibling) {
    if (!nextSibling) return this.appendChild(node);
    node.remove(); node.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(nextSibling), 0, node);
    return node;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null;
  }
  replaceChildren(...nodes) { for (const node of this.childNodes) node.parentNode = null; this.childNodes = []; for (const node of nodes) this.appendChild(node); }
  cloneNode(deep = false) {
    const clone = this.nodeType === 11 ? this.ownerDocument.createDocumentFragment() :
      this.nodeType === 3 ? this.ownerDocument.createTextNode(this._text) : this.ownerDocument.createElement(this.tagName);
    clone.attributes = { ...this.attributes };
    if (deep) for (const child of this.childNodes) clone.appendChild(child.cloneNode(true));
    return clone;
  }
  contains(target) { return target === this || this.childNodes.some(node => node.contains(target)); }
  matches(selector) { return matches(this, selector); }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) {
    const result = [];
    const visit = node => { for (const child of node.childNodes) { if (child.nodeType === 1 && child.matches(selector)) result.push(child); visit(child); } };
    visit(this); return result;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getElementById(id) { return this.querySelector('#' + id); }
  attachShadow() { this.shadowRoot = new FakeNode('shadow-root', this.ownerDocument, 11); return this.shadowRoot; }
  set innerHTML(value) { throw new TypeError("This document requires 'TrustedHTML' assignment"); }
  addEventListener(type, callback, options) { this.listeners.push({ type, callback, options }); }
  removeEventListener(type, callback) { this.listeners = this.listeners.filter(entry => entry.type !== type || entry.callback !== callback); }
  dispatchEvent(event) {
    event.target ||= this;
    const chain = []; for (let node = this; node; node = node.parentNode) chain.push(node);
    const run = (node, capture) => {
      for (const entry of node.listeners.slice()) {
        if (entry.type !== event.type || (entry.options === true || !!entry.options?.capture) !== capture) continue;
        event.currentTarget = node; entry.callback.call(node, event);
        if (entry.options?.once) node.removeEventListener(entry.type, entry.callback);
      }
    };
    for (const node of [...chain].reverse()) { run(node, true); if (event.stopped) return !event.defaultPrevented; }
    for (const node of chain) { run(node, false); if (event.stopped || !event.bubbles) break; }
    return !event.defaultPrevented;
  }
  click() { if (!this.disabled) { this.clicks++; this.dispatchEvent(new FakeEvent('click', { bubbles: true })); } }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView(options) { this.scrolled = options; }
  setPointerCapture(pointerId) { this.pointerId = pointerId; }
}

class FakeTextarea extends FakeNode {
  get value() { return this._value || ''; }
  set value(value) { this._value = String(value); this.nativeSets = (this.nativeSets || 0) + 1; }
}

function createPage(hostname = 'gemini.google.com', options = {}) {
  let clock = 1000;
  let nextId = 0;
  const timers = new Map(); const intervals = new Map(); const frames = new Map(); const idles = new Map();
  const mutations = []; const intersections = []; const resizeObservers = []; const performanceObservers = [];
  const calls = { parses: 0, serializes: 0, writes: 0, fragments: 0, iterators: 0 };
  class PageElement extends FakeNode {
    constructor(tag, doc) { super(tag, doc); if (this.tagName === 'TEMPLATE') this.content = doc.createDocumentFragment(); }
    get innerHTML() { return (this.content || this).textContent; }
    set innerHTML(value) { calls.writes++; (this.content || this).textContent = String(value); }
  }
  class PageFragment extends FakeNode {
    constructor(doc) { super('#fragment', doc, 11); }
    querySelectorAll(selector) { calls.fragments++; return super.querySelectorAll(selector); }
  }
  class PageDocument extends FakeNode {
    constructor() {
      super('document', null, 9); this.ownerDocument = this;
      this.createElement = tag => tag.toLowerCase() === 'textarea' ? new FakeTextarea(tag, this) : new PageElement(tag, this);
      this.createTextNode = text => { const node = new FakeNode('#text', this, 3); node.textContent = text; return node; };
      this.createDocumentFragment = () => new PageFragment(this);
      this.body = this.appendChild(this.createElement('body'));
    }
    createNodeIterator(...args) { calls.iterators++; return { nextNode: () => args[0], previousNode: () => args[0], args }; }
  }
  class PageImplementation { createHTMLDocument() { return new PageDocument(); } }
  class PageRange {
    selectNodeContents(node) { this.startContainer = node; }
    createContextualFragment(html) { calls.parses++; const fragment = this.startContainer.ownerDocument.createDocumentFragment(); fragment.textContent = String(html); return fragment; }
  }
  class PageSerializer { serializeToString(node) { calls.serializes++; return `<body xmlns="http://www.w3.org/1999/xhtml">${node.textContent}</body>`; } }
  const document = options.hydration ? new PageDocument() : new FakeNode('document', null, 9); document.ownerDocument = document;
  document.createElement = tag => tag.toLowerCase() === 'textarea' ? new FakeTextarea(tag, document) :
    options.hydration ? new PageElement(tag, document) : new FakeNode(tag, document);
  document.createTextNode = text => { const node = new FakeNode('#text', document, 3); node.textContent = text; return node; };
  document.createComment = text => { const node = new FakeNode('#comment', document, 8); node.textContent = text; return node; };
  document.createDocumentFragment = () => options.hydration ? new PageFragment(document) : new FakeNode('#fragment', document, 11);
  document.documentElement = document.appendChild(document.createElement('html'));
  document.head = document.documentElement.appendChild(document.createElement('head'));
  document.body = document.documentElement.appendChild(document.createElement('body'));
  document.readyState = options.loading ? 'loading' : 'complete';
  document.styleSheets = options.styleSheets || [];
  document.execCommand = () => false;
  document.createRange = () => ({
    selectNodeContents(node) { this.container = node; },
    collapse(toStart) { this.collapsedToStart = toStart; }
  });
  let selection = null;
  const window = new FakeNode('window', document);
  const stored = new Map(options.stored ? [['gnt_config_v2', options.stored]] : []);
  Object.assign(window, {
    window, self: window, top: options.frame ? {} : window, document, console,
    location: new URL(`${options.protocol || 'https:'}//${hostname}${options.path || '/chat/one'}`),
    Event: FakeEvent, InputEvent: FakeEvent, KeyboardEvent: FakeEvent, HTMLTextAreaElement: FakeTextarea,
    innerHeight: 900, innerWidth: 1200, performance: { now: () => clock },
    getSelection: () => selection,
    getComputedStyle: element => ({ overflowY: element.style.overflowY || element.style.overflow || 'visible' }),
    localStorage: {
      getItem: key => { if (options.storageError) throw new Error('blocked'); return stored.get(key) ?? null; },
      setItem: (key, value) => { if (options.storageError) throw new Error('blocked'); stored.set(key, value); }
    },
    navigator: { clipboard: { writeText: async text => { window.copied = text; } } },
    setTimeout(callback, ms = 0) { timers.set(++nextId, { callback, at: clock + ms }); return nextId; },
    clearTimeout: handle => timers.delete(handle),
    setInterval(callback, ms) { intervals.set(++nextId, { callback, ms }); return nextId; },
    clearInterval: handle => intervals.delete(handle),
    requestAnimationFrame(callback) { frames.set(++nextId, callback); return nextId; },
    cancelAnimationFrame: handle => frames.delete(handle),
    MutationObserver: class {
      constructor(callback) { this.callback = callback; mutations.push(this); }
      observe(root, settings) { this.root = root; this.settings = settings; this.connected = true; }
      disconnect() { this.connected = false; }
    },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; resizeObservers.push(this); }
      observe() {} disconnect() {} fire(entries) { this.callback(entries, this); }
    },
    PerformanceObserver: class {
      static supportedEntryTypes = ['longtask'];
      constructor(callback) { this.callback = callback; performanceObservers.push(this); }
      observe() {} disconnect() { this.disconnected = true; }
    }
  });
  if (options.hydration) {
    Object.assign(window, { Element: PageElement, DocumentFragment: PageFragment, Document: PageDocument,
      DOMImplementation: PageImplementation, Range: PageRange, XMLSerializer: PageSerializer });
    document.implementation = new PageImplementation();
  }
  if (!options.noIdle) {
    window.requestIdleCallback = callback => { idles.set(++nextId, callback); return nextId; };
    window.cancelIdleCallback = handle => idles.delete(handle);
  }
  if (options.io) window.IntersectionObserver = class {
    constructor(callback, settings) { this.callback = callback; this.settings = settings; this.targets = new Set(); intersections.push(this); }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
    sample() {
      const root = this.settings.root?.getBoundingClientRect() || { top: 0, bottom: window.innerHeight };
      const entries = [...this.targets].map(target => {
        const rect = target.getBoundingClientRect();
        return { target, isIntersecting: rect.bottom >= root.top - 350 && rect.top <= root.bottom + 350 };
      });
      this.callback(entries);
      return entries;
    }
  };
  window.history = {
    pushState(state, title, url) { if (url) window.location = new URL(url, window.location); this.state = state; },
    replaceState(state, title, url) { if (url) window.location = new URL(url, window.location); this.state = state; }
  };
  const notebook = hostname !== 'gemini.google.com';
  const scroller = document.body.appendChild(document.createElement(notebook ? 'div' : 'infinite-scroller'));
  scroller.className = notebook ? 'chat-panel-content' : 'chat-history';
  scroller.style.overflowY = 'auto';
  scroller.rect = { top: 0, bottom: 900, left: 0, height: 900, width: 600 };
  const turns = [];
  function addTurn(text = '轮次文本', nodeCount = 2, tag = 'div', className = notebook ? 'chat-message-pair' : 'conversation-container') {
    const shell = scroller.appendChild(document.createElement(tag)); shell.className = className;
    const position = turns.length;
    shell.rect = { top: -20000 + position * 110, bottom: -19900 + position * 110, left: 0, height: 100, width: 600 };
    for (let count = 0; count < nodeCount; count++) {
      const explicit = className === (notebook ? 'chat-message-pair' : 'conversation-container');
      const child = document.createElement(count === 0 && explicit ? (notebook ? 'chat-message' : 'user-query') : 'span');
      child.textContent = count === 0 ? text : '内容'; shell.appendChild(child);
    }
    turns.push(shell); return shell;
  }
  for (let count = 0; count < (options.turns ?? 10); count++) addTurn(`轮次 ${count + 1} 独特关键词-${count + 1}`, options.nodes ?? 2);
  let input; let send;
  if (!options.noInput) {
    const area = document.body.appendChild(document.createElement(notebook ? 'query-box' : 'rich-textarea'));
    input = area.appendChild(document.createElement(notebook ? 'textarea' : 'div'));
    if (notebook) input.className = 'query-box-input';
    else { input.className = 'ql-editor'; input.setAttribute('contenteditable', 'true'); }
    send = area.appendChild(document.createElement('button')); send.className = notebook ? 'submit-button' : 'send-button';
  }
  const context = vm.createContext(window, { codeGeneration: { strings: false, wasm: false } });
  function runFrame() { clock += 16; for (const [handle, callback] of [...frames]) if (frames.delete(handle)) callback(clock); }
  function frame() {
    runFrame();
    if (!options.manualTiming && window.__geminiNotebookTurbo?.getStats().totalTurns === 0) { advance(350); runFrame(); }
  }
  function idle() { for (const [handle, callback] of [...idles]) if (idles.delete(handle)) callback({ timeRemaining: () => 50 }); }
  function advance(ms) {
    const end = clock + ms;
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((first, second) => first[1].at - second[1].at)[0];
      if (!next) break;
      clock = next[1].at; timers.delete(next[0]); next[1].callback();
    }
    clock = end;
  }
  function flush() {
    if (!options.manualTiming) advance(350);
    for (let count = 0; count < 30 && (frames.size || idles.size); count++) { if (frames.size) frame(); if (idles.size) idle(); }
    assert.equal(frames.size + idles.size, 0, 'scheduled work settles');
  }
  const page = {
    window, document, scroller, turns, input, send, timers, intervals, frames, idles, mutations, intersections, resizeObservers, performanceObservers, stored, calls,
    addTurn, frame, idle, advance, flush,
    select(shell) { selection = { isCollapsed: false, rangeCount: 1, toString: () => '选区', getRangeAt: () => ({ intersectsNode: node => node === shell }) }; },
    clearSelection() { selection = null; },
    useSelection(value) { selection = value; },
    heartbeat() { for (const timer of [...intervals.values()]) timer.callback(); },
    inject() { script.runInContext(context); return window.__geminiNotebookTurbo; },
    notify(target = scroller) { for (const observer of mutations) if (observer.connected && (observer.root === target || observer.settings.subtree && observer.root.contains(target))) observer.callback([{ target, type: 'childList' }]); },
    control(id) { return document.getElementById('gnt-hud-host').shadowRoot.getElementById(id); },
    get api() { return window.__geminiNotebookTurbo; }
  };
  return page;
}

async function finishSend(page, pending) {
  for (let count = 0; count < 5; count++) { page.advance(160); await Promise.resolve(); }
  return pending;
}

test('metadata is exact, single-file, document-start and target scope is inert elsewhere', () => {
  const header = source.match(/^\/\/ ==UserScript==\n[\s\S]*?\/\/ ==\/UserScript==\n/)?.[0];
  assert.ok(header);
  const values = name => [...header.matchAll(new RegExp('^// @' + name + '\\s+(.+)$', 'gm'))].map(match => match[1]);
  assert.deepEqual(values('name'), ['Gemini & Notebook 长对话极速引擎 (Turbo)']);
  assert.deepEqual(values('namespace'), ['local.gemini-notebook.turbo']);
  assert.deepEqual(values('version'), ['1.0.0']);
  assert.deepEqual(values('match'), ['https://gemini.google.com/*', 'https://notebook.google.com/*', 'https://notebooklm.google.com/*']);
  assert.deepEqual(values('run-at'), ['document-start']);
  for (const [key, value] of [['grant', 'none'], ['sandbox', 'raw'], ['inject-into', 'page']]) assert.deepEqual(values(key), [value]);
  assert.equal(values('description').length, 1);
  assert.doesNotMatch(header, /@require|@resource/);
  assert.doesNotMatch(source, /\r|\beval\s*\(|new Function/);
  for (const [hostname, options] of [['example.com', {}], ['gemini.google.com.evil.test', {}], ['gemini.google.com', { frame: true }], ['notebook.google.com', { protocol: 'http:' }]]) {
    const page = createPage(hostname, options); const resize = page.window.ResizeObserver; const push = page.window.history.pushState;
    assert.equal(page.inject(), undefined); assert.equal(page.window.ResizeObserver, resize); assert.equal(page.window.history.pushState, push);
    assert.equal(page.document.getElementById('gnt-hud-host'), null); assert.equal(page.intervals.size, 0);
  }
});

test('both adapters prioritize parent turns, use site defaults and select real scrollers', () => {
  for (const hostname of ['gemini.google.com', 'notebook.google.com', 'notebooklm.google.com']) {
    const page = createPage(hostname); page.inject(); page.frame();
    assert.equal(page.api.getStats().totalTurns, 10);
    assert.equal(page.api.getConfig().keepRecentTurns, hostname === 'gemini.google.com' ? 6 : 4);
    assert.equal(page.api.getStats().selectors.scroller, hostname === 'gemini.google.com' ? 'infinite-scroller.chat-history' : '.chat-panel-content');
    assert.equal(page.api.getStats().selectors.turns, hostname === 'gemini.google.com' ? '.conversation-container' : '.chat-message-pair');
    assert.ok(Object.isFrozen(page.api));
    assert.equal(page.document.querySelectorAll('#gnt-perf-style').length, 1);
  }
});

test('fragment parking preserves shell, all node identities, inline priorities, zero-child preview and >80% DOM savings', () => {
  const page = createPage('gemini.google.com', { turns: 50, nodes: 200 });
  const shell = page.turns[0]; const original = [...shell.childNodes];
  shell.style.setProperty('min-height', '17px', 'important'); shell.style.height = 'auto';
  const initialElements = page.scroller.querySelectorAll('*').length;
  page.inject(); page.frame();
  assert.equal(page.api.getStats().hibernatedTurns, 44, 'one read phase precedes the entire parking batch');
  assert.equal(shell.parentNode, page.scroller);
  assert.equal(shell.childNodes.length, 0);
  assert.equal(original[0].parentNode.nodeType, 11);
  assert.equal(original[0].parentNode.isConnected, false);
  assert.equal(shell.style.height, '100px'); assert.equal(shell.style.minHeight, '100px');
  assert.equal(shell.dataset.gntHibernated, '1'); assert.match(shell.dataset.gntPreview, /^#1 · 轮次 1/);
  page.flush();
  assert.equal(page.api.getStats().hibernatedTurns, 44);
  assert.equal(page.api.getStats().savedNodes, 17600);
  assert.ok(1 - page.scroller.querySelectorAll('*').length / initialElements > 0.8);
  page.api.thawAll();
  assert.equal(shell.childNodes.length, original.length);
  original.forEach((node, position) => assert.equal(shell.childNodes[position], node));
  assert.equal(shell.style.minHeight, '17px'); assert.equal(shell.style.getPropertyPriority('min-height'), 'important');
  assert.equal(shell.style.height, 'auto'); assert.equal(shell.dataset.gntHibernated, undefined); assert.equal(shell.dataset.gntPreview, undefined);
  assert.equal(page.api.getStats().savedNodes, 0);
});

test('height fallback uses 120px without a second geometry read', () => {
  const page = createPage(); page.turns[0].rect.height = 0;
  Object.defineProperty(page.turns[0], 'offsetHeight', { value: 222 });
  page.turns[1].rect.height = 0;
  page.inject(); page.frame();
  assert.equal(page.turns[0].style.height, '120px'); assert.equal(page.turns[1].style.height, '120px');
});

test('active element, nonempty Selection, editors, forms, dialogs, buffer and recent streaming turns stay live', () => {
  const page = createPage('notebooklm.google.com', { turns: 16 });
  page.document.activeElement = page.turns[0].firstChild;
  page.select(page.turns[1]);
  for (const [position, tag, attributes] of [[2, 'textarea', {}], [3, 'input', {}], [4, 'div', { contenteditable: 'true' }], [5, 'div', { role: 'dialog' }]]) {
    const child = page.document.createElement(tag); for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value); page.turns[position].appendChild(child);
  }
  page.turns[7].rect = { top: -100, bottom: 0, height: 100 };
  const stop = page.document.body.appendChild(page.document.createElement('button')); stop.setAttribute('aria-label', 'Stop response');
  page.inject(); page.flush();
  for (const position of [0, 1, 2, 3, 4, 5, 7, 12, 13, 14, 15]) assert.equal(page.turns[position].dataset.gntHibernated, undefined, `protected #${position + 1}`);
  assert.equal(page.turns[8].dataset.gntHibernated, '1');
  assert.equal(page.api.getStats().streaming, true); assert.equal(page.document.documentElement.dataset.gntStreaming, '1');
});

test('typing defers parking, but scrolling can still thaw; IntersectionObserver uses 350px prewarm', () => {
  const page = createPage('gemini.google.com', { io: true }); page.inject(); page.frame();
  assert.equal(page.intersections[0].settings.root, page.scroller);
  assert.equal(page.intersections[0].settings.rootMargin, '350px 0px');
  page.api.thawAll(false);
  page.input.dispatchEvent(new FakeEvent('input', { bubbles: true })); page.api.sweepNow();
  assert.equal(page.api.getStats().hibernatedTurns, 0);
  page.advance(550); page.flush(); assert.ok(page.api.getStats().hibernatedTurns > 0);
  page.input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  page.intersections[0].callback([{ target: page.turns[0], isIntersecting: true }]);
  page.frame();
  assert.equal(page.turns[0].dataset.gntHibernated, undefined);
  assert.equal(page.api.getStats().lastInputMs >= 0, true);
});

test('unknown list blocks remain untouched and explicit parent turns deduplicate nested turns', () => {
  const page = createPage('gemini.google.com', { turns: 0 });
  for (let count = 0; count < 8; count++) page.addTurn(`安全块 ${count}`, 2, 'section', 'message-block');
  const nav = page.scroller.appendChild(page.document.createElement('nav')); nav.className = 'message-block'; nav.textContent = '导航';
  const form = page.scroller.appendChild(page.document.createElement('section')); form.className = 'message-block'; form.appendChild(page.document.createElement('textarea'));
  page.inject(); page.frame(); assert.equal(page.api.getStats().totalTurns, 0); assert.equal(page.api.getStats().selectors.turns, '');
  page.api.sweepNow(); assert.equal(page.api.getStats().totalTurns, 0, 'unknown structures are not virtualized');
  const nested = page.document.createElement('section'); nested.className = 'conversation-container'; nested.textContent = '子轮次';
  page.api.thawAll(false); page.turns[0].className = 'conversation-container'; page.turns[0].appendChild(nested);
  page.api.sweepNow(); assert.equal(page.api.getStats().totalTurns, 1);
  const small = createPage('gemini.google.com', { turns: 0 });
  for (let count = 0; count < 3; count++) small.addTurn('不足四块', 1, 'section', 'fallback');
  small.inject(); small.frame(); assert.equal(small.api.getStats().totalTurns, 0);
});

test('scroll shield resets after 100ms, toggles independently, focus mode is Notebook-only and shell CSS has visible pseudo-elements', () => {
  const page = createPage('notebook.google.com'); page.inject(); page.frame();
  page.turns[9].dispatchEvent(new FakeEvent('wheel', { bubbles: true })); assert.equal(page.document.documentElement.dataset.gntScrolling, '1');
  page.advance(90); page.turns[9].dispatchEvent(new FakeEvent('scroll')); page.advance(99);
  assert.equal(page.document.documentElement.dataset.gntScrolling, '1'); page.advance(1); assert.equal(page.document.documentElement.dataset.gntScrolling, undefined);
  page.api.setConfig({ focusChat: true }); assert.equal(page.document.documentElement.dataset.gntFocusChat, '1');
  page.api.setConfig({ pointerShield: false }); page.turns[9].dispatchEvent(new FakeEvent('wheel', { bubbles: true })); assert.equal(page.document.documentElement.dataset.gntScrolling, undefined);
  assert.ok(page.control('focusChat'));
  const style = page.document.getElementById('gnt-perf-style').textContent;
  assert.match(style, /\[data-gnt-hibernated="1"\]::before/);
  assert.match(style, /contain:strict!important;content-visibility:visible!important/);
  assert.match(style, /pointer-events:none!important/); assert.match(style, /backdrop-filter:none!important/);
  assert.match(style, /flex:0 0 0!important/);
  const gemini = createPage(); gemini.inject(); gemini.frame(); gemini.api.setConfig({ focusChat: true });
  assert.equal(gemini.document.documentElement.dataset.gntFocusChat, undefined); assert.ok(gemini.control('focusChat'));
});

test('ResizeObserver filters parked shells and descendants without suppressing visible entries or observer identity', () => {
  const page = createPage(); const Native = page.window.ResizeObserver; page.inject(); page.frame();
  const callbacks = [];
  const observer = new page.window.ResizeObserver((entries, instance) => callbacks.push({ entries, instance }));
  assert.ok(observer instanceof Native);
  const parked = page.turns[0];
  const inside = page.document.createElement('span'); parked.appendChild(inside);
  observer.fire([{ target: parked }, { target: inside }]); assert.equal(callbacks.length, 0);
  const live = { target: page.turns[9] };
  observer.fire([{ target: inside }, live]); assert.equal(callbacks.length, 1); assert.equal(callbacks[0].entries.length, 1);
  assert.equal(callbacks[0].entries[0], live); assert.equal(callbacks[0].instance, observer);
  observer.fire([live]); assert.equal(callbacks.length, 2);
});

test('SPA push/replace/pop thaw synchronously, clear old index, rebind replacement container, and disabled mode restores nodes', () => {
  const page = createPage(); const first = page.turns[0].firstChild; page.inject(); page.frame();
  page.window.history.pushState({}, '', '/chat/two');
  assert.equal(page.turns[0].firstChild, first); assert.equal(page.api.getStats().totalTurns, 0);
  page.frame(); assert.equal(page.turns[0].childNodes.length, 0);
  page.window.history.replaceState({}, '', '/chat/three'); assert.equal(page.turns[0].firstChild, first);
  page.frame(); page.window.dispatchEvent(new FakeEvent('popstate')); assert.equal(page.turns[0].firstChild, first);
  const replacement = page.document.createElement('infinite-scroller'); replacement.className = 'chat-history';
  page.scroller.remove(); page.document.body.appendChild(replacement); page.frame();
  assert.equal(page.api.getStats().totalTurns, 0); assert.equal(page.api.search('独特关键词').length, 0);
  replacement.appendChild(page.turns[0]); page.api.sweepNow();
  assert.equal(page.api.getStats().totalTurns, 1);
  const disabled = createPage(); const node = disabled.turns[0].firstChild; disabled.inject(); disabled.frame();
  disabled.api.setConfig({ enabled: false }); assert.equal(disabled.turns[0].firstChild, node); disabled.flush();
  assert.equal(disabled.api.getStats().hibernatedTurns, 0); assert.equal(disabled.document.documentElement.dataset.gntEnabled, undefined);
});

test('Notebook injection uses native textarea setter, input/change, delayed button readiness and one send click', async () => {
  const page = createPage('notebooklm.google.com'); page.inject(); page.frame();
  const events = []; page.input.addEventListener('input', event => events.push(event)); page.input.addEventListener('change', event => events.push(event));
  page.send.disabled = true;
  const pending = page.api.injectAndSend('完整草稿\n第二行');
  assert.equal(page.input.value, '完整草稿\n第二行'); assert.equal(page.input.nativeSets, 1);
  assert.deepEqual(events.map(event => event.type), ['input', 'change']); assert.ok(events.every(event => event.bubbles));
  page.advance(40); await Promise.resolve(); page.send.disabled = false;
  assert.equal(await finishSend(page, pending), true); assert.equal(page.send.clicks, 1); assert.equal(page.api.getDraft(), '');
  assert.equal(page.api.getStats().selectors.input, 'textarea.query-box-input');
});

test('Gemini injection writes exact text safely, emits InputEvent and clicks native send; execCommand success remains supported', async () => {
  for (const execSuccess of [false, true]) {
    const page = createPage(); page.input.textContent = '占位内容';
    if (execSuccess) page.document.execCommand = (command, show, text) => { assert.equal(command, 'insertText'); page.input.textContent = text; return true; };
    page.inject(); page.frame(); const events = []; page.input.addEventListener('input', event => events.push(event));
    assert.equal(await finishSend(page, page.api.injectAndSend('<unsafe> & 真实文本\n换行')), true);
    assert.equal(page.input.textContent, '<unsafe> & 真实文本\n换行'); assert.equal(page.input.querySelector('unsafe'), null);
    assert.equal(page.send.clicks, 1); assert.equal(events.length, 1); assert.equal(events[0].inputType, 'insertText'); assert.ok(events[0].bubbles);
    assert.equal(page.document.activeElement, page.input);
  }
});

test('failed sends retain draft, fallback Enter is attempted, and accepted fallback can clear draft', async () => {
  for (const hostname of ['gemini.google.com', 'notebook.google.com']) {
    const page = createPage(hostname); page.inject(); page.frame(); page.send.disabled = true;
    const keys = []; page.input.addEventListener('keydown', event => keys.push(event.key));
    const pending = page.api.injectAndSend('不能丢失的草稿');
    assert.equal(await finishSend(page, pending), false); assert.equal(page.api.getDraft(), '不能丢失的草稿');
    assert.equal(page.control('draft').value, '不能丢失的草稿'); assert.deepEqual(keys, ['Enter']); assert.match(page.control('status').textContent, /草稿已保留/);
  }
  const absent = createPage('notebook.google.com', { noInput: true }); absent.inject(); absent.frame();
  assert.equal(await absent.api.injectAndSend('保留'), false); assert.equal(absent.api.getDraft(), '保留');
  const accepted = createPage('notebook.google.com'); accepted.inject(); accepted.frame(); accepted.send.disabled = true;
  accepted.input.addEventListener('keydown', () => { accepted.input.value = ''; });
  assert.equal(await finishSend(accepted, accepted.api.injectAndSend('原生 Enter 成功')), true); assert.equal(accepted.api.getDraft(), '');
});

test('instant search indexes live and parked text, renders safe highlights and jump thaws only the hit', () => {
  const page = createPage('notebooklm.google.com', { turns: 20 });
  const original = page.turns[0].firstChild; page.inject(); page.flush();
  assert.equal(page.api.search('独特关键词-1').some(result => result.number === 1), true);
  assert.equal(page.api.search('独特关键词-20')[0].number, 20);
  const before = page.api.getStats().hibernatedTurns;
  page.api.openSearch(); page.control('search-input').value = '独特关键词-1'; page.control('search-input').dispatchEvent(new FakeEvent('input'));
  const resultButton = page.control('results').firstChild; assert.ok(resultButton.querySelector('mark')); resultButton.click();
  assert.equal(page.turns[0].firstChild, original); assert.equal(page.api.getStats().hibernatedTurns, before - 1);
  assert.equal(page.turns[0].scrolled.behavior, 'smooth'); assert.equal(page.turns[0].scrolled.block, 'center'); assert.equal(page.turns[0].classList.contains('gnt-search-hit'), true);
  page.advance(1801); assert.equal(page.turns[0].classList.contains('gnt-search-hit'), false);
  page.control('search-expand').click(); assert.equal(page.api.getStats().hibernatedTurns, 0);
  page.control('search-resume').click(); page.flush(); assert.ok(page.api.getStats().hibernatedTurns > 0);
  page.turns[19].firstChild.textContent = '新流式文本'; page.notify(page.turns[19].firstChild); page.frame();
  assert.equal(page.api.search('新流式文本')[0].number, 20);
});

test('HUD shortcuts, draft retention, IME, presets, folding, safe diagnostics and Long Tasks work', async () => {
  const page = createPage(); page.turns[1].rect = { top: 50, bottom: 850, height: 800 };
  const block = page.document.createElement('pre'); block.textContent = '大型代码'; block.rect = { top: 60, bottom: 760, height: 700 };
  page.turns[1].appendChild(block); page.inject(); page.api.setConfig({ foldHeavy: true }); page.frame();
  assert.ok(block.classList.contains('gnt-folded')); block.dispatchEvent(new FakeEvent('click', { bubbles: true, clientY: 62 })); assert.ok(block.classList.contains('gnt-unfolded'));
  page.document.dispatchEvent(new FakeEvent('keydown', { altKey: true, key: 'k' })); assert.equal(page.control('composer').hidden, false);
  page.control('draft').value = '本地草稿'; page.control('draft').dispatchEvent(new FakeEvent('input'));
  page.control('draft').dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true })); assert.equal(page.send.clicks, 0);
  page.control('draft').dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })); assert.equal(page.control('composer').hidden, true);
  page.api.openComposer(); assert.equal(page.control('draft').value, '本地草稿');
  page.document.dispatchEvent(new FakeEvent('keydown', { altKey: true, key: 'f' })); assert.equal(page.control('search').hidden, false);
  page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('close-panel').click(); assert.equal(page.control('panel').hidden, true);
  assert.equal(page.control('capsule').getAttribute('aria-expanded'), 'false');
  page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('panel').dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(page.control('panel').hidden, true);
  page.control('preset').value = 'fast'; page.control('preset').dispatchEvent(new FakeEvent('change')); assert.equal(page.api.getConfig().keepRecentTurns, 3);
  page.control('preset').value = 'balanced'; page.control('preset').dispatchEvent(new FakeEvent('change')); assert.equal(page.api.getConfig().keepRecentTurns, 6);
  page.performanceObservers[0].callback({ getEntries: () => [{ duration: 80 }, { duration: 110 }] });
  assert.equal(page.api.getStats().longTasks, 2); assert.equal(page.api.getStats().lastBlockingMs, 60);
  page.control('copy').click(); await Promise.resolve(); assert.doesNotMatch(page.window.copied, /独特关键词|本地草稿|新流式文本/);
  assert.equal(JSON.parse(page.window.copied).site, 'Gemini');
});

test('configuration handles blocked/corrupt storage, optional APIs and startup before body exists', () => {
  for (const options of [{ storageError: true }, { stored: '{invalid' }, { stored: 'null' }]) {
    const page = createPage('gemini.google.com', options); page.inject(); page.frame(); assert.equal(page.api.getConfig().keepRecentTurns, 6);
    assert.doesNotThrow(() => page.api.setConfig({ gpuLite: false }));
  }
  const page = createPage('notebooklm.google.com', { noIdle: true, turns: 40, stored: '{"keepRecentTurns":3,"gpuLite":false}' });
  page.window.ResizeObserver = undefined; page.window.PerformanceObserver = undefined; page.window.InputEvent = undefined;
  page.inject(); page.frame(); assert.equal(page.api.getConfig().keepRecentTurns, 3); assert.equal(page.api.getConfig().gpuLite, false);
  for (let count = 0; count < 5; count++) page.advance(40);
  assert.equal(page.api.getStats().hibernatedTurns, 37);
  page.api.setConfig({ keepRecentTurns: -10, enabled: 'bad' }); assert.equal(page.api.getConfig().keepRecentTurns, 1); assert.equal(page.api.getConfig().enabled, true);
  const early = createPage('gemini.google.com', { loading: true }); const body = early.document.body; early.document.body = null;
  early.inject(); assert.equal(early.document.getElementById('gnt-hud-host'), null);
  early.document.body = body; early.document.dispatchEvent(new FakeEvent('DOMContentLoaded')); early.frame();
  assert.ok(early.document.getElementById('gnt-hud-host')); assert.equal(early.document.querySelectorAll('#gnt-perf-style').length, 1);
});

test('disconnected turns are released and destroy restores DOM, APIs, flags, styles and all scheduled work', () => {
  const page = createPage('gemini.google.com', { turns: 30 });
  const nativeResize = page.window.ResizeObserver; const push = page.window.history.pushState;
  const original = page.turns[1].firstChild; page.inject(); page.flush();
  page.turns[0].remove(); page.api.sweepNow(); assert.equal(page.api.getStats().totalTurns, 29);
  assert.equal(page.api.search('独特关键词-1').some(result => result.number === 1 && result.element === page.turns[0]), false);
  page.input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  page.turns[29].dispatchEvent(new FakeEvent('wheel', { bubbles: true }));
  const api = page.api; api.destroy();
  assert.equal(page.turns[1].firstChild, original); assert.equal(page.window.ResizeObserver, nativeResize); assert.equal(page.window.history.pushState, push);
  assert.equal(page.document.getElementById('gnt-hud-host'), null); assert.equal(page.document.getElementById('gnt-perf-style'), null);
  assert.equal(page.document.documentElement.dataset.gntEnabled, undefined); assert.equal(page.api, undefined);
  assert.equal(page.timers.size + page.frames.size + page.idles.size + page.intervals.size, 0);
  assert.equal(page.document.listeners.length, 0); assert.equal(page.window.listeners.length, 0);
  assert.ok(page.mutations.every(observer => !observer.connected)); assert.equal(page.performanceObservers[0].disconnected, true);
  assert.doesNotThrow(() => api.destroy()); assert.equal(api.sweepNow().totalTurns, 0);
  api.setConfig({ enabled: true }); assert.equal(page.document.documentElement.dataset.gntEnabled, undefined);
});

test('increasing recent-turn protection thaws newly protected shells, scroll boundaries thaw while typing, and text indexes are capped', () => {
  const page = createPage('gemini.google.com', { turns: 20 });
  page.turns[0].firstChild.textContent = 'a'.repeat(21000) + '超限文本';
  page.inject(); page.flush(); assert.equal(page.api.getStats().hibernatedTurns, 14);
  assert.ok(page.turns[7].dataset.gntHibernated);
  page.api.setConfig({ keepRecentTurns: 12 }); page.flush();
  assert.equal(page.api.getStats().hibernatedTurns, 8); assert.equal(page.turns[8].dataset.gntHibernated, undefined);
  assert.equal(page.api.search('超限文本').length, 0);
  const node = page.turns[0]; page.input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  node.rect = { top: 50, bottom: 150, height: 100 };
  node.dispatchEvent(new FakeEvent('wheel', { bubbles: true })); page.frame();
  assert.equal(node.dataset.gntHibernated, undefined, 'scroll thaw is not blocked by typing');
});

test('destroy during an asynchronous send settles the promise without clicking or losing draft', async () => {
  const page = createPage('notebook.google.com'); page.inject(); page.frame();
  const api = page.api; const pending = api.injectAndSend('销毁时保留'); api.destroy();
  assert.equal(await pending, false); assert.equal(page.send.clicks, 0); assert.equal(api.getDraft(), '销毁时保留');
  assert.equal(page.timers.size + page.frames.size + page.idles.size + page.intervals.size, 0);
});

test('Trusted Types: no HTML sinks exist and HUD, composer, search and sending work with throwing setters', async () => {
  auditSinks();
  for (const hostname of ['gemini.google.com', 'notebook.google.com']) {
    const page = createPage(hostname);
    assert.throws(() => { page.document.createElement('div').innerHTML = '<div>blocked</div>'; }, /TrustedHTML/);
    assert.doesNotThrow(() => page.inject()); page.flush();
    assert.ok(page.document.getElementById('gnt-hud-host').shadowRoot);
    page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('close-panel').click(); assert.equal(page.control('panel').hidden, true);
  assert.equal(page.control('capsule').getAttribute('aria-expanded'), 'false');
  page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('panel').dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(page.control('panel').hidden, true);
    assert.equal(page.control('open-composer'), null);
    page.api.openComposer(); assert.equal(page.control('composer').hidden, false);
    page.control('draft').value = 'CSP 下的安全草稿'; page.control('draft').dispatchEvent(new FakeEvent('input'));
    assert.equal(page.api.getDraft(), 'CSP 下的安全草稿');
    assert.equal(await finishSend(page, page.api.injectAndSend(page.api.getDraft())), true);
    assert.equal(page.send.clicks, 1);
    page.control('open-search').click(); page.control('search-input').value = '独特关键词-1';
    page.control('search-input').dispatchEvent(new FakeEvent('input'));
    assert.equal(page.control('search').hidden, false); assert.ok(page.control('results').firstChild.querySelector('mark'));
    page.control('results').firstChild.click(); assert.ok(page.turns[0].scrolled);
  }
});

test('Angular internal comments park with elements in original order, without touching sibling anchors or shells', () => {
  for (const hostname of ['gemini.google.com', 'notebooklm.google.com']) {
    const page = createPage(hostname);
    const shell = page.turns[0];
    const originalElements = [...shell.childNodes];
    const internal = page.document.createComment('container');
    const bindings = page.document.createComment('bindings={"ng-reflect-ng-if":"true"}');
    shell.replaceChildren(internal, originalElements[0], bindings, originalElements[1]);
    const originalChildren = [...shell.childNodes];
    for (const turn of page.turns.slice(1)) turn.appendChild(page.document.createComment('container'));
    const before = page.document.createComment('@for start');
    const after = page.document.createComment('@for end');
    const between = page.document.createComment('sibling view anchor');
    page.scroller.replaceChildren(before, shell, between, ...page.turns.slice(1), after);
    const siblings = [...page.scroller.childNodes];
    page.inject(); page.flush();
    assert.equal(shell.dataset.gntHibernated, '1'); assert.equal(shell.childNodes.length, 0);
    assert.equal(page.api.getStats().hibernatedTurns, hostname === 'gemini.google.com' ? 4 : 6);
    const fragment = internal.parentNode; assert.equal(fragment.nodeType, 11);
    originalChildren.forEach((node, position) => assert.equal(fragment.childNodes[position], node));
    siblings.forEach((node, position) => assert.equal(page.scroller.childNodes[position], node));
    for (const anchor of [before, between, after]) assert.equal(anchor.parentNode, page.scroller);
    page.api.thawAll();
    originalChildren.forEach((node, position) => assert.equal(shell.childNodes[position], node));
    assert.equal(internal.parentNode, shell); assert.equal(bindings.parentNode, shell);
    siblings.forEach((node, position) => assert.equal(page.scroller.childNodes[position], node));
  }
});

test('expanded visible scrollers use the nearest bounded overflow ancestor or viewport, not a permanently warm root', () => {
  for (const overflow of ['auto', 'scroll', 'overlay', null]) {
    const page = createPage('gemini.google.com', { io: true, turns: 20 });
    page.scroller.style.overflowY = 'visible';
    page.scroller.rect = { top: 0, bottom: 60000, height: 60000 };
    let outer = null;
    if (overflow) {
      outer = page.document.createElement('div'); outer.id = 'chat-history'; outer.className = 'chat-history-scroll-container';
      outer.style.overflowY = overflow; outer.rect = { top: 400, bottom: 700, height: 300 };
      page.document.body.appendChild(outer); outer.appendChild(page.scroller);
    } else {
      page.document.body.style.overflowY = 'auto'; page.document.documentElement.style.overflowY = 'scroll';
    }
    page.turns.forEach((turn, position) => { turn.rect = { top: 5000 + position * 200, bottom: 5100 + position * 200, height: 100 }; });
    page.inject(); page.frame();
    const observer = page.intersections[0]; assert.equal(observer.settings.root, outer);
    assert.equal(observer.settings.rootMargin, '350px 0px');
    const entries = observer.sample(); assert.ok(entries.every(entry => !entry.isIntersecting));
    page.flush(); assert.equal(page.api.getStats().hibernatedTurns, 14);
    page.turns[0].rect = { top: 450, bottom: 550, height: 100 }; observer.sample();
    page.frame();
    assert.equal(page.turns[0].dataset.gntHibernated, undefined, 'visible target thaws');
  }
});

test('without IO, buffer geometry uses the actual scroll ancestor and ancestor scroll events thaw turns', () => {
  const page = createPage(); page.scroller.style.overflowY = 'visible'; page.window.getComputedStyle = undefined;
  const outer = page.document.createElement('div'); outer.style.overflowY = 'auto'; outer.rect = { top: 400, bottom: 700, height: 300 };
  page.document.body.appendChild(outer); outer.appendChild(page.scroller);
  page.turns[0].rect = { top: -1000, bottom: -900, height: 100 };
  page.inject(); page.flush(); assert.equal(page.turns[0].dataset.gntHibernated, '1', 'outside ancestor buffer despite being inside viewport buffer');
  page.turns[0].rect = { top: 450, bottom: 550, height: 100 };
  outer.dispatchEvent(new FakeEvent('scroll')); page.frame();
  assert.equal(page.turns[0].dataset.gntHibernated, undefined); assert.equal(page.document.documentElement.dataset.gntScrolling, '1');
  const viewport = createPage('gemini.google.com', { io: true }); viewport.scroller.style.overflowY = 'visible';
  viewport.scroller.rect = { top: 0, bottom: 60000, height: 60000 }; viewport.turns[0].rect = { top: -1000, bottom: -900, height: 100 };
  viewport.inject(); viewport.frame(); assert.equal(viewport.intersections[0].settings.root, null);
  assert.equal(viewport.turns[0].dataset.gntHibernated, '1', '350px buffer no longer retains distant turns');
});

test('scroll-root discovery skips unbounded or zero-height overflow ancestors and accepts genuinely overflowing tall roots', () => {
  const page = createPage('gemini.google.com', { io: true });
  page.scroller.style.overflowY = 'auto'; page.scroller.rect = { top: 0, bottom: 60000, height: 60000 }; page.scroller.scrollHeight = 60000;
  const unbounded = page.document.createElement('div'); unbounded.style.overflowY = 'scroll'; unbounded.rect = { top: 0, bottom: 60000, height: 60000 }; unbounded.scrollHeight = 60000;
  const zero = page.document.createElement('div'); zero.style.overflowY = 'auto'; zero.rect = { top: 0, bottom: 0, height: 0 };
  const outer = page.document.createElement('div'); outer.style.overflowY = 'overlay'; outer.rect = { top: 0, bottom: 800, height: 800 };
  page.document.body.appendChild(outer); outer.appendChild(zero); zero.appendChild(unbounded); unbounded.appendChild(page.scroller);
  page.inject(); page.frame(); assert.equal(page.intersections[0].settings.root, outer);
  outer.rect = { top: 0, bottom: 1200, height: 1200 }; outer.scrollHeight = 30000;
  page.heartbeat(); assert.equal(page.intersections[0].settings.root, outer, 'overflow extent proves a taller root is bounded');
  outer.scrollHeight = 1200; page.heartbeat(); page.frame();
  assert.ok(page.intersections[page.intersections.length - 1].settings.root === outer, 'stable heartbeat never reads or re-resolves layout');
  page.window.history.pushState({}, '', '/chat/new'); page.frame();
  assert.equal(page.intersections[page.intersections.length - 1].settings.root, null, 'route binding re-resolves layout');
});

test('same-path history state and hash changes keep parked fragments/index intact; pathname or search changes thaw immediately', () => {
  const page = createPage(); const original = page.turns[0].firstChild; page.inject(); page.flush();
  const before = page.api.getStats().hibernatedTurns; const fragment = original.parentNode;
  for (const [method, url] of [['replaceState', '/chat/one'], ['pushState', '/chat/one'], ['replaceState', '/chat/one#hash'], ['replaceState', undefined]]) {
    page.window.history[method]({ angular: true }, '', url);
    assert.equal(page.turns[0].childNodes.length, 0); assert.equal(original.parentNode, fragment);
    assert.equal(page.api.getStats().hibernatedTurns, before); assert.equal(page.api.getStats().totalTurns, 10);
  }
  page.window.history.replaceState({}, '', '/chat/one?conversation=two');
  assert.equal(page.turns[0].firstChild, original); assert.equal(page.api.getStats().totalTurns, 0);
  page.flush(); assert.equal(page.turns[0].childNodes.length, 0);
  page.window.history.pushState({}, '', '/chat/another'); assert.equal(page.turns[0].firstChild, original);
});

test('removed HUD/style self-heal repeatedly, preserve drafts and release old HUD listeners without disturbing parked turns', () => {
  const page = createPage('notebooklm.google.com'); page.inject(); page.flush();
  page.api.openComposer(); page.control('draft').value = '重挂载后保留'; page.control('draft').dispatchEvent(new FakeEvent('input'));
  const before = page.api.getStats().hibernatedTurns; const globalListeners = page.document.listeners.length;
  const countListeners = root => root.listeners.length + root.childNodes.reduce((total, child) => total + countListeners(child), 0);
  for (let count = 0; count < 3; count++) {
    const old = page.document.getElementById('gnt-hud-host'); assert.ok(countListeners(old.shadowRoot) > 0);
    old.remove(); page.document.getElementById('gnt-perf-style').remove(); page.heartbeat();
    const replacement = page.document.getElementById('gnt-hud-host'); assert.ok(replacement && replacement !== old);
    assert.equal(page.document.querySelectorAll('#gnt-hud-host').length, 1);
    assert.equal(page.document.querySelectorAll('#gnt-perf-style').length, 1); assert.equal(countListeners(old.shadowRoot), 0);
    assert.equal(page.control('draft').value, '重挂载后保留'); assert.equal(page.api.getDraft(), '重挂载后保留');
    assert.equal(page.api.getStats().hibernatedTurns, before); assert.equal(page.document.listeners.length, globalListeners);
    page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('close-panel').click(); assert.equal(page.control('panel').hidden, true);
  assert.equal(page.control('capsule').getAttribute('aria-expanded'), 'false');
  page.control('capsule').click(); assert.equal(page.control('panel').hidden, false);
  page.control('panel').dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  assert.equal(page.control('panel').hidden, true);
    page.control('open-search').click(); assert.equal(page.control('search').hidden, false);
  }
  const current = page.document.getElementById('gnt-hud-host'); page.document.getElementById('gnt-perf-style').remove(); page.heartbeat();
  assert.equal(page.document.getElementById('gnt-hud-host'), current); assert.ok(page.document.getElementById('gnt-perf-style'));
  page.api.destroy(); assert.equal(countListeners(current.shadowRoot), 0); assert.equal(page.intervals.size, 0);
});

test('performance CSS contains only exact bounded selectors and no HTML sinks exist', () => {
  const page = createPage(); page.inject();
  const css = page.document.getElementById('gnt-perf-style').textContent;
  assert.doesNotMatch(css, /\*|\[class\*=|:has\(|:not\(:is\(/);
  assert.doesNotMatch(css, /animation\s*:/);
  assert.match(css, /:is\(\.conversation-container,\.chat-message-pair\):not\(\[data-gnt-hibernated="1"\]\) \{ content-visibility:auto;contain-intrinsic-size:auto 700px; \}/);
  assert.match(css, /html\[data-gnt-enabled="1"\]\[data-gnt-prune-mathml="1"\] \.katex-mathml \{ display:none!important; \}/);
  assert.match(css, /\.katex \{ contain:layout style; \}/);
  assert.match(css, /\.glass-theme,chat-window,input-area-v2,query-box,\.input-gradient,\.chat-panel-content/);
  auditSinks();
});

test('Gemini positions the Quill selection at the editor end before execCommand, retaining fallback support', async () => {
  for (const success of [true, false]) {
    const page = createPage(); const calls = [];
    const selection = {
      isCollapsed: true,
      removeAllRanges() { calls.push('remove'); },
      addRange(range) { calls.push('add'); this.range = range; }
    };
    page.useSelection(selection);
    page.document.createRange = () => ({
      selectNodeContents(element) { calls.push('select'); assert.equal(element, page.input); this.container = element; },
      collapse(toStart) { calls.push('collapse'); assert.equal(toStart, false); }
    });
    page.document.execCommand = (command, showUI, text) => {
      calls.push('exec'); assert.equal(command, 'insertText'); assert.equal(page.document.activeElement, page.input);
      assert.equal(selection.range.container, page.input); assert.deepEqual(calls, ['select', 'collapse', 'remove', 'add', 'exec']);
      if (success) page.input.textContent = text;
      return success;
    };
    page.inject(); page.frame();
    assert.equal(await finishSend(page, page.api.injectAndSend('真实 Quill 光标插入')), true);
    assert.deepEqual(calls, ['select', 'collapse', 'remove', 'add', 'exec']);
    assert.equal(page.input.textContent, '真实 Quill 光标插入'); assert.equal(page.send.clicks, 1);
  }
});

class FakeSheet {
  constructor(texts = []) { this.cssRules = texts.map(cssText => this.rule(cssText)); this.insertions = 0; }
  rule(cssText) {
    const rule = { cssText };
    if (cssText.startsWith('@scope')) rule.cssRules = [...cssText.slice(cssText.indexOf('{') + 1, -1).matchAll(/[^{}]+\{[^{}]*\}/g)].map(match => ({ cssText: match[0].trim() }));
    return rule;
  }
  insertRule(cssText, position) { this.insertions++; this.cssRules.splice(position, 0, this.rule(cssText)); return position; }
  deleteRule(position) { this.cssRules.splice(position, 1); }
}

function settle(page) { page.frame(); page.advance(350); page.frame(); }

test('scope surgery patches exact boundaries including nested rules once and restores original text', () => {
  const original = '@scope ( .md-content ) to ( .no-md  >  * ) { p { color: red; } }';
  const unrelated = '@scope (.other) to (.no-md > *) { p { color: blue; } }';
  const nested = new FakeSheet([original]); nested.cssText = '@media screen { scope }';
  const sheet = new FakeSheet([unrelated, original]); sheet.cssRules.push(nested);
  const unreadable = {}; Object.defineProperty(unreadable, 'cssRules', { get() { throw new Error('cross origin'); } });
  const page = createPage('gemini.google.com', { styleSheets: [unreadable, sheet] });
  page.inject();
  assert.equal(page.api.getStats().scopePatched, 2);
  assert.match(sheet.cssRules[1].cssText, /to \(\.no-md > \*, \.katex, \.math-inline, \.math-block, source-footnote, sources-carousel-inline\)/);
  assert.equal(sheet.cssRules[0].cssText, unrelated);
  const headObserver = page.mutations.find(observer => observer.root === page.document.head);
  assert.deepEqual(JSON.parse(JSON.stringify(headObserver.settings)), { childList: true, subtree: false });
  headObserver.callback([{ addedNodes: [] }]); assert.equal(sheet.insertions, 1);
  page.api.setConfig({ scopePatch: false }); assert.equal(page.api.getStats().scopePatched, 0);
  assert.equal(sheet.cssRules[1].cssText, original); assert.equal(nested.cssRules[0].cssText, original);
  page.api.setConfig({ scopePatch: true }); assert.equal(page.api.getStats().scopePatched, 2);
  page.api.setConfig({ enabled: false }); assert.equal(sheet.cssRules[1].cssText, original);
  page.api.setConfig({ enabled: true });
  const api = page.api; api.destroy(); assert.equal(api.getStats().scopePatched, 0);
  assert.equal(sheet.cssRules[1].cssText, original); assert.equal(nested.cssRules[0].cssText, original);
});

test('new main style sheets patch synchronously in head callbacks and linked sheets patch on load', () => {
  const page = createPage('gemini.google.com', { loading: true }); page.inject();
  const original = '@scope (.md-content) to (.no-md > *) { p { color: red; } }';
  const observer = page.mutations.find(entry => entry.root === page.document.head);
  const sheet = new FakeSheet([original]); page.document.styleSheets.push(sheet);
  const style = page.document.head.appendChild(page.document.createElement('style'));
  observer.callback([{ addedNodes: [style] }]); assert.equal(page.api.getStats().scopePatched, 1);
  const link = page.document.head.appendChild(page.document.createElement('link'));
  observer.callback([{ addedNodes: [link] }]);
  const linked = new FakeSheet([original]); page.document.styleSheets.push(linked);
  link.dispatchEvent(new FakeEvent('load')); assert.equal(page.api.getStats().scopePatched, 2);
  page.api.destroy(); assert.equal(sheet.cssRules[0].cssText, original); assert.equal(linked.cssRules[0].cssText, original);
});

test('MathML pruning happens only offline, counts descendants, and restores identities and sibling order', () => {
  for (const restore of ['destroy', 'disable', 'config']) {
    const page = createPage(); const turn = page.turns[0];
    const formula = turn.appendChild(page.document.createElement('span')); formula.className = 'katex';
    const mathml = formula.appendChild(page.document.createElement('span')); mathml.className = 'katex-mathml';
    mathml.appendChild(page.document.createElement('math')).textContent = 'accessible formula';
    const html = formula.appendChild(page.document.createElement('span')); html.className = 'katex-html';
    const second = formula.appendChild(page.document.createElement('span')); second.className = 'katex-mathml';
    const anchor = formula.appendChild(page.document.createComment('binding'));
    const original = [...formula.childNodes];
    for (const node of [mathml, second]) {
      const remove = node.remove.bind(node);
      node.remove = () => { assert.equal(node.isConnected, false, 'no individual live-tree removals'); remove(); };
    }
    page.inject(); page.frame();
    assert.equal(turn.childNodes.length, 0); assert.equal(mathml.parentNode, null);
    assert.equal(page.api.getStats().prunedMathmlNodes, 4);
    assert.deepEqual(formula.childNodes, [html, anchor]);
    const api = page.api;
    if (restore === 'destroy') api.destroy();
    else if (restore === 'disable') api.setConfig({ enabled: false });
    else api.setConfig({ pruneMathML: false });
    assert.equal(api.getStats().prunedMathmlNodes, 0);
    original.forEach((node, position) => assert.equal(formula.childNodes[position], node));
    if (restore === 'config') { api.thawAll(); assert.equal(formula.isConnected, true); api.destroy(); }
  }
  const page = createPage(); const formula = page.turns[9].appendChild(page.document.createElement('span'));
  formula.className = 'katex-mathml'; formula.textContent = 'streaming math';
  page.turns[9].setAttribute('data-is-streaming', 'true'); page.inject(); page.frame();
  assert.equal(formula.parentNode, page.turns[9]); assert.equal(page.api.getStats().prunedMathmlNodes, 0);
});

test('adaptive budget retains two recent heavy turns instead of six and all presets set budgets', () => {
  const page = createPage('gemini.google.com', { nodes: 250 }); page.inject();
  page.api.setConfig({ nodeBudget: 600 }); page.frame();
  assert.equal(page.api.getStats().activeTurns, 2); assert.equal(page.api.getStats().hibernatedTurns, 8);
  assert.equal(page.api.getStats().activeNodes, 1000, 'minimum two turns can exceed the budget');
  assert.equal(page.api.getStats().nodeBudget, 600);
  for (const [preset, keep, budget, minimum] of [['fast', 3, 6000, 2], ['balanced', 6, 14000, 2], ['relaxed', 12, 30000, 3]]) {
    page.api.setConfig({ preset }); const config = page.api.getConfig();
    assert.equal(config.keepRecentTurns, keep); assert.equal(config.nodeBudget, budget); assert.equal(config.minActiveTurns, minimum);
  }
  const light = createPage('gemini.google.com', { nodes: 125 }); light.inject(); light.api.setConfig({ nodeBudget: 600 }); light.frame();
  assert.equal(light.api.getStats().activeTurns, 2); assert.equal(light.api.getStats().activeNodes, 500);
});

test('top-level MathML restores into the current fragment or thawed shell after multiple parking cycles', () => {
  for (const parked of [true, false]) {
    const page = createPage(); const turn = page.turns[0];
    const mathml = page.document.createElement('span'); mathml.className = 'katex-mathml'; mathml.textContent = 'math';
    turn.insertBefore(mathml, turn.firstChild); const original = [...turn.childNodes];
    page.inject(); page.frame(); page.api.thawAll(false);
    if (parked) page.api.sweepNow();
    page.api.setConfig({ pruneMathML: false });
    if (parked) { assert.equal(turn.childNodes.length, 0); page.api.thawAll(false); }
    original.forEach((node, position) => assert.equal(turn.childNodes[position], node));
    page.api.destroy(); assert.equal(mathml.parentNode, turn);
  }
});

test('settle-thaw never wakes heavy turns passed at speed and wakes only the final viewport after 100ms', () => {
  const page = createPage('gemini.google.com', { nodes: 800, io: true, manualTiming: true });
  page.inject(); page.api.setConfig({ nodeBudget: 4000 }); settle(page);
  const observer = page.intersections[0];
  assert.equal(page.api.getStats().hibernatedTurns, 8);
  for (let position = 7; position >= 0; position--) {
    for (const turn of page.turns.slice(0, 8)) turn.rect = { top: -5000, bottom: -4900, height: 100 };
    page.turns[position].rect = { top: 20, bottom: 120, height: 100 };
    page.scroller.dispatchEvent(new FakeEvent('wheel', { bubbles: true }));
    observer.callback(page.turns.slice(0, 8).map((target, turnIndex) => ({ target, isIntersecting: turnIndex === position })));
    page.frame(); assert.equal(page.turns[position].dataset.gntHibernated, '1');
  }
  page.advance(83); assert.equal(page.api.getStats().isScrolling, true);
  page.advance(1); page.frame(); assert.equal(page.api.getStats().isScrolling, false);
  assert.equal(page.turns[0].dataset.gntHibernated, undefined);
  for (const turn of page.turns.slice(1, 8)) assert.equal(turn.dataset.gntHibernated, '1');
});

test('sweep reads all geometry before any DOM/style write and stable heartbeat performs no layout reads', () => {
  const page = createPage(); page.inject(); page.frame(); page.api.thawAll(false);
  const operations = [];
  const nodes = [page.scroller, ...page.turns];
  for (const node of nodes) {
    const read = node.getBoundingClientRect.bind(node);
    node.getBoundingClientRect = () => { operations.push('read'); return read(); };
    const append = node.appendChild.bind(node);
    node.appendChild = child => { operations.push('write'); return append(child); };
    const set = node.style.setProperty.bind(node.style);
    node.style.setProperty = (...args) => { operations.push('write'); return set(...args); };
  }
  const fragment = page.document.createDocumentFragment;
  page.document.createDocumentFragment = () => {
    const result = fragment(); const append = result.appendChild.bind(result);
    result.appendChild = child => { operations.push('write'); return append(child); }; return result;
  };
  page.api.sweepNow();
  const firstWrite = operations.indexOf('write'); assert.ok(firstWrite > 0);
  assert.ok(operations.lastIndexOf('read') < firstWrite, operations.join(','));
  operations.length = 0;
  page.window.getComputedStyle = () => { throw new Error('steady layout read'); };
  page.heartbeat(); assert.equal(operations.length, 0);
  assert.equal([...page.intervals.values()][0].ms, 2000);
});

test('loading mutations debounce sweeps and lazy text reads with a 1200ms maximum wait', () => {
  const page = createPage('gemini.google.com', { manualTiming: true });
  let geometryReads = 0; let textReads = 0;
  const turn = page.turns[0]; const rect = turn.getBoundingClientRect.bind(turn);
  turn.getBoundingClientRect = () => { geometryReads++; return rect(); };
  const text = page.turns[9].firstChild.firstChild;
  Object.defineProperty(text, 'nodeValue', { get() { textReads++; return this._text; } });
  page.inject(); page.frame(); assert.equal(geometryReads, 0);
  for (let count = 0; count < 25; count++) { page.notify(turn); page.advance(24); page.frame(); }
  assert.equal(geometryReads, 0); assert.equal(textReads, 0);
  page.advance(200); page.frame(); assert.equal(geometryReads, 1, 'maximum 1200ms cooling expires once');
  assert.equal(textReads, 0, 'active-turn text remains unindexed');
  page.api.search('独特'); assert.ok(textReads > 0, 'explicit search builds active indexes');
});

test('Gemini Notebook detection is dynamic, keeps Gemini selectors, and never parks notebook lists', () => {
  const page = createPage('gemini.google.com', { path: '/app/one' });
  const project = page.document.body.appendChild(page.document.createElement('project-chat-window'));
  project.appendChild(page.scroller); page.inject(); page.frame();
  assert.equal(page.api.getStats().site, 'Gemini Notebook'); assert.equal(page.api.getStats().isNotebook, true);
  assert.equal(page.api.getConfig().keepRecentTurns, 4); assert.equal(page.api.getStats().hibernatedTurns, 6);
  assert.equal(page.api.getStats().selectors.turns, '.conversation-container');
  project.remove(); page.document.body.appendChild(page.scroller);
  page.window.history.pushState({}, '', '/app/plain'); page.frame();
  assert.equal(page.api.getStats().site, 'Gemini'); assert.equal(page.api.getConfig().keepRecentTurns, 6);
  const list = createPage('gemini.google.com', { turns: 0, path: '/notebook/math214' });
  list.document.body.appendChild(list.document.createElement('project-chat-history'));
  for (let count = 0; count < 10; count++) list.addTurn('Notebook conversation list', 2, 'section', 'message-block');
  const children = list.turns.map(turn => turn.firstChild); list.inject(); list.frame();
  assert.equal(list.api.getStats().site, 'Gemini Notebook'); assert.equal(list.api.getStats().totalTurns, 0);
  list.turns.forEach((turn, position) => assert.equal(turn.firstChild, children[position]));
  assert.equal(list.api.getStats().hibernatedTurns, 0);
});

test(':has shield rewrites guards, deletes global/print rules and restores exact indices across toggles', () => {
  const originals = [
    'p { color: red; }',
    '.markdown:where(:has(.inline-image-container)):where(:not(:has(browser-actuation-card))) { width: 100%; }',
    'body:has(chat-app) { margin: 0; }',
    '.markdown:where(:not(:has(browser-actuation-card))) { color: blue; }',
    '@media print { body:has(chat-app) { display: block; } }',
    ':has(> .chat-app .projects-list-page) { overflow: hidden; }',
    '.mat-mdc-button:has(.icon) { padding: 2px; }',
    '.mat-mdc-menu-item:has(.icon) { padding: 3px; }',
    '@scope (.md-content) to (.no-md > *) { p { color: blue; } p:has(img) { color: red; } }',
    'h1 { color: green; }'
  ];
  // Simulate Chrome 120+ CSS Nesting where CSSStyleRule has cssRules + insertRule alongside selectorText,
  // while @media grouping rules have cssRules + insertRule and no selectorText.
  const makeGroupingMedia = () => {
    const inner = [
      { selectorText: '.keep-responsive', cssText: '.keep-responsive { display: flex; }', cssRules: [], insertRule() {} },
      { selectorText: 'body:has(chat-app)', cssText: 'body:has(chat-app) { display: block; }', cssRules: [], insertRule() {} }
    ];
    return {
      cssRules: inner,
      get cssText() { return `@media screen { ${inner.map(r => r.cssText).join(' ')} }`; },
      insertRule(text, index = inner.length) { inner.splice(index, 0, { selectorText: text.split('{')[0].trim(), cssText: text, cssRules: [], insertRule() {} }); return index; },
      deleteRule(index) { inner.splice(index, 1); }
    };
  };
  {
    const nestedRule = { selectorText: 'body:has(chat-app)', cssText: 'body:has(chat-app) { margin: 0; }', cssRules: [], insertRule() {} };
    const mediaRule = makeGroupingMedia();
    const sheet = new FakeSheet([]);
    sheet.cssRules.push(nestedRule, mediaRule);
    const page = createPage('gemini.google.com', { styleSheets: [sheet] }); page.inject();
    assert.equal(page.api.getStats().hasRulesPatched, 2);
    assert.equal(sheet.cssRules.length, 1);
    assert.equal(mediaRule.cssRules.length, 1);
    assert.equal(mediaRule.cssRules[0].cssText, '.keep-responsive { display: flex; }');
    page.api.destroy();
    assert.equal(sheet.cssRules.length, 2);
    assert.equal(mediaRule.cssRules.length, 2);
  }
  for (const restore of ['hasShield', 'enabled', 'destroy']) {
    const sheet = new FakeSheet(originals);
    const page = createPage('gemini.google.com', { styleSheets: [sheet] }); page.inject();
    assert.equal(page.api.getStats().hasRulesPatched, 6);
    const texts = sheet.cssRules.map(rule => rule.cssText);
    assert.equal(texts[1], '.markdown.gnt-has-inline-img { width: 100%; }');
    assert.equal(texts[2], '.markdown { color: blue; }');
    assert.equal(texts[3], originals[6]); assert.equal(texts[4], originals[7]);
    assert.match(texts[5], /p \{ color: blue; \}/); assert.doesNotMatch(texts[5], /:has\(/);
    const insertions = sheet.insertions;
    page.api.setConfig({ gpuLite: false, foldHeavy: true });
    assert.equal(sheet.insertions, insertions, 'unrelated config leaves CSSOM untouched');
    const api = page.api;
    if (restore === 'destroy') api.destroy();
    else {
      api.setConfig({ [restore]: false }); assert.equal(api.getStats().hasRulesPatched, 0);
      if (restore === 'hasShield') api.setConfig({ scopePatch: false });
    }
    assert.deepEqual(sheet.cssRules.map(rule => rule.cssText), originals);
    assert.equal(api.getStats().hasRulesPatched, 0);
    if (restore !== 'destroy') {
      api.setConfig({ enabled: true, scopePatch: true, hasShield: true });
      assert.equal(api.getStats().hasRulesPatched, 6);
      api.destroy(); assert.deepEqual(sheet.cssRules.map(rule => rule.cssText), originals);
    }
  }
});

test(':has shielding works independently of scopePatch and preserves every input sheet and own styles', () => {
  const scope = '@scope (.md-content) { p:has(img) { color: red; } p { color: blue; } }';
  const sheets = ['input-area-v2', '.text-input-field', '.input-area-container'].map(selector => new FakeSheet([
    `${selector} { color: red; }`, 'body:has(chat-app) { margin: 0; }', scope
  ]));
  const own = new FakeSheet(['body:has(chat-app) { margin: 1px; }']); own.ownerNode = { id: 'gnt-test-style' };
  const plain = new FakeSheet([scope]);
  const page = createPage('gemini.google.com', { styleSheets: [...sheets, own, plain], stored: JSON.stringify({ scopePatch: false }) });
  const originals = sheets.map(sheet => sheet.cssRules.map(rule => rule.cssText)); page.inject();
  sheets.forEach((sheet, position) => assert.deepEqual(sheet.cssRules.map(rule => rule.cssText), originals[position]));
  assert.equal(own.insertions, 0); assert.equal(page.api.getStats().hasRulesPatched, 1);
  assert.equal(plain.cssRules[0].cssText, '@scope (.md-content) { p { color: blue; } }');
  page.api.setConfig({ hasShield: false }); assert.equal(plain.cssRules[0].cssText, scope); page.api.destroy();
});

test('inline image fallback classes are cheap, preserve existing classes and clean up disabled or destroyed', () => {
  const page = createPage(); page.inject(); page.frame(); page.api.thawAll(false);
  const markdown = page.turns[9].appendChild(page.document.createElement('div')); markdown.className = 'markdown';
  const image = markdown.appendChild(page.document.createElement('div')); image.className = 'inline-image-container';
  const existing = page.turns[9].appendChild(page.document.createElement('div')); existing.className = 'markdown gnt-has-inline-img';
  existing.appendChild(page.document.createElement('div')).className = 'inline-image-container';
  page.api.sweepNow(); assert.ok(markdown.classList.contains('gnt-has-inline-img'));
  page.api.setConfig({ hasShield: false }); assert.equal(markdown.className, 'markdown');
  assert.ok(existing.classList.contains('gnt-has-inline-img'));
  page.api.setConfig({ hasShield: true }); page.api.sweepNow(); page.api.destroy(); assert.equal(markdown.className, 'markdown');
});

test('v2 config presets gain sanitized v3 flags, MathML CSS flag and synchronized HUD controls', () => {
  const page = createPage('gemini.google.com', { stored: JSON.stringify({ preset: 'fast', gpuLite: false }) }); page.inject();
  assert.equal(page.api.getConfig().hasShield, true); assert.equal(page.api.getConfig().hydrationBoost, true);
  assert.equal(page.api.getConfig().gpuLite, false); assert.equal(page.document.documentElement.dataset.gntPruneMathml, '1');
  for (const key of ['hasShield', 'hydrationBoost']) {
    assert.equal(page.control(key).checked, true);
    page.control(key).checked = false; page.control(key).dispatchEvent(new FakeEvent('change'));
    assert.equal(page.api.getConfig()[key], false);
    page.api.setConfig({ [key]: 'invalid' }); assert.equal(page.api.getConfig()[key], true); assert.equal(page.control(key).checked, true);
  }
  assert.match(page.control('metrics').textContent, /:has\(\) 0/); assert.match(page.control('metrics').textContent, /缓存命中/);
  page.api.setConfig({ pruneMathML: false }); assert.equal(page.document.documentElement.dataset.gntPruneMathml, undefined);
  page.api.setConfig({ pruneMathML: true, enabled: false }); assert.equal(page.document.documentElement.dataset.gntPruneMathml, undefined);
  page.api.setConfig({ enabled: true }); assert.equal(page.document.documentElement.dataset.gntPruneMathml, '1');
  page.api.destroy(); assert.equal(page.document.documentElement.dataset.gntPruneMathml, undefined);
});

test('Gemini send adapter supports gem-icon-button nested buttons', async () => {
  const page = createPage(); page.send.className = '';
  const icon = page.document.body.appendChild(page.document.createElement('gem-icon-button')); icon.className = 'send-button'; icon.appendChild(page.send);
  page.inject(); page.frame(); assert.equal(await finishSend(page, page.api.injectAndSend('嵌套发送按钮')), true);
  assert.equal(page.send.clicks, 1); assert.equal(page.api.getStats().selectors.send, 'gem-icon-button.send-button button'); page.api.destroy();
});

test('hydration Module A skips only the exact MathML selector with all three flags enabled', () => {
  const page = createPage('gemini.google.com', { hydration: true }); page.inject();
  const fragment = page.document.createDocumentFragment();
  const math = fragment.appendChild(page.document.createElement('span')); math.className = 'math-inline'; math.setAttribute('data-math', 'x');
  const selector = '.math-inline[data-math], .math-block[data-math]';
  assert.deepEqual(Array.from(fragment.querySelectorAll(selector)), []); assert.equal(page.api.getStats().mathmlSkipHits, 1);
  assert.deepEqual(fragment.querySelectorAll('.math-inline'), [math]);
  for (const key of ['enabled', 'hydrationBoost', 'pruneMathML']) {
    page.api.setConfig({ [key]: false }); assert.deepEqual(fragment.querySelectorAll(selector), [math]);
    assert.equal(page.api.getStats().mathmlSkipHits, 1); page.api.setConfig({ [key]: true });
  }
  const api = page.api; api.destroy(); assert.deepEqual(fragment.querySelectorAll(selector), [math]); assert.equal(api.getStats().mathmlSkipHits, 1);
});

function sanitizeHTML(page, html, doc = page.document.implementation.createHTMLDocument()) {
  const range = new page.window.Range(); range.selectNodeContents(doc.body);
  const fragment = range.createContextualFragment(html);
  fragment.textContent = fragment.textContent.replace(/<script>[\s\S]*?<\/script>/g, '').replace(/ onerror="[^"]*"/g, '');
  doc.body.replaceChildren(fragment);
  const out = new page.window.XMLSerializer().serializeToString(doc.body);
  return { doc, range, out };
}

test('hydration Module B memoizes only native sanitized output with exact and idempotent cache hits', () => {
  const page = createPage('gemini.google.com', { hydration: true }); page.inject();
  const raw = '<span class="katex" onerror="bad()">' + 'x'.repeat(3000) + '</span><script>bad()</script>';
  const first = sanitizeHTML(page, raw);
  assert.equal(page.calls.parses, 1); assert.equal(page.calls.serializes, 1); assert.doesNotMatch(first.out, /bad\(\)|<script>|onerror/);
  assert.equal(sanitizeHTML(page, raw).out, first.out);
  const inner = first.out.slice(first.out.indexOf('>') + 1, first.out.lastIndexOf('</'));
  assert.equal(sanitizeHTML(page, inner).out, first.out);
  assert.equal(page.api.getStats().sanitizerCacheHits, 2); assert.equal(page.calls.parses, 1); assert.equal(page.calls.serializes, 1);
  const reused = sanitizeHTML(page, raw); assert.equal(reused.out, first.out);
  assert.notEqual(sanitizeHTML(page, '<b>small</b>', reused.doc).out, first.out, 'reused document does not retain stale cache hit');
  for (const html of ['<span class="katex">small</span>', '<div>' + 'x'.repeat(3000) + '</div>']) {
    sanitizeHTML(page, html); sanitizeHTML(page, html);
  }
  assert.equal(page.calls.parses, 6); assert.equal(page.api.getStats().sanitizerCacheHits, 3);
  const unmanaged = new page.window.Document(); sanitizeHTML(page, raw, unmanaged); sanitizeHTML(page, raw, unmanaged);
  assert.equal(page.calls.parses, 8, 'untracked documents always parse natively');
  const unrelated = first.doc.createElement('div'); unrelated.textContent = 'unrelated';
  assert.match(new page.window.XMLSerializer().serializeToString(unrelated), /unrelated/); page.api.destroy();
});

test('hydration Module C caches large templates, deep-clones across template/div and delegates other writes', () => {
  const page = createPage('gemini.google.com', { hydration: true }); page.inject();
  const html = '<span class="katex">' + 'x'.repeat(5000) + '</span>';
  const template = page.document.createElement('template'); template.innerHTML = html;
  assert.equal(page.calls.writes, 1); assert.equal(template.innerHTML, html);
  const firstChild = template.content.firstChild;
  firstChild.textContent = 'mutated original';
  const repeated = page.document.createElement('template'); repeated.innerHTML = html;
  const div = page.document.createElement('div'); div.innerHTML = html;
  assert.equal(repeated.content.textContent, html); assert.equal(div.textContent, html);
  assert.notEqual(repeated.content.firstChild, firstChild); assert.notEqual(div.firstChild, repeated.content.firstChild);
  div.firstChild.textContent = 'mutated clone'; repeated.innerHTML = html; assert.equal(repeated.content.textContent, html);
  assert.equal(page.api.getStats().templateCacheHits, 3); assert.equal(page.calls.writes, 1);
  template.innerHTML = 'small'; template.innerHTML = 'small'; div.innerHTML = 'unseen'.repeat(1000);
  page.document.createElement('span').innerHTML = html; assert.equal(page.calls.writes, 5);
  page.api.destroy(); template.innerHTML = html; assert.equal(page.calls.writes, 6);
});

test('hydration caches clear on enabled/hydrationBoost toggles and disabled hooks delegate natively', () => {
  for (const key of ['enabled', 'hydrationBoost']) {
    const page = createPage('gemini.google.com', { hydration: true }); page.inject();
    const html = '<span class="katex">' + 'x'.repeat(5000) + '</span>';
    const template = page.document.createElement('template'); template.innerHTML = html;
    const original = sanitizeHTML(page, html); sanitizeHTML(page, html); template.innerHTML = html;
    assert.equal(page.api.getStats().sanitizerCacheHits, 1); assert.equal(page.api.getStats().templateCacheHits, 1);
    page.api.setConfig({ [key]: false }); template.innerHTML = html; sanitizeHTML(page, html, original.doc);
    page.api.setConfig({ [key]: true }); template.innerHTML = html; sanitizeHTML(page, html);
    assert.equal(page.calls.writes, 3); assert.equal(page.calls.parses, 3);
    assert.equal(page.api.getStats().sanitizerCacheHits, 1); assert.equal(page.api.getStats().templateCacheHits, 1); page.api.destroy();
  }
});

test('hydration Module D empty SVG math fast-path delegates for SVG, non-math and other iterator modes', () => {
  const page = createPage('gemini.google.com', { hydration: true }); page.inject();
  for (const className of ['math-inline', 'math-block']) {
    const root = page.document.createElement('span'); root.className = className;
    const empty = page.document.createNodeIterator(root, 1); assert.equal(empty.nextNode(), null); assert.equal(empty.previousNode(), null);
    assert.equal(page.document.createNodeIterator(root, 4).nextNode(), root);
    const svg = root.appendChild(page.document.createElement('svg'));
    const filter = () => 1; const native = page.document.createNodeIterator(root, 1, filter);
    assert.equal(native.nextNode(), root); assert.equal(native.args[2], filter); svg.remove();
    page.api.setConfig({ hydrationBoost: false }); assert.equal(page.document.createNodeIterator(root, 1).nextNode(), root);
    page.api.setConfig({ hydrationBoost: true });
  }
  const plain = page.document.createElement('div'); assert.equal(page.document.createNodeIterator(plain, 1).nextNode(), plain);
  assert.equal(page.calls.iterators, 7); page.api.destroy();
});

function hydrationDescriptors(page) {
  return [['DocumentFragment', 'querySelectorAll'], ['DOMImplementation', 'createHTMLDocument'], ['Range', 'createContextualFragment'],
    ['XMLSerializer', 'serializeToString'], ['Document', 'createNodeIterator'], ['Element', 'innerHTML']].map(([name, key]) =>
    ({ prototype: page.window[name].prototype, key, descriptor: Object.getOwnPropertyDescriptor(page.window[name].prototype, key) }));
}

test('destroy restores all six native hydration descriptors exactly and leaves later wrappers untouched', () => {
  const page = createPage('gemini.google.com', { hydration: true }); const originals = hydrationDescriptors(page); page.inject();
  hydrationDescriptors(page).forEach((entry, position) => {
    assert.notEqual(entry.descriptor.value || entry.descriptor.set, originals[position].descriptor.value || originals[position].descriptor.set);
    assert.equal(entry.descriptor.enumerable, originals[position].descriptor.enumerable);
  });
  page.api.destroy(); originals.forEach(({ prototype, key, descriptor }) => assert.deepEqual(Object.getOwnPropertyDescriptor(prototype, key), descriptor));
  const later = createPage('gemini.google.com', { hydration: true }); later.inject();
  const replacements = hydrationDescriptors(later).map(entry => {
    const replacement = function() { return 'third-party'; };
    Object.defineProperty(entry.prototype, entry.key, { ...entry.descriptor, ...(entry.key === 'innerHTML' ? { set: replacement } : { value: replacement }) });
    return { ...entry, replacement };
  });
  later.api.destroy(); replacements.forEach(({ prototype, key, replacement }) => {
    const current = Object.getOwnPropertyDescriptor(prototype, key); assert.equal(current.value || current.set, replacement);
  });
});

test('bounded LRUs evict least-recent entries and reject entries exceeding the character budget', () => {
  const page = createPage('gemini.google.com', { hydration: true }); page.inject();
  const template = page.document.createElement('template');
  const texts = Array.from({ length: 25 }, (_, position) => `${position}:` + 'x'.repeat(4100));
  texts.slice(0, 24).forEach(text => { template.innerHTML = text; });
  template.innerHTML = texts[0]; assert.equal(page.api.getStats().templateCacheHits, 1);
  template.innerHTML = texts[24]; template.innerHTML = texts[1]; assert.equal(page.api.getStats().templateCacheHits, 1);
  const oversized = 'x'.repeat(12_000_001); template.innerHTML = oversized; template.innerHTML = oversized;
  assert.equal(page.api.getStats().templateCacheHits, 1);
  const raw = Array.from({ length: 49 }, (_, position) => `<span class="katex">${position}:` + 'x'.repeat(2100) + '</span>');
  raw.slice(0, 48).forEach(text => sanitizeHTML(page, text));
  sanitizeHTML(page, raw[0]); assert.equal(page.api.getStats().sanitizerCacheHits, 1);
  sanitizeHTML(page, raw[48]); sanitizeHTML(page, raw[1]); assert.equal(page.api.getStats().sanitizerCacheHits, 1);
  const oversizedSanitizer = '<span class="katex">' + 'x'.repeat(12_000_001) + '</span>';
  sanitizeHTML(page, oversizedSanitizer); sanitizeHTML(page, oversizedSanitizer);
  assert.equal(page.api.getStats().sanitizerCacheHits, 1, 'raw plus output weight exceeds the sanitizer character budget');
  page.api.destroy();
});

test('v4 synchronous head appendChild/insertBefore patches late :has() styles immediately and restores head on destroy', () => {
  const page = createPage('gemini.google.com', { styleSheets: [] });
  page.inject();
  const style1 = page.document.createElement('style');
  const sheet1 = new FakeSheet(['body:has(chat-app) { display: block; }']); sheet1.ownerNode = style1;
  style1.sheet = sheet1;
  page.document.head.appendChild(style1);
  assert.equal(page.api.getStats().hasRulesPatched, 1, 'appendChild patches synchronously without MutationObserver');
  assert.equal(sheet1.cssRules.length, 0);
  const style2 = page.document.createElement('style');
  const sheet2 = new FakeSheet(['.markdown:where(:has(.inline-image-container)):where(:not(:has(browser-actuation-card))) p { color: red; }']); sheet2.ownerNode = style2;
  style2.sheet = sheet2;
  page.document.head.insertBefore(style2, style1);
  assert.equal(page.api.getStats().hasRulesPatched, 2, 'insertBefore patches synchronously');
  assert.match(sheet2.cssRules[0].cssText, /\.gnt-has-inline-img/);
  page.api.destroy();
  assert.equal(Object.prototype.hasOwnProperty.call(page.document.head, 'appendChild'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(page.document.head, 'insertBefore'), false);
});

test('v4 cold-start CSS shield activates on load/route change and releases on interaction, expand, jump or settle', () => {
  const page = createPage('gemini.google.com', { manualTiming: true });
  page.inject();
  const css = page.document.getElementById('gnt-perf-style').textContent;
  assert.match(css, /\[data-gnt-cold-shield="1"\] :is\(\.conversation-container,\.chat-message-pair\):not\(\[data-gnt-hibernated="1"\]\):not\(:nth-last-child\(-n\+2\)\)/);
  assert.match(css, /> :is\(user-query,model-response,model-response-disclaimers,chat-message,div\) \{ display:none!important; \}/);
  assert.equal(page.document.documentElement.dataset.gntColdShield, '1');
  assert.equal(page.api.getStats().coldShield, true);
  // Wheel releases shield immediately
  page.scroller.dispatchEvent(new FakeEvent('wheel', { bubbles: true }));
  assert.equal(page.document.documentElement.dataset.gntColdShield, undefined);
  assert.equal(page.api.getStats().coldShield, false);
  // Route change re-arms cold shield
  page.window.history.pushState({}, '', '/app/next-chat');
  page.frame();
  assert.equal(page.document.documentElement.dataset.gntColdShield, '1');
  // pointerdown inside scroller releases shield
  page.turns[0].dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  assert.equal(page.api.getStats().coldShield, false);
  // Route change again, verify settle releases after bind -> coolDown -> sweep -> 600ms settle
  page.window.history.pushState({}, '', '/app/third-chat');
  page.frame();
  assert.equal(page.api.getStats().coldShield, true);
  page.advance(360); page.frame();
  assert.equal(page.api.getStats().coldShield, true, 'still shielded during 600ms settle window after first sweep');
  page.advance(650);
  assert.equal(page.api.getStats().coldShield, false, 'auto-released after settle');
  page.api.destroy();
  assert.equal(page.document.documentElement.dataset.gntColdShield, undefined);
});

test('v4 katex.render memoizes formulas post-b7f (SVG-free), skips errors/trust and restores cleanly', () => {
  const page = createPage('gemini.google.com', { hydration: true });
  page.inject();
  let nativeCalls = 0;
  const origRender = function(expr, container, opts) {
    nativeCalls++;
    const span = page.document.createElement('span');
    span.className = expr === 'BAD' ? 'katex-error' : 'katex';
    const svg = page.document.createElement('svg');
    span.appendChild(svg);
    container.replaceChildren(span);
  };
  // Assign window.katex AFTER script injection (simulates lazy m=UE0P2d)
  page.window.katex = { version: '0.19.0', render: origRender };
  const c1 = page.document.createElement('span'); c1.className = 'math-inline';
  page.window.katex.render('A x = b', c1, { displayMode: false, output: 'html' });
  assert.equal(nativeCalls, 1);
  // Simulate Gemini b7f converting <svg> -> <img class="katex-svg"> on first container
  const img = page.document.createElement('img');
  img.className = 'katex-svg';
  img.setAttribute('src', 'data:image/svg+xml;utf8,<svg/>');
  const svg = c1.querySelector('svg');
  svg.parentNode.replaceChildren(img);
  // Second identical formula should hit katexCache and contain ZERO <svg>, triggering Module D skip
  const c2 = page.document.createElement('span'); c2.className = 'math-inline';
  page.window.katex.render('A x = b', c2, { displayMode: false, output: 'html' });
  assert.equal(nativeCalls, 1);
  assert.equal(page.api.getStats().katexCacheHits, 1);
  assert.equal(c2.querySelector('svg'), null);
  assert.ok(c2.querySelector('img'));
  assert.equal(page.document.createNodeIterator(c2, 1).nextNode(), null, 'Module D skips SVG-free cloned formula');
  // Error formula and custom trust option must not be cached
  const errEl = page.document.createElement('span');
  page.window.katex.render('BAD', errEl, { displayMode: false, output: 'html' });
  page.window.katex.render('BAD', errEl, { displayMode: false, output: 'html' });
  assert.equal(nativeCalls, 3);
  const trustEl = page.document.createElement('span');
  page.window.katex.render('A x = b', trustEl, { displayMode: false, output: 'html', trust: true });
  assert.equal(nativeCalls, 4);
  const katexRef = page.window.katex;
  page.api.destroy();
  assert.equal(page.window.katex, katexRef);
  assert.equal(page.window.katex.render, origRender);
});

test('v4 persistent IndexedDB cache preloads san/katex safely, rejects unsafe trees and clears on clearCache', async () => {
  const stores = { san: new Map(), katex: new Map() };
  const makeReq = exec => {
    const req = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => { try { exec(req); } catch { req.onerror?.(); } });
    return req;
  };
  const fakeIDB = {
    open() {
      return makeReq(req => {
        const db = {
          objectStoreNames: { contains: name => name in stores },
          createObjectStore: name => { stores[name] = new Map(); },
          transaction: () => ({
            objectStore: name => ({
              getAll: () => makeReq(r => { r.result = [...stores[name].values()]; r.onsuccess?.(); }),
              put: row => { stores[name].set(row.k, row); },
              delete: key => { stores[name].delete(key); },
              clear: () => { stores[name].clear(); }
            })
          })
        };
        req.result = db; req.onupgradeneeded?.(); req.onsuccess?.();
      });
    }
  };
  const rawHtml = '<span class="katex">' + 'y'.repeat(2500) + '</span>';
  const safeSanOut = `<body xmlns="http://www.w3.org/1999/xhtml">${rawHtml}</body>`;
  const nowTs = Date.now();
  stores.san.set(rawHtml, { k: rawHtml, v: safeSanOut, ts: nowTs });
  stores.katex.set('I\0html\0\\lambda', {
    k: 'I\0html\0\\lambda',
    t: [['span', ['class', 'katex', 'style', 'color:inherit'], ['λ', ['img', ['style', 'display:block', 'class', 'katex-svg', 'src', 'data:image/svg+xml;utf8,<svg/>'], null]]]],
    ts: nowTs
  });
  // Poisoned entry with disallowed <script> and javascript: src must be rejected by buildSafeDom
  stores.katex.set('I\0html\0evil', {
    k: 'I\0html\0evil',
    t: [['script', null, ['alert(1)']], ['img', ['src', 'javascript:alert(1)'], null]],
    ts: nowTs
  });
  const page = createPage('gemini.google.com', { hydration: true, manualTiming: true });
  page.window.indexedDB = fakeIDB;
  page.inject();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(page.api.getStats().idbSanLoaded, 1);
  assert.equal(page.api.getStats().idbKatexLoaded, 2);
  // Sanitizer preloaded entry hits immediately with 0 parses
  const sanRes = sanitizeHTML(page, rawHtml);
  assert.equal(sanRes.out, safeSanOut);
  assert.equal(page.calls.parses, 0);
  assert.equal(page.api.getStats().sanitizerCacheHits, 1);
  // KaTeX safe preloaded entry hits with 0 native render calls; poisoned entry falls back to native render
  let nativeRenders = 0;
  page.window.katex = {
    render(expr, container) {
      nativeRenders++;
      const s = page.document.createElement('span');
      s.className = 'katex'; s.textContent = expr;
      container.replaceChildren(s);
    }
  };
  const goodEl = page.document.createElement('span');
  page.window.katex.render('\\lambda', goodEl, { displayMode: false, output: 'html' });
  assert.equal(nativeRenders, 0);
  assert.equal(goodEl.textContent, 'λ');
  assert.ok(goodEl.querySelector('img'));
  const evilEl = page.document.createElement('span');
  page.window.katex.render('evil', evilEl, { displayMode: false, output: 'html' });
  assert.equal(nativeRenders, 1, 'unsafe IDB DOM tree rejected and delegated to native render');
  assert.equal(evilEl.querySelector('script'), null);
  // Fresh formula gets persisted on debounced flush
  const freshEl = page.document.createElement('span');
  page.window.katex.render('x^2', freshEl, { displayMode: false, output: 'html' });
  page.advance(1600);
  await new Promise(r => setTimeout(r, 20));
  assert.ok(stores.katex.has('I\0html\0x^2'));
  // clearCache wipes memory and IDB
  page.api.clearCache();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(stores.san.size, 0);
  assert.equal(stores.katex.size, 0);
  page.api.destroy();
});

test('v4 lazy template skips cloneNode on MathML skip and materializes transparently on real access', () => {
  const page = createPage('gemini.google.com', { hydration: true });
  page.window.Node = Object.getPrototypeOf(page.window.Element);
  page.inject();
  let clones = 0;
  const origClone = page.window.DocumentFragment.prototype.cloneNode;
  page.window.DocumentFragment.prototype.cloneNode = function(...args) { clones++; return origClone.apply(this, args); };
  const html = '<span class="katex">' + 'z'.repeat(4500) + '</span>';
  const t1 = page.document.createElement('template');
  t1.innerHTML = html;
  assert.equal(clones, 1, 'initial cache population clones once');
  // Second template hits tplCache lazily -> 0 cloneNode when only running Module A skip & innerHTML getter
  const t2 = page.document.createElement('template');
  t2.innerHTML = html;
  assert.equal(clones, 1, 'cache hit defers cloneNode');
  assert.deepEqual(Array.from(t2.content.querySelectorAll('.math-inline[data-math], .math-block[data-math]')), []);
  assert.equal(t2.innerHTML, html);
  assert.equal(clones, 1, 'MathML skip and template.innerHTML getter avoid cloning completely');
  // Accessing createNodeIterator or firstChild materializes on demand
  const it = page.document.createNodeIterator(t2.content, 4);
  assert.ok(it);
  assert.equal(clones, 2, 'createNodeIterator materializes lazy fragment');
  assert.equal(t2.content.textContent, html);
  // Third template materialized via appendChild
  const t3 = page.document.createElement('template');
  t3.innerHTML = html;
  assert.equal(clones, 2);
  const host = page.document.createElement('div');
  host.appendChild(t3.content);
  assert.equal(clones, 3, 'appendChild materializes lazy fragment');
  assert.equal(host.textContent, html);
  page.window.DocumentFragment.prototype.cloneNode = origClone;
  page.api.destroy();
});

test('v4.1 right-side timeline rail renders pills, previews lazily on hover/drag, thaws and jumps on click/release', () => {
  const page = createPage('gemini.google.com', { io: true });
  page.inject(); page.frame();
  const rail = page.control('rail');
  const dots = page.control('rail-dots');
  const tip = page.control('rail-tip');
  assert.equal(rail.hidden, false);
  assert.equal(dots.children.length, 10);
  assert.equal(tip.hidden, true);
  assert.equal(page.api.getConfig().turnRail, true);
  assert.equal(page.control('turnRail').checked, true);
  // Clicking a hibernated turn pill via keyboard/click thaws it and scrolls to start cleanly
  assert.equal(page.turns[0].dataset.gntHibernated, '1');
  dots.children[0].click();
  assert.equal(page.turns[0].dataset.gntHibernated, undefined);
  assert.equal(page.turns[0].scrolled.behavior, 'smooth');
  assert.equal(page.turns[0].scrolled.block, 'start');
  assert.equal(dots.children[0].classList.contains('active'), true);
  // Scrubbing via pointerdown -> pointermove -> pointerup previews live without mid-drag thaw, then jumps on release
  rail.rect = { top: 100, bottom: 500, height: 400, left: 1160, width: 26 };
  assert.equal(page.turns[1].dataset.gntHibernated, '1');
  rail.dispatchEvent(new FakeEvent('pointerdown', { button: 0, pointerId: 1, clientY: 145 }));
  assert.equal(tip.hidden, false);
  assert.match(page.control('rail-tip-meta').textContent, /第 2 \/ 10 轮/);
  assert.equal(page.turns[1].dataset.gntHibernated, '1', 'scrubbing previews without thawing mid-drag');
  rail.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientY: 100 }));
  assert.match(page.control('rail-tip-meta').textContent, /第 1 \/ 10 轮/);
  rail.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientY: 145 }));
  rail.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientY: 145 }));
  assert.equal(tip.hidden, true);
  assert.equal(page.turns[1].dataset.gntHibernated, undefined, 'releasing drag thaws and jumps to target turn');
  assert.equal(page.turns[1].scrolled.block, 'start');
  assert.equal(dots.children[1].classList.contains('active'), true);
  // Toggling turnRail off hides rail cleanly
  page.api.setConfig({ turnRail: false });
  assert.equal(rail.hidden, true);
  page.api.setConfig({ turnRail: true });
  assert.equal(rail.hidden, false);
  page.api.destroy();
});

test('v4.3 katexCache detaches sourceEl on flushIdb and route change without losing cached formula', async () => {
  const page = createPage('gemini.google.com', { hydration: true, idb: true });
  let renders = 0;
  page.window.katex = {
    render(expr, container) {
      renders++;
      const s = page.document.createElement('span');
      s.className = 'katex';
      s.textContent = expr;
      container.replaceChildren(s);
    }
  };
  page.inject(); page.frame();
  const c1 = page.document.createElement('span');
  page.window.katex.render('A=B', c1, { displayMode: false });
  assert.equal(renders, 1);
  // Route change detaches sourceEl so old DOM can be wiped/GC'd while cache still hits
  page.window.history.pushState({}, '', '/app/next-chat');
  c1.replaceChildren();
  const c2 = page.document.createElement('span');
  page.window.katex.render('A=B', c2, { displayMode: false });
  assert.equal(renders, 1, 'cached fragment survives original container clearing after route change');
  assert.equal(c2.textContent, 'A=B');
  // Flush IDB also detaches newly rendered sourceEl
  const c3 = page.document.createElement('span');
  page.window.katex.render('C=D', c3, { displayMode: false });
  page.advance(1600);
  await Promise.resolve(); await Promise.resolve();
  c3.replaceChildren();
  const c4 = page.document.createElement('span');
  page.window.katex.render('C=D', c4, { displayMode: false });
  assert.equal(renders, 2, 'cached fragment survives original container clearing after IDB flush');
  assert.equal(c4.textContent, 'C=D');
  page.api.destroy();
});

test('v4.3 streaming skips repeated node recounts on active turn and recounts once streaming stops', () => {
  const page = createPage('gemini.google.com', { turns: 6 });
  page.inject(); page.frame();
  const stop = page.document.body.appendChild(page.document.createElement('button'));
  stop.setAttribute('aria-label', 'Stop response');
  const last = page.turns[5];
  for (let i = 0; i < 40; i++) last.appendChild(page.document.createElement('span')).textContent = 'tok';
  const before = page.api.getStats().activeNodes;
  const scrollerObs = page.mutations.find(m => m.root === page.scroller);
  scrollerObs.callback([{ target: last }]);
  page.advance(600); page.frame();
  assert.equal(page.api.getStats().streaming, true);
  assert.equal(page.api.getStats().activeNodes, before, 'streaming turn skips recount while generating');
  stop.remove();
  page.api.sweepNow();
  assert.equal(page.api.getStats().streaming, false);
  assert.ok(page.api.getStats().activeNodes > before, 'recounts once streaming finishes');
  page.api.destroy();
});

test('v4.3 above-viewport thaw compensates scrollTop and collapsed model-thoughts offload & restore cleanly', () => {
  const page = createPage('gemini.google.com', { turns: 8 });
  page.scroller.style.overflowY = 'auto';
  page.scroller.clientHeight = 800;
  page.scroller.scrollHeight = 5000;
  page.scroller.scrollTop = 1000;
  page.scroller.rect = { top: 0, bottom: 800, height: 800, left: 0, right: 1000, width: 1000 };
  // Add a heavy collapsed <model-thoughts> to turn 5 (recent, non-latest)
  const turn = page.turns[5];
  const thoughts = turn.appendChild(page.document.createElement('model-thoughts'));
  const btn = thoughts.appendChild(page.document.createElement('button'));
  btn.setAttribute('aria-expanded', 'false');
  const body = thoughts.appendChild(page.document.createElement('div'));
  body.className = 'thoughts-content';
  for (let i = 0; i < 85; i++) body.appendChild(page.document.createElement('span')).textContent = `思考步骤-${i} `;
  page.inject(); page.flush();
  assert.equal(page.api.getStats().parkedThoughts, 1);
  assert.equal(body.childNodes.length, 0);
  assert.equal(body.dataset.gntThoughtParked, '1');
  assert.ok(page.api.search('思考步骤-42').length >= 1, 'collapsed thought text remains searchable');
  // Pointer interaction on <model-thoughts> restores synchronously before Angular handles click
  btn.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  assert.equal(page.api.getStats().parkedThoughts, 0);
  assert.equal(body.childNodes.length, 85);
  // Test above-viewport scroll-anchor compensation when hibernated turn 0 expands on thaw
  const parked = page.turns[0];
  assert.equal(parked.dataset.gntHibernated, '1');
  parked.rect = { top: -400, bottom: 100, height: 500 };
  let grew = false;
  const origAppend = parked.appendChild.bind(parked);
  parked.appendChild = node => { const r = origAppend(node); if (!grew) { grew = true; page.scroller.scrollHeight += 600; } return r; };
  page.api.sweepNow();
  assert.equal(parked.dataset.gntHibernated, undefined);
  assert.equal(page.scroller.scrollTop, 1600, 'scrollTop shifts by exact expansion delta');
  page.api.destroy();
});

test('v4.3 async/lazy images, rail ResizeObserver, Alt+Arrow navigation, hideSources flag and clearCache HUD', () => {
  const page = createPage('gemini.google.com', { turns: 8, path: '/notebook/nb1' });
  const img = page.turns[5].appendChild(page.document.createElement('img'));
  const katexImg = page.turns[5].appendChild(page.document.createElement('img'));
  katexImg.className = 'katex-svg';
  const latestImg = page.turns[7].appendChild(page.document.createElement('img'));
  page.inject(); page.flush();
  assert.equal(img.getAttribute('loading'), 'lazy');
  assert.equal(img.getAttribute('decoding'), 'async');
  assert.equal(katexImg.getAttribute('loading'), null, 'katex SVG images stay untouched');
  assert.equal(latestImg.getAttribute('loading'), null, 'latest turn images stay untouched');
  // hideSources flag works only in Notebook context
  page.api.setConfig({ hideSources: true });
  assert.equal(page.document.documentElement.dataset.gntHideSources, '1');
  assert.equal(page.control('hideSources').checked, true);
  // Rail ResizeObserver updates right offset when scroller narrows (e.g., Canvas/Studio opened)
  page.scroller.rect = { top: 0, bottom: 900, height: 900, left: 0, right: 800, width: 800 };
  for (const ro of page.resizeObservers) ro.fire([{ target: page.scroller }]);
  assert.equal(page.control('rail').style.right, '414px');
  // Alt+ArrowUp / Alt+ArrowDown steps turns and scrolls smoothly
  page.document.dispatchEvent(new FakeEvent('keydown', { altKey: true, key: 'ArrowUp' }));
  assert.equal(page.turns[6].scrolled.block, 'start');
  page.document.dispatchEvent(new FakeEvent('keydown', { altKey: true, key: 'ArrowDown' }));
  assert.equal(page.turns[7].scrolled.block, 'start');
  // Clear cache HUD button works and resets text after 1500ms
  page.control('clear-cache').click();
  assert.equal(page.control('clear-cache').textContent, '已清空缓存');
  page.advance(1501);
  assert.equal(page.control('clear-cache').textContent, '清空缓存');
  // Destroy restores image attributes & flags cleanly
  page.api.destroy();
  assert.equal(img.getAttribute('loading'), null);
  assert.equal(img.getAttribute('decoding'), null);
  assert.equal(page.document.documentElement.dataset.gntHideSources, undefined);
});

test('v4.4 chatWidth setting adjusts column width live, persists, clamps, resets and cleans up on disable/destroy', () => {
  const page = createPage();
  page.inject(); page.flush();
  const root = page.document.documentElement;
  const slider = page.control('chatWidth');
  const valEl = page.control('chat-width-val');
  const resetBtn = page.control('chat-width-reset');
  assert.equal(page.api.getConfig().chatWidth, 0);
  assert.equal(root.dataset.gntChatWidth, undefined);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '');
  assert.equal(valEl.textContent, '默认');
  assert.equal(resetBtn.hidden, true);
  // Live preview via input does not persist yet
  slider.value = '1120';
  slider.dispatchEvent(new FakeEvent('input'));
  assert.equal(root.dataset.gntChatWidth, '1');
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '1120px');
  assert.equal(valEl.textContent, '1120 px');
  assert.equal(resetBtn.hidden, false);
  // Commit via change persists without switching preset to custom
  slider.dispatchEvent(new FakeEvent('change'));
  assert.equal(page.api.getConfig().chatWidth, 1120);
  assert.equal(page.api.getConfig().preset, 'balanced');
  assert.equal(JSON.parse(page.window.localStorage.getItem('gnt_config_v2')).chatWidth, 1120);
  // Sanitizer clamps bounds and preserves 0 for default
  assert.equal(page.api.setConfig({ chatWidth: 200 }).chatWidth, 560);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '560px');
  assert.equal(page.api.setConfig({ chatWidth: 5000 }).chatWidth, 2000);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '2000px');
  // Disabling Turbo removes CSS flag & variable, re-enabling restores them
  page.api.setConfig({ enabled: false });
  assert.equal(root.dataset.gntChatWidth, undefined);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '');
  page.api.setConfig({ enabled: true });
  assert.equal(root.dataset.gntChatWidth, '1');
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '2000px');
  // Clicking reset restores native default width
  resetBtn.click();
  assert.equal(page.api.getConfig().chatWidth, 0);
  assert.equal(root.dataset.gntChatWidth, undefined);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '');
  assert.equal(valEl.textContent, '默认');
  assert.equal(resetBtn.hidden, true);
  // Destroy cleans up active width state
  page.api.setConfig({ chatWidth: 1000 });
  assert.equal(root.dataset.gntChatWidth, '1');
  page.api.destroy();
  assert.equal(root.dataset.gntChatWidth, undefined);
  assert.equal(root.style.getPropertyValue('--gnt-chat-width'), '');
});
