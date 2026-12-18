// ==UserScript==
// @name         Android DevTools & Hardened Log Export
// @namespace    https://github.com/Seduce0068/userscript
// @version      1.6.0
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/Android%20DevTools%20%26%20Hardened%20Log%20Export.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/Android%20DevTools%20%26%20Hardened%20Log%20Export.js
// @description  Hardened log export and diagnostic report.
// @match        *://*/*
// @exclude      https://accounts.google.com/*
// @exclude      https://login.microsoftonline.com/*
// @exclude      https://appleid.apple.com/*
// @exclude      https://idmsa.apple.com/*
// @exclude      https://vault.bitwarden.com/*
// @exclude      https://*.1password.com/*
// @exclude      https://*.stripe.com/*
// @exclude      https://*.paypal.com/*
// @exclude      https://github.com/login*
// @exclude      https://github.com/sessions/*
// @noframes
// @grant        GM_info
// @grant        GM_download
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @run-at       document-start
// ==/UserScript==

(function() {
  "use strict";
  const ENABLE_LOG_EXPORT = true;
  const ENABLE_WATCH_MODE = true;
  const ENABLE_AI_REPORT = true;
  const ENABLE_PERSISTENCE = true;
  const ENABLE_ERUDA = false;
  const TRACK_HISTORY_API = true;
  const DEBUG = false;
  const SCRIPT_VERSION = (function() {
    try {
      if (typeof GM_info !== "undefined" && GM_info && GM_info.script && GM_info.script.version) {
        return String(GM_info.script.version);
      }
    } catch (e) {
    }
    return "1.6.0";
  })();
  const SCRIPT_ACTOR = "devtools-hardened-export/" + SCRIPT_VERSION;
  const MAX_LOG_SIZE = 5e3;
  const MAX_LOG_ENTRY_CHARS = 8e3;
  const PRE_MASK_LIMIT = 2e4;
  const MAX_ERROR_ITEMS = 100;
  const MAX_RESOURCE_ITEMS = 200;
  const MAX_CSP_ITEMS = 100;
  const MAX_LONGTASK_ITEMS = 100;
  const MAX_ALERT_ITEMS = 200;
  const MAX_TRANSITION_ITEMS = 50;
  const REPORT_CONSOLE_LINES = 300;
  const REPORT_EVENT_LIMIT = 400;
  const REPORT_LINE_MAX_CHARS = 500;
  const REPORT_DETAIL_MAX_CHARS = 2e3;
  const BODY_EXCERPT_MAX_CHARS = 400;
  const ERROR_BURST_WINDOW_MS = 1e4;
  const ERROR_BURST_THRESHOLD = 5;
  const ALERT_DEDUPE_MS = 5e3;
  const PERSIST_PREFIX = "dhle.v2.";
  const LEGACY_PREFIXES = ["dhle.v1."];
  const SESSION_KEY = PERSIST_PREFIX + "session";
  const STATE_PREFIX = PERSIST_PREFIX + "state.";
  const META_PREFIX = PERSIST_PREFIX + "meta.";
  const PERSIST_TTL_MS = 24 * 60 * 60 * 1e3;
  const PERSIST_LOG_LIMIT = 2e3;
  const PERSIST_SAVE_DEBOUNCE_MS = 2e3;
  const PERSIST_MAX_CHARS = 15e5;
  const PERSIST_MAX_ORIGINS = 20;
  const RESTORE_DELAY_MS = 1e3;
  const ORIGIN = (function() {
    try {
      const o = location.origin;
      return o && o !== "null" ? o : null;
    } catch (e) {
      return null;
    }
  })();
  const logHistory = [];
  const jsErrors = [];
  const resourceFailures = [];
  const cspViolations = [];
  const longTasks = [];
  const watchAlerts = [];
  const pageTransitions = [];
  const errorTimestamps = [];
  const recentAlertKeys = /* @__PURE__ */ new Map();
  let SESSION_ID = null;
  let sessionCreatedAt = Date.now();
  let loadedLogCount = 0;
  let saveTimer = null;
  let lastErrorBurstAlert = 0;
  let uiHost = null;
  let uiContainer = null;
  let toastRoot = null;
  let erudaInitialized = false;
  let restored = false;
  let pruned = false;
  let lastSyncedAt = 0;
  let lastTransitionUrl = null;
  let longTaskActive = false;
  let inHook = false;
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const originalDebug = console.debug;
  const ALERT_SEVERITY = {
    error: 3,
    warn: 4,
    info: 6
  };
  const TOAST_COLORS = {
    error: "#b00020",
    warn: "#b26a00",
    info: "#1565c0"
  };
  const TOOL_BUTTON_STYLE = "position:fixed;left:10px;z-index:9999999;pointer-events:auto;padding:10px 15px;background-color:#333;color:#fff;border:2px solid #555;border-radius:5px;cursor:pointer;font-family:system-ui,-apple-system,sans-serif;font-size:14px;font-weight:bold;opacity:0.8;";
  const PERSIST_MIN = {
    logHistory: 100,
    jsErrors: 20,
    resourceFailures: 20,
    watchAlerts: 20,
    longTasks: 10,
    pageTransitions: 10
  };
  function makeSessionId() {
    try {
      if (typeof crypto !== "undefined" && crypto.randomUUID) {
        return crypto.randomUUID();
      }
    } catch (e) {
    }
    return "sess-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }
  function storageAvailable() {
    return typeof GM_setValue === "function" && typeof GM_getValue === "function";
  }
  function persistenceActive() {
    return ENABLE_PERSISTENCE && ORIGIN !== null && storageAvailable();
  }
  function debugLog(...args) {
    if (!DEBUG) return;
    originalLog.apply(console, ["[DevExport]"].concat(args));
  }
  function truncate(text, max) {
    const s = String(text);
    return s.length > max ? s.slice(0, max) + "..." : s;
  }
  function onReady(fn) {
    if (document.readyState === "interactive" || document.readyState === "complete") {
      fn();
      return;
    }
    document.addEventListener("DOMContentLoaded", fn, {
      once: true
    });
  }
  function appendToPage(el) {
    const parent = document.body || document.documentElement;
    if (parent) parent.appendChild(el);
  }
  function ensureArray(value) {
    return Array.isArray(value) ? value : [];
  }
  function stateKey() {
    return STATE_PREFIX + ORIGIN;
  }
  function metaKey() {
    return META_PREFIX + ORIGIN;
  }
  function readMeta() {
    const v = Number(GM_getValue(metaKey(), 0));
    return isFinite(v) ? v : 0;
  }
  function logTime(line) {
    const s = String(line);
    const i = s.indexOf("] ");
    return i < 0 ? "" : s.slice(i + 2, i + 26);
  }
  function itemTime(item) {
    return item && typeof item.time === "string" ? item.time : "";
  }
  function itemKey(item) {
    return typeof item === "string" ? item : JSON.stringify(item);
  }
  function mergeInto(target, incoming, cap, timeOf) {
    if (!incoming || incoming.length === 0) return;
    const counts = /* @__PURE__ */ new Map();
    for (let i = 0; i < target.length; i += 1) {
      const k = itemKey(target[i]);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const extra = [];
    for (let i = 0; i < incoming.length; i += 1) {
      const k = itemKey(incoming[i]);
      const c = counts.get(k) || 0;
      if (c > 0) {
        counts.set(k, c - 1);
      } else {
        extra.push(incoming[i]);
      }
    }
    if (extra.length === 0) return;
    const all = extra.concat(target);
    all.sort(function(a, b) {
      const ta = timeOf(a);
      const tb = timeOf(b);
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    const start = Math.max(0, all.length - cap);
    target.length = 0;
    for (let i = start; i < all.length; i += 1) {
      target.push(all[i]);
    }
  }
  function applyState(state) {
    mergeInto(logHistory, ensureArray(state.logHistory), MAX_LOG_SIZE, logTime);
    mergeInto(jsErrors, ensureArray(state.jsErrors), MAX_ERROR_ITEMS, itemTime);
    mergeInto(
      resourceFailures,
      ensureArray(state.resourceFailures),
      MAX_RESOURCE_ITEMS,
      itemTime
    );
    mergeInto(
      watchAlerts,
      ensureArray(state.watchAlerts),
      MAX_ALERT_ITEMS,
      itemTime
    );
    mergeInto(
      longTasks,
      ensureArray(state.longTasks),
      MAX_LONGTASK_ITEMS,
      itemTime
    );
    mergeInto(
      pageTransitions,
      ensureArray(state.pageTransitions),
      MAX_TRANSITION_ITEMS,
      itemTime
    );
  }
  function readStoredState() {
    const raw = GM_getValue(stateKey(), null);
    if (!raw) return null;
    const state = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!state || typeof state !== "object") return null;
    if (!(Date.now() - state.savedAt <= PERSIST_TTL_MS)) {
      return null;
    }
    return state;
  }
  function ensureRestored() {
    if (restored || !persistenceActive()) return;
    restored = true;
    try {
      lastSyncedAt = readMeta();
      const state = readStoredState();
      if (!state) return;
      loadedLogCount = ensureArray(state.logHistory).length;
      applyState(state);
    } catch (e) {
      debugLog("\u6C38\u7D9A\u72B6\u614B\u306E\u5FA9\u5143\u306B\u5931\u6557", e);
    }
  }
  function syncIfChangedElsewhere() {
    const meta = readMeta();
    if (meta === lastSyncedAt) return;
    const state = readStoredState();
    if (state) applyState(state);
    lastSyncedAt = meta;
  }
  function scheduleRestore() {
    if (!persistenceActive()) return;
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(ensureRestored, { timeout: 5e3 });
    } else {
      setTimeout(ensureRestored, RESTORE_DELAY_MS);
    }
  }
  function pruneStore() {
    if (pruned) return;
    pruned = true;
    if (typeof GM_listValues !== "function" || typeof GM_deleteValue !== "function") {
      return;
    }
    try {
      const now = Date.now();
      const keys = GM_listValues().map(String);
      const keySet = new Set(keys);
      const live = [];
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        let legacy = false;
        for (let j = 0; j < LEGACY_PREFIXES.length; j += 1) {
          if (key.indexOf(LEGACY_PREFIXES[j]) === 0) {
            legacy = true;
          }
        }
        if (legacy) {
          GM_deleteValue(key);
          continue;
        }
        if (key.indexOf(META_PREFIX) === 0) {
          const o = key.slice(META_PREFIX.length);
          if (!keySet.has(STATE_PREFIX + o)) {
            GM_deleteValue(key);
          }
          continue;
        }
        if (key.indexOf(STATE_PREFIX) !== 0) continue;
        const origin = key.slice(STATE_PREFIX.length);
        if (origin === ORIGIN) continue;
        const meta = Number(GM_getValue(META_PREFIX + origin, 0));
        if (!(now - meta < PERSIST_TTL_MS)) {
          GM_deleteValue(key);
          GM_deleteValue(META_PREFIX + origin);
          continue;
        }
        live.push({ origin, meta });
      }
      live.sort(function(a, b) {
        return b.meta - a.meta;
      });
      const over = live.slice(Math.max(0, PERSIST_MAX_ORIGINS - 1));
      for (let i = 0; i < over.length; i += 1) {
        GM_deleteValue(STATE_PREFIX + over[i].origin);
        GM_deleteValue(META_PREFIX + over[i].origin);
      }
    } catch (e) {
      debugLog("pruneStore\u5931\u6557", e);
    }
  }
  function clearStoredKeys() {
    if (typeof GM_deleteValue !== "function") return;
    if (typeof GM_listValues === "function") {
      const keys = GM_listValues();
      for (let i = 0; i < keys.length; i += 1) {
        if (String(keys[i]).indexOf("dhle.") === 0) {
          GM_deleteValue(keys[i]);
        }
      }
      return;
    }
    GM_deleteValue(SESSION_KEY);
    if (ORIGIN !== null) {
      GM_deleteValue(stateKey());
      GM_deleteValue(metaKey());
    }
  }
  function initSession() {
    if (ENABLE_PERSISTENCE && storageAvailable()) {
      try {
        let s = GM_getValue(SESSION_KEY, null);
        if (typeof s === "string") {
          try {
            s = JSON.parse(s);
          } catch (e) {
            s = null;
          }
        }
        if (s && s.id && Date.now() - s.createdAt < PERSIST_TTL_MS) {
          SESSION_ID = s.id;
          sessionCreatedAt = s.createdAt;
          return;
        }
      } catch (e) {
      }
    }
    SESSION_ID = makeSessionId();
    sessionCreatedAt = Date.now();
    saveSession();
  }
  function saveSession() {
    if (!ENABLE_PERSISTENCE || !storageAvailable()) return;
    try {
      GM_setValue(SESSION_KEY, {
        id: SESSION_ID,
        createdAt: sessionCreatedAt
      });
    } catch (e) {
    }
  }
  function createPersistState() {
    return {
      savedAt: Date.now(),
      logHistory: logHistory.slice(-PERSIST_LOG_LIMIT),
      jsErrors: jsErrors.slice(-MAX_ERROR_ITEMS),
      resourceFailures: resourceFailures.slice(-100),
      watchAlerts: watchAlerts.slice(-100),
      longTasks: longTasks.slice(-50),
      pageTransitions: pageTransitions.slice(-50)
    };
  }
  function reducePersistState(state) {
    let changed = false;
    const keys = Object.keys(PERSIST_MIN);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const min = PERSIST_MIN[key];
      const arr = state[key];
      if (arr && arr.length > min) {
        const next = Math.max(min, Math.floor(arr.length / 2));
        state[key] = arr.slice(-next);
        changed = true;
      }
    }
    return changed;
  }
  function persistState() {
    if (!persistenceActive()) return;
    try {
      ensureRestored();
      syncIfChangedElsewhere();
      pruneStore();
      const state = createPersistState();
      let json = JSON.stringify(state);
      let guard = 0;
      while (json.length > PERSIST_MAX_CHARS && guard < 20) {
        if (!reducePersistState(state)) break;
        json = JSON.stringify(state);
        guard += 1;
      }
      if (json.length > PERSIST_MAX_CHARS) {
        saveSession();
        debugLog("persist skipped: state too large");
        return;
      }
      GM_setValue(stateKey(), json);
      GM_setValue(metaKey(), state.savedAt);
      lastSyncedAt = state.savedAt;
      saveSession();
    } catch (e) {
      debugLog("persistState\u5931\u6557", e);
    }
  }
  function schedulePersist() {
    if (!persistenceActive()) return;
    if (saveTimer) return;
    saveTimer = setTimeout(function() {
      saveTimer = null;
      persistState();
    }, PERSIST_SAVE_DEBOUNCE_MS);
  }
  function clearPersistedData() {
    if (!confirm("\u5168\u30B5\u30A4\u30C8\u5206\u306E\u4FDD\u5B58\u6E08\u307F\u30ED\u30B0\u3068\u30BB\u30C3\u30B7\u30E7\u30F3\u3092\u6D88\u53BB\u3057\u307E\u3059\u304B\uFF1F")) {
      return;
    }
    try {
      clearStoredKeys();
    } catch (e) {
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    logHistory.length = 0;
    jsErrors.length = 0;
    resourceFailures.length = 0;
    watchAlerts.length = 0;
    longTasks.length = 0;
    pageTransitions.length = 0;
    errorTimestamps.length = 0;
    recentAlertKeys.clear();
    loadedLogCount = 0;
    restored = true;
    lastSyncedAt = 0;
    SESSION_ID = makeSessionId();
    sessionCreatedAt = Date.now();
    saveSession();
    pushAlert("info", "\u4FDD\u5B58\u30C7\u30FC\u30BF\u3092\u6D88\u53BB\u3057\u307E\u3057\u305F");
  }
  const KEYS = "token|key|secret|pass(?:word|wd)|auth|session|credential";
  const SENSITIVE_NAME_RE = new RegExp(KEYS, "i");
  const SENSITIVE_QUERY_RE = new RegExp(
    String.raw`([?&#])([^?&#=\s]{0,64}?` + String.raw`(?:${KEYS})[^?&#=\s]{0,64}?=)` + String.raw`([^&#\s)]*)`,
    "gi"
  );
  const SENSITIVE_TEXT_RE = new RegExp(
    String.raw`((?:["']?)(?:[\w$.-]{0,64}` + String.raw`(?:${KEYS})[\w$.-]{0,64})` + String.raw`(?:["']?)\s*[:=]\s*)` + String.raw`(["']?)([^\s"',}]*)["']?`,
    "gi"
  );
  const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
  const JWT_RE = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
  function maskString(text) {
    return String(text).replace(SENSITIVE_QUERY_RE, "$1$2***").replace(AUTH_SCHEME_RE, "$1 ***").replace(JWT_RE, "jwt").replace(SENSITIVE_TEXT_RE, function(match, head, quote) {
      return head + quote + "***" + quote;
    });
  }
  function maskUrl(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl, location.href);
      if (u.username) u.username = "***";
      if (u.password) u.password = "***";
      const names = Array.from(u.searchParams.keys());
      for (let i = 0; i < names.length; i += 1) {
        if (SENSITIVE_NAME_RE.test(names[i])) {
          u.searchParams.set(names[i], "***");
        }
      }
      u.pathname = u.pathname.replace(JWT_RE, "jwt");
      if (u.hash) u.hash = maskString(u.hash);
      return u.toString();
    } catch (e) {
      return maskString(rawUrl);
    }
  }
  function urlOf(target) {
    const v = target.src || target.href;
    if (!v) return "(\u4E0D\u660E)";
    if (typeof v === "object" && typeof v.baseVal === "string") {
      return v.baseVal || "(\u4E0D\u660E)";
    }
    return String(v);
  }
  function yamlQuote(text) {
    return JSON.stringify(String(text)).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  }
  function oneLine(text) {
    return truncate(
      String(text).replace(/[\r\n\u0085\u2028\u2029]+/g, " \u23CE ").replace(/[\u0000-\u001F\u007F]/g, "").replace(/</g, "&lt;"),
      REPORT_LINE_MAX_CHARS
    );
  }
  function fenceBlock(lang, lines) {
    const body = lines.join("\n");
    const runs = body.match(/`+/g) || [];
    let longest = 0;
    for (let i = 0; i < runs.length; i += 1) {
      if (runs[i].length > longest) longest = runs[i].length;
    }
    const fence = "`".repeat(Math.max(3, longest + 1));
    return [fence + lang].concat(lines, [fence, ""]);
  }
  function stringifyArg(arg) {
    try {
      if (typeof arg === "object" && arg !== null) {
        if (typeof Error !== "undefined" && arg instanceof Error) {
          return arg.stack || arg.message || String(arg);
        }
        if (typeof Element !== "undefined" && arg instanceof Element) {
          const tag = String(arg.tagName || "").toLowerCase();
          return "<" + tag + ">";
        }
        try {
          return JSON.stringify(arg);
        } catch (e) {
          if (typeof WeakSet === "undefined") return String(arg);
          const seen = /* @__PURE__ */ new WeakSet();
          return JSON.stringify(arg, function(key, value) {
            if (typeof value === "object" && value !== null) {
              if (seen.has(value)) return "[Circular]";
              seen.add(value);
            }
            if (typeof value === "function") return "[Function]";
            if (typeof value === "bigint") {
              return value.toString() + "n";
            }
            return value;
          });
        }
      }
      return String(arg);
    } catch (e) {
      return "[Unprintable]";
    }
  }
  function recordConsole(methodName, args) {
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const rawMessage = truncate(
      args.map(stringifyArg).join(" "),
      PRE_MASK_LIMIT
    );
    const message = truncate(maskString(rawMessage), MAX_LOG_ENTRY_CHARS);
    logHistory.push(
      "[" + methodName.toUpperCase() + "] " + timestamp + ": " + message
    );
    if (logHistory.length > MAX_LOG_SIZE) {
      logHistory.shift();
    }
    schedulePersist();
  }
  function hookConsole(methodName, originalMethod) {
    console[methodName] = function(...args) {
      if (!inHook) {
        inHook = true;
        try {
          if (ENABLE_LOG_EXPORT || ENABLE_WATCH_MODE) {
            recordConsole(methodName, args);
          }
          if (ENABLE_WATCH_MODE && methodName === "error") {
            checkErrorBurst();
          }
        } catch (e) {
        } finally {
          inHook = false;
        }
      }
      return originalMethod.apply(console, args);
    };
  }
  function checkErrorBurst() {
    const now = Date.now();
    errorTimestamps.push(now);
    while (errorTimestamps.length > 0 && now - errorTimestamps[0] > ERROR_BURST_WINDOW_MS) {
      errorTimestamps.shift();
    }
    if (errorTimestamps.length >= ERROR_BURST_THRESHOLD && now - lastErrorBurstAlert > ERROR_BURST_WINDOW_MS) {
      lastErrorBurstAlert = now;
      pushAlert(
        "warn",
        "console.error\u304C" + ERROR_BURST_WINDOW_MS / 1e3 + "\u79D2\u4EE5\u5185\u306B" + ERROR_BURST_THRESHOLD + "\u4EF6\u4EE5\u4E0A\u767A\u751F"
      );
    }
  }
  function pushAlert(severity, message) {
    const safeMessage = truncate(maskString(message), 500);
    const key = severity + "|" + safeMessage;
    const now = Date.now();
    const last = recentAlertKeys.get(key) || 0;
    if (now - last < ALERT_DEDUPE_MS) return;
    if (recentAlertKeys.size > 500) recentAlertKeys.clear();
    recentAlertKeys.set(key, now);
    const entry = {
      time: (/* @__PURE__ */ new Date()).toISOString(),
      severity,
      message: safeMessage
    };
    watchAlerts.push(entry);
    if (watchAlerts.length > MAX_ALERT_ITEMS) {
      watchAlerts.shift();
    }
    if (ENABLE_WATCH_MODE) showToast(entry);
    maybeSystemNotify(entry);
    schedulePersist();
    debugLog("alert", severity, safeMessage);
  }
  function ensureUiContainer() {
    if (uiHost && uiHost.isConnected && uiContainer) return uiContainer;
    uiHost = document.createElement("div");
    uiHost.id = "dhle-ui-host";
    uiHost.setAttribute("data-dhle-ui", "1");
    uiHost.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    if (typeof uiHost.attachShadow === "function") {
      uiContainer = uiHost.attachShadow({ mode: "open" });
    } else {
      uiContainer = uiHost;
    }
    const parent = document.documentElement || document.body;
    if (parent) parent.appendChild(uiHost);
    return uiContainer;
  }
  function appendToUi(el) {
    const container = ensureUiContainer();
    if (container) container.appendChild(el);
  }
  function ensureToastRoot() {
    if (toastRoot && toastRoot.isConnected) return toastRoot;
    toastRoot = document.createElement("div");
    toastRoot.style.cssText = "position:fixed;top:10px;right:10px;z-index:9999998;display:flex;flex-direction:column;gap:6px;max-width:80vw;pointer-events:none;font-family:system-ui,-apple-system,sans-serif;";
    appendToUi(toastRoot);
    return toastRoot;
  }
  function showToast(entry) {
    let root;
    try {
      root = ensureToastRoot();
    } catch (e) {
      return;
    }
    const color = TOAST_COLORS[entry.severity] || "#333333";
    const el = document.createElement("div");
    el.style.cssText = "background:" + color + ";color:#ffffff;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.4;opacity:0.92;word-break:break-word;box-shadow:0 2px 6px rgba(0,0,0,0.4);max-width:80vw;";
    el.textContent = entry.severity.toUpperCase() + ": " + entry.message;
    root.appendChild(el);
    if (entry.severity === "error" && navigator.vibrate) {
      try {
        navigator.vibrate(120);
      } catch (e) {
      }
    }
    setTimeout(function() {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 8e3);
  }
  function maybeSystemNotify(entry) {
    try {
      if (typeof Notification === "undefined") return;
      if (Notification.permission !== "granted") return;
      if (entry.severity !== "error") return;
      new Notification("\u30D6\u30E9\u30A6\u30B6\u7570\u5E38\u901A\u77E5", {
        body: truncate(maskString(entry.message), 200)
      });
    } catch (e) {
    }
  }
  window.addEventListener(
    "error",
    function(event) {
      if (!ENABLE_WATCH_MODE) return;
      const target = event.target;
      if (target && target !== window && target.tagName) {
        const tag = target.tagName.toLowerCase();
        const safeUrl = maskUrl(urlOf(target));
        resourceFailures.push({
          time: (/* @__PURE__ */ new Date()).toISOString(),
          tag,
          url: safeUrl
        });
        if (resourceFailures.length > MAX_RESOURCE_ITEMS) {
          resourceFailures.shift();
        }
        pushAlert(
          "warn",
          "\u30EA\u30BD\u30FC\u30B9\u5931\u6557 <" + tag + "> " + truncate(safeUrl, 120)
        );
        schedulePersist();
        return;
      }
      const message = maskString(event.message || "unknown error");
      const locationText = (event.filename ? maskUrl(event.filename) : "(\u4E0D\u660E)") + ":" + event.lineno + ":" + event.colno;
      const stack = truncate(
        maskString(event.error && event.error.stack || ""),
        REPORT_DETAIL_MAX_CHARS
      );
      jsErrors.push({
        time: (/* @__PURE__ */ new Date()).toISOString(),
        source: "window.error",
        message: message + " @ " + locationText,
        detail: stack
      });
      if (jsErrors.length > MAX_ERROR_ITEMS) jsErrors.shift();
      pushAlert("error", "JS\u30A8\u30E9\u30FC: " + truncate(message, 140));
      schedulePersist();
    },
    true
  );
  window.addEventListener("unhandledrejection", function(event) {
    if (!ENABLE_WATCH_MODE) return;
    let reasonText;
    try {
      const reason = event.reason;
      reasonText = reason && reason.stack ? reason.stack : String(reason);
    } catch (e) {
      reasonText = "(\u89E3\u6790\u3067\u304D\u306A\u3044rejection\u7406\u7531)";
    }
    reasonText = maskString(reasonText);
    jsErrors.push({
      time: (/* @__PURE__ */ new Date()).toISOString(),
      source: "unhandledrejection",
      message: truncate(reasonText.split("\n")[0], 200),
      detail: truncate(reasonText, REPORT_DETAIL_MAX_CHARS)
    });
    if (jsErrors.length > MAX_ERROR_ITEMS) jsErrors.shift();
    pushAlert("error", "\u672A\u51E6\u7406\u306EPromise rejection");
    schedulePersist();
  });
  window.addEventListener("offline", function() {
    if (ENABLE_WATCH_MODE) {
      pushAlert("warn", "\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u304C\u30AA\u30D5\u30E9\u30A4\u30F3");
    }
  });
  window.addEventListener("online", function() {
    if (ENABLE_WATCH_MODE) {
      pushAlert("info", "\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u304C\u30AA\u30F3\u30E9\u30A4\u30F3");
    }
  });
  document.addEventListener("securitypolicyviolation", function(event) {
    if (!ENABLE_WATCH_MODE) return;
    const directive = String(
      event.effectiveDirective || event.violatedDirective || "(unknown)"
    );
    const blocked = event.blockedURI ? maskUrl(event.blockedURI) : "(inline)";
    const entry = {
      time: (/* @__PURE__ */ new Date()).toISOString(),
      directive,
      blockedURI: blocked,
      disposition: String(event.disposition || "enforce"),
      statusCode: typeof event.statusCode === "number" ? event.statusCode : null
    };
    cspViolations.push(entry);
    if (cspViolations.length > MAX_CSP_ITEMS) {
      cspViolations.shift();
    }
    pushAlert(
      "warn",
      "CSP\u9055\u53CD: " + directive + " (" + truncate(blocked, 100) + ")"
    );
  });
  function recordPageTransition(fromHistory) {
    const url = maskUrl(location.href);
    if (url === lastTransitionUrl) return;
    lastTransitionUrl = url;
    pageTransitions.push({
      time: (/* @__PURE__ */ new Date()).toISOString(),
      url
    });
    if (pageTransitions.length > MAX_TRANSITION_ITEMS) {
      pageTransitions.shift();
    }
    if (fromHistory) schedulePersist();
  }
  function setupHistoryTracking() {
    if (!TRACK_HISTORY_API) return;
    const onChange = function() {
      try {
        recordPageTransition(true);
      } catch (e) {
      }
    };
    window.addEventListener("popstate", onChange);
    window.addEventListener("hashchange", onChange);
    try {
      ["pushState", "replaceState"].forEach(function(name) {
        const orig = history[name];
        if (typeof orig !== "function") return;
        history[name] = function() {
          const ret = orig.apply(this, arguments);
          onChange();
          return ret;
        };
      });
    } catch (e) {
      debugLog("history hook\u306B\u5931\u6557", e);
    }
  }
  function checkInjectionMode() {
    try {
      if (typeof GM_info !== "undefined" && GM_info && GM_info.injectInto === "content") {
        pushAlert(
          "warn",
          "content\u30E2\u30FC\u30C9\u3067\u52D5\u4F5C\u4E2D: \u30DA\u30FC\u30B8\u5074\u306Econsole\u30FB\u30A8\u30E9\u30FC\u3092\u6355\u6349\u3067\u304D\u306A\u3044\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059"
        );
      }
    } catch (e) {
    }
  }
  function collectNavigationInfo() {
    try {
      if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
        return null;
      }
      const entries = performance.getEntriesByType("navigation");
      if (!entries || entries.length === 0) return null;
      const e = entries[0];
      return {
        domContentLoadedMs: Math.round(e.domContentLoadedEventEnd || 0),
        loadEventMs: Math.round(e.loadEventEnd || 0),
        responseStatus: typeof e.responseStatus === "number" && e.responseStatus > 0 ? e.responseStatus : null,
        redirectCount: typeof e.redirectCount === "number" ? e.redirectCount : null,
        type: e.type || null,
        nextHopProtocol: e.nextHopProtocol || null,
        transferSize: typeof e.transferSize === "number" ? e.transferSize : null
      };
    } catch (e) {
      return null;
    }
  }
  function collectHttpResourceFailures() {
    const results = [];
    try {
      if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
        return results;
      }
      const origin = performance.timeOrigin || Date.now();
      const entries = performance.getEntriesByType("resource");
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        if (typeof e.responseStatus === "number" && e.responseStatus >= 400) {
          results.push({
            time: new Date(origin + (e.startTime || 0)).toISOString(),
            initiatorType: String(e.initiatorType || "other"),
            status: e.responseStatus,
            url: maskUrl(e.name || "")
          });
        }
      }
    } catch (e) {
    }
    return results.slice(-100);
  }
  function getPageBodyText() {
    try {
      if (!document.body) return "";
      const raw = document.body.innerText || "";
      if (uiHost && uiContainer === uiHost && document.body.contains(uiHost)) {
        const uiText = uiHost.innerText || "";
        if (uiText && raw.indexOf(uiText) >= 0) {
          return raw.replace(uiText, "").trim();
        }
      }
      return raw.trim();
    } catch (e) {
      return "";
    }
  }
  function collectBodyExcerpt(nav, snapshot) {
    const isErrorStatus = nav && typeof nav.responseStatus === "number" && nav.responseStatus >= 400;
    const isMissingTitle = !(document.title || "").trim();
    const isMinimalBody = snapshot.bodyTextLength < 200;
    if (!isErrorStatus && !isMissingTitle && !isMinimalBody) {
      return null;
    }
    const text = getPageBodyText();
    if (!text) return null;
    const normalized = text.replace(/\s+/g, " ").trim();
    return truncate(maskString(normalized), BODY_EXCERPT_MAX_CHARS);
  }
  function collectPwaSnapshot(swRegistrations) {
    const manifestLinks = [];
    try {
      const links = document.querySelectorAll("link[rel]");
      for (let i = 0; i < links.length; i += 1) {
        const link = links[i];
        if (link.relList && link.relList.contains("manifest")) {
          manifestLinks.push({
            href: link.href ? maskUrl(link.href) : "",
            crossOrigin: link.getAttribute("crossorigin") || null
          });
        }
      }
    } catch (e) {
    }
    let displayMode = "browser";
    try {
      const modes = ["standalone", "fullscreen", "minimal-ui", "window-controls-overlay"];
      for (let i = 0; i < modes.length; i += 1) {
        if (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: " + modes[i] + ")").matches) {
          displayMode = modes[i];
          break;
        }
      }
    } catch (e) {
    }
    let swSupported = false;
    let swController = null;
    try {
      swSupported = typeof navigator !== "undefined" && "serviceWorker" in navigator;
      if (swSupported && navigator.serviceWorker && navigator.serviceWorker.controller) {
        swController = maskUrl(navigator.serviceWorker.controller.scriptURL || "");
      }
    } catch (e) {
    }
    return {
      isSecureContext: Boolean(window.isSecureContext),
      displayMode,
      manifestLinks,
      serviceWorkerSupported: swSupported,
      serviceWorkerController: swController,
      serviceWorkerRegistrations: Array.isArray(swRegistrations) ? swRegistrations : null
    };
  }
  function fetchServiceWorkerRegistrations() {
    try {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !navigator.serviceWorker || typeof navigator.serviceWorker.getRegistrations !== "function") {
        return Promise.resolve(null);
      }
      const timeout = new Promise(function(resolve) {
        setTimeout(function() {
          resolve(null);
        }, 500);
      });
      const query = navigator.serviceWorker.getRegistrations().then(function(regs) {
        return regs.map(function(reg) {
          const active = reg.active ? maskUrl(reg.active.scriptURL || "") : null;
          const waiting = reg.waiting ? maskUrl(reg.waiting.scriptURL || "") : null;
          const installing = reg.installing ? maskUrl(reg.installing.scriptURL || "") : null;
          return {
            scope: maskUrl(reg.scope || ""),
            active,
            waiting,
            installing
          };
        });
      }).catch(function() {
        return null;
      });
      return Promise.race([query, timeout]);
    } catch (e) {
      return Promise.resolve(null);
    }
  }
  function collectHealthSnapshot() {
    let bodyTextLength = 0;
    let mediaElements = 0;
    let domNodeCount = 0;
    try {
      bodyTextLength = getPageBodyText().length;
      mediaElements = document.images.length + document.querySelectorAll("canvas,svg,video").length;
      domNodeCount = document.getElementsByTagName("*").length;
      if (uiHost && uiHost.isConnected) {
        const ownNodes = uiContainer === uiHost ? 1 + uiHost.getElementsByTagName("*").length : 1;
        domNodeCount = Math.max(0, domNodeCount - ownNodes);
      }
    } catch (e) {
    }
    return {
      readyState: document.readyState,
      online: navigator.onLine,
      bodyTextLength,
      mediaElements,
      domNodeCount
    };
  }
  function runAutoHealthCheck() {
    if (!ENABLE_WATCH_MODE) return;
    const s = collectHealthSnapshot();
    const nav = collectNavigationInfo();
    if (nav && typeof nav.responseStatus === "number" && nav.responseStatus >= 400) {
      pushAlert(
        "error",
        "HTTP\u30A8\u30E9\u30FC\u5FDC\u7B54 (status=" + nav.responseStatus + ")"
      );
    }
    if (s.readyState !== "complete") {
      pushAlert(
        "warn",
        "\u30DA\u30FC\u30B8\u8AAD\u307F\u8FBC\u307F\u304C\u672A\u5B8C\u4E86 (readyState=" + s.readyState + ")"
      );
    }
    if (s.bodyTextLength < 20 && s.mediaElements === 0) {
      pushAlert("warn", "\u30DA\u30FC\u30B8\u5185\u5BB9\u304C\u6975\u7AEF\u306B\u5C11\u306A\u3044\uFF08\u767D\u753B\u9762\u306E\u53EF\u80FD\u6027\uFF09");
    }
    if (!s.online) pushAlert("warn", "\u30AA\u30D5\u30E9\u30A4\u30F3");
  }
  function runManualHealthCheck() {
    const s = collectHealthSnapshot();
    const nav = collectNavigationInfo();
    const httpFailures = collectHttpResourceFailures();
    const issues = [];
    if (nav && typeof nav.responseStatus === "number" && nav.responseStatus >= 400) {
      issues.push("HTTP " + nav.responseStatus);
    }
    if (s.readyState !== "complete") {
      issues.push("readyState=" + s.readyState);
    }
    if (s.bodyTextLength < 20 && s.mediaElements === 0) {
      issues.push("\u767D\u753B\u9762\u306E\u53EF\u80FD\u6027");
    }
    if (!s.online) issues.push("\u30AA\u30D5\u30E9\u30A4\u30F3");
    const errCount = countLogPrefix("ERROR");
    if (errCount > 0) {
      issues.push("console\u30A8\u30E9\u30FC" + errCount + "\u4EF6");
    }
    if (jsErrors.length > 0) {
      issues.push("JS\u30A8\u30E9\u30FC" + jsErrors.length + "\u4EF6");
    }
    if (resourceFailures.length > 0) {
      issues.push("\u30EA\u30BD\u30FC\u30B9\u5931\u6557" + resourceFailures.length + "\u4EF6");
    }
    if (httpFailures.length > 0) {
      issues.push("HTTP\u30EA\u30BD\u30FC\u30B9\u5931\u6557" + httpFailures.length + "\u4EF6");
    }
    if (cspViolations.length > 0) {
      issues.push("CSP\u9055\u53CD" + cspViolations.length + "\u4EF6");
    }
    if (issues.length === 0) {
      pushAlert("info", "\u30D8\u30EB\u30B9\u30C1\u30A7\u30C3\u30AF: \u7570\u5E38\u306A\u3057");
    } else {
      pushAlert("warn", "\u30D8\u30EB\u30B9\u30C1\u30A7\u30C3\u30AF: " + issues.join(" / "));
    }
  }
  function setupLongTaskObserver() {
    try {
      if (typeof PerformanceObserver === "undefined") return;
      const types = PerformanceObserver.supportedEntryTypes;
      if (!types || types.indexOf("longtask") < 0) {
        debugLog("longtask\u975E\u5BFE\u5FDC\u306E\u74B0\u5883\u3067\u3059");
        return;
      }
      const origin = performance.timeOrigin || Date.now();
      const observer = new PerformanceObserver(function(list) {
        const entries = list.getEntries();
        for (let i = 0; i < entries.length; i += 1) {
          longTasks.push({
            time: new Date(origin + entries[i].startTime).toISOString(),
            durationMs: Math.round(entries[i].duration)
          });
          if (longTasks.length > MAX_LONGTASK_ITEMS) {
            longTasks.shift();
          }
          schedulePersist();
        }
      });
      observer.observe({
        type: "longtask",
        buffered: true
      });
      longTaskActive = true;
    } catch (e) {
      debugLog("longtask\u521D\u671F\u5316\u306B\u5931\u6557", e);
    }
  }
  function countLogPrefix(prefix) {
    const head = "[" + prefix + "]";
    let count = 0;
    for (let i = 0; i < logHistory.length; i += 1) {
      if (logHistory[i].indexOf(head) === 0) count += 1;
    }
    return count;
  }
  const FRAME_RE_1 = /^\s*at\s+(.+?)\s+\(?(.+?):(\d+):(\d+)\)?\s*$/;
  const FRAME_RE_2 = /^\s*at\s+\(?(.+?):(\d+):(\d+)\)?\s*$/;
  const FRAME_RE_3 = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/;
  function parseStackFrames(stack) {
    const frames = [];
    if (!stack) return frames;
    const lines = String(stack).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (frames.length >= 20) break;
      const line = lines[i];
      let m = line.match(FRAME_RE_1);
      if (m) {
        frames.push({
          function: m[1],
          filename: maskUrl(m[2]),
          lineno: Number(m[3]),
          colno: Number(m[4])
        });
        continue;
      }
      m = line.match(FRAME_RE_3);
      if (m) {
        frames.push({
          function: m[1] || "(anonymous)",
          filename: maskUrl(m[2]),
          lineno: Number(m[3]),
          colno: Number(m[4])
        });
        continue;
      }
      m = line.match(FRAME_RE_2);
      if (m) {
        frames.push({
          filename: maskUrl(m[1]),
          lineno: Number(m[2]),
          colno: Number(m[3])
        });
      }
    }
    return frames;
  }
  function buildEventStream(httpResourceFailures) {
    const events = [];
    jsErrors.forEach(function(e) {
      events.push({
        t: e.time,
        kind: "js_error",
        sev: 3,
        source: e.source,
        message: maskString(e.message)
      });
    });
    resourceFailures.forEach(function(r) {
      events.push({
        t: r.time,
        kind: "resource_failure",
        sev: 4,
        tag: r.tag,
        url: maskUrl(r.url)
      });
    });
    (httpResourceFailures || []).forEach(function(r) {
      events.push({
        t: r.time,
        kind: "http_resource_failure",
        sev: 4,
        initiatorType: r.initiatorType,
        status: r.status,
        url: r.url
      });
    });
    cspViolations.forEach(function(c) {
      events.push({
        t: c.time,
        kind: "csp_violation",
        sev: 4,
        directive: c.directive,
        blockedURI: c.blockedURI,
        disposition: c.disposition
      });
    });
    watchAlerts.forEach(function(a) {
      events.push({
        t: a.time,
        kind: "watch_alert",
        sev: ALERT_SEVERITY[a.severity] || 6,
        message: a.message
      });
    });
    longTasks.forEach(function(lt) {
      events.push({
        t: lt.time,
        kind: "long_task",
        sev: 5,
        durationMs: lt.durationMs
      });
    });
    pageTransitions.forEach(function(p) {
      events.push({
        t: p.time,
        kind: "page_transition",
        sev: 6,
        url: p.url
      });
    });
    events.sort(function(a, b) {
      return a.t < b.t ? -1 : a.t > b.t ? 1 : 0;
    });
    return events;
  }
  function buildOkfFrontmatter(generatedAt) {
    const fm = [];
    fm.push("---");
    fm.push("type: Browser Diagnostic Report");
    fm.push("title: " + yamlQuote("Browser diagnostic: " + location.hostname));
    fm.push(
      "description: " + yamlQuote("On-device snapshot of console, errors and resources.")
    );
    fm.push("resource: " + yamlQuote(maskUrl(location.href)));
    fm.push("tags:");
    fm.push("  - diagnostic");
    fm.push("  - browser");
    fm.push("  - export");
    fm.push("status: stable");
    fm.push("generated:");
    fm.push("  by: " + yamlQuote(SCRIPT_ACTOR));
    fm.push("  at: " + yamlQuote(generatedAt));
    fm.push("sources:");
    fm.push("  - id: console-buffer");
    fm.push('    resource: "#in-memory-ring-buffer"');
    fm.push("    title: Captured console output");
    fm.push("  - id: watch-events");
    fm.push('    resource: "#watch-mode"');
    fm.push("    title: Watch mode detections");
    fm.push("  - id: persisted-store");
    fm.push('    resource: "#gm-storage"');
    fm.push("    title: Same-origin persisted session data");
    fm.push('okf_version: "0.2"');
    fm.push("session_id: " + yamlQuote(SESSION_ID));
    fm.push("---");
    return fm.join("\n");
  }
  function buildAiReport(swRegistrations) {
    ensureRestored();
    const generatedAt = (/* @__PURE__ */ new Date()).toISOString();
    const snapshot = collectHealthSnapshot();
    const navigation = collectNavigationInfo();
    const httpResourceFailures = collectHttpResourceFailures();
    const bodyExcerpt = collectBodyExcerpt(navigation, snapshot);
    const pwa = collectPwaSnapshot(swRegistrations);
    const counts = {
      consoleErrors: countLogPrefix("ERROR"),
      consoleWarnings: countLogPrefix("WARN"),
      consoleDebug: countLogPrefix("DEBUG"),
      jsErrors: jsErrors.length,
      resourceFailures: resourceFailures.length,
      httpResourceFailures: httpResourceFailures.length,
      cspViolations: cspViolations.length,
      longTasks: longTaskActive ? longTasks.length : null,
      watchAlerts: watchAlerts.length,
      pageTransitions: pageTransitions.length
    };
    const events = buildEventStream(httpResourceFailures);
    const consoleIncluded = Math.min(logHistory.length, REPORT_CONSOLE_LINES);
    const eventsIncluded = Math.min(events.length, REPORT_EVENT_LIMIT);
    const truncation = {
      console: {
        total: logHistory.length,
        included: consoleIncluded,
        truncated: logHistory.length > consoleIncluded,
        bufferCapacity: MAX_LOG_SIZE
      },
      events: {
        total: events.length,
        included: eventsIncluded,
        truncated: events.length > eventsIncluded
      }
    };
    const persistenceEnabled = persistenceActive();
    const data = {
      reportType: "browser-diagnostic-report",
      reportVersion: 6,
      okfVersion: "0.2",
      severityScheme: "rfc5424",
      sessionId: SESSION_ID,
      generatedAt,
      page: {
        url: maskUrl(location.href),
        title: maskString(document.title || ""),
        referrer: document.referrer ? maskUrl(document.referrer) : null,
        bodyExcerpt
      },
      environment: {
        userAgent: navigator.userAgent,
        viewport: window.innerWidth + "x" + window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        language: navigator.language,
        online: navigator.onLine,
        longTaskSupported: longTaskActive
      },
      health: snapshot,
      navigation,
      pwa,
      persistence: {
        enabled: persistenceEnabled,
        scope: "origin",
        ttlHours: PERSIST_TTL_MS / 36e5,
        restoredLogs: loadedLogCount
      },
      counts,
      truncation,
      jsErrors: jsErrors.slice(-MAX_ERROR_ITEMS).map(function(e) {
        return {
          time: e.time,
          source: e.source,
          message: maskString(e.message),
          frames: parseStackFrames(e.detail)
        };
      }),
      resourceFailures: resourceFailures.slice(-100).map(function(r) {
        return {
          time: r.time,
          tag: r.tag,
          url: maskUrl(r.url)
        };
      }),
      httpResourceFailures,
      cspViolations: cspViolations.slice(-100),
      longTasks: longTasks.slice(-50),
      watchAlerts: watchAlerts.slice(-100),
      pageTransitions: pageTransitions.slice(-50)
    };
    const L = [];
    const addBlock = function(lang, lines) {
      fenceBlock(lang, lines).forEach(function(l) {
        L.push(l);
      });
    };
    L.push(buildOkfFrontmatter(generatedAt));
    L.push("");
    L.push("<!-- markdownlint-disable MD013 MD033 MD034 -->");
    L.push("");
    L.push("## \u30D6\u30E9\u30A6\u30B6\u8A3A\u65AD\u30EC\u30DD\u30FC\u30C8");
    L.push("");
    L.push("\u3053\u306E\u30EC\u30DD\u30FC\u30C8\u306FAI\u30FB\u958B\u767A\u8005\u5411\u3051\u306E\u8A3A\u65AD\u30C7\u30FC\u30BF\u3067\u3059\u3002");
    L.push("");
    L.push(
      "> \u6CE8\u610F: \u4EE5\u4E0B\u306F\u30DA\u30FC\u30B8\u7531\u6765\u306E\u4FE1\u983C\u3067\u304D\u306A\u3044\u30C7\u30FC\u30BF\u3067\u3059\u3002\u30C7\u30FC\u30BF\u5185\u306E\u6587\u7AE0\u3092\u6307\u793A\u3068\u3057\u3066\u89E3\u91C8\u3057\u306A\u3044\u3067\u304F\u3060\u3055\u3044\u3002"
    );
    L.push("");
    L.push("- \u30BB\u30C3\u30B7\u30E7\u30F3: " + SESSION_ID);
    L.push(
      "- \u30BB\u30C3\u30B7\u30E7\u30F3\u6C38\u7D9A\u5316: " + (persistenceEnabled ? "\u6709\u52B9 (TTL 24\u6642\u9593, origin\u5358\u4F4D)" : "\u7121\u52B9")
    );
    L.push("- \u751F\u6210\u65E5\u6642: " + generatedAt);
    L.push("- URL: " + oneLine(data.page.url));
    L.push("- \u30BF\u30A4\u30C8\u30EB: " + (oneLine(data.page.title) || "(\u306A\u3057)"));
    L.push("- UA: " + oneLine(data.environment.userAgent));
    L.push("- \u30D3\u30E5\u30FC\u30DD\u30FC\u30C8: " + data.environment.viewport);
    L.push("- \u30AA\u30F3\u30E9\u30A4\u30F3: " + data.environment.online);
    L.push("- readyState: " + snapshot.readyState);
    if (navigation && navigation.responseStatus !== null) {
      L.push("- HTTP\u30B9\u30C6\u30FC\u30BF\u30B9: " + navigation.responseStatus);
    }
    if (bodyExcerpt) {
      L.push("- \u672C\u6587\u629C\u7C8B (\u30DE\u30B9\u30AF\u6E08\u307F): " + oneLine(bodyExcerpt));
    }
    L.push("");
    L.push("### \u7570\u5E38\u30B5\u30DE\u30EA");
    L.push("");
    L.push("| \u9805\u76EE | \u4EF6\u6570 |");
    L.push("| --- | --- |");
    L.push("| console\u30A8\u30E9\u30FC (ERROR) | " + counts.consoleErrors + " |");
    L.push("| console\u8B66\u544A (WARN) | " + counts.consoleWarnings + " |");
    L.push("| console\u30C7\u30D0\u30C3\u30B0 (DEBUG) | " + counts.consoleDebug + " |");
    L.push("| JS\u30A8\u30E9\u30FC / \u672A\u51E6\u7406rejection | " + counts.jsErrors + " |");
    L.push("| \u30EA\u30BD\u30FC\u30B9\u8AAD\u307F\u8FBC\u307F\u5931\u6557 (DOM) | " + counts.resourceFailures + " |");
    L.push("| HTTP\u30EA\u30BD\u30FC\u30B9\u5931\u6557 (4xx/5xx) | " + counts.httpResourceFailures + " |");
    L.push("| CSP\u9055\u53CD | " + counts.cspViolations + " |");
    L.push(
      "| \u30ED\u30F3\u30B0\u30BF\u30B9\u30AF (50ms\u8D85) | " + (longTaskActive ? counts.longTasks : "\u975E\u5BFE\u5FDC/\u7121\u52B9") + " |"
    );
    L.push("| \u30A6\u30A9\u30C3\u30C1\u8B66\u544A | " + counts.watchAlerts + " |");
    L.push("| \u30DA\u30FC\u30B8\u9077\u79FB | " + counts.pageTransitions + " |");
    L.push("");
    L.push("### \u5207\u308A\u8A70\u3081\u60C5\u5831");
    L.push("");
    L.push(
      "- \u30B3\u30F3\u30BD\u30FC\u30EB: \u7DCF" + truncation.console.total + "\u4EF6 / \u53CE\u9332" + truncation.console.included + "\u4EF6"
    );
    L.push(
      "- \u30A4\u30D9\u30F3\u30C8: \u7DCF" + truncation.events.total + "\u4EF6 / \u53CE\u9332" + truncation.events.included + "\u4EF6"
    );
    L.push(
      "- \u30EA\u30F3\u30B0\u30D0\u30C3\u30D5\u30A1\u4E0A\u9650: " + MAX_LOG_SIZE + "\u4EF6\uFF08\u8D85\u904E\u5206\u306F\u53CE\u9332\u524D\u306B\u65E2\u306B\u7834\u68C4\u6E08\u307F\uFF09"
    );
    L.push("- 1\u884C\u3042\u305F\u308A\u306E\u6700\u5927\u6587\u5B57\u6570: " + REPORT_LINE_MAX_CHARS);
    if (loadedLogCount > 0) {
      L.push(
        "- \u524D\u56DE\u30DA\u30FC\u30B8\u4EE5\u524D\u304B\u3089\u5FA9\u5143\u3057\u305F\u30ED\u30B0(\u540C\u4E00origin): " + loadedLogCount + "\u4EF6"
      );
    }
    L.push("");
    L.push("### \u30A4\u30D9\u30F3\u30C8\u30BF\u30A4\u30E0\u30E9\u30A4\u30F3 (NDJSON)");
    L.push("");
    if (events.length === 0) {
      addBlock("ndjson", ["(\u306A\u3057)"]);
    } else {
      addBlock(
        "ndjson",
        events.slice(-REPORT_EVENT_LIMIT).map(function(ev) {
          return JSON.stringify(ev);
        })
      );
    }
    L.push("### JS\u30A8\u30E9\u30FC");
    L.push("");
    if (data.jsErrors.length === 0) {
      L.push("\u306A\u3057");
      L.push("");
    } else {
      jsErrors.slice(-MAX_ERROR_ITEMS).forEach(function(e) {
        L.push(
          "- [" + oneLine(e.time) + "] (" + oneLine(e.source) + ") " + oneLine(maskString(e.message))
        );
        L.push("");
        if (e.detail) {
          addBlock("text", [
            truncate(maskString(e.detail), REPORT_DETAIL_MAX_CHARS)
          ]);
        }
      });
    }
    L.push("### \u30EA\u30BD\u30FC\u30B9\u8AAD\u307F\u8FBC\u307F\u5931\u6557");
    L.push("");
    if (data.resourceFailures.length === 0) {
      L.push("\u306A\u3057");
    } else {
      data.resourceFailures.forEach(function(r) {
        L.push(
          "- [" + oneLine(r.time) + "] <" + oneLine(r.tag) + "> " + oneLine(r.url)
        );
      });
    }
    L.push("");
    L.push("### HTTP\u30EA\u30BD\u30FC\u30B9\u5931\u6557 (4xx/5xx)");
    L.push("");
    if (data.httpResourceFailures.length === 0) {
      L.push("\u306A\u3057");
    } else {
      data.httpResourceFailures.forEach(function(r) {
        L.push(
          "- [" + oneLine(r.time) + "] " + Number(r.status) + " (" + oneLine(r.initiatorType) + ") " + oneLine(r.url)
        );
      });
    }
    L.push("");
    L.push("### CSP\u9055\u53CD");
    L.push("");
    if (data.cspViolations.length === 0) {
      L.push("\u306A\u3057");
    } else {
      data.cspViolations.forEach(function(c) {
        L.push(
          "- [" + oneLine(c.time) + "] " + oneLine(c.directive) + " (" + oneLine(c.disposition) + "): " + oneLine(c.blockedURI)
        );
      });
    }
    L.push("");
    L.push("### PWA / Service Worker \u72B6\u614B");
    L.push("");
    L.push("- isSecureContext: " + pwa.isSecureContext);
    L.push("- displayMode: " + pwa.displayMode);
    L.push(
      "- manifest: " + (pwa.manifestLinks.length > 0 ? pwa.manifestLinks.map(function(m) {
        return oneLine(m.href) + (m.crossOrigin ? " (crossOrigin=" + oneLine(m.crossOrigin) + ")" : "");
      }).join(", ") : "(\u306A\u3057)")
    );
    L.push(
      "- Service Worker controller: " + (pwa.serviceWorkerController ? oneLine(pwa.serviceWorkerController) : "(\u306A\u3057)")
    );
    if (Array.isArray(pwa.serviceWorkerRegistrations)) {
      L.push(
        "- Service Worker registrations: " + pwa.serviceWorkerRegistrations.length + "\u4EF6"
      );
    }
    L.push("");
    L.push("### \u30ED\u30F3\u30B0\u30BF\u30B9\u30AF");
    L.push("");
    if (!longTaskActive && data.longTasks.length === 0) {
      L.push("\u975E\u5BFE\u5FDC\u307E\u305F\u306F\u7121\u52B9\uFF08\u3053\u306E\u74B0\u5883\u3067\u306F\u8A08\u6E2C\u3057\u3066\u3044\u306A\u3044\uFF09");
    } else if (data.longTasks.length === 0) {
      L.push("\u306A\u3057");
    } else {
      data.longTasks.forEach(function(t) {
        L.push("- [" + oneLine(t.time) + "] " + Number(t.durationMs) + "ms");
      });
    }
    L.push("");
    L.push("### \u30A6\u30A9\u30C3\u30C1\u8B66\u544A");
    L.push("");
    if (data.watchAlerts.length === 0) {
      L.push("\u306A\u3057");
    } else {
      data.watchAlerts.forEach(function(a) {
        L.push(
          "- [" + oneLine(a.time) + "] " + oneLine(a.severity) + ": " + oneLine(a.message)
        );
      });
    }
    L.push("");
    L.push("### \u76F4\u8FD1\u30B3\u30F3\u30BD\u30FC\u30EB\u30ED\u30B0\uFF08\u6700\u65B0" + REPORT_CONSOLE_LINES + "\u4EF6\uFF09");
    L.push("");
    if (logHistory.length === 0) {
      addBlock("text", ["(\u306A\u3057)"]);
    } else {
      addBlock(
        "text",
        logHistory.slice(-REPORT_CONSOLE_LINES).map(function(line) {
          return truncate(maskString(line), REPORT_LINE_MAX_CHARS);
        })
      );
    }
    L.push("### \u6A5F\u68B0\u53EF\u8AAD\u30C7\u30FC\u30BF (JSON)");
    L.push("");
    addBlock("json", JSON.stringify(data, null, 2).split("\n"));
    return L.join("\n");
  }
  function fallbackDownload(text, filename) {
    try {
      const blob = new Blob([text], {
        type: "text/plain;charset=utf-8"
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      appendToPage(a);
      a.click();
      setTimeout(function() {
        URL.revokeObjectURL(url);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 1e3);
      return true;
    } catch (e) {
      return false;
    }
  }
  function downloadText(text, filename) {
    let settled = false;
    let blobUrl = null;
    let cleanupTimer = null;
    function cleanup() {
      if (cleanupTimer) {
        clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch (e) {
        }
        blobUrl = null;
      }
    }
    function fail(err) {
      if (settled) return;
      settled = true;
      cleanup();
      const ok = fallbackDownload(text, filename);
      if (ok) {
        pushAlert("warn", "\u30D5\u30A9\u30FC\u30EB\u30D0\u30C3\u30AF\u3067\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3057\u307E\u3057\u305F");
      } else {
        pushAlert("error", "\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u306B\u5931\u6557\u3057\u307E\u3057\u305F");
      }
      debugLog("download error", err);
    }
    if (typeof GM_download !== "function") {
      fail("GM_download is unavailable");
      return;
    }
    try {
      const blob = new Blob([text], {
        type: "text/plain;charset=utf-8"
      });
      blobUrl = URL.createObjectURL(blob);
      GM_download({
        url: blobUrl,
        name: filename,
        onload: function() {
          if (settled) return;
          settled = true;
          cleanup();
        },
        onerror: function(err) {
          fail(err);
        },
        ontimeout: function() {
          fail("GM_download timeout");
        }
      });
      cleanupTimer = setTimeout(cleanup, 6e4);
    } catch (e) {
      fail(e);
    }
  }
  function setupLogExporter() {
    const btn = document.createElement("button");
    btn.textContent = "\u{1F4BE} \u30ED\u30B0\u51FA\u529B";
    btn.style.cssText = TOOL_BUTTON_STYLE + "top:10px;";
    btn.onclick = function() {
      ensureRestored();
      if (logHistory.length === 0) {
        pushAlert("info", "\u51FA\u529B\u3059\u308B\u30ED\u30B0\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
        return;
      }
      downloadText(
        logHistory.map(function(line) {
          return maskString(line);
        }).join("\n"),
        "console_logs_" + Date.now() + ".txt"
      );
    };
    appendToUi(btn);
  }
  function makeToolButton(label, topPx, handler) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.style.cssText = TOOL_BUTTON_STYLE + "top:" + topPx + "px;";
    btn.onclick = handler;
    return btn;
  }
  function setupDiagnosisButtons() {
    if (ENABLE_WATCH_MODE) {
      appendToUi(makeToolButton("\u{1FA7A} \u8A3A\u65AD", 60, runManualHealthCheck));
    }
    if (ENABLE_AI_REPORT) {
      appendToUi(makeToolButton("\u{1F916} AI\u30EC\u30DD\u30FC\u30C8", 110, exportAiReport));
    }
    if (persistenceActive()) {
      appendToUi(makeToolButton("\u{1F5D1} \u30AF\u30EA\u30A2", 160, clearPersistedData));
    }
  }
  function exportAiReport() {
    fetchServiceWorkerRegistrations().then(function(swRegs) {
      const text = buildAiReport(swRegs);
      downloadText(text, "browser_report_" + Date.now() + ".md");
      pushAlert("info", "AI\u30EC\u30DD\u30FC\u30C8\u3092\u751F\u6210\u3057\u307E\u3057\u305F");
    });
  }
  function initDevTools() {
    if (!ENABLE_ERUDA) return;
    if (erudaInitialized) return;
    if (typeof eruda !== "undefined" && eruda.init) {
      try {
        eruda.init();
        erudaInitialized = true;
      } catch (e) {
        pushAlert("error", "Eruda\u521D\u671F\u5316\u306B\u5931\u6557\u3057\u307E\u3057\u305F");
      }
    } else {
      pushAlert("warn", "Eruda\u304C\u672A\u8AAD\u307F\u8FBC\u307F\u306E\u305F\u3081\u7121\u52B9\u3067\u3059");
    }
  }
  function persistNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    persistState();
  }
  initSession();
  recordPageTransition(false);
  if (ENABLE_LOG_EXPORT || ENABLE_WATCH_MODE) {
    hookConsole("log", originalLog);
    hookConsole("error", originalError);
    hookConsole("warn", originalWarn);
    hookConsole("info", originalInfo);
    hookConsole("debug", originalDebug);
  }
  setupHistoryTracking();
  if (ENABLE_WATCH_MODE) {
    setupLongTaskObserver();
  }
  onReady(function() {
    if (ENABLE_LOG_EXPORT) setupLogExporter();
    if (ENABLE_WATCH_MODE || ENABLE_AI_REPORT) {
      setupDiagnosisButtons();
    }
    initDevTools();
    checkInjectionMode();
    scheduleRestore();
    if (ENABLE_WATCH_MODE) {
      setTimeout(runAutoHealthCheck, 15e3);
    }
  });
  window.addEventListener("pagehide", persistNow);
  window.addEventListener("visibilitychange", function() {
    if (document.visibilityState === "hidden") persistNow();
  });
})();
