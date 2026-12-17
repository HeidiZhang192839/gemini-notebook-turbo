// ==UserScript==
// @name         Gemini & Notebook 长对话极速引擎 (Turbo)
// @namespace    local.gemini-notebook.turbo
// @version      1.0.0
// @description  Gemini 原生 UI、对话栏宽度自定义、右侧自适应拉条、冷启动护盾、防跳屏唤醒、流式降载、折叠思考区隔离与持久化缓存，全面提速 Gemini / Notebook 长对话体验。
// @license      MIT
// @homepageURL  https://github.com/HeidiZhang192839/gemini-notebook-turbo
// @supportURL   https://github.com/HeidiZhang192839/gemini-notebook-turbo/issues
// @downloadURL  https://raw.githubusercontent.com/HeidiZhang192839/gemini-notebook-turbo/main/gemini-notebook-turbo.user.js
// @updateURL    https://raw.githubusercontent.com/HeidiZhang192839/gemini-notebook-turbo/main/gemini-notebook-turbo.user.js
// @match        https://gemini.google.com/*
// @match        https://notebook.google.com/*
// @match        https://notebooklm.google.com/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @inject-into  page
// ==/UserScript==

(() => {
  'use strict';

  if (window.top !== window.self || location.protocol !== 'https:' ||
      !['gemini.google.com', 'notebook.google.com', 'notebooklm.google.com'].includes(location.hostname)) return;
  if (window.__geminiNotebookTurbo) return;

  const nativeEvents = window.EventTarget?.prototype;
  const nativeAdd = nativeEvents?.addEventListener;
  const nativeRemove = nativeEvents?.removeEventListener;
  const zoneOriginal = (target, method) => {
    const symbol = window.Zone?.__symbol__?.(method);
    return symbol && target[symbol];
  };
  const nativeTimeout = (zoneOriginal(window, 'setTimeout') || window.setTimeout).bind(window);
  const nativeClearTimeout = (zoneOriginal(window, 'clearTimeout') || window.clearTimeout).bind(window);
  const nativeInterval = (zoneOriginal(window, 'setInterval') || window.setInterval).bind(window);
  const nativeClearInterval = (zoneOriginal(window, 'clearInterval') || window.clearInterval).bind(window);
  const nativeRaf = (zoneOriginal(window, 'requestAnimationFrame') || window.requestAnimationFrame)?.bind(window);
  const nativeCancelRaf = (zoneOriginal(window, 'cancelAnimationFrame') || window.cancelAnimationFrame)?.bind(window);

  const standaloneNotebook = location.hostname !== 'gemini.google.com';
  const isNotebookContext = () => standaloneNotebook || location.pathname.startsWith('/notebook') ||
    !!document.querySelector('project-chat-window,project-chat-history');
  const adapter = standaloneNotebook ? {
    name: 'Notebook', keep: 4,
    scrollers: ['.chat-panel-content', 'chat-panel'],
    turns: ['.chat-message-pair', 'chat-message', '.from-user-container, .to-user-container'],
    inputs: ['textarea.query-box-input', 'query-box textarea', 'textarea[aria-label*="Query" i]', 'textarea[placeholder*="Ask" i]', 'textarea[placeholder*="输入" i]', 'textarea[placeholder*="提问" i]'],
    sends: ['button.submit-button', 'query-box button[type="submit"]', 'button[aria-label*="Submit" i]', 'button[aria-label*="Send" i]', 'button[aria-label*="提交"]', 'button[aria-label*="发送"]']
  } : {
    name: 'Gemini', keep: 6,
    scrollers: ['infinite-scroller.chat-history', '#chat-history infinite-scroller', 'infinite-scroller', '#chat-history', '[data-test-id="chat-history-container"]'],
    turns: ['.conversation-container', '[data-turn-id]', 'user-query, model-response'],
    inputs: ['rich-textarea .ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]'],
    sends: ['button.send-button', 'gem-icon-button.send-button button', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]', 'button[data-test-id="send-button"]']
  };
  const stopSelectors = ['button[aria-label*="Stop" i]', 'button[aria-label*="停止"]', '.stop-icon'];
  const presets = () => ({
    fast: { keepRecentTurns: 3, nodeBudget: 6000, minActiveTurns: 2 },
    balanced: { keepRecentTurns: isNotebookContext() ? 4 : adapter.keep, nodeBudget: 14000, minActiveTurns: 2 },
    relaxed: { keepRecentTurns: 12, nodeBudget: 30000, minActiveTurns: 3 }
  });
  const defaults = { enabled: true, preset: 'balanced', ...presets().balanced, gpuLite: true,
    pointerShield: true, foldHeavy: false, focusChat: false, hideSources: false, scopePatch: true, pruneMathML: true, hasShield: true, hydrationBoost: true, turnRail: true, chatWidth: 0 };
  const configKey = 'gnt_config_v2';
  function sanitize(value) {
    const result = { ...defaults };
    if (!value || typeof value !== 'object') return result;
    for (const key of ['enabled', 'gpuLite', 'pointerShield', 'foldHeavy', 'focusChat', 'hideSources', 'scopePatch', 'pruneMathML', 'hasShield', 'hydrationBoost', 'turnRail']) {
      if (typeof value[key] === 'boolean') result[key] = value[key];
    }
    if (Number.isFinite(value.keepRecentTurns)) result.keepRecentTurns = Math.max(1, Math.min(50, Math.round(value.keepRecentTurns)));
    if (Number.isFinite(value.nodeBudget)) result.nodeBudget = Math.max(1, Math.round(value.nodeBudget));
    if (Number.isFinite(value.minActiveTurns)) result.minActiveTurns = Math.max(1, Math.min(10, Math.round(value.minActiveTurns)));
    if (Number.isFinite(value.chatWidth)) {
      const width = Math.round(value.chatWidth);
      result.chatWidth = width <= 0 ? 0 : Math.max(560, Math.min(2000, width));
    }
    if (['fast', 'balanced', 'relaxed', 'custom'].includes(value.preset)) result.preset = value.preset;
    else if (['keepRecentTurns', 'nodeBudget', 'minActiveTurns'].some(key => key in value)) result.preset = 'custom';
    return result;
  }
  let config;
  try { config = sanitize(JSON.parse(localStorage.getItem(configKey))); }
  catch { config = { ...defaults }; }

  let destroyed = false;
  let scroller = null;
  let scrollRoot = null;
  let turns = [];
  let turnsSelector = '';
  let scrollerSelector = '';
  let inputSelector = '';
  let sendSelector = '';
  let streaming = false;
  let wasStreaming = false;
  let isScrolling = false;
  let coolingUntil = 0;
  let coolingStarted = 0;
  let coolingTimer = 0;
  let nodeTimer = 0;
  let typingUntil = 0;
  let expanded = false;
  let route = location.pathname + location.search;
  let frame = 0;
  let scrollTimer = 0;
  let typingTimer = 0;
  let longTasks = 0;
  let lastBlockingMs = 0;
  let lastInputMs = 0;
  let observer = null;
  let intersection = null;
  let railResizeObserver = null;
  let performanceObserver = null;
  let host = null;
  let shadow = null;
  let composer = null;
  let searchBox = null;
  let railEl = null;
  let railDotsEl = null;
  let railTipEl = null;
  let railTipMetaEl = null;
  let railTipTextEl = null;
  let railCount = -1;
  let activeTurnIndex = -1;
  let railHoverIndex = -1;
  let railDrag = false;
  let railRight = 20;
  let draft = '';
  let sending = false;
  const records = new WeakMap();
  const nodeCountCache = new WeakMap();
  const dirtyAt = new WeakMap();
  const prunedMathml = new WeakMap();
  const prunedTurns = new Set();
  let prunedMathmlNodes = 0;
  let scannedSheets = new WeakSet();
  const stylePatches = [];
  let scopePatched = 0;
  let hasRulesPatched = 0;
  let styleMode = `${config.enabled},${config.scopePatch},${config.hasShield}`;
  const inlineImages = new Set();
  let sanitizerCacheHits = 0;
  let templateCacheHits = 0;
  let mathmlSkipHits = 0;
  let katexCacheHits = 0;
  let idbSanLoaded = 0;
  let idbKatexLoaded = 0;
  let coldShield = true;
  let coldShieldTimer = 0;
  let lastShieldTurns = 0;
  let headObserver = null;
  let observedHead = null;
  let headHooks = null;
  const hibernatedSet = new Set();
  const index = new Map();
  let warm = new WeakMap();
  const listeners = [];
  const hudListeners = [];
  const timers = new Set();
  const animationFrames = new Set();
  const pendingDelays = new Map();
  const highlighted = new Set();
  const folded = new Set();
  const dirty = new Set();
  const observedTurns = new Set();
  const liveKatexEntries = new Set();
  const parkedThoughts = new Map();
  const optimizedImages = new Map();
  const now = () => window.performance?.now() ?? Date.now();
  const raf = callback => {
    if (!nativeRaf) return later(callback, 16);
    const handle = nativeRaf(() => { animationFrames.delete(handle); if (!destroyed) callback(); });
    animationFrames.add(handle);
    return handle;
  };
  const cancelFrame = handle => {
    if (nativeCancelRaf) { nativeCancelRaf(handle); animationFrames.delete(handle); }
    else cancelLater(handle);
  };
  function cancelLater(handle) { nativeClearTimeout(handle); timers.delete(handle); }
  function later(callback, delay) {
    const handle = nativeTimeout(() => { timers.delete(handle); if (!destroyed) callback(); }, delay);
    timers.add(handle);
    return handle;
  }
  function listen(target, type, callback, options, bucket = listeners) {
    const add = zoneOriginal(target, 'addEventListener') || nativeAdd || target.addEventListener;
    const remove = zoneOriginal(target, 'removeEventListener') || nativeRemove || target.removeEventListener;
    add.call(target, type, callback, options);
    bucket.push(() => remove.call(target, type, callback, options));
  }
  function listenHUD(target, type, callback, options) {
    listen(target, type, callback, options, hudListeners);
  }
  function find(selectors, root = document, usable = () => true) {
    for (const selector of selectors) {
      for (const element of root.querySelectorAll(selector)) {
        if (usable(element)) return { element, selector };
      }
    }
    return { element: null, selector: '' };
  }
  function flag(name, enabled) {
    if (!document.documentElement) return;
    if (enabled) document.documentElement.dataset[name] = '1';
    else delete document.documentElement.dataset[name];
  }
  function createLRU(maxEntries, maxChars) {
    const entries = new Map();
    let totalChars = 0;
    return {
      has(key) { return entries.has(key); },
      get(key) {
        const entry = entries.get(key);
        if (!entry) return undefined;
        entries.delete(key); entries.set(key, entry); return entry.value;
      },
      set(key, value, weight = key.length) {
        totalChars -= entries.get(key)?.weight || 0;
        entries.delete(key); entries.set(key, { value, weight }); totalChars += weight;
        while (entries.size > maxEntries || totalChars > maxChars) {
          const oldest = entries.keys().next().value;
          totalChars -= entries.get(oldest).weight; entries.delete(oldest);
        }
      },
      clear() { entries.clear(); totalChars = 0; }
    };
  }
  const sanCache = createLRU(48, 24_000_000);
  const tplCache = createLRU(24, 12_000_000);
  const katexCache = createLRU(2500, 12_000_000);
  let docMeta = new WeakMap();
  const hydrationRestores = [];
  const boosting = () => !destroyed && config.enabled && config.hydrationBoost;
  const origFragReplaceChildren = window.DocumentFragment?.prototype?.replaceChildren;
  const origElReplaceChildren = window.Element?.prototype?.replaceChildren;
  const lazyTpl = new WeakMap();
  const lazyFrags = new Set();
  let lazyTplCount = 0;
  const LAZY_PROPS = ['firstChild', 'lastChild', 'childNodes', 'children', 'firstElementChild', 'lastElementChild', 'childElementCount', 'textContent'];
  function clearLazy(frag) {
    const entry = lazyTpl.get(frag);
    if (!entry) return false;
    lazyTpl.delete(frag);
    lazyFrags.delete(frag);
    if (lazyTplCount > 0) lazyTplCount--;
    for (const prop of entry.defined) {
      const own = entry.saved.get(prop);
      if (own) Object.defineProperty(frag, prop, own);
      else delete frag[prop];
    }
    return true;
  }
  function materialize(frag) {
    const entry = lazyTpl.get(frag);
    if (!entry) return;
    clearLazy(frag);
    const clone = entry.hit.cloneNode(true);
    if (origFragReplaceChildren) origFragReplaceChildren.call(frag, clone);
    else frag.replaceChildren(clone);
  }
  function attachLazy(frag, hit, raw) {
    clearLazy(frag);
    if (frag.childNodes.length) {
      if (origFragReplaceChildren) origFragReplaceChildren.call(frag);
      else frag.replaceChildren();
    }
    const saved = new Map();
    const defined = [];
    for (const prop of LAZY_PROPS) {
      const own = Object.getOwnPropertyDescriptor(frag, prop);
      if (own && !own.configurable) continue;
      if (own) saved.set(prop, own);
      const spec = {
        configurable: true,
        get() { materialize(this); return this[prop]; }
      };
      if (prop === 'textContent') spec.set = function(value) { materialize(this); this.textContent = value; };
      Object.defineProperty(frag, prop, spec);
      defined.push(prop);
    }
    lazyTpl.set(frag, { hit, raw, saved, defined });
    lazyFrags.add(frag);
    lazyTplCount++;
  }
  function materializeAllLazy() {
    for (const frag of Array.from(lazyFrags)) materialize(frag);
  }

  const SAFE_TAGS = new Set(['span', 'div', 'img']);
  const SAFE_ATTRS = new Set(['class', 'style', 'aria-hidden', 'src']);
  const IDB_NAME = 'gnt_cache_v2';
  const IDB_TTL = 7 * 86400_000;
  const IDB_SAN_MAX = 40;
  const IDB_KATEX_MAX = 2000;
  let idbPromise = null;
  let idbFlushTimer = 0;
  const pendingSanWrites = new Map();
  const pendingKatexWrites = new Map();
  function serializeSafeDom(nodes) {
    const out = [];
    for (const node of nodes) {
      if (node.nodeType === 3) { out.push(node.nodeValue ?? node.textContent ?? ''); continue; }
      if (node.nodeType !== 1) return null;
      const tag = node.tagName.toLowerCase();
      if (!SAFE_TAGS.has(tag)) return null;
      let attrList = null;
      const attrs = node.attributes ? (Array.isArray(node.attributes) || typeof node.attributes.length === 'number'
        ? Array.from(node.attributes, a => [a.name, a.value])
        : Object.entries(node.attributes)) : [];
      for (const [rawName, val] of attrs) {
        const name = rawName.toLowerCase();
        if (!SAFE_ATTRS.has(name)) return null;
        const text = String(val ?? '');
        if (name === 'src' && !text.startsWith('data:image/svg+xml;')) return null;
        (attrList || (attrList = [])).push(name, text);
      }
      let children = null;
      if (node.childNodes && node.childNodes.length) {
        children = serializeSafeDom(node.childNodes);
        if (!children) return null;
      }
      out.push([tag, attrList, children]);
    }
    return out;
  }
  function buildSafeDom(tree) {
    if (!Array.isArray(tree) || !tree.length) return null;
    const frag = document.createDocumentFragment();
    const buildInto = (parent, list) => {
      for (const item of list) {
        if (typeof item === 'string') { parent.appendChild(document.createTextNode(item)); continue; }
        if (!Array.isArray(item) || item.length < 3) return false;
        const [tag, attrList, children] = item;
        if (typeof tag !== 'string' || !SAFE_TAGS.has(tag)) return false;
        const el = document.createElement(tag);
        if (attrList) {
          if (!Array.isArray(attrList) || attrList.length % 2 !== 0) return false;
          for (let i = 0; i < attrList.length; i += 2) {
            const name = String(attrList[i]).toLowerCase();
            const val = String(attrList[i + 1] ?? '');
            if (!SAFE_ATTRS.has(name) || (name === 'src' && !val.startsWith('data:image/svg+xml;'))) return false;
            el.setAttribute(name, val);
          }
        }
        if (children) {
          if (!Array.isArray(children) || !buildInto(el, children)) return false;
        }
        parent.appendChild(el);
      }
      return true;
    };
    return buildInto(frag, tree) ? frag : null;
  }
  function openIdb() {
    if (destroyed || !window.indexedDB?.open) return null;
    if (!idbPromise) {
      idbPromise = new Promise(resolve => {
        try {
          const req = window.indexedDB.open(IDB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('san')) db.createObjectStore('san', { keyPath: 'k' });
            if (!db.objectStoreNames.contains('katex')) db.createObjectStore('katex', { keyPath: 'k' });
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
    }
    return idbPromise;
  }
  function preloadIdb() {
    if (!boosting()) return;
    const opened = openIdb();
    if (!opened) return;
    opened.then(db => {
      if (!db || !boosting()) return;
      try {
        const cutoff = Date.now() - IDB_TTL;
        const tx = db.transaction(['san', 'katex'], 'readonly');
        const sanReq = tx.objectStore('san').getAll();
        sanReq.onsuccess = () => {
          if (!boosting()) return;
          for (const row of sanReq.result || []) {
            if (!row || typeof row.k !== 'string' || typeof row.v !== 'string' || (row.ts || 0) < cutoff) continue;
            if (!sanCache.has(row.k)) { sanCache.set(row.k, row.v, row.k.length + row.v.length); idbSanLoaded++; }
          }
        };
        const katexReq = tx.objectStore('katex').getAll();
        katexReq.onsuccess = () => {
          if (!boosting()) return;
          for (const row of katexReq.result || []) {
            if (!row || typeof row.k !== 'string' || !Array.isArray(row.t) || (row.ts || 0) < cutoff) continue;
            if (!katexCache.has(row.k)) {
              katexCache.set(row.k, { sourceEl: null, frag: null, tree: row.t, persist: true }, Math.max(64, row.k.length * 4));
              idbKatexLoaded++;
            }
          }
        };
      } catch {}
    });
  }
  function detachKatexEntry(entry) {
    if (!entry || !entry.sourceEl) return;
    const src = entry.sourceEl;
    entry.sourceEl = null;
    liveKatexEntries.delete(entry);
    if (!entry.frag && src.childNodes?.length) {
      const frag = document.createDocumentFragment();
      for (const child of src.childNodes) frag.appendChild(child.cloneNode(true));
      entry.frag = frag;
    }
  }
  function detachAllKatexEntries() {
    for (const entry of Array.from(liveKatexEntries)) detachKatexEntry(entry);
    liveKatexEntries.clear();
  }
  function flushIdb() {
    idbFlushTimer = 0;
    if (!boosting() || (!pendingSanWrites.size && !pendingKatexWrites.size)) return;
    const sanBatch = Array.from(pendingSanWrites.entries());
    const katexBatch = Array.from(pendingKatexWrites.entries());
    pendingSanWrites.clear();
    pendingKatexWrites.clear();
    const opened = openIdb();
    if (!opened) {
      for (const [, entry] of katexBatch) detachKatexEntry(entry);
      return;
    }
    opened.then(db => {
      if (!db || !boosting()) {
        for (const [, entry] of katexBatch) detachKatexEntry(entry);
        return;
      }
      try {
        const ts = Date.now();
        const cutoff = ts - IDB_TTL;
        const tx = db.transaction(['san', 'katex'], 'readwrite');
        const sanStore = tx.objectStore('san');
        const katexStore = tx.objectStore('katex');
        for (const [k, v] of sanBatch) {
          if (k.length + v.length <= 2_000_000) sanStore.put({ k, v, ts });
        }
        for (const [k, entry] of katexBatch) {
          const nodes = entry.frag?.childNodes?.length ? entry.frag.childNodes : entry.sourceEl?.childNodes;
          const tree = nodes?.length ? serializeSafeDom(nodes) : null;
          detachKatexEntry(entry);
          if (tree) katexStore.put({ k, t: tree, ts });
        }
        const trim = (store, maxCount) => {
          const req = store.getAll();
          req.onsuccess = () => {
            const rows = (req.result || []).sort((a, b) => (b.ts || 0) - (a.ts || 0));
            for (let i = 0; i < rows.length; i++) {
              if (i >= maxCount || (rows[i].ts || 0) < cutoff) store.delete(rows[i].k);
            }
          };
        };
        if (sanBatch.length) trim(sanStore, IDB_SAN_MAX);
        if (katexBatch.length) trim(katexStore, IDB_KATEX_MAX);
      } catch {}
    });
  }
  function scheduleIdbFlush() {
    if (!boosting()) return;
    cancelLater(idbFlushTimer);
    idbFlushTimer = later(flushIdb, 1500);
  }
  function clearCache() {
    detachAllKatexEntries();
    sanCache.clear(); tplCache.clear(); katexCache.clear();
    docMeta = new WeakMap();
    idbSanLoaded = 0; idbKatexLoaded = 0;
    pendingSanWrites.clear(); pendingKatexWrites.clear();
    cancelLater(idbFlushTimer); idbFlushTimer = 0;
    const opened = openIdb();
    if (opened) {
      opened.then(db => {
        if (!db) return;
        try {
          const tx = db.transaction(['san', 'katex'], 'readwrite');
          tx.objectStore('san').clear();
          tx.objectStore('katex').clear();
        } catch {}
      });
    }
    updateHUD();
  }

  function hook(prototype, name, wrap) {
    const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, name);
    if (!descriptor || typeof descriptor.value !== 'function' || !descriptor.configurable) return;
    const wrapped = wrap(descriptor.value);
    Object.defineProperty(prototype, name, { ...descriptor, value: wrapped });
    hydrationRestores.push(() => {
      if (prototype[name] === wrapped) Object.defineProperty(prototype, name, descriptor);
    });
  }
  hook(window.DocumentFragment?.prototype, 'querySelectorAll', native => function(selector) {
    if (boosting() && config.pruneMathML && selector === '.math-inline[data-math], .math-block[data-math]') {
      mathmlSkipHits++; return [];
    }
    if (lazyTplCount && lazyTpl.has(this)) materialize(this);
    return native.call(this, selector);
  });
  hook(window.DocumentFragment?.prototype, 'querySelector', native => function(selector) {
    if (lazyTplCount && lazyTpl.has(this)) materialize(this);
    return native.call(this, selector);
  });
  hook(window.DOMImplementation?.prototype, 'createHTMLDocument', native => function() {
    const doc = native.apply(this, arguments);
    if (boosting()) docMeta.set(doc, { raw: null, hit: null });
    return doc;
  });
  hook(window.Range?.prototype, 'createContextualFragment', native => function(html) {
    if (boosting() && html != null) {
      const doc = this.startContainer && (this.startContainer.ownerDocument || this.startContainer);
      const meta = doc && docMeta.get(doc);
      if (meta) {
        meta.raw = null; meta.hit = null;
        const text = String(html);
        if (text.length > 2048 && (text.includes('katex') || text.includes('data-path-to-node'))) {
          meta.raw = text;
          const cached = sanCache.get(text);
          if (cached !== undefined) { meta.hit = cached; sanitizerCacheHits++; return doc.createDocumentFragment(); }
        }
      }
    }
    return native.call(this, html);
  });
  hook(window.XMLSerializer?.prototype, 'serializeToString', native => function(node) {
    if (boosting() && node) {
      const doc = node.ownerDocument || node;
      const meta = doc && docMeta.get(doc);
      if (meta && node === doc.body) {
        if (meta.hit !== null) return meta.hit;
        const out = native.call(this, node);
        if (meta.raw) {
          sanCache.set(meta.raw, out, meta.raw.length + out.length);
          if (pendingSanWrites.size < IDB_SAN_MAX) pendingSanWrites.set(meta.raw, out);
          const gt = out.indexOf('>'); const lt = out.lastIndexOf('</');
          if (gt >= 0 && lt > gt) {
            const inner = out.slice(gt + 1, lt);
            if (inner.length > 2048 && inner !== meta.raw) {
              sanCache.set(inner, out, inner.length + out.length);
              if (pendingSanWrites.size < IDB_SAN_MAX) pendingSanWrites.set(inner, out);
            }
          }
          scheduleIdbFlush();
        }
        return out;
      }
    }
    return native.call(this, node);
  });
  const origInnerHtmlDesc = window.Element && Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  const htmlAccessor = 'inner' + 'HTML';
  if (origInnerHtmlDesc?.set && origInnerHtmlDesc.configurable) {
    const desc = origInnerHtmlDesc;
    const getter = function() {
      if (lazyTplCount && this.tagName === 'TEMPLATE') {
        const entry = lazyTpl.get(this.content);
        if (entry) return entry.raw;
      }
      return desc.get.call(this);
    };
    const setter = function(val) {
      if (this.tagName === 'TEMPLATE' && lazyTplCount && lazyTpl.has(this.content)) clearLazy(this.content);
      if (boosting() && (this.tagName === 'TEMPLATE' || this.tagName === 'DIV')) {
        const text = String(val ?? '');
        if (text.length > 4096) {
          const hit = tplCache.get(text);
          if (hit) {
            templateCacheHits++;
            if (this.tagName === 'TEMPLATE') { attachLazy(this.content, hit, text); return; }
            if (origElReplaceChildren) origElReplaceChildren.call(this, hit.cloneNode(true));
            else this.replaceChildren(hit.cloneNode(true));
            return;
          }
          if (this.tagName === 'TEMPLATE') {
            desc.set.call(this, val); tplCache.set(text, this.content.cloneNode(true), text.length); return;
          }
        }
      }
      desc.set.call(this, val);
    };
    Object.defineProperty(Element.prototype, htmlAccessor, { ...desc, get: getter, set: setter });
    hydrationRestores.push(() => {
      const cur = Object.getOwnPropertyDescriptor(Element.prototype, htmlAccessor);
      if (cur?.set === setter && cur?.get === getter) Object.defineProperty(Element.prototype, htmlAccessor, desc);
    });
  }
  hook(window.Document?.prototype, 'createNodeIterator', native => function(root, whatToShow) {
    if (lazyTplCount && root?.nodeType === 11 && lazyTpl.has(root)) materialize(root);
    if (boosting() && whatToShow === 1 && root?.nodeType === 1 && root.classList &&
        (root.classList.contains('math-inline') || root.classList.contains('math-block')) && !root.querySelector('svg')) {
      return { nextNode: () => null, previousNode: () => null };
    }
    return native.apply(this, arguments);
  });
  hook(window.Document?.prototype, 'createTreeWalker', native => function(root) {
    if (lazyTplCount && root?.nodeType === 11 && lazyTpl.has(root)) materialize(root);
    return native.apply(this, arguments);
  });
  hook(window.Node?.prototype, 'cloneNode', native => function() {
    if (lazyTplCount && this?.nodeType === 11 && lazyTpl.has(this)) materialize(this);
    return native.apply(this, arguments);
  });
  hook(window.Node?.prototype, 'appendChild', native => function(child) {
    if (lazyTplCount && child?.nodeType === 11 && lazyTpl.has(child)) materialize(child);
    return native.apply(this, arguments);
  });
  hook(window.Node?.prototype, 'insertBefore', native => function(child) {
    if (lazyTplCount && child?.nodeType === 11 && lazyTpl.has(child)) materialize(child);
    return native.apply(this, arguments);
  });
  hook(window.Element?.prototype, 'replaceChildren', native => function() {
    if (lazyTplCount) {
      for (let i = 0; i < arguments.length; i++) {
        const arg = arguments[i];
        if (arg?.nodeType === 11 && lazyTpl.has(arg)) materialize(arg);
      }
    }
    return native.apply(this, arguments);
  });
  (function installKatexHook() {
    let wrappedKatexObj = null;
    let origRenderDesc = null;
    let wrappedRenderFn = null;
    const restoreRender = () => {
      if (wrappedKatexObj && origRenderDesc && wrappedRenderFn) {
        const cur = Object.getOwnPropertyDescriptor(wrappedKatexObj, 'render');
        if (cur?.value === wrappedRenderFn) Object.defineProperty(wrappedKatexObj, 'render', origRenderDesc);
      }
      wrappedKatexObj = origRenderDesc = wrappedRenderFn = null;
    };
    const wrapKatex = obj => {
      if (!obj || typeof obj !== 'object' || obj === wrappedKatexObj) return;
      const desc = Object.getOwnPropertyDescriptor(obj, 'render');
      if (!desc || typeof desc.value !== 'function' || !desc.configurable) return;
      restoreRender();
      const origRender = desc.value;
      const wrapped = function(expr, container, opts) {
        if (boosting() && typeof expr === 'string' && container?.nodeType === 1 &&
            (!opts || (typeof opts === 'object' && !opts.trust)) &&
            (!opts?.output || opts.output === 'html' || opts.output === 'mathml')) {
          const outMode = opts?.output || '';
          const key = `${opts?.displayMode ? 'B' : 'I'}\0${outMode}\0${expr}`;
          const entry = katexCache.get(key);
          if (entry) {
            if (!entry.frag) {
              if (entry.sourceEl) {
                detachKatexEntry(entry);
              } else if (entry.tree) {
                entry.frag = buildSafeDom(entry.tree);
                entry.tree = null;
              }
            }
            if (entry.frag && entry.frag.childNodes.length) {
              const clone = entry.frag.cloneNode(true);
              if (origElReplaceChildren) origElReplaceChildren.call(container, clone);
              else container.replaceChildren(clone);
              katexCacheHits++;
              return;
            }
          }
          origRender.apply(this, arguments);
          if (container.childNodes.length && !container.querySelector?.('.katex-error')) {
            const fresh = { sourceEl: container, frag: null, tree: null, persist: outMode !== 'mathml' };
            katexCache.set(key, fresh, Math.max(64, expr.length * 4));
            liveKatexEntries.add(fresh);
            if (fresh.persist && pendingKatexWrites.size < IDB_KATEX_MAX) {
              pendingKatexWrites.set(key, fresh);
              scheduleIdbFlush();
            }
          }
          return;
        }
        return origRender.apply(this, arguments);
      };
      Object.defineProperty(obj, 'render', { ...desc, value: wrapped });
      wrappedKatexObj = obj; origRenderDesc = desc; wrappedRenderFn = wrapped;
    };
    const winDesc = Object.getOwnPropertyDescriptor(window, 'katex');
    if (winDesc && !winDesc.configurable) {
      if (window.katex) { wrapKatex(window.katex); hydrationRestores.push(restoreRender); }
      return;
    }
    let current = winDesc && 'value' in winDesc ? winDesc.value : window.katex;
    if (current) wrapKatex(current);
    const trap = {
      configurable: true,
      enumerable: winDesc ? winDesc.enumerable : true,
      get() { return current; },
      set(val) { current = val; if (!destroyed && val) wrapKatex(val); }
    };
    Object.defineProperty(window, 'katex', trap);
    hydrationRestores.push(() => {
      restoreRender();
      const curDesc = Object.getOwnPropertyDescriptor(window, 'katex');
      if (curDesc?.get === trap.get && curDesc?.set === trap.set) {
        if (current !== undefined) {
          Object.defineProperty(window, 'katex', { value: current, writable: true, enumerable: trap.enumerable, configurable: true });
        } else if (winDesc) {
          Object.defineProperty(window, 'katex', winDesc);
        } else {
          delete window.katex;
        }
      }
    });
  })();
  preloadIdb();

  const NativeResizeObserver = window.ResizeObserver;
  let GuardedResizeObserver;
  if (NativeResizeObserver) {
    GuardedResizeObserver = class extends NativeResizeObserver {
      constructor(callback) {
        super((entries, instance) => {
          const visible = entries.filter(entry => !entry.target.closest?.('[data-gnt-hibernated="1"]'));
          if (visible.length) callback(visible, instance);
        });
      }
    };
    window.ResizeObserver = GuardedResizeObserver;
  }
  try {
    if (window.PerformanceObserver && window.PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      performanceObserver = new window.PerformanceObserver(list => {
        for (const entry of list.getEntries()) { longTasks++; lastBlockingMs = Math.max(0, entry.duration - 50); }
      });
      performanceObserver.observe({ type: 'longtask', buffered: true });
    }
  } catch { performanceObserver?.disconnect(); }

  const css = `
html[data-gnt-enabled="1"] [data-gnt-hibernated="1"] { contain:strict!important;content-visibility:visible!important;overflow:hidden!important;box-sizing:border-box!important;overflow-anchor:none!important; }
html[data-gnt-enabled="1"][data-gnt-cold-shield="1"] :is(.conversation-container,.chat-message-pair):not([data-gnt-hibernated="1"]):not(:nth-last-child(-n+2)) { contain:strict!important;height:700px!important;min-height:700px!important;overflow:hidden!important;overflow-anchor:none!important; }
html[data-gnt-enabled="1"][data-gnt-cold-shield="1"] :is(.conversation-container,.chat-message-pair):not([data-gnt-hibernated="1"]):not(:nth-last-child(-n+2)) > :is(user-query,model-response,model-response-disclaimers,chat-message,div) { display:none!important; }
html[data-gnt-enabled="1"] :is(.conversation-container,.chat-message-pair):not([data-gnt-hibernated="1"]) { content-visibility:auto;contain-intrinsic-size:auto 700px; }
html[data-gnt-enabled="1"][data-gnt-prune-mathml="1"] .katex-mathml { display:none!important; }
[data-gnt-hibernated="1"]::before { content:attr(data-gnt-preview);display:block;padding:24px;color:var(--gem-sys-color--on-surface-variant,#5f6368);font:13px/1.6 "Google Sans Flex","Google Sans Text","Google Sans",system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.75; }
html[data-gnt-scrolling="1"] :is(.conversation-container,.chat-message-pair,chat-message,[data-gnt-turn="1"]) { pointer-events:none!important; }
html[data-gnt-gpu-lite="1"] :is(.glass-theme,chat-window,input-area-v2,query-box,.input-gradient,.chat-panel-content) { backdrop-filter:none!important;-webkit-backdrop-filter:none!important; }
html[data-gnt-gpu-lite="1"] :is(mat-ripple,.mat-ripple-element) { display:none!important; }
html[data-gnt-gpu-lite="1"] .katex { contain:layout style; }
html[data-gnt-gpu-lite="1"] :is(code-block,table-block,.table-content,sources-carousel-inline,.response-container-footer,model-thoughts) { contain:layout style; }
html[data-gnt-gpu-lite="1"] :is(.conversation-items-container,.conversations-container) .conversation { content-visibility:auto;contain-intrinsic-size:auto 40px; }
html[data-gnt-fold-heavy="1"] .gnt-folded:not(.gnt-unfolded) { max-height:360px!important;overflow:hidden!important;cursor:zoom-in;mask-image:linear-gradient(#000 85%,transparent); }
html[data-gnt-fold-heavy="1"] .gnt-folded.gnt-unfolded { cursor:zoom-out; }
html[data-gnt-focus-chat="1"] :is(source-panel,.source-panel,studio-panel,.studio-panel) { content-visibility:hidden!important;width:0!important;min-width:0!important;flex:0 0 0!important;overflow:hidden!important;padding:0!important;border:0!important; }
html[data-gnt-hide-sources="1"] sources-carousel-inline { display:none!important; }
html[data-gnt-chat-width="1"] :is(chat-window-content,chat-window) { --bard-chat-window-content-width-default:min(var(--gnt-chat-width),calc(100% - 72px))!important;--bard-chat-window-max-width-default:min(var(--gnt-chat-width),calc(100% - 72px))!important; }
html[data-gnt-chat-width="1"] :is(.conversation-container user-query,.conversation-container model-response-disclaimers,.md-content > :not(#_),.response-container-header,.response-container-footer,.response-footer,.thoughts-container,.response-container-content > user-notice,.response-container-content .bot-name) { max-width:min(var(--gnt-chat-width),calc(100% - 72px))!important; }
html[data-gnt-chat-width="1"] .user-query-bubble-with-background:not(.edit-mode) { max-width:min(100%,calc(var(--gnt-chat-width) - 160px))!important; }
html[data-gnt-chat-width="1"] :is(.input-area-container,.initial-input-area-container,condensed-tos-disclaimer) { max-width:min(var(--gnt-chat-width),calc(100% - 64px))!important; }
html[data-gnt-chat-width="1"] :is(.chat-message-pair,query-box) { max-width:min(var(--gnt-chat-width),100%)!important; }
html[data-gnt-chat-width="1"] [data-gnt-hibernated="1"]::before { max-width:min(var(--gnt-chat-width),calc(100% - 72px));margin-inline:auto; }
.gnt-search-hit { outline:2px solid var(--gem-sys-color--primary,#0b57d0)!important;outline-offset:4px;border-radius:16px; }
`;
  const scopeBoundary = /^@scope\s*\(\s*\.md-content\s*\)\s*to\s*\(\s*\.no-md\s*>\s*\*\s*\)/;
  function isInputSheet(sheet) {
    const rules = sheet.cssRules;
    for (let i = 0; i < Math.min(40, rules.length); i++) {
      if (/input-area-v2|\.text-input-field|\.input-area-container/.test(rules[i].cssText)) return true;
    }
    return false;
  }
  function patchSheet(sheet) {
    if (destroyed || !config.enabled || !(config.scopePatch || config.hasShield)) return;
    if (!sheet || scannedSheets.has(sheet) || sheet.ownerNode?.id?.startsWith('gnt-')) return;
    const visit = (target, shield) => {
      const rules = target.cssRules;
      for (let i = rules.length - 1; i >= 0; i--) {
        const rule = rules[i];
        const originalText = rule.cssText;
        if (scopeBoundary.test(originalText) || (originalText.startsWith('@scope') && originalText.includes('.md-content'))) {
          let replacement = config.scopePatch ? originalText.replace(scopeBoundary,
            '@scope (.md-content) to (.no-md > *, .katex, .math-inline, .math-block, source-footnote, sources-carousel-inline)') : originalText;
          let innerHasRemoved = 0;
          if (shield && rule.cssRules) {
            const body = Array.from(rule.cssRules).filter(inner => {
              if (!inner.cssText.includes(':has(')) return true;
              innerHasRemoved++; return false;
            }).map(inner => inner.cssText).join(' ');
            if (innerHasRemoved) replacement = replacement.slice(0, replacement.indexOf('{') + 1) + ' ' + body + ' }';
          }
          if (replacement !== originalText) {
            target.deleteRule(i); target.insertRule(replacement, i);
            stylePatches.push({ sheet: target, action: 'replace', index: i, originalText, kind: 'scope', innerHasRemoved });
            scopePatched++; hasRulesPatched += innerHasRemoved;
          }
          continue;
        }
        if (!rule.selectorText && rule.cssRules && rule.insertRule) { visit(rule, shield); continue; }
        if (shield && originalText.includes(':has(')) {
          if (originalText.includes('.mat-mdc-button:has(') || originalText.includes('.mat-mdc-menu-item:has(')) continue;
          let rewritten = originalText;
          if (originalText.includes(':where(:not(:has(browser-actuation-card)))')) {
            rewritten = originalText.includes(':where(:has(.inline-image-container))') ?
              originalText.replaceAll(':where(:has(.inline-image-container)):where(:not(:has(browser-actuation-card)))', '.gnt-has-inline-img') :
              originalText.replaceAll(':where(:not(:has(browser-actuation-card)))', '');
          }
          const action = rewritten.includes(':has(') ? 'delete' : 'replace';
          target.deleteRule(i);
          if (action === 'replace') target.insertRule(rewritten, i);
          stylePatches.push({ sheet: target, action, index: i, originalText, kind: 'has' });
          hasRulesPatched++;
        }
      }
    };
    try { visit(sheet, config.hasShield && !isInputSheet(sheet)); scannedSheets.add(sheet); } catch {}
  }
  function patchStyles() {
    if (destroyed || !config.enabled || !(config.scopePatch || config.hasShield)) return;
    for (const sheet of document.styleSheets || []) patchSheet(sheet);
  }
  function restoreStylePatches() {
    for (const { sheet, action, index, originalText } of stylePatches.splice(0).reverse()) {
      try {
        if (action === 'replace') sheet.deleteRule(index);
        sheet.insertRule(originalText, index);
      } catch {}
    }
    scopePatched = 0; hasRulesPatched = 0; scannedSheets = new WeakSet();
  }
  function restoreHeadHooks() {
    if (!headHooks) return;
    const { head, entries } = headHooks;
    for (const { name, ownDesc, wrapped } of entries) {
      if (head[name] !== wrapped) continue;
      if (ownDesc) Object.defineProperty(head, name, ownDesc);
      else delete head[name];
    }
    headHooks = null;
  }
  function watchHead() {
    if (!document.head || document.head === observedHead || !window.MutationObserver) return;
    restoreHeadHooks();
    headObserver?.disconnect();
    observedHead = document.head;
    const head = document.head;
    const entries = [];
    for (const name of ['appendChild', 'insertBefore']) {
      const orig = head[name];
      if (typeof orig !== 'function') continue;
      const ownDesc = Object.getOwnPropertyDescriptor(head, name);
      if (ownDesc && !ownDesc.configurable) continue;
      const wrapped = function(node) {
        const result = orig.apply(this, arguments);
        if (!destroyed && node?.nodeType === 1) {
          if (node.tagName === 'STYLE' && node.sheet) patchSheet(node.sheet);
          else if (node.tagName === 'LINK') listen(node, 'load', patchStyles, { once: true });
        }
        return result;
      };
      Object.defineProperty(head, name, { value: wrapped, writable: true, configurable: true, enumerable: ownDesc ? ownDesc.enumerable : false });
      entries.push({ name, ownDesc, wrapped });
    }
    if (entries.length) headHooks = { head, entries };
    headObserver = new window.MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes || []) {
          if (node.nodeType !== 1 || !node.matches('style,link')) continue;
          if (node.matches('link')) listen(node, 'load', patchStyles, { once: true });
        }
      }
      patchStyles();
    });
    headObserver.observe(head, { childList: true, subtree: false });
    patchStyles();
  }
  function releaseColdShield() {
    cancelLater(coldShieldTimer); coldShieldTimer = 0;
    if (!coldShield) return;
    coldShield = false;
    flag('gntColdShield', false);
  }
  function restoreThought(body) {
    const record = parkedThoughts.get(body);
    if (!record) return false;
    parkedThoughts.delete(body);
    body.appendChild(record.fragment);
    delete body.dataset.gntThoughtParked;
    return true;
  }
  function restoreThoughtsIn(root) {
    if (!root || !parkedThoughts.size) return;
    for (const [body, record] of Array.from(parkedThoughts.entries())) {
      if (record.host === root || record.turn === root || body === root || root.contains?.(record.host)) restoreThought(body);
    }
  }
  function restoreAllThoughts() {
    for (const body of Array.from(parkedThoughts.keys())) restoreThought(body);
  }
  function parkCollapsedThoughts(element, position) {
    if (!config.enabled || expanded || isScrolling || now() < typingUntil) return;
    for (const thought of element.querySelectorAll('model-thoughts')) {
      const toggle = thought.querySelector('[aria-expanded]');
      if (!toggle || toggle.getAttribute('aria-expanded') !== 'false') continue;
      const body = thought.querySelector('.thoughts-content, .thoughts-container, [data-test-id="thoughts-content"]');
      if (!body || parkedThoughts.has(body) || !body.childNodes.length || body.contains(toggle)) continue;
      if (countNodes(body) < 80) continue;
      textIndex(element, position);
      const fragment = document.createDocumentFragment();
      while (body.firstChild) fragment.appendChild(body.firstChild);
      parkedThoughts.set(body, { fragment, host: thought, turn: element });
      body.dataset.gntThoughtParked = '1';
    }
  }
  function optimizeTurnImages(element) {
    if (!config.enabled || !config.gpuLite) return;
    for (const img of element.querySelectorAll('img')) {
      if (img.classList.contains('katex-svg') || optimizedImages.has(img)) continue;
      const loading = img.getAttribute('loading');
      const decoding = img.getAttribute('decoding');
      optimizedImages.set(img, { loading, decoding });
      if (!loading) img.setAttribute('loading', 'lazy');
      if (!decoding) img.setAttribute('decoding', 'async');
    }
  }
  function restoreImages() {
    for (const [img, prev] of optimizedImages.entries()) {
      if (prev.loading == null) img.removeAttribute('loading'); else img.setAttribute('loading', prev.loading);
      if (prev.decoding == null) img.removeAttribute('decoding'); else img.setAttribute('decoding', prev.decoding);
    }
    optimizedImages.clear();
  }
  function applyChatWidth(width) {
    const active = config.enabled && width > 0;
    flag('gntChatWidth', active);
    const rootStyle = document.documentElement?.style;
    if (!rootStyle) return;
    if (active) rootStyle.setProperty('--gnt-chat-width', `${width}px`);
    else if (rootStyle.removeProperty) rootStyle.removeProperty('--gnt-chat-width');
    else rootStyle.setProperty('--gnt-chat-width', '');
  }
  function applyConfig() {
    flag('gntEnabled', config.enabled);
    flag('gntGpuLite', config.enabled && config.gpuLite);
    flag('gntFoldHeavy', config.enabled && config.foldHeavy);
    flag('gntFocusChat', config.enabled && isNotebookContext() && config.focusChat);
    flag('gntHideSources', config.enabled && isNotebookContext() && config.hideSources);
    flag('gntPruneMathml', config.enabled && config.pruneMathML);
    flag('gntColdShield', config.enabled && !expanded && coldShield);
    applyChatWidth(config.chatWidth);
    if (!config.enabled || !config.pointerShield) flag('gntScrolling', false);
    if (!config.enabled) cancelLater(scrollTimer);
    if (!config.enabled) { flag('gntStreaming', false); isScrolling = false; releaseColdShield(); restoreAllThoughts(); thawAll(false); }
    if (!config.enabled || !config.gpuLite) restoreImages();
    if (!config.enabled || !config.pruneMathML) restoreMathML();
    const mode = `${config.enabled},${config.scopePatch},${config.hasShield}`;
    if (mode !== styleMode) { restoreStylePatches(); styleMode = mode; }
    patchStyles();
    if (!config.enabled || !config.hasShield) {
      for (const element of inlineImages) element.classList.remove('gnt-has-inline-img');
      inlineImages.clear();
    }
    if (!config.enabled || !config.hydrationBoost) {
      detachAllKatexEntries();
      sanCache.clear(); tplCache.clear(); katexCache.clear(); docMeta = new WeakMap();
      pendingSanWrites.clear(); pendingKatexWrites.clear(); cancelLater(idbFlushTimer); idbFlushTimer = 0;
    }
    updateHUD();
  }
  function setConfig(value) {
    if (destroyed) return { ...config };
    const settings = { ...config, ...value };
    if (value.preset && presets()[value.preset]) Object.assign(settings, presets()[value.preset]);
    else if (['keepRecentTurns', 'nodeBudget', 'minActiveTurns'].some(key => key in value)) settings.preset = 'custom';
    config = sanitize(settings);
    try { localStorage.setItem(configKey, JSON.stringify(config)); } catch {}
    applyConfig();
    schedule();
    return { ...config };
  }

  function collectTurns() {
    if (!scroller) return [];
    if (!standaloneNotebook && location.pathname.startsWith('/notebook') && !scroller.querySelector('.conversation-container')) return [];
    for (const selector of adapter.turns) {
      const found = Array.from(scroller.querySelectorAll(selector));
      if (found.length) {
        turnsSelector = selector;
        const candidates = new Set(found);
        return found.filter(element => {
          for (let parent = element.parentElement; parent && parent !== scroller; parent = parent.parentElement) {
            if (candidates.has(parent)) return false;
          }
          return true;
        });
      }
    }
    turnsSelector = '';
    return [];
  }
  function refreshTurns() {
    const previous = turns;
    turns = collectTurns();
    const current = new Set(turns);
    for (const element of previous) {
      if (!current.has(element)) {
        index.delete(element);
        intersection?.unobserve(element);
        observedTurns.delete(element);
        dirty.delete(element);
      }
    }
    turns.forEach((element, position) => {
      const entry = index.get(element);
      if (dirty.has(element)) index.delete(element);
      else if (entry) entry.number = position + 1;
      if (intersection && !observedTurns.has(element)) { intersection.observe(element); observedTurns.add(element); }
    });
    for (const element of folded) {
      if (!element.isConnected && !Array.from(hibernatedSet).some(shell => records.get(shell)?.fragment.contains(element))) folded.delete(element);
    }
  }
  function resolveScrollRoot(container) {
    for (let element = container; element && element !== document.body && element !== document.documentElement; element = element.parentElement) {
      const style = window.getComputedStyle ? window.getComputedStyle(element) : element.style;
      if (!/^(auto|scroll|overlay)$/.test(style.overflowY || style.overflow || '')) continue;
      const height = element.clientHeight || element.getBoundingClientRect().height;
      if (Number.isFinite(height) && height > 0 && (element.scrollHeight > height || height <= (window.innerHeight || 900))) return element;
    }
    return null;
  }
  function protectedTurn(element) {
    if (element.contains(document.activeElement) || element.querySelector('textarea,input,[contenteditable="true"],[role="dialog"]')) return true;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && selection.toString().length) {
      for (let rangeIndex = 0; rangeIndex < selection.rangeCount; rangeIndex++) {
        if (selection.getRangeAt(rangeIndex).intersectsNode(element)) return true;
      }
    }
    return false;
  }
  function countNodes(root) {
    let count = 0;
    const pending = [...root.childNodes];
    while (pending.length) {
      const node = pending.pop();
      count++;
      for (const child of node.childNodes) pending.push(child);
    }
    return count;
  }
  function cachedNodeCount(element) {
    if (!nodeCountCache.has(element) || (dirty.has(element) && now() - (dirtyAt.get(element) || 0) >= 500)) {
      nodeCountCache.set(element, countNodes(records.get(element)?.fragment || element));
      dirty.delete(element);
    }
    return nodeCountCache.get(element);
  }
  function textIndex(element, position) {
    let entry = index.get(element);
    if (!entry) {
      const root = records.get(element)?.fragment || element;
      const pending = [...root.childNodes].reverse();
      const pieces = [];
      let length = 0;
      while (pending.length && length < 20000) {
        const node = pending.pop();
        if (node.nodeType === 3) {
          const text = (node.nodeValue ?? node.textContent).slice(0, 20000 - length);
          pieces.push(text); length += text.length;
        } else if (node.nodeType !== 8) {
          for (let childIndex = node.childNodes.length - 1; childIndex >= 0; childIndex--) pending.push(node.childNodes[childIndex]);
        }
      }
      entry = { number: position + 1, fullText: pieces.join('') };
      index.set(element, entry);
    }
    return entry;
  }
  function pruneOffline(element, fragment) {
    if (!config.pruneMathML || prunedTurns.has(element)) return;
    const removals = [];
    for (const node of fragment.querySelectorAll('.katex-mathml')) {
      removals.push([node.parentNode, node.nextSibling, node]);
      prunedMathmlNodes += countNodes(node) + 1;
      node.remove();
    }
    prunedMathml.set(element, removals);
    prunedTurns.add(element);
    nodeCountCache.set(element, countNodes(fragment));
  }
  function restoreMathML() {
    for (const element of prunedTurns) {
      for (const [parent, nextSibling, node] of [...prunedMathml.get(element)].reverse()) {
        const target = parent.nodeType === 11 ? records.get(element)?.fragment || element : parent;
        target.insertBefore(node, nextSibling?.parentNode === target ? nextSibling : null);
      }
      prunedMathml.delete(element);
      nodeCountCache.delete(element);
    }
    prunedTurns.clear();
    prunedMathmlNodes = 0;
  }
  function hibernateTurn(element, position, height) {
    if (records.has(element)) return;
    restoreThoughtsIn(element);
    const fullText = textIndex(element, position).fullText;
    const preview = `#${position + 1} · ${fullText.replace(/\s+/g, ' ').trim().slice(0, 60) || '历史对话'} · 滚动自动唤醒`;
    const record = {
      fragment: document.createDocumentFragment(),
      minHeight: element.style.minHeight, height: element.style.height,
      minPriority: element.style.getPropertyPriority('min-height'), heightPriority: element.style.getPropertyPriority('height')
    };
    records.set(element, record);
    hibernatedSet.add(element);
    while (element.firstChild) record.fragment.appendChild(element.firstChild);
    pruneOffline(element, record.fragment);
    element.style.setProperty('min-height', `${height}px`, 'important');
    element.style.setProperty('height', `${height}px`, 'important');
    element.dataset.gntHibernated = '1';
    element.dataset.gntPreview = preview;
  }
  function thawTurn(element) {
    const record = records.get(element);
    if (!record) return false;
    hibernatedSet.delete(element);
    records.delete(element);
    element.appendChild(record.fragment);
    element.style.setProperty('min-height', record.minHeight, record.minPriority);
    element.style.setProperty('height', record.height, record.heightPriority);
    delete element.dataset.gntHibernated;
    delete element.dataset.gntPreview;
    return true;
  }
  function thawAll(temporary = true) {
    expanded = temporary;
    if (temporary) releaseColdShield();
    observer?.disconnect();
    restoreAllThoughts();
    for (const element of hibernatedSet) {
      thawTurn(element);
    }
    if (scroller?.isConnected && !destroyed) observer?.observe(scroller, { childList: true, subtree: true });
    updateHUD();
  }
  function updateStreaming() {
    streaming = !!find(stopSelectors, document, element => !element.hidden).element ||
      !!scroller?.querySelector('[aria-busy="true"],[data-is-streaming="true"],.is-streaming');
  }
  function sweepNow() {
    if (destroyed || !scroller?.isConnected) return getStats();
    if (now() < coolingUntil) return getStats();
    const previous = turns;
    refreshTurns();
    const current = new Set(turns);
    const removed = previous.filter(element => !current.has(element));
    updateStreaming();
    if (wasStreaming && !streaming && turns.length) {
      const last = turns[turns.length - 1];
      dirty.add(last); dirtyAt.set(last, 0);
    }
    wasStreaming = streaming;
    const counts = turns.map((element, position) =>
      streaming && position === turns.length - 1 ? (nodeCountCache.get(element) || 0) : cachedNodeCount(element));
    const recent = new Set();
    let nodes = 0;
    const minimum = Math.min(config.minActiveTurns, turns.length);
    for (let position = turns.length - 1; position >= 0; position--) {
      if (recent.size >= minimum && (recent.size >= config.keepRecentTurns || nodes + counts[position] > config.nodeBudget)) break;
      recent.add(turns[position]); nodes += counts[position];
    }
    const root = scrollRoot ? scrollRoot.getBoundingClientRect() : { top: 0, bottom: window.innerHeight || 900 };
    const top = Math.max(0, root.top);
    const bottom = Math.min(window.innerHeight || 900, root.bottom);
    const thaw = [];
    const sleep = [];
    const fold = [];
    const liveOld = [];
    let anchorThaw = false;
    let visibleIndex = -1;
    turns.forEach((element, position) => {
      const parked = records.has(element);
      const protectedContent = protectedTurn(element) || (streaming && position === turns.length - 1);
      const knownWarm = warm.get(element);
      let rect;
      if (knownWarm === undefined || (!isScrolling && parked && knownWarm) || (!parked && !recent.has(element) && !protectedContent)) {
        rect = element.getBoundingClientRect();
      }
      const visible = rect ? rect.bottom >= top && rect.top <= bottom : knownWarm === true;
      if (visible) visibleIndex = position;
      const buffered = knownWarm ?? (rect.bottom >= top - 350 && rect.top <= bottom + 350);
      const heavy = counts[position] > 1500;
      const keep = recent.has(element) || protectedContent ||
        (parked && heavy ? !isScrolling && visible : buffered);
      if (parked && (!config.enabled || expanded || keep)) {
        if (!isScrolling || !heavy || protectedContent) {
          thaw.push(element);
          if (rect && rect.top < top) anchorThaw = true;
        }
      } else if (!parked && !keep && config.enabled && !expanded && !isScrolling && now() >= typingUntil) {
        sleep.push({ element, position, height: rect.height || 120 });
      }
      if (!parked && keep && position < turns.length - 1) {
        if (!protectedContent) liveOld.push({ element, position });
        if (config.enabled && config.foldHeavy && !isScrolling && now() >= typingUntil) {
          for (const block of element.querySelectorAll('code-block,pre,model-thoughts')) {
            if (!block.classList.contains('gnt-folded') && block.getBoundingClientRect().height > 480) fold.push(block);
          }
        }
      }
    });
    const beforeScrollHeight = anchorThaw && scrollRoot && Number.isFinite(scrollRoot.scrollHeight) && scrollRoot.scrollHeight > 0 ? scrollRoot.scrollHeight : 0;
    observer?.disconnect();
    for (const element of removed) { restoreThoughtsIn(element); thawTurn(element); delete element.dataset.gntTurn; }
    for (const element of turns) if (element.dataset.gntTurn !== '1') element.dataset.gntTurn = '1';
    flag('gntStreaming', config.enabled && streaming);
    for (const element of thaw) thawTurn(element);
    if (beforeScrollHeight > 0) {
      const delta = scrollRoot.scrollHeight - beforeScrollHeight;
      if (delta && Number.isFinite(scrollRoot.scrollTop)) scrollRoot.scrollTop = Math.max(0, scrollRoot.scrollTop + delta);
    }
    for (const { element, position, height } of sleep) hibernateTurn(element, position, height);
    for (const block of fold) { block.classList.add('gnt-folded'); folded.add(block); }
    for (const { element, position } of liveOld) {
      parkCollapsedThoughts(element, position);
      optimizeTurnImages(element);
    }
    if (config.enabled && config.hasShield && scroller.querySelector('.inline-image-container')) {
      for (const image of scroller.querySelectorAll('.inline-image-container')) {
        const markdown = image.closest('.markdown');
        if (markdown && !markdown.classList.contains('gnt-has-inline-img')) { markdown.classList.add('gnt-has-inline-img'); inlineImages.add(markdown); }
      }
    }
    if (coldShield && turns.length > 0 && !isScrolling && now() >= typingUntil) {
      if (turns.length !== lastShieldTurns || !coldShieldTimer) {
        lastShieldTurns = turns.length;
        cancelLater(coldShieldTimer);
        coldShieldTimer = later(releaseColdShield, sleep.length === 0 && turns.length <= config.keepRecentTurns ? 150 : 600);
      }
    }
    if (visibleIndex >= 0 && !railDrag) activeTurnIndex = visibleIndex;
    else if (activeTurnIndex < 0 || activeTurnIndex >= turns.length) activeTurnIndex = turns.length - 1;
    observer?.observe(scroller, { childList: true, subtree: true });
    cancelLater(nodeTimer);
    const pendingDirty = Array.from(dirty).filter(element => !(streaming && element === turns[turns.length - 1]));
    if (pendingDirty.length) {
      const wait = Math.max(1, Math.min(...pendingDirty.map(element => 500 - (now() - (dirtyAt.get(element) || 0)))));
      nodeTimer = later(schedule, wait);
    }
    updateHUD();
    return getStats();
  }
  function schedule() {
    if (frame || destroyed) return;
    frame = raf(() => { frame = 0; if (bindContainer()) return; sweepNow(); });
  }
  function coolDown() {
    if (!coolingStarted) coolingStarted = now();
    coolingUntil = Math.min(now() + 350, coolingStarted + 1200);
    cancelLater(coolingTimer);
    coolingTimer = later(() => { coolingStarted = 0; coolingUntil = 0; schedule(); }, Math.max(0, coolingUntil - now()));
  }
  function bindContainer() {
    if (config.preset === 'balanced') config.keepRecentTurns = presets().balanced.keepRecentTurns;
    const found = find(adapter.scrollers);
    if (found.element === scroller) return false;
    const resolvedRoot = resolveScrollRoot(found.element);
    thawAll(false);
    observer?.disconnect();
    intersection?.disconnect();
    railResizeObserver?.disconnect();
    railResizeObserver = null;
    for (const element of turns) delete element.dataset.gntTurn;
    turns = [];
    railCount = -1;
    activeTurnIndex = -1;
    railHoverIndex = -1;
    railDrag = false;
    index.clear();
    dirty.clear();
    observedTurns.clear();
    warm = new WeakMap();
    scroller = found.element;
    scrollRoot = resolvedRoot;
    scrollerSelector = found.selector;
    if (!scroller) return false;
    syncRailPosition();
    if (NativeResizeObserver) {
      railResizeObserver = new NativeResizeObserver(() => { if (!destroyed && scroller) syncRailPosition(); });
      railResizeObserver.observe(scrollRoot || scroller);
    }
    coolDown();
    if (window.IntersectionObserver) {
      intersection = new window.IntersectionObserver(entries => {
        for (const entry of entries) {
          warm.set(entry.target, entry.isIntersecting);
        }
        if (!railDrag && turns.length) {
          let hit = -1;
          for (let i = 0; i < turns.length; i++) if (warm.get(turns[i]) === true) hit = i;
          if (hit >= 0 && hit !== activeTurnIndex) { activeTurnIndex = hit; syncRailActive(); }
        }
        schedule();
      }, { root: scrollRoot, rootMargin: '350px 0px' });
    }
    if (window.MutationObserver) {
      observer = new window.MutationObserver(mutations => {
        for (const mutation of mutations) {
          const turn = mutation.target.closest?.('[data-gnt-turn="1"]');
          if (turn) {
            if (records.has(turn)) continue;
            dirty.add(turn); dirtyAt.set(turn, now());
          }
        }
        coolDown();
      });
      observer.observe(scroller, { childList: true, subtree: true });
    }
    return true;
  }
  function onRouteChange() {
    if (destroyed) return;
    route = location.pathname + location.search;
    detachAllKatexEntries();
    restoreAllThoughts();
    restoreImages();
    thawAll(false);
    restoreMathML();
    observer?.disconnect();
    intersection?.disconnect();
    railResizeObserver?.disconnect();
    railResizeObserver = null;
    wasStreaming = false;
    for (const element of turns) delete element.dataset.gntTurn;
    scroller = null;
    scrollRoot = null;
    turns = [];
    railCount = -1;
    activeTurnIndex = -1;
    railHoverIndex = -1;
    railDrag = false;
    index.clear();
    dirty.clear();
    observedTurns.clear();
    for (const element of highlighted) element.classList.remove('gnt-search-hit');
    highlighted.clear();
    for (const element of folded) element.classList.remove('gnt-folded', 'gnt-unfolded');
    folded.clear();
    if (shadow) shadow.getElementById('results').replaceChildren();
    scrollerSelector = turnsSelector = '';
    typingUntil = 0;
    cancelLater(coolingTimer); coolingStarted = coolingUntil = 0;
    cancelLater(nodeTimer);
    cancelLater(scrollTimer); isScrolling = false; flag('gntScrolling', false);
    cancelLater(coldShieldTimer); coldShieldTimer = 0; lastShieldTurns = 0; coldShield = true;
    applyConfig();
    schedule();
  }
  const originalHistory = {};
  const wrappedHistory = {};
  for (const method of ['pushState', 'replaceState']) {
    originalHistory[method] = history[method];
    wrappedHistory[method] = function (...args) {
      const result = originalHistory[method].apply(this, args);
      if (location.pathname + location.search !== route) onRouteChange();
      return result;
    };
    history[method] = wrappedHistory[method];
  }
  listen(window, 'popstate', onRouteChange);
  listen(window, 'resize', () => { if (!destroyed && scroller) syncRailPosition(); }, { passive: true });

  function onScroll(event) {
    if (event.type === 'wheel' && !host?.contains(event.target)) releaseColdShield();
    if (!config.enabled || !scroller || (event.target !== document && event.target !== window && event.target !== scrollRoot && !scroller.contains(event.target))) return;
    isScrolling = true;
    if (config.pointerShield) flag('gntScrolling', true);
    cancelLater(scrollTimer);
    scrollTimer = later(() => { isScrolling = false; flag('gntScrolling', false); schedule(); }, 100);
    schedule();
  }
  listen(document, 'wheel', onScroll, { capture: true, passive: true });
  listen(document, 'scroll', onScroll, { capture: true, passive: true });
  const onUserInteract = event => {
    if (parkedThoughts.size) {
      const thought = event.target?.closest?.('model-thoughts');
      if (thought) restoreThoughtsIn(thought);
    }
    if (!coldShield || !scroller || host?.contains(event.target)) return;
    if (event.target === scrollRoot || scroller.contains(event.target)) releaseColdShield();
  };
  listen(document, 'touchmove', onUserInteract, { capture: true, passive: true });
  listen(document, 'pointerdown', onUserInteract, { capture: true, passive: true });
  listen(document, 'input', event => {
    if (!event.target.matches?.('textarea,input,[contenteditable="true"]') || host?.contains(event.target)) return;
    typingUntil = now() + 500;
    cancelLater(typingTimer);
    typingTimer = later(schedule, 520);
    const start = now();
    raf(() => { if (!destroyed) { lastInputMs = Math.max(0, now() - start); updateHUD(); } });
  }, { capture: true, passive: true });
  listen(document, 'click', event => {
    const block = event.target.closest?.('.gnt-folded');
    if (!block || !config.enabled || !config.foldHeavy) return;
    if (event.target.closest('a,button,input,textarea,[role="button"]') || window.getSelection?.()?.toString()) return;
    const rect = block.getBoundingClientRect();
    if (event.clientY <= rect.top + 48 || event.clientY >= rect.bottom - 48) block.classList.toggle('gnt-unfolded');
  });
  listen(document, 'keydown', event => {
    if (parkedThoughts.size && (event.key === 'Enter' || event.key === ' ')) {
      const thought = event.target?.closest?.('model-thoughts');
      if (thought) restoreThoughtsIn(thought);
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === 'k' || key === 'f') {
        event.preventDefault();
        if (key === 'k') openComposer(); else openSearch();
      } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && turns.length >= 2) {
        event.preventDefault();
        const cur = activeTurnIndex >= 0 && activeTurnIndex < turns.length ? activeTurnIndex : turns.length - 1;
        const next = Math.max(0, Math.min(turns.length - 1, cur + (event.key === 'ArrowUp' ? -1 : 1)));
        jumpToTurn(turns[next], 'start', false);
      }
    }
  }, true);

  function getStats() {
    let savedNodes = prunedMathmlNodes;
    let hibernated = 0;
    for (const element of hibernatedSet) {
      if (element.isConnected) { hibernated++; savedNodes += nodeCountCache.get(element) || 0; }
    }
    return {
      site: standaloneNotebook ? 'Notebook' : isNotebookContext() ? 'Gemini Notebook' : 'Gemini',
      totalTurns: turns.length, activeTurns: turns.length - hibernated,
      hibernatedTurns: hibernated, savedNodes, longTasks, lastBlockingMs, lastInputMs, streaming,
      scopePatched, hasRulesPatched, sanitizerCacheHits, templateCacheHits, mathmlSkipHits, katexCacheHits,
      idbSanLoaded, idbKatexLoaded, coldShield, parkedThoughts: parkedThoughts.size, prunedMathmlNodes, nodeBudget: config.nodeBudget,
      activeNodes: turns.reduce((total, element) => total + (records.has(element) ? 0 : nodeCountCache.get(element) || 0), 0),
      isNotebook: isNotebookContext(), isScrolling,
      selectors: { scroller: scrollerSelector, turns: turnsSelector, input: inputSelector, send: sendSelector }
    };
  }
  function search(query) {
    const needle = String(query).trim().toLocaleLowerCase();
    if (!needle || destroyed) return [];
    refreshTurns();
    const results = [];
    for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
      const element = turns[turnIndex];
      if (!element.isConnected) continue;
      const entry = textIndex(element, turnIndex);
      const text = entry.fullText;
      const position = text.toLocaleLowerCase().indexOf(needle);
      if (position < 0) continue;
      const start = Math.max(0, position - 45);
      results.push({ number: entry.number, snippet: text.slice(start, position + needle.length + 85), matchStart: position - start, matchLength: needle.length, element });
    }
    return results;
  }
  function jumpToTurn(target, block = 'center', highlight = true) {
    const element = typeof target === 'number' ? turns[target - 1] : target;
    if (!element?.isConnected) return false;
    const pos = turns.indexOf(element);
    if (pos >= 0) activeTurnIndex = pos;
    releaseColdShield();
    thawTurn(element);
    element.scrollIntoView({ behavior: 'smooth', block });
    if (highlight) {
      element.classList.add('gnt-search-hit');
      highlighted.add(element);
      later(() => { element.classList.remove('gnt-search-hit'); highlighted.delete(element); }, 1800);
    }
    updateHUD();
    return true;
  }
  function delay(ms) {
    return new Promise(resolve => {
      const handle = nativeTimeout(() => { timers.delete(handle); pendingDelays.delete(handle); resolve(); }, ms);
      timers.add(handle);
      pendingDelays.set(handle, resolve);
    });
  }
  function message(text) { if (shadow) shadow.getElementById('status').textContent = text; }
  async function injectAndSend(text) {
    text = String(text);
    if (!text.trim() || destroyed || sending) return false;
    draft = text;
    if (composer) composer.value = draft;
    sending = true;
    try {
      const found = find(adapter.inputs, document, element => !element.disabled && !element.hidden && element.getClientRects().length > 0);
      const element = found.element;
      inputSelector = found.selector;
      if (!element) { message('未找到原生输入框。草稿已保留，请打开对话后重试。'); return false; }
      if (find(stopSelectors, document, button => !button.hidden && button.getClientRects().length > 0).element) {
        message('回复仍在生成，草稿已保留。'); return false;
      }
      element.focus();
      typingUntil = now() + 500;
      if (standaloneNotebook) {
        const setter = window.HTMLTextAreaElement && Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(element, text); else element.value = text;
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        element.textContent = '';
        const selection = window.getSelection?.();
        if (selection && document.createRange) {
          const range = document.createRange();
          range.selectNodeContents(element);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        let inserted = false;
        if (document.execCommand) {
          try { inserted = document.execCommand('insertText', false, text) && element.textContent === text; } catch {}
        }
        if (!inserted) {
          const paragraph = document.createElement('p');
          paragraph.textContent = text;
          element.replaceChildren(paragraph);
        }
        const Input = window.InputEvent || Event;
        element.dispatchEvent(new Input('input', { bubbles: true, data: text, inputType: 'insertText' }));
      }
      await delay(40);
      if (destroyed || !element.isConnected) return false;
      let button = find(adapter.sends, document, item => !item.disabled && item.getAttribute('aria-disabled') !== 'true' && !item.hidden && item.getClientRects().length > 0);
      if (!button.element) {
        await delay(120);
        if (destroyed || !element.isConnected) return false;
        button = find(adapter.sends, document, item => !item.disabled && item.getAttribute('aria-disabled') !== 'true' && !item.hidden && item.getClientRects().length > 0);
      }
      sendSelector = button.selector;
      if (button.element) button.element.click();
      else {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
        await delay(120);
        if (destroyed) return false;
        if ((standaloneNotebook ? element.value : element.textContent).trim() && !find(stopSelectors).element) {
          message('发送按钮尚未就绪。草稿已保留，请在原生输入框手动发送。'); return false;
        }
      }
      draft = '';
      if (composer) composer.value = '';
      message('已交给原生发送控件。');
      schedule();
      return true;
    } finally { sending = false; }
  }

  function syncRailPosition() {
    if (!scroller) return;
    const rect = (scrollRoot || scroller).getBoundingClientRect();
    const width = window.innerWidth || 1200;
    const gap = rect.width > 0 ? Math.round(width - rect.right) : 0;
    railRight = gap > 100 ? Math.max(16, gap + 14) : 20;
    if (railEl) railEl.style.right = `${railRight}px`;
  }
  function turnSnippet(element, position) {
    const root = records.get(element)?.fragment || element;
    const lines = root.querySelectorAll?.('.query-text-line');
    const promptText = lines?.length ? Array.from(lines, n => n.textContent).join(' ') :
      (root.querySelector?.('.from-user-container, .query-text, user-query')?.textContent || '');
    const raw = (promptText || textIndex(element, position).fullText || '').replace(/^\s*(?:You said|你说)\s+/i, '').replace(/\s+/g, ' ').trim();
    return raw.slice(0, 72) || `第 ${position + 1} 轮对话`;
  }
  function syncRailActive() {
    if (!railDotsEl) return;
    const dots = railDotsEl.children;
    for (let i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('active', i === activeTurnIndex);
      dots[i].classList.toggle('preview', i === railHoverIndex);
      dots[i].setAttribute('aria-current', i === activeTurnIndex ? 'true' : 'false');
    }
  }
  function showRailTip(position) {
    if (!railEl || !railTipEl || position < 0 || position >= turns.length) return;
    railHoverIndex = position;
    syncRailActive();
    const element = turns[position];
    const ratio = turns.length > 1 ? position / (turns.length - 1) : 0;
    railTipMetaEl.textContent = `第 ${position + 1} / ${turns.length} 轮${records.has(element) ? ' · 已休眠' : ''}`;
    railTipTextEl.textContent = turnSnippet(element, position);
    railTipEl.style.top = `${Math.round(8 + ratio * 84)}%`;
    railTipEl.hidden = false;
  }
  function hideRailTip() {
    railHoverIndex = -1;
    if (railTipEl) railTipEl.hidden = true;
    syncRailActive();
  }
  function railIndexFromY(clientY) {
    if (!railEl || !turns.length) return -1;
    if (turns.length === 1) return 0;
    const rect = railEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return Math.round(ratio * (turns.length - 1));
  }
  function updateRail() {
    if (!railEl || !railDotsEl) return;
    const visible = config.enabled && config.turnRail && turns.length >= 2;
    railEl.hidden = !visible;
    if (!visible) { hideRailTip(); return; }
    railEl.style.right = `${railRight}px`;
    railEl.classList.toggle('dense', turns.length > 18);
    if (railCount !== turns.length) {
      railCount = turns.length;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < turns.length; i++) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'rail-dot';
        dot.dataset.turnIdx = String(i);
        dot.setAttribute('aria-label', `跳转到第 ${i + 1} 轮对话`);
        frag.appendChild(dot);
      }
      railDotsEl.replaceChildren(frag);
    }
    syncRailActive();
  }
  function updateHUD() {
    if (!shadow) return;
    const stats = getStats();
    const saved = stats.savedNodes >= 1000 ? `${(stats.savedNodes / 1000).toFixed(1)}k` : String(stats.savedNodes);
    const active = stats.activeNodes >= 1000 ? `${(stats.activeNodes / 1000).toFixed(1)}k` : String(stats.activeNodes);
    const capsule = shadow.getElementById('capsule');
    const capsuleText = shadow.getElementById('capsule-text') || capsule;
    capsuleText.textContent = !config.enabled ? 'Turbo 已关闭' : stats.totalTurns ? `${stats.activeTurns}/${stats.totalTurns} 轮 · 活 ${active} / 省 ${saved} 节点` : `${stats.site} Turbo`;
    capsule?.classList.toggle('off', !config.enabled);
    const badge = shadow.getElementById('panel-badge');
    if (badge) {
      badge.textContent = !config.enabled ? '已关闭' : stats.hibernatedTurns ? `休眠 ${stats.hibernatedTurns} 轮` : '运行中';
      badge.classList.toggle('off', !config.enabled);
    }
    shadow.getElementById('metrics').textContent = `活跃/总轮次 ${stats.activeTurns}/${stats.totalTurns} · 节点预算 ${stats.nodeBudget}\n@scope ${stats.scopePatched} · :has() ${stats.hasRulesPatched} · MathML ${stats.prunedMathmlNodes}\n缓存命中 净化 ${stats.sanitizerCacheHits} / 模板 ${stats.templateCacheHits} / KaTeX ${stats.katexCacheHits} · IDB ${stats.idbSanLoaded}+${stats.idbKatexLoaded}\n长任务 ${longTasks} · 最近阻塞 ${lastBlockingMs.toFixed(1)} ms\n输入帧耗时估计 ${lastInputMs.toFixed(1)} ms`;
    for (const key of ['gpuLite', 'pointerShield', 'foldHeavy', 'focusChat', 'hideSources', 'scopePatch', 'pruneMathML', 'hasShield', 'hydrationBoost', 'turnRail']) {
      const control = shadow.getElementById(key);
      if (control) control.checked = config[key];
    }
    const preset = shadow.getElementById('preset');
    preset.value = !config.enabled ? 'off' : config.preset;
    const widthSlider = shadow.getElementById('chatWidth');
    const widthVal = shadow.getElementById('chat-width-val');
    const widthReset = shadow.getElementById('chat-width-reset');
    if (widthSlider) {
      widthSlider.value = String(config.chatWidth || 720);
      widthSlider.classList.toggle('is-default', !config.chatWidth);
    }
    if (widthVal) widthVal.textContent = config.chatWidth ? `${config.chatWidth} px` : '默认';
    if (widthReset) widthReset.hidden = !config.chatWidth;
    updateRail();
  }
  function openComposer() {
    if (!shadow) return;
    shadow.getElementById('composer').hidden = false;
    composer.value = draft;
    composer.focus();
    resizeComposer();
  }
  function resizeComposer() {
    composer.style.height = 'auto';
    composer.style.height = `${Math.min(280, Math.max(70, composer.scrollHeight))}px`;
  }
  function openSearch() {
    if (!shadow) return;
    shadow.getElementById('search').hidden = false;
    searchBox.focus();
    renderSearch();
  }
  function renderSearch() {
    const container = shadow.getElementById('results');
    container.replaceChildren();
    const results = search(searchBox.value);
    shadow.getElementById('result-count').textContent = `${results.length} 个匹配轮次（每轮索引前 20,000 字符）`;
    for (const result of results.slice(0, 100)) {
      const button = document.createElement('button');
      button.className = 'result';
      button.appendChild(document.createTextNode(`#${result.number} · ${result.snippet.slice(0, result.matchStart)}`));
      const mark = document.createElement('mark');
      mark.textContent = result.snippet.slice(result.matchStart, result.matchStart + result.matchLength);
      button.appendChild(mark);
      button.appendChild(document.createTextNode(result.snippet.slice(result.matchStart + result.matchLength)));
      const add = zoneOriginal(button, 'addEventListener') || nativeAdd || button.addEventListener;
      add.call(button, 'click', () => jumpToTurn(result.element));
      container.appendChild(button);
    }
  }
  function buildHUD() {
    if (host?.isConnected || !document.body) return;
    const listen = listenHUD;
    for (const remove of hudListeners.splice(0)) remove();
    draft = composer?.value ?? draft;
    shadow?.getElementById('results')?.replaceChildren();
    host = document.createElement('div');
    host.id = 'gnt-hud-host';
    shadow = host.attachShadow({ mode: 'open' });
    const create = (tag, attributes = {}, text = '', parent = shadow) => {
      const element = document.createElement(tag);
      for (const [key, value] of Object.entries(attributes)) {
        element.setAttribute(key, value === true ? '' : String(value));
        if (key === 'hidden' || key === 'disabled') element[key] = value;
      }
      if (text) element.textContent = text;
      parent.appendChild(element);
      return element;
    };
    const svgIcon = (d, size = 16, cls = 'ico') => {
      if (!document.createElementNS) return null;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('class', cls);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'currentColor');
      svg.appendChild(path);
      return svg;
    };
    const SPARKLE_PATH = 'M12 2C12.4 7.8 16.2 11.6 22 12C16.2 12.4 12.4 16.2 12 22C11.6 16.2 7.8 12.4 2 12C7.8 11.6 11.6 7.8 12 2Z';
    const CHEVRON_PATH = 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z';
    const CLOSE_PATH = 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z';
    const buttons = (parent, items, rowClass = 'row') => {
      const row = create('div', { class: rowClass }, '', parent);
      for (const [id, text, cls = 'chip'] of items) create('button', { id, type: 'button', class: cls }, text, row);
      return row;
    };
    create('style', {}, `
:host{all:initial;color-scheme:light dark;--gnt-font:"Google Sans Flex","Google Sans Text","Google Sans","PingFang SC","Microsoft YaHei",system-ui,-apple-system,sans-serif;--gnt-surface:var(--gem-sys-color--surface-bright,light-dark(#ffffff,#1e1f20));--gnt-on-surface:var(--gem-sys-color--on-surface,light-dark(#1f1f1f,#e3e3e3));--gnt-on-surface-variant:var(--gem-sys-color--on-surface-variant,light-dark(#444746,#c4c7c5));--gnt-surface-container:color-mix(in srgb,var(--gnt-on-surface) 6%,var(--gnt-surface));--gnt-surface-high:color-mix(in srgb,var(--gnt-on-surface) 11%,var(--gnt-surface));--gnt-surface-highest:var(--gem-sys-color--surface-container-highest,light-dark(#dde3ea,#3c4043));--gnt-primary:var(--gem-sys-color--primary,light-dark(#0b57d0,#a8c7fa));--gnt-on-primary:var(--gem-sys-color--on-primary,light-dark(#ffffff,#062e6f));--gnt-primary-container:var(--gem-sys-color--primary-container,light-dark(#d3e3fd,#1f3760));--gnt-on-primary-container:var(--gem-sys-color--on-primary-container,light-dark(#0842a0,#d3e3fd));--gnt-outline:var(--gem-sys-color--outline,light-dark(#747775,#8e918f));--gnt-outline-low:var(--gem-sys-color--outline-low,light-dark(#e1e3e1,#3c4043));--gnt-shadow-sm:0 1px 2px rgba(0,0,0,.06),0 2px 8px rgba(0,0,0,.05);--gnt-shadow-md:0 4px 16px rgba(0,0,0,.09),0 1px 3px rgba(0,0,0,.05);--gnt-shadow-lg:0 8px 32px rgba(0,0,0,.16),0 2px 8px rgba(0,0,0,.08);font:13px/1.5 var(--gnt-font);color:var(--gnt-on-surface);position:fixed;bottom:18px;right:18px;z-index:2147483646;-webkit-font-smoothing:antialiased}
.card,.row,button,input,textarea,select,section,div,label,h3,small,mark,nav,span{box-sizing:border-box}
[hidden]{display:none!important}
button,input,textarea,select{font:inherit;color:inherit}
button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--gnt-primary);outline-offset:2px}
.ico{display:block;flex:0 0 auto}
#capsule{display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 14px 0 11px;border-radius:9999px;border:1px solid var(--gnt-outline-low);background:var(--gnt-surface);color:var(--gnt-on-surface);font-size:12.5px;font-weight:500;letter-spacing:.01em;box-shadow:var(--gnt-shadow-sm);cursor:pointer;transition:background-color .15s ease,box-shadow .15s ease,border-color .15s ease}
#capsule:hover{background:var(--gnt-surface-container);box-shadow:var(--gnt-shadow-md)}
#capsule .sparkle{color:var(--gnt-primary)}
#capsule.off{color:var(--gnt-on-surface-variant)}
#capsule.off .sparkle{color:var(--gnt-outline)}
.card{background:var(--gnt-surface);border:1px solid var(--gnt-outline-low);box-shadow:var(--gnt-shadow-lg);border-radius:24px;padding:16px;color:var(--gnt-on-surface)}
#panel{position:absolute;bottom:48px;right:0;width:332px;max-height:min(86vh,760px);padding:14px 16px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--gnt-outline-low) transparent}
.head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.title{display:flex;align-items:center;gap:8px;min-width:0}
.title .sparkle{color:var(--gnt-primary)}
h3{margin:0;font-size:15px;font-weight:500;letter-spacing:-.01em;color:var(--gnt-on-surface)}
.head-actions{display:flex;align-items:center;gap:6px}
.badge{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:9999px;font-size:11px;font-weight:500;background:var(--gnt-primary-container);color:var(--gnt-on-primary-container)}
.badge.off{background:var(--gnt-surface-high);color:var(--gnt-on-surface-variant)}
.icon-btn{width:28px;height:28px;padding:0;border:0;border-radius:9999px;background:transparent;color:var(--gnt-on-surface-variant);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background-color .15s ease}
.icon-btn:hover{background:var(--gnt-surface-container);color:var(--gnt-on-surface)}
#metrics{white-space:pre-line;font-size:11.5px;line-height:1.55;color:var(--gnt-on-surface-variant);background:var(--gnt-surface-container);border-radius:16px;padding:8px 11px;margin:0 0 10px;font-variant-numeric:tabular-nums}
.select-wrap{position:relative;margin-bottom:6px}
#preset{width:100%;height:34px;padding:0 34px 0 14px;border-radius:9999px;border:1px solid var(--gnt-outline-low);background:var(--gnt-surface-container);color:var(--gnt-on-surface);font-size:12.5px;font-weight:500;cursor:pointer;appearance:none;-webkit-appearance:none;transition:background-color .15s ease,border-color .15s ease}
#preset option{background:var(--gnt-surface);color:var(--gnt-on-surface)}
#preset:hover{background:var(--gnt-surface-high)}
.select-arrow{position:absolute;right:12px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--gnt-on-surface-variant)}
.toggles{margin:4px 0 8px;display:flex;flex-direction:column;gap:0}
label{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 8px;border-radius:12px;cursor:pointer;font-size:12.5px;color:var(--gnt-on-surface);transition:background-color .14s ease}
label:hover{background:var(--gnt-surface-container)}
label input[type="checkbox"]{order:1;flex:0 0 auto;appearance:none;-webkit-appearance:none;width:36px;height:20px;margin:0;border-radius:9999px;background:var(--gnt-surface-highest);border:1.5px solid var(--gnt-outline);position:relative;cursor:pointer;transition:background-color .16s ease,border-color .16s ease}
label input[type="checkbox"]::after{content:'';position:absolute;top:50%;left:2px;width:12px;height:12px;border-radius:9999px;background:var(--gnt-outline);transform:translateY(-50%);transition:transform .16s ease,background-color .16s ease,width .16s ease,height .16s ease}
label input[type="checkbox"]:checked{background:var(--gnt-primary);border-color:var(--gnt-primary)}
label input[type="checkbox"]:checked::after{width:14px;height:14px;background:var(--gnt-on-primary);transform:translate(15px,-50%)}
.width-box{background:var(--gnt-surface-container);border-radius:14px;padding:8px 11px 9px;margin:6px 0 2px}
.width-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;margin-bottom:6px}
.width-meta{display:flex;align-items:center;gap:6px}
#chat-width-val{font-size:11.5px;font-weight:500;color:var(--gnt-on-surface-variant);font-variant-numeric:tabular-nums}
.link-btn{height:20px;padding:0 8px;border:0;border-radius:9999px;background:var(--gnt-primary-container);color:var(--gnt-on-primary-container);font-size:11px;font-weight:500;cursor:pointer;transition:filter .14s ease}
.link-btn:hover{filter:brightness(.95)}
#chatWidth{display:block;width:100%;height:18px;margin:0;background:transparent;cursor:pointer;appearance:none;-webkit-appearance:none;accent-color:var(--gnt-primary)}
#chatWidth::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:var(--gnt-surface-highest)}
#chatWidth::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;margin-top:-6px;border-radius:9999px;background:var(--gnt-primary);border:2px solid var(--gnt-surface);box-shadow:0 1px 3px rgba(0,0,0,.22);transition:transform .14s ease,box-shadow .14s ease}
#chatWidth.is-default::-webkit-slider-thumb{background:var(--gnt-outline)}
#chatWidth:hover::-webkit-slider-thumb{transform:scale(1.12);box-shadow:0 0 0 5px color-mix(in srgb,var(--gnt-primary) 16%,transparent)}
#chatWidth::-moz-range-track{height:4px;border-radius:999px;background:var(--gnt-surface-highest);border:0}
#chatWidth::-moz-range-thumb{width:16px;height:16px;border-radius:9999px;background:var(--gnt-primary);border:2px solid var(--gnt-surface);box-shadow:0 1px 3px rgba(0,0,0,.22)}
#chatWidth.is-default::-moz-range-thumb{background:var(--gnt-outline)}
.row{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 8px}
.chip{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 13px;border:0;border-radius:9999px;background:var(--gnt-surface-container);color:var(--gnt-on-surface);font-size:12.5px;font-weight:500;cursor:pointer;transition:background-color .15s ease}
.chip:hover{background:var(--gnt-surface-high)}
.chip.tonal{background:var(--gnt-primary-container);color:var(--gnt-on-primary-container)}
.chip.tonal:hover{filter:brightness(.96)}
.chip.primary{background:var(--gnt-primary);color:var(--gnt-on-primary);padding:0 18px;height:34px}
.chip.primary:hover{filter:brightness(1.06)}
.chip.ghost{background:transparent;color:var(--gnt-on-surface-variant)}
.chip.ghost:hover{background:var(--gnt-surface-container);color:var(--gnt-on-surface)}
.foot{display:block;font-size:11.5px;color:var(--gnt-on-surface-variant);margin-top:4px;padding:0 2px}
#composer{position:fixed;bottom:76px;left:50%;transform:translateX(-50%);width:min(640px,92vw);border-radius:28px;padding:14px 18px 14px}
#drag{cursor:move;touch-action:none;user-select:none;display:flex;align-items:center;gap:7px;font-size:13px;font-weight:500;color:var(--gnt-on-surface-variant)}
textarea{display:block;width:100%;resize:none;min-height:74px;max-height:280px;margin:10px 0 4px;border:1px solid transparent;border-radius:18px;background:var(--gnt-surface-container);color:var(--gnt-on-surface);padding:12px 14px;font-size:14px;line-height:1.55;transition:background-color .15s ease,border-color .15s ease}
textarea:focus{background:var(--gnt-surface);border-color:var(--gnt-primary);outline:none}
textarea::placeholder,#search-input::placeholder{color:var(--gnt-on-surface-variant);opacity:.85}
.composer-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px}
.composer-bar .row{margin:0;flex-wrap:nowrap}
#status{font-size:12px;color:var(--gnt-on-surface-variant);min-height:18px}
#search{position:fixed;top:14vh;left:50%;transform:translateX(-50%);width:min(640px,94vw);border-radius:28px;padding:18px}
#search-input{width:100%;height:42px;padding:0 18px;background:var(--gnt-surface-container);color:var(--gnt-on-surface);border:1px solid transparent;border-radius:9999px;margin:10px 0 8px;font-size:14px;transition:background-color .15s ease,border-color .15s ease}
#search-input:focus{background:var(--gnt-surface);border-color:var(--gnt-primary);outline:none}
#result-count{display:block;font-size:12px;color:var(--gnt-on-surface-variant);padding:0 4px 6px}
#results{max-height:46vh;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--gnt-outline-low) transparent}
.result{display:block;width:100%;text-align:left;padding:10px 12px;margin:2px 0;border:0;border-radius:14px;background:transparent;color:var(--gnt-on-surface);font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer;transition:background-color .14s ease}
.result:hover{background:var(--gnt-surface-container)}
mark{background:var(--gnt-primary-container);color:var(--gnt-on-primary-container);padding:0 3px;border-radius:4px;font-weight:500}
small{color:var(--gnt-on-surface-variant)}
#rail{position:fixed;top:50%;right:20px;transform:translateY(-50%);width:26px;height:min(58vh,480px);display:flex;align-items:center;justify-content:center;touch-action:none;user-select:none;cursor:pointer}
#rail-track{position:absolute;top:10px;bottom:10px;left:50%;width:2px;transform:translateX(-50%);border-radius:999px;background:linear-gradient(to bottom,var(--gnt-outline-low) 0%,var(--gnt-outline-low) 82%,transparent 100%);pointer-events:none}
#rail-track::after{content:'';position:absolute;bottom:4px;left:50%;transform:translateX(-50%);width:6px;height:52px;border-radius:999px;background:linear-gradient(to bottom,transparent,var(--gnt-surface-high))}
#rail-dots{position:relative;width:100%;height:100%;display:flex;flex-direction:column;justify-content:space-between;align-items:center;padding:2px 0}
.rail-dot{position:relative;width:24px;height:24px;flex:0 0 auto;padding:0;border:0;border-radius:999px;background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer}
.rail-dot::after{content:'';width:6px;height:14px;border-radius:999px;background:var(--gnt-outline);opacity:.6;transition:transform .14s ease,background-color .14s ease,height .14s ease,width .14s ease,box-shadow .14s ease,opacity .14s ease}
#rail.dense .rail-dot{height:auto;flex:1 1 0;min-height:8px}
#rail.dense .rail-dot::after{width:5px;height:clamp(5px,65%,12px)}
.rail-dot:hover::after,.rail-dot.preview::after{background:var(--gnt-primary);opacity:1;transform:scale(1.25,1.15)}
.rail-dot.active::after{width:7px;height:18px;background:var(--gnt-primary);opacity:1;box-shadow:0 0 0 3px var(--gnt-primary-container)}
#rail-tip{position:absolute;right:34px;width:252px;padding:10px 14px;border-radius:16px;background:var(--gnt-surface);border:1px solid var(--gnt-outline-low);box-shadow:var(--gnt-shadow-md);pointer-events:none;transform:translateY(-50%);transition:top .07s ease}
#rail-tip-meta{font-size:11.5px;font-weight:500;color:var(--gnt-primary);margin-bottom:3px}
#rail-tip-text{font-size:12.5px;line-height:1.45;color:var(--gnt-on-surface);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
`);
    railEl = create('nav', { id: 'rail', 'aria-label': '对话快捷拉条', hidden: true });
    create('div', { id: 'rail-track' }, '', railEl);
    railDotsEl = create('div', { id: 'rail-dots' }, '', railEl);
    railTipEl = create('div', { id: 'rail-tip', hidden: true }, '', railEl);
    railTipMetaEl = create('div', { id: 'rail-tip-meta' }, '', railTipEl);
    railTipTextEl = create('div', { id: 'rail-tip-text' }, '', railTipEl);
    railCount = -1;
    const capsuleBtn = create('button', { id: 'capsule', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'panel', title: 'Turbo 诊断与控制' });
    const capsuleIcon = svgIcon(SPARKLE_PATH, 14, 'ico sparkle');
    if (capsuleIcon) capsuleBtn.appendChild(capsuleIcon);
    create('span', { id: 'capsule-text' }, '', capsuleBtn);
    const panel = create('section', { id: 'panel', class: 'card', hidden: true });
    const panelHead = create('div', { class: 'head' }, '', panel);
    const panelTitle = create('div', { class: 'title' }, '', panelHead);
    const titleIcon = svgIcon(SPARKLE_PATH, 16, 'ico sparkle');
    if (titleIcon) panelTitle.appendChild(titleIcon);
    create('h3', {}, `${adapter.name} Turbo`, panelTitle);
    const panelActions = create('div', { class: 'head-actions' }, '', panelHead);
    create('span', { id: 'panel-badge', class: 'badge' }, '运行中', panelActions);
    const closePanelBtn = create('button', { id: 'close-panel', type: 'button', class: 'icon-btn', 'aria-label': '关闭面板' }, '', panelActions);
    const closeIcon = svgIcon(CLOSE_PATH, 16);
    if (closeIcon) closePanelBtn.appendChild(closeIcon); else closePanelBtn.textContent = '×';
    create('div', { id: 'metrics' }, '', panel);
    const selectWrap = create('div', { class: 'select-wrap' }, '', panel);
    const preset = create('select', { id: 'preset', 'aria-label': '性能档位' }, '', selectWrap);
    for (const [value, text] of [['fast', '极速 · 6k 节点 / 最多 3 轮'], ['balanced', '均衡 · 14k 节点'], ['relaxed', '宽松 · 30k 节点 / 最多 12 轮'], ['off', '关闭'], ['custom', '自定义']]) {
      create('option', { value, ...(value === 'custom' ? { disabled: true } : {}) }, text, preset);
    }
    const arrowIcon = svgIcon(CHEVRON_PATH, 18, 'ico select-arrow');
    if (arrowIcon) selectWrap.appendChild(arrowIcon);
    const toggles = [['gpuLite', 'GPU 减负'], ['pointerShield', '滚动指针盾'], ['turnRail', '右侧对话快捷拉条'], ['foldHeavy', '长块折叠（点边缘展开）'],
      ['scopePatch', '@scope 公式隔离'], ['hasShield', ':has() 样式加速'], ['hydrationBoost', '加载缓存加速'],
      ['pruneMathML', '清理隐藏 MathML'], ['focusChat', '专注对话（隐藏两侧栏）'], ['hideSources', '隐藏内联来源卡片（Notebook）']];
    const togglesWrap = create('div', { class: 'toggles' }, '', panel);
    for (const [id, text] of toggles) {
      const label = create('label', {}, '', togglesWrap);
      create('input', { id, type: 'checkbox' }, '', label);
      create('span', {}, text, label);
    }
    const widthBox = create('div', { class: 'width-box' }, '', panel);
    const widthHead = create('div', { class: 'width-head' }, '', widthBox);
    create('span', {}, '对话栏宽度', widthHead);
    const widthMeta = create('div', { class: 'width-meta' }, '', widthHead);
    create('span', { id: 'chat-width-val' }, '默认', widthMeta);
    create('button', { id: 'chat-width-reset', type: 'button', class: 'link-btn', hidden: true }, '重置', widthMeta);
    create('input', { id: 'chatWidth', type: 'range', min: '560', max: '2000', step: '20', value: '720', 'aria-label': '对话栏宽度' }, '', widthBox);
    buttons(panel, [['open-search', '全文闪搜 (Alt+F)', 'chip tonal'], ['expand', '全部展开', 'chip'], ['resume', '恢复休眠', 'chip'], ['clear-cache', '清空缓存', 'chip'], ['copy', '复制诊断', 'chip']]);
    create('small', { class: 'foot' }, 'Alt+↑/↓ 快捷切轮次 · 仅搬运历史内容，不替换外壳。', panel);
    const composerCard = create('section', { id: 'composer', class: 'card', hidden: true, 'aria-label': '极速输入' });
    const composerHead = create('div', { class: 'head' }, '', composerCard);
    const dragTitle = create('h3', { id: 'drag' }, '', composerHead);
    const dragIcon = svgIcon(SPARKLE_PATH, 15, 'ico sparkle');
    if (dragIcon) dragTitle.appendChild(dragIcon);
    dragTitle.appendChild(document.createTextNode(`${adapter.name} 极速输入 · 拖动此处`));
    create('textarea', { id: 'draft', 'aria-label': '草稿', placeholder: '输入内容… Enter 发送，Shift+Enter 换行，Esc 隐藏' }, '', composerCard);
    const composerBar = create('div', { class: 'composer-bar' }, '', composerCard);
    create('div', { id: 'status', role: 'status' }, '', composerBar);
    buttons(composerBar, [['hide-composer', '隐藏', 'chip ghost'], ['send', '发送', 'chip primary']]);
    const searchCard = create('section', { id: 'search', class: 'card', hidden: true, 'aria-label': '全文闪搜' });
    const searchHead = create('div', { class: 'head' }, '', searchCard);
    create('h3', {}, '全文内存闪搜', searchHead);
    create('input', { id: 'search-input', type: 'search', 'aria-label': '搜索所有轮次', placeholder: '搜索历史与活跃轮次…' }, '', searchCard);
    create('small', { id: 'result-count' }, '', searchCard);
    create('div', { id: 'results' }, '', searchCard);
    buttons(searchCard, [['search-expand', '临时全量展开（Ctrl+F）', 'chip tonal'], ['search-resume', '恢复休眠', 'chip'], ['hide-search', '关闭', 'chip ghost']]);
    document.body.appendChild(host);
    composer = shadow.getElementById('draft');
    composer.value = draft;
    searchBox = shadow.getElementById('search-input');
    const control = id => shadow.getElementById(id);
    for (const type of ['keydown', 'keyup', 'input', 'change', 'click', 'pointerdown', 'pointermove', 'pointerup', 'wheel']) listen(shadow, type, event => event.stopPropagation());
    listen(control('capsule'), 'click', () => {
      control('panel').hidden = !control('panel').hidden;
      control('capsule').setAttribute('aria-expanded', String(!control('panel').hidden));
    });
    listen(control('close-panel'), 'click', () => {
      control('panel').hidden = true;
      control('capsule').setAttribute('aria-expanded', 'false');
    });
    listen(control('panel'), 'keydown', event => {
      if (event.key === 'Escape') {
        control('panel').hidden = true;
        control('capsule').setAttribute('aria-expanded', 'false');
      }
    });
    listen(control('preset'), 'change', event => {
      const value = event.target.value;
      setConfig({ enabled: value !== 'off', ...(value !== 'off' ? { preset: value } : {}) });
    });
    for (const [key] of toggles) listen(control(key), 'change', event => setConfig({ [key]: event.target.checked }));
    listen(control('chatWidth'), 'input', event => {
      const width = Math.max(560, Math.min(2000, Math.round(Number(event.target.value) || 0)));
      applyChatWidth(width);
      control('chatWidth').classList.remove('is-default');
      control('chat-width-val').textContent = `${width} px`;
      control('chat-width-reset').hidden = false;
    });
    listen(control('chatWidth'), 'change', event => {
      setConfig({ chatWidth: Number(event.target.value) });
      syncRailPosition();
    });
    listen(control('chat-width-reset'), 'click', () => {
      setConfig({ chatWidth: 0 });
      syncRailPosition();
    });
    listen(control('open-search'), 'click', openSearch);
    for (const id of ['expand', 'search-expand']) listen(control(id), 'click', () => thawAll());
    for (const id of ['resume', 'search-resume']) listen(control(id), 'click', () => { expanded = false; schedule(); });
    listen(control('clear-cache'), 'click', () => {
      clearCache();
      control('clear-cache').textContent = '已清空缓存';
      later(() => { if (shadow) shadow.getElementById('clear-cache').textContent = '清空缓存'; }, 1500);
    });
    listen(control('copy'), 'click', async () => {
      try { await navigator.clipboard.writeText(JSON.stringify(getStats(), null, 2)); control('copy').textContent = '已复制（不含对话原文）'; }
      catch { control('copy').textContent = '剪贴板不可用，请用 getStats()'; }
    });
    listen(composer, 'input', () => { draft = composer.value; resizeComposer(); });
    listen(composer, 'keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') control('composer').hidden = true;
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); injectAndSend(composer.value); }
    });
    listen(control('send'), 'click', () => injectAndSend(composer.value));
    listen(control('hide-composer'), 'click', () => { control('composer').hidden = true; });
    listen(searchBox, 'input', renderSearch);
    listen(control('search'), 'keydown', event => { if (event.key === 'Escape') control('search').hidden = true; });
    listen(control('hide-search'), 'click', () => { control('search').hidden = true; });
    let drag = null;
    listen(control('drag'), 'pointerdown', event => {
      if (event.button !== 0) return;
      const rect = control('composer').getBoundingClientRect();
      drag = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      control('drag').setPointerCapture(event.pointerId);
    });
    listen(control('drag'), 'pointermove', event => {
      if (!drag) return;
      const card = control('composer');
      card.style.transform = 'none'; card.style.bottom = 'auto';
      card.style.left = `${Math.max(0, Math.min(window.innerWidth - card.offsetWidth, event.clientX - drag.x))}px`;
      card.style.top = `${Math.max(0, Math.min(window.innerHeight - 80, event.clientY - drag.y))}px`;
    });
    listen(control('drag'), 'pointerup', () => { drag = null; });
    listen(control('drag'), 'pointercancel', () => { drag = null; });
    listen(railEl, 'pointerdown', event => {
      if (event.button !== 0 || !turns.length) return;
      railDrag = true;
      railEl.setPointerCapture?.(event.pointerId);
      const dot = event.target.closest?.('.rail-dot');
      const idx = dot ? Number(dot.dataset.turnIdx) : railIndexFromY(event.clientY);
      if (idx >= 0 && idx < turns.length) showRailTip(idx);
    });
    listen(railEl, 'pointermove', event => {
      if (!turns.length) return;
      const dot = !railDrag && event.target.closest?.('.rail-dot');
      const idx = dot ? Number(dot.dataset.turnIdx) : railIndexFromY(event.clientY);
      if (idx >= 0 && idx < turns.length && idx !== railHoverIndex) showRailTip(idx);
    });
    const finishRail = (event, commit) => {
      if (!railDrag) return;
      railDrag = false;
      const idx = railHoverIndex >= 0 ? railHoverIndex : railIndexFromY(event.clientY);
      hideRailTip();
      if (commit && idx >= 0 && idx < turns.length) jumpToTurn(turns[idx], 'start', false);
    };
    listen(railEl, 'pointerup', event => finishRail(event, true));
    listen(railEl, 'pointercancel', event => finishRail(event, false));
    listen(railEl, 'pointerleave', () => { if (!railDrag) hideRailTip(); });
    listen(railDotsEl, 'click', event => {
      if (railDrag) return;
      const dot = event.target.closest?.('.rail-dot');
      const idx = dot ? Number(dot.dataset.turnIdx) : -1;
      if (idx >= 0 && idx < turns.length && !event.detail) jumpToTurn(turns[idx], 'start', false);
    });
    listen(railDotsEl, 'focusin', event => {
      const dot = event.target.closest?.('.rail-dot');
      const idx = dot ? Number(dot.dataset.turnIdx) : -1;
      if (idx >= 0 && idx < turns.length) showRailTip(idx);
    });
    listen(railDotsEl, 'focusout', () => { if (!railDrag) hideRailTip(); });
    updateHUD();
  }
  function ensureStyle() {
    if (!document.getElementById('gnt-perf-style') && document.documentElement) {
      const style = document.createElement('style');
      style.id = 'gnt-perf-style'; style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    }
  }
  function boot() {
    if (destroyed) return;
    ensureStyle();
    watchHead();
    applyConfig();
    buildHUD();
    schedule();
  }
  function destroy() {
    if (destroyed) return;
    releaseColdShield();
    detachAllKatexEntries();
    restoreAllThoughts();
    restoreImages();
    thawAll(false);
    restoreMathML();
    restoreStylePatches();
    restoreHeadHooks();
    materializeAllLazy();
    sanCache.clear(); tplCache.clear(); katexCache.clear(); docMeta = new WeakMap();
    pendingSanWrites.clear(); pendingKatexWrites.clear(); cancelLater(idbFlushTimer); idbFlushTimer = 0;
    for (const restore of hydrationRestores) restore();
    for (const element of inlineImages) element.classList.remove('gnt-has-inline-img');
    inlineImages.clear();
    destroyed = true;
    observer?.disconnect(); intersection?.disconnect(); railResizeObserver?.disconnect(); performanceObserver?.disconnect(); headObserver?.disconnect(); railResizeObserver = null;
    if (frame) cancelFrame(frame);
    nativeClearInterval(rebindTimer);
    for (const timer of timers) nativeClearTimeout(timer);
    timers.clear();
    for (const resolve of pendingDelays.values()) resolve();
    pendingDelays.clear();
    for (const handle of animationFrames) nativeCancelRaf?.(handle);
    animationFrames.clear();
    for (const remove of listeners) remove();
    for (const remove of hudListeners.splice(0)) remove();
    for (const method of ['pushState', 'replaceState']) if (history[method] === wrappedHistory[method]) history[method] = originalHistory[method];
    if (window.ResizeObserver === GuardedResizeObserver) window.ResizeObserver = NativeResizeObserver;
    for (const element of turns) delete element.dataset.gntTurn;
    for (const element of highlighted) element.classList.remove('gnt-search-hit');
    for (const element of folded) element.classList.remove('gnt-folded', 'gnt-unfolded');
    for (const key of ['gntEnabled', 'gntGpuLite', 'gntScrolling', 'gntStreaming', 'gntFoldHeavy', 'gntFocusChat', 'gntHideSources', 'gntPruneMathml', 'gntColdShield', 'gntChatWidth']) flag(key, false);
    if (document.documentElement?.style?.removeProperty) document.documentElement.style.removeProperty('--gnt-chat-width');
    else document.documentElement?.style?.setProperty('--gnt-chat-width', '');
    document.getElementById('gnt-perf-style')?.remove();
    host?.remove();
    host = shadow = composer = searchBox = railEl = railDotsEl = railTipEl = railTipMetaEl = railTipTextEl = scroller = scrollRoot = null;
    railCount = -1; activeTurnIndex = -1; railHoverIndex = -1; railDrag = false;
    turns = []; index.clear(); dirty.clear(); observedTurns.clear(); highlighted.clear(); folded.clear();
    delete window.__geminiNotebookTurbo;
  }
  const api = Object.freeze({
    getStats, sweepNow, thawAll, search, jumpToTurn, injectAndSend, setConfig,
    getConfig: () => ({ ...config }), openComposer, openSearch, clearCache,
    getDraft: () => draft, resume: () => { expanded = false; schedule(); }, destroy
  });
  Object.defineProperty(window, '__geminiNotebookTurbo', { value: api, configurable: true, writable: false });
  const rebindTimer = nativeInterval(() => {
    if (!host?.isConnected && document.body) buildHUD();
    if (!document.getElementById('gnt-perf-style')) ensureStyle();
    if (route !== location.pathname + location.search) onRouteChange();
    else if (!scroller?.isConnected) schedule();
    watchHead();
    updateHUD();
  }, 2000);
  listen(document, 'readystatechange', watchHead);
  if (document.documentElement) boot();
  if (document.readyState === 'loading') listen(document, 'DOMContentLoaded', boot, { once: true });
  else boot();
})();
