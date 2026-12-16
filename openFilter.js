// ==UserScript==
// @name         Open Filter
// @namespace    open-filter
// @version      3.9.3
// @updateURL    https://gist.githubusercontent.com/Seduce0068/8f7ecc7cd0c8728250880f29928eb35f/raw/openFilter.user.js
// @downloadURL  https://gist.githubusercontent.com/Seduce0068/8f7ecc7cd0c8728250880f29928eb35f/raw/openFilter.user.js
// @description  任意のサイトで使える汎用コンテンツフィルター。ページごとにルールを保存し、要素選択・テキスト/属性/正規表現/子要素数/CSSで非表示にします。
// @author       opencode
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @connect      api.github.com
// @connect      gist.githubusercontent.com
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-end
// ==/UserScript==

(function() {
  "use strict";
  const VERSION = "3.9.3";
  const SCHEMA_VERSION = 3;
  const STORAGE_KEY = "open_filter_state_v3";
  const SYNC_TOKEN_KEY = "open_filter_gist_token";
  const SYNC_GAS_KEY = "open_filter_gas_key";
  const SECRET_KEYS = [SYNC_TOKEN_KEY, SYNC_GAS_KEY];
  const BACKUP_LATEST_KEY = "open_filter_backup_latest";
  const BACKUP_PREVIOUS_KEY = "open_filter_backup_previous";
  const HOST_ID = "open-filter-root";
  const PICKER_ID = "open-filter-picker";
  const HIDDEN_CLASS = "open-filter-hidden";
  const CSS_CLASS_PREFIX = "open-filter-css-";
  const MAX_TARGETS = 5e3;
  const MAX_TEXT = 4e3;
  const MAX_PATTERN = 500;
  const MAX_PATTERNS = 50;
  const MAX_SITES = 300;
  const MAX_RULES_PER_SITE = 500;
  const MAX_QUARANTINE = 100;
  const MAX_QUARANTINE_BYTES = 2e4;
  const MAX_PROTECTED_SITES = 100;
  const IS_TOP_FRAME = window.top === window.self;
  const RUNTIME_VERSION = (() => {
    try {
      if (typeof GM_info !== "undefined" && GM_info && GM_info.script && GM_info.script.version) {
        return String(GM_info.script.version);
      }
    } catch (error) {
    }
    return VERSION;
  })();
  const store = {
    get(key, fallback) {
      try {
        if (typeof GM_getValue === "function") {
          const value2 = GM_getValue(key, null);
          return value2 == null ? fallback : value2;
        }
        if (SECRET_KEYS.includes(key)) return fallback;
        const value = localStorage.getItem(key);
        return value == null ? fallback : value;
      } catch (error) {
        return fallback;
      }
    },
    read(key) {
      try {
        if (typeof GM_getValue === "function") {
          return { ok: true, value: GM_getValue(key, null) };
        }
        if (SECRET_KEYS.includes(key)) {
          return { ok: false, error: new Error("secret keys require GM storage") };
        }
        return { ok: true, value: localStorage.getItem(key) };
      } catch (error) {
        return { ok: false, error };
      }
    },
    set(key, value) {
      try {
        if (typeof GM_setValue === "function") {
          GM_setValue(key, value);
          return true;
        }
        if (SECRET_KEYS.includes(key)) {
          console.warn("[Open Filter] secret keys require GM storage");
          return false;
        }
        localStorage.setItem(key, value);
        return true;
      } catch (error) {
        console.warn("[Open Filter] \u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
        return false;
      }
    },
    addStyle(css) {
      try {
        if (typeof GM_addStyle === "function") {
          const element = GM_addStyle(css);
          if (element && element.nodeType === 1) return element;
        }
      } catch (error) {
        console.warn("[Open Filter] CSS\u306E\u6CE8\u5165\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      }
      return null;
    }
  };
  let loadedCorrupt = false;
  let storageBlocked = false;
  let storageBlockedReason = "";
  let storageBlockedNotified = false;
  let state = loadState();
  function newRuleId() {
    return "uf_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }
  function createDefaultState() {
    return {
      version: SCHEMA_VERSION,
      globalEnabled: true,
      sites: /* @__PURE__ */ Object.create(null),
      ui: { showInFrames: false, hideTrigger: false, protectedSites: [] },
      sync: {
        enabled: false,
        provider: "gist",
        gistId: "",
        gasUrl: "",
        // 共有キーを URL へ埋め込まないため POST 固定。
        gasTransport: "post",
        autoUpload: true,
        autoDownload: true,
        dirty: false,
        lastSyncAt: ""
      }
    };
  }
  function normalizeState(raw) {
    const out = createDefaultState();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    if (raw.globalEnabled === false) out.globalEnabled = false;
    if (raw.ui && raw.ui.showInFrames === true) out.ui.showInFrames = true;
    if (raw.ui && raw.ui.hideTrigger === true) out.ui.hideTrigger = true;
    if (raw.ui && Array.isArray(raw.ui.protectedSites)) {
      out.ui.protectedSites = normalizeProtectedSites(raw.ui.protectedSites);
    }
    if (raw.sync && typeof raw.sync === "object") {
      out.sync.enabled = raw.sync.enabled === true;
      out.sync.provider = raw.sync.provider === "gas" ? "gas" : "gist";
      out.sync.gistId = String(raw.sync.gistId || "").slice(0, 100);
      out.sync.gasUrl = String(raw.sync.gasUrl || "").slice(0, 1e3);
      out.sync.gasTransport = "post";
      out.sync.autoUpload = raw.sync.autoUpload !== false;
      out.sync.autoDownload = raw.sync.autoDownload !== false;
      out.sync.dirty = raw.sync.dirty === true;
      out.sync.lastSyncAt = String(raw.sync.lastSyncAt || "").slice(0, 40);
    }
    if (raw.sites && typeof raw.sites === "object" && !Array.isArray(raw.sites)) {
      let siteCount = 0;
      for (const [host, profile] of Object.entries(raw.sites)) {
        if (siteCount >= MAX_SITES) break;
        if (!host || !profile || typeof profile !== "object") continue;
        out.sites[host] = normalizeProfile(profile);
        siteCount++;
      }
    }
    return out;
  }
  function normalizeProtectedHost(value) {
    let host = String(value || "").trim().toLowerCase();
    if (!host || host.length > 253) return "";
    const wildcard = host.startsWith("*.");
    if (wildcard) host = host.slice(2);
    if (!/^[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(host)) return "";
    if (host.startsWith(".") || host.endsWith(".") || host.includes("..")) return "";
    return wildcard ? "*." + host : host;
  }
  function normalizeProtectedSites(list) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const value of list) {
      if (out.length >= MAX_PROTECTED_SITES) break;
      const host = normalizeProtectedHost(value);
      if (!host || seen.has(host)) continue;
      seen.add(host);
      out.push(host);
    }
    return out;
  }
  function hostMatchesProtectedPattern(host, pattern) {
    if (!host || !pattern) return false;
    const target = String(host).toLowerCase();
    const rule = String(pattern).toLowerCase();
    if (rule.startsWith("*.")) {
      const suffix = rule.slice(1);
      return target === rule.slice(2) || target.endsWith(suffix);
    }
    return target === rule;
  }
  function isCurrentHostProtected() {
    const host = location.host;
    const hostname = location.hostname;
    if (!host && !hostname) return false;
    const list = state.ui && Array.isArray(state.ui.protectedSites) ? state.ui.protectedSites : [];
    return list.some((pattern) => hostMatchesProtectedPattern(host, pattern) || hostMatchesProtectedPattern(hostname, pattern));
  }
  function removeProtectedPatternsForCurrentHost() {
    const host = location.host;
    const hostname = location.hostname;
    state.ui.protectedSites = state.ui.protectedSites.filter((pattern) => {
      return !(hostMatchesProtectedPattern(host, pattern) || hostMatchesProtectedPattern(hostname, pattern));
    });
  }
  function normalizeProfile(profile) {
    const out = { enabled: profile.enabled !== false, rules: [], invalid: [] };
    if (!Array.isArray(profile.rules)) return out;
    const seen = /* @__PURE__ */ new Set();
    for (const rawRule of profile.rules) {
      if (out.rules.length >= MAX_RULES_PER_SITE) {
        addQuarantined(out, rawRule, "\u4E0A\u9650\u8D85\u904E");
        continue;
      }
      const rule = normalizeRule(rawRule);
      if (!rule) {
        addQuarantined(out, rawRule, "\u4E0D\u6B63\u306A\u30EB\u30FC\u30EB");
        continue;
      }
      while (seen.has(rule.id)) rule.id = newRuleId();
      seen.add(rule.id);
      out.rules.push(rule);
    }
    if (Array.isArray(profile.invalid)) {
      for (const entry of profile.invalid) addQuarantined(out, entry, "\u5FA9\u65E7\u5F85\u3061");
    }
    return out;
  }
  function addQuarantined(profile, rawRule, reason) {
    if (!profile || !Array.isArray(profile.invalid)) return;
    if (profile.invalid.length >= MAX_QUARANTINE) return;
    if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) return;
    let entry;
    try {
      const json = JSON.stringify(rawRule);
      if (json.length > MAX_QUARANTINE_BYTES) {
        entry = {
          id: String(rawRule.id || "").slice(0, 120),
          selector: String(rawRule.selector || "").slice(0, 200),
          reason: reason + "\uFF08\u30B5\u30A4\u30BA\u8D85\u904E\u306E\u305F\u3081\u8981\u7D04\uFF09"
        };
      } else {
        entry = Object.assign(/* @__PURE__ */ Object.create(null), rawRule, { reason: String(rawRule.reason || reason) });
      }
    } catch (error) {
      return;
    }
    profile.invalid.push(entry);
  }
  function normalizeRule(raw) {
    if (!raw || typeof raw !== "object") return null;
    const selector = String(raw.selector || "").trim();
    if (!selector || selector.length > 1e3) return null;
    try {
      document.querySelectorAll(selector);
    } catch (error) {
      return null;
    }
    const probe = raw.probe && typeof raw.probe === "object" ? raw.probe : {};
    const probeSelector = String(probe.selector || "");
    if (probeSelector.length > 1e3) return null;
    if (probeSelector) {
      try {
        document.createElement("div").querySelectorAll(probeSelector);
      } catch (error) {
        return null;
      }
    }
    const match = raw.match && typeof raw.match === "object" ? raw.match : {};
    const action = raw.action && typeof raw.action === "object" ? raw.action : {};
    const actionType = ["hide", "remove", "css"].includes(action.type) ? action.type : "hide";
    const actionCss = String(action.css || "");
    if (actionCss.length > 4e3) return null;
    if (actionType === "css" && (actionCss.includes("{") || actionCss.includes("}"))) return null;
    if (actionType === "css" && /\burl\s*\(|@import|expression\s*\(/i.test(actionCss)) return null;
    const probeType = ["none", "text", "attr"].includes(probe.type) ? probe.type : "none";
    const matchType = ["contains", "regex", "count"].includes(match.type) ? match.type : "contains";
    return {
      id: String(raw.id || newRuleId()).replace(/[^a-zA-Z0-9_-]/g, "") || newRuleId(),
      name: String(raw.name || "").slice(0, 120),
      enabled: raw.enabled !== false,
      selector,
      pagePattern: String(raw.pagePattern || "").slice(0, 500),
      probe: {
        selector: probeSelector,
        type: probeType,
        attr: String(probe.attr || "").slice(0, 120)
      },
      match: {
        type: matchType,
        values: Array.isArray(match.values) ? match.values.map((value) => String(value).slice(0, MAX_PATTERN)).slice(0, MAX_PATTERNS) : [],
        ignoreCase: match.ignoreCase !== false,
        op: [">=", "<=", "==", ">", "<"].includes(match.op) ? match.op : ">=",
        count: Number.isFinite(Number(match.count)) ? Number(match.count) : 0
      },
      action: {
        type: actionType,
        css: actionCss
      }
    };
  }
  function loadState() {
    const read = store.read(STORAGE_KEY);
    if (!read.ok) {
      blockStorage("\u8A2D\u5B9A\u306E\u8AAD\u307F\u8FBC\u307F\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001");
      return createDefaultState();
    }
    const raw = read.value;
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        console.warn("[Open Filter] \u8A2D\u5B9A\u306E\u8AAD\u307F\u8FBC\u307F\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
        try {
          store.set(STORAGE_KEY + "_corrupt_" + Date.now(), String(raw));
        } catch (backupError) {
          console.warn("[Open Filter] \u7834\u640D\u8A2D\u5B9A\u306E\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u307E\u3057\u305F", backupError);
        }
        loadedCorrupt = true;
        parsed = null;
      }
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const version = Number(parsed.version);
      if (Number.isFinite(version) && version > SCHEMA_VERSION) {
        blockStorage("\u3053\u306E\u30B9\u30AF\u30EA\u30D7\u30C8\u3088\u308A\u65B0\u3057\u3044\u30D0\u30FC\u30B8\u30E7\u30F3\u306E\u8A2D\u5B9A\u30C7\u30FC\u30BF\u3092\u691C\u51FA\u3057\u305F\u305F\u3081\u3001");
      }
    }
    return normalizeState(parsed);
  }
  function blockStorage(reason) {
    storageBlocked = true;
    if (reason) storageBlockedReason = reason;
    console.warn("[Open Filter] " + storageBlockedReason + "\u8A2D\u5B9A\u306E\u4FDD\u5B58\u3092\u505C\u6B62\u3057\u307E\u3059\u3002");
  }
  function notifyStorageBlocked() {
    if (storageBlockedNotified) return;
    storageBlockedNotified = true;
    const message = "Open Filter: " + (storageBlockedReason || "\u8A2D\u5B9A\u30C7\u30FC\u30BF\u3092\u4FDD\u8B77\u3059\u308B\u305F\u3081\u3001") + "\u8A2D\u5B9A\u306E\u4FDD\u5B58\u3092\u505C\u6B62\u3057\u3066\u3044\u307E\u3059\u3002\u30DA\u30FC\u30B8\u3092\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304B\u3089\u64CD\u4F5C\u3057\u3066\u304F\u3060\u3055\u3044\u3002";
    try {
      alert(message);
    } catch (error) {
      console.warn(message);
    }
  }
  function saveState(options = {}) {
    if (storageBlocked) {
      notifyStorageBlocked();
      return false;
    }
    const skipSync = options.skipSync === true;
    if (!skipSync) state.sync.dirty = true;
    try {
      if (!store.set(STORAGE_KEY, JSON.stringify(state))) {
        notifySaveFailure();
        return false;
      }
    } catch (error) {
      console.warn("[Open Filter] \u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      notifySaveFailure();
      return false;
    }
    if (!skipSync) scheduleSyncUpload();
    return true;
  }
  function notifySaveFailure() {
    try {
      alert("Open Filter: \u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002\u30B9\u30C8\u30EC\u30FC\u30B8\u306E\u7A7A\u304D\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    } catch (error) {
      console.warn("[Open Filter] \u8A2D\u5B9A\u3092\u4FDD\u5B58\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F", error);
    }
  }
  function notifyCorruptOnce() {
    try {
      alert("Open Filter: \u8A2D\u5B9A\u30C7\u30FC\u30BF\u304C\u7834\u640D\u3057\u3066\u3044\u305F\u305F\u3081\u9000\u907F\u3057\u3001\u521D\u671F\u72B6\u614B\u3067\u8D77\u52D5\u3057\u307E\u3057\u305F\u3002");
    } catch (error) {
      console.warn("[Open Filter] \u8A2D\u5B9A\u30C7\u30FC\u30BF\u304C\u7834\u640D\u3057\u3066\u3044\u307E\u3057\u305F", error);
    }
  }
  function snapshotState() {
    try {
      return JSON.stringify(state);
    } catch (error) {
      return "";
    }
  }
  function restoreStateSnapshot(snapshot) {
    if (!snapshot) return false;
    try {
      state = normalizeState(JSON.parse(snapshot));
      return true;
    } catch (error) {
      console.warn("[Open Filter] \u5909\u66F4\u524D\u306E\u72B6\u614B\u3078\u623B\u305B\u307E\u305B\u3093\u3067\u3057\u305F", error);
      return false;
    }
  }
  function refreshAfterStateChange(options) {
    const opts = options || {};
    if (opts.refreshCss !== false) refreshPageCss();
    if (opts.apply !== false) applyAll();
    if (opts.sync !== false) syncObserver();
    if (opts.render !== false && uiRoot) renderAll();
  }
  function runStateChange(mutator, options = {}) {
    const snapshot = snapshotState();
    try {
      mutator();
    } catch (error) {
      console.warn("[Open Filter] \u8A2D\u5B9A\u306E\u5909\u66F4\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      restoreStateSnapshot(snapshot);
      refreshAfterStateChange({});
      return false;
    }
    if (!saveState({ skipSync: options.skipSync === true })) {
      restoreStateSnapshot(snapshot);
      refreshAfterStateChange({});
      return false;
    }
    refreshAfterStateChange(options);
    return true;
  }
  function createBackup(reason) {
    try {
      const previous = store.get(BACKUP_LATEST_KEY, "");
      if (typeof previous === "string" && previous) store.set(BACKUP_PREVIOUS_KEY, previous);
      const payload = JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        reason: String(reason || ""),
        state
      });
      return store.set(BACKUP_LATEST_KEY, payload);
    } catch (error) {
      console.warn("[Open Filter] \u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306E\u4F5C\u6210\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      return false;
    }
  }
  function readLatestBackup() {
    try {
      const raw = store.get(BACKUP_LATEST_KEY, "");
      if (typeof raw !== "string" || !raw) return null;
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || !data.state || typeof data.state !== "object") return null;
      return data;
    } catch (error) {
      return null;
    }
  }
  async function restoreLatestBackup() {
    const backup = readLatestBackup();
    if (!backup) {
      alert("Open Filter: \u5FA9\u5143\u3067\u304D\u308B\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
      return;
    }
    const backupVersion = Number(backup.state.version);
    if (Number.isFinite(backupVersion) && backupVersion > SCHEMA_VERSION) {
      alert("Open Filter: \u3053\u306E\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306F\u65B0\u3057\u3044\u30D0\u30FC\u30B8\u30E7\u30F3\u306E\u8A2D\u5B9A\u306E\u305F\u3081\u5FA9\u5143\u3067\u304D\u307E\u305B\u3093\u3002");
      return;
    }
    const when = formatDateTime(backup.at);
    const reason = backup.reason ? "\uFF08" + backup.reason + "\uFF09" : "";
    if (!await confirmAction("\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7 " + when + reason + " \u304B\u3089\u8A2D\u5B9A\u3092\u5FA9\u5143\u3057\u307E\u3059\u304B\uFF1F\n\u73FE\u5728\u306E\u8A2D\u5B9A\u306F\u4E0A\u66F8\u304D\u3055\u308C\u307E\u3059\u3002", { danger: true, okLabel: "\u5FA9\u5143" })) return;
    if (!createBackup("\u5FA9\u5143\u524D")) {
      alert("Open Filter: \u73FE\u5728\u306E\u8A2D\u5B9A\u306E\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u5FA9\u5143\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      return;
    }
    const previous = snapshotState();
    state = normalizeState(backup.state);
    if (!saveState({ skipSync: true })) {
      restoreStateSnapshot(previous);
      return;
    }
    refreshPageCss();
    applyAll();
    syncObserver();
    if (uiRoot) renderAll();
    alert("Open Filter: \u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u304B\u3089\u5FA9\u5143\u3057\u307E\u3057\u305F\uFF08\u30C8\u30FC\u30AF\u30F3/\u5171\u6709\u30AD\u30FC\u306F\u5FA9\u5143\u3055\u308C\u307E\u305B\u3093\uFF09\u3002");
  }
  function getSyncToken() {
    const value = store.get(SYNC_TOKEN_KEY, "");
    return typeof value === "string" ? value : "";
  }
  function setSyncToken(token) {
    store.set(SYNC_TOKEN_KEY, String(token || ""));
  }
  function getGasKey() {
    const value = store.get(SYNC_GAS_KEY, "");
    return typeof value === "string" ? value : "";
  }
  function setGasKey(key) {
    store.set(SYNC_GAS_KEY, String(key || ""));
  }
  function getSyncProvider() {
    return state.sync.provider === "gas" ? "gas" : "gist";
  }
  function getGasTransport() {
    return "post";
  }
  function syncReady() {
    if (getSyncProvider() === "gas") {
      return Boolean(String(state.sync.gasUrl || "").trim() && getGasKey());
    }
    return Boolean(getSyncToken());
  }
  function isValidGasUrl(value) {
    try {
      const url = new URL(String(value || "").trim());
      return url.protocol === "https:" && url.hostname === "script.google.com" && url.pathname.startsWith("/macros/");
    } catch (error) {
      return false;
    }
  }
  function isValidGistRawUrl(value) {
    try {
      const url = new URL(String(value || "").trim());
      return url.protocol === "https:" && url.hostname === "gist.githubusercontent.com";
    } catch (error) {
      return false;
    }
  }
  function isDestructiveRule(rule) {
    const type = rule && rule.action ? rule.action.type : "";
    return type === "remove" || type === "css";
  }
  function countDestructiveRules(sites) {
    let count = 0;
    for (const profile of Object.values(sites || {})) {
      if (!profile || !Array.isArray(profile.rules)) continue;
      for (const rule of profile.rules) {
        if (isDestructiveRule(rule)) count++;
      }
    }
    return count;
  }
  function validateRemoteState(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return "\u540C\u671F\u30C7\u30FC\u30BF\u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059\u3002";
    }
    const version = Number(data.version);
    if (Number.isFinite(version) && version > SCHEMA_VERSION) {
      return "\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u304C\u3053\u306E\u30B9\u30AF\u30EA\u30D7\u30C8\u3088\u308A\u65B0\u3057\u3044\u30D0\u30FC\u30B8\u30E7\u30F3\u3067\u3059\u3002";
    }
    if (!data.sites || typeof data.sites !== "object" || Array.isArray(data.sites)) {
      return "\u540C\u671F\u30C7\u30FC\u30BF\u306B sites \u304C\u3042\u308A\u307E\u305B\u3093\u3002";
    }
    if (Object.keys(data.sites).length > MAX_SITES) {
      return "\u540C\u671F\u30C7\u30FC\u30BF\u306E\u30B5\u30A4\u30C8\u6570\u304C\u4E0A\u9650\uFF08" + MAX_SITES + "\uFF09\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\u3002";
    }
    return "";
  }
  function normalizeGistId(value) {
    const text = String(value || "").trim();
    const match = text.match(/([0-9a-f]{20,})/i);
    return match ? match[1] : text;
  }
  function formatDateTime(value) {
    try {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value || "");
      return date.toLocaleString();
    } catch (error) {
      return String(value || "");
    }
  }
  function setSyncStatus(message, isError) {
    syncStatus = String(message || "");
    syncStatusIsError = isError === true;
    if (!uiRoot) return;
    const element = uiRoot.querySelector("#uf-sync-status");
    if (!element) return;
    element.textContent = syncStatus;
    element.classList.toggle("is-error", syncStatusIsError);
  }
  function githubRequest(method, url, body, token) {
    return new Promise((resolve, reject) => {
      const headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "OpenFilter/" + RUNTIME_VERSION
      };
      if (body) headers["Content-Type"] = "application/json";
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        data: body ? JSON.stringify(body) : void 0,
        timeout: 2e4,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            try {
              resolve(response.responseText ? JSON.parse(response.responseText) : null);
            } catch (error) {
              reject(new Error("GitHub API \u5FDC\u7B54\u306E\u89E3\u6790\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002"));
            }
            return;
          }
          let message = "GitHub API \u30A8\u30E9\u30FC (" + response.status + ")";
          try {
            const errorData = JSON.parse(response.responseText);
            if (errorData && errorData.message) message += ": " + errorData.message;
          } catch (error) {
          }
          reject(new Error(message));
        },
        onerror: () => reject(new Error("GitHub API \u3078\u306E\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002")),
        ontimeout: () => reject(new Error("GitHub API \u304C\u30BF\u30A4\u30E0\u30A2\u30A6\u30C8\u3057\u307E\u3057\u305F\u3002"))
      });
    });
  }
  function githubRequestText(url, token) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        headers: {
          "Authorization": "Bearer " + token,
          "User-Agent": "OpenFilter/" + RUNTIME_VERSION
        },
        timeout: 2e4,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            resolve(response.responseText);
            return;
          }
          reject(new Error("Gist \u30D5\u30A1\u30A4\u30EB\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F (" + response.status + ")"));
        },
        onerror: () => reject(new Error("Gist \u30D5\u30A1\u30A4\u30EB\u3078\u306E\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002")),
        ontimeout: () => reject(new Error("Gist \u30D5\u30A1\u30A4\u30EB\u306E\u53D6\u5F97\u304C\u30BF\u30A4\u30E0\u30A2\u30A6\u30C8\u3057\u307E\u3057\u305F\u3002"))
      });
    });
  }
  function gasRequest(method, content) {
    return new Promise((resolve, reject) => {
      const url = String(state.sync.gasUrl || "").trim();
      const key = getGasKey();
      if (!url) {
        reject(new Error("GAS \u306E Web \u30A2\u30D7\u30EA URL \u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002"));
        return;
      }
      if (!isValidGasUrl(url)) {
        reject(new Error("GAS \u306E URL \u306F https://script.google.com/macros/s/.../exec \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002"));
        return;
      }
      if (!key) {
        reject(new Error("GAS \u306E\u5171\u6709\u30AD\u30FC\u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002"));
        return;
      }
      const headers = {
        "User-Agent": "OpenFilter/" + RUNTIME_VERSION,
        "Content-Type": "text/plain;charset=UTF-8"
      };
      const data = JSON.stringify(method === "GET" ? { key, action: "fetch" } : { key, content });
      GM_xmlhttpRequest({
        method: "POST",
        url,
        headers,
        data,
        timeout: 2e4,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            try {
              const parsed = JSON.parse(response.responseText);
              if (parsed && parsed.error) {
                reject(new Error("GAS: " + parsed.error));
                return;
              }
              resolve(parsed);
            } catch (error) {
              reject(new Error("GAS \u306E\u5FDC\u7B54\u3092\u89E3\u6790\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002"));
            }
            return;
          }
          reject(new Error("GAS \u30A8\u30E9\u30FC (" + response.status + ")"));
        },
        onerror: () => reject(new Error("GAS \u3078\u306E\u63A5\u7D9A\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002")),
        ontimeout: () => reject(new Error("GAS \u304C\u30BF\u30A4\u30E0\u30A2\u30A6\u30C8\u3057\u307E\u3057\u305F\u3002"))
      });
    });
  }
  function buildSyncPayload(syncedAt) {
    return {
      version: SCHEMA_VERSION,
      globalEnabled: state.globalEnabled,
      sites: state.sites,
      ui: {
        showInFrames: state.ui.showInFrames
      },
      sync: {
        enabled: state.sync.enabled,
        provider: getSyncProvider(),
        gistId: state.sync.gistId,
        gasUrl: state.sync.gasUrl,
        gasTransport: state.sync.gasTransport,
        autoUpload: state.sync.autoUpload,
        autoDownload: state.sync.autoDownload
      },
      syncedAt: syncedAt || (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  async function fetchRemotePayload() {
    const provider = getSyncProvider();
    if (provider === "gas") {
      return gasRequest("GET");
    }
    const token = getSyncToken();
    const gistId = normalizeGistId(state.sync.gistId);
    if (!gistId) throw new Error("Gist ID \u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    const gist = await githubRequest("GET", "https://api.github.com/gists/" + encodeURIComponent(gistId), null, token);
    const file = gist.files && gist.files["open-filter.json"];
    if (!file) throw new Error("Gist \u306B open-filter.json \u304C\u3042\u308A\u307E\u305B\u3093\u3002");
    let content = file.content;
    if (file.truncated && file.raw_url) {
      if (!isValidGistRawUrl(file.raw_url)) {
        throw new Error("Gist \u306E raw URL \u304C\u4E0D\u6B63\u306A\u305F\u3081\u53D6\u5F97\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      }
      content = await githubRequestText(file.raw_url, token);
    }
    try {
      return JSON.parse(content);
    } catch (error) {
      throw new Error("\u540C\u671F\u30C7\u30FC\u30BF\u306E JSON \u304C\u4E0D\u6B63\u3067\u3059\u3002");
    }
  }
  function hasRemoteConflict(remote) {
    if (!remote || typeof remote !== "object") return false;
    if (!remote.sites || typeof remote.sites !== "object") return false;
    const remoteSyncedAt = typeof remote.syncedAt === "string" ? remote.syncedAt : "";
    if (!state.sync.lastSyncAt) return true;
    if (!remoteSyncedAt) return true;
    return remoteSyncedAt > state.sync.lastSyncAt;
  }
  async function checkRemoteConflict() {
    const provider = getSyncProvider();
    if (provider === "gist" && !normalizeGistId(state.sync.gistId)) return null;
    let remote;
    try {
      remote = await fetchRemotePayload();
    } catch (error) {
      if (/open-filter\.json/.test(String(error && error.message))) return null;
      throw error;
    }
    if (!hasRemoteConflict(remote)) return null;
    return { remoteSyncedAt: typeof remote.syncedAt === "string" ? remote.syncedAt : "" };
  }
  async function syncUpload(options = {}) {
    if (typeof GM_xmlhttpRequest !== "function") {
      throw new Error("GM_xmlhttpRequest \u304C\u5229\u7528\u3067\u304D\u307E\u305B\u3093\u3002");
    }
    if (syncBusy) throw new Error("\u5225\u306E\u540C\u671F\u51E6\u7406\u304C\u5B9F\u884C\u4E2D\u3067\u3059\u3002");
    const force = options.force === true;
    if (storageBlocked) {
      throw new Error("\u8A2D\u5B9A\u306E\u4FDD\u5B58\u304C\u505C\u6B62\u4E2D\u306E\u305F\u3081\u3001\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
    }
    const provider = getSyncProvider();
    if (provider === "gist" && !getSyncToken()) {
      throw new Error("GitHub \u30C8\u30FC\u30AF\u30F3\u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    }
    if (provider === "gas") {
      if (!String(state.sync.gasUrl || "").trim()) {
        throw new Error("GAS \u306E Web \u30A2\u30D7\u30EA URL \u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
      }
      if (!getGasKey()) throw new Error("GAS \u306E\u5171\u6709\u30AD\u30FC\u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    }
    syncBusy = true;
    try {
      if (!force) {
        const conflict = await checkRemoteConflict();
        if (conflict) {
          return { conflict: true, remoteSyncedAt: conflict.remoteSyncedAt };
        }
      }
      const syncedAt = (/* @__PURE__ */ new Date()).toISOString();
      const payload = buildSyncPayload(syncedAt);
      const content = JSON.stringify(payload, null, 2);
      let result;
      if (provider === "gas") {
        await gasRequest("POST", content);
        const current = JSON.stringify(buildSyncPayload(syncedAt), null, 2);
        if (current === content) state.sync.dirty = false;
        result = { provider, at: syncedAt };
      } else {
        const token = getSyncToken();
        state.sync.gistId = normalizeGistId(state.sync.gistId);
        let gistId = state.sync.gistId;
        let created = false;
        if (!gistId) {
          const response = await githubRequest("POST", "https://api.github.com/gists", {
            description: "Open Filter settings",
            public: false,
            files: { "open-filter.json": { content } }
          }, token);
          gistId = response.id;
          state.sync.gistId = gistId;
          created = true;
        } else {
          await githubRequest("PATCH", "https://api.github.com/gists/" + encodeURIComponent(gistId), {
            files: { "open-filter.json": { content } }
          }, token);
        }
        if (created) {
          state.sync.dirty = false;
        } else {
          const current = JSON.stringify(buildSyncPayload(syncedAt), null, 2);
          if (current === content) state.sync.dirty = false;
        }
        result = { provider, gistId, at: syncedAt, created };
      }
      state.sync.lastSyncAt = syncedAt;
      saveState({ skipSync: true });
      scheduleSyncPoll();
      if (uiRoot) {
        if (provider === "gist" && result.gistId) {
          const gistInput = uiRoot.querySelector("#uf-gist-id");
          if (gistInput) gistInput.value = result.gistId;
        }
        renderDataTab();
      }
      return result;
    } finally {
      syncBusy = false;
    }
  }
  async function syncDownload(options = {}) {
    if (typeof GM_xmlhttpRequest !== "function") {
      throw new Error("GM_xmlhttpRequest \u304C\u5229\u7528\u3067\u304D\u307E\u305B\u3093\u3002");
    }
    if (syncBusy) throw new Error("\u5225\u306E\u540C\u671F\u51E6\u7406\u304C\u5B9F\u884C\u4E2D\u3067\u3059\u3002");
    const silent = options.silent === true;
    const force = options.force === true;
    const provider = getSyncProvider();
    if (provider === "gist" && !getSyncToken()) {
      throw new Error("GitHub \u30C8\u30FC\u30AF\u30F3\u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    }
    if (provider === "gas") {
      if (!String(state.sync.gasUrl || "").trim()) {
        throw new Error("GAS \u306E Web \u30A2\u30D7\u30EA URL \u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
      }
      if (!getGasKey()) throw new Error("GAS \u306E\u5171\u6709\u30AD\u30FC\u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    }
    if (provider === "gist") {
      state.sync.gistId = normalizeGistId(state.sync.gistId);
      if (!state.sync.gistId) throw new Error("Gist ID \u304C\u8A2D\u5B9A\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002");
    }
    if (state.sync.dirty && !force) {
      if (silent) return { skipped: true, reason: "dirty" };
      if (!await confirmAction("\u30ED\u30FC\u30AB\u30EB\u306B\u672A\u540C\u671F\u306E\u5909\u66F4\u304C\u3042\u308A\u307E\u3059\u3002\u30EA\u30E2\u30FC\u30C8\u306E\u5185\u5BB9\u3067\u4E0A\u66F8\u304D\u3057\u307E\u3059\u304B\uFF1F", { danger: true, okLabel: "\u4E0A\u66F8\u304D" })) {
        return { canceled: true };
      }
    }
    const startedSnapshot = snapshotState();
    syncBusy = true;
    try {
      const data = await fetchRemotePayload();
      const validationError = validateRemoteState(data);
      if (validationError) {
        throw new Error(validationError);
      }
      if (!force && state.sync.lastSyncAt && data.syncedAt && data.syncedAt <= state.sync.lastSyncAt) {
        return { skipped: true, reason: "up-to-date" };
      }
      const remoteSites = Object.keys(data.sites).length;
      const localSites = Object.keys(state.sites).length;
      const countRules = (sites) => Object.values(sites || {}).reduce((total, profile) => {
        return total + (profile && Array.isArray(profile.rules) ? profile.rules.length : 0);
      }, 0);
      const localRules = countRules(state.sites);
      const normalized = normalizeState(data);
      const normalizedRules = countRules(normalized.sites);
      if ((remoteSites === 0 || normalizedRules === 0) && (localSites > 0 || localRules > 0)) {
        if (silent) return { skipped: true, reason: "empty-remote" };
        if (!await confirmAction("\u30EA\u30E2\u30FC\u30C8\u306E\u8A2D\u5B9A\u304C\u7A7A\u3067\u3059\u3002\u30ED\u30FC\u30AB\u30EB\u306E\u8A2D\u5B9A\u3092\u7A7A\u306B\u3057\u307E\u3059\u304B\uFF1F", { danger: true, okLabel: "\u7A7A\u306B\u3059\u308B" })) {
          return { canceled: true };
        }
      }
      const destructiveCount = countDestructiveRules(normalized.sites);
      if (destructiveCount > 0) {
        if (silent) return { skipped: true, reason: "destructive", destructiveCount };
        if (!await confirmAction(
          "\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u306B\u524A\u9664/CSS\u5909\u66F4\u30EB\u30FC\u30EB\u304C " + destructiveCount + " \u4EF6\u542B\u307E\u308C\u3066\u3044\u307E\u3059\u3002\u9069\u7528\u3057\u307E\u3059\u304B\uFF1F\n\u9069\u7528\u524D\u306B\u73FE\u5728\u306E\u8A2D\u5B9A\u3092\u81EA\u52D5\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u3057\u307E\u3059\u3002",
          { danger: true, okLabel: "\u9069\u7528" }
        )) {
          return { canceled: true };
        }
      }
      if (snapshotState() !== startedSnapshot) {
        if (silent) return { skipped: true, reason: "changed-during-download" };
        if (!await confirmAction("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u4E2D\u306B\u30ED\u30FC\u30AB\u30EB\u8A2D\u5B9A\u304C\u5909\u66F4\u3055\u308C\u307E\u3057\u305F\u3002\u30EA\u30E2\u30FC\u30C8\u306E\u5185\u5BB9\u3067\u4E0A\u66F8\u304D\u3057\u307E\u3059\u304B\uFF1F", { danger: true, okLabel: "\u4E0A\u66F8\u304D" })) {
          return { canceled: true };
        }
      }
      normalized.ui.protectedSites = state.ui.protectedSites.slice();
      normalized.ui.hideTrigger = state.ui.hideTrigger;
      normalized.sync = {
        enabled: state.sync.enabled,
        provider,
        gistId: state.sync.gistId,
        gasUrl: state.sync.gasUrl,
        autoUpload: state.sync.autoUpload,
        autoDownload: state.sync.autoDownload,
        dirty: false,
        lastSyncAt: data.syncedAt || (/* @__PURE__ */ new Date()).toISOString()
      };
      if (!createBackup("\u540C\u671F\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9")) {
        throw new Error("\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u540C\u671F\u306E\u9069\u7528\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      }
      if (!runStateChange(() => {
        state = normalized;
      }, { skipSync: true })) {
        throw new Error("\u540C\u671F\u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002");
      }
      scheduleSyncPoll();
      return { applied: true, remoteSyncedAt: data.syncedAt };
    } finally {
      syncBusy = false;
    }
  }
  function scheduleSyncUpload() {
    if (!IS_TOP_FRAME) return;
    if (storageBlocked) return;
    if (!state.sync.enabled || !state.sync.autoUpload) return;
    if (!syncReady()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = 0;
      runAutoUpload();
    }, 5e3);
  }
  async function runAutoUpload() {
    if (syncBusy) {
      scheduleSyncUpload();
      return;
    }
    if (!state.sync.enabled || !state.sync.autoUpload) return;
    if (!syncReady()) return;
    try {
      const result = await syncUpload();
      if (result && result.conflict) {
        setSyncStatus("\u540C\u671F\u7AF6\u5408: \u30EA\u30E2\u30FC\u30C8\u306B\u65B0\u3057\u3044\u5909\u66F4\u304C\u3042\u308A\u307E\u3059\u3002\u624B\u52D5\u3067\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u307E\u305F\u306F\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3057\u3066\u304F\u3060\u3055\u3044\u3002", true);
        return;
      }
      setSyncStatus("\u81EA\u52D5\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u5B8C\u4E86");
    } catch (error) {
      setSyncStatus("\u81EA\u52D5\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u5931\u6557: " + error.message, true);
    }
  }
  function scheduleSyncPoll() {
    if (!IS_TOP_FRAME) return;
    if (!state.sync.enabled || !state.sync.autoDownload) return;
    if (!syncReady()) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(runSyncPoll, 5 * 60 * 1e3);
  }
  async function runSyncPoll() {
    pollTimer = 0;
    if (!IS_TOP_FRAME) return;
    if (!state.sync.enabled || !state.sync.autoDownload || !syncReady()) return;
    if (document.hidden) {
      scheduleSyncPoll();
      return;
    }
    if (!syncBusy) {
      try {
        const result = await syncDownload({ silent: true });
        if (result && result.applied) {
          setSyncStatus("\u30EA\u30E2\u30FC\u30C8\u306E\u5909\u66F4\u3092\u9069\u7528\u3057\u307E\u3057\u305F");
        } else if (result && result.skipped && result.reason === "destructive") {
          setSyncStatus("\u524A\u9664/CSS\u5909\u66F4\u30EB\u30FC\u30EB\u3092\u542B\u3080\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u306E\u305F\u3081\u81EA\u52D5\u9069\u7528\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F\u3002", true);
        } else if (result && result.skipped && result.reason === "changed-during-download") {
          setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u4E2D\u306B\u30ED\u30FC\u30AB\u30EB\u8A2D\u5B9A\u304C\u5909\u66F4\u3055\u308C\u305F\u305F\u3081\u81EA\u52D5\u9069\u7528\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F\u3002", true);
        }
      } catch (error) {
        setSyncStatus("\u5B9A\u671F\u540C\u671F\u306B\u5931\u6557: " + error.message, true);
      }
    }
    scheduleSyncPoll();
  }
  function initSync() {
    if (!IS_TOP_FRAME) return;
    if (storageBlocked) return;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (pollTimer) clearTimeout(pollTimer);
      runSyncPoll();
    });
    window.addEventListener("online", () => {
      if (document.hidden) return;
      if (pollTimer) clearTimeout(pollTimer);
      runSyncPoll();
    });
    if (!state.sync.enabled) return;
    if (!syncReady()) return;
    if (state.sync.dirty) {
      setSyncStatus("\u672A\u540C\u671F\u306E\u5909\u66F4\u304C\u3042\u308A\u307E\u3059\u3002\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u3057\u3066\u304F\u3060\u3055\u3044\u3002", true);
      return;
    }
    if (state.sync.autoDownload && (state.sync.gistId || state.sync.gasUrl)) {
      setTimeout(async () => {
        try {
          const result = await syncDownload({ silent: true });
          if (result && result.applied) {
            setSyncStatus("\u8D77\u52D5\u6642\u306B\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u3092\u9069\u7528\u3057\u307E\u3057\u305F");
          } else if (result && result.skipped && result.reason === "empty-remote") {
            setSyncStatus("\u7A7A\u306E\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F");
          } else if (result && result.skipped && result.reason === "destructive") {
            setSyncStatus("\u524A\u9664/CSS\u5909\u66F4\u30EB\u30FC\u30EB\u3092\u542B\u3080\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u306E\u305F\u3081\u81EA\u52D5\u9069\u7528\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F\u3002\u624B\u52D5\u3067\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3057\u3066\u304F\u3060\u3055\u3044\u3002", true);
          } else if (result && result.skipped && result.reason === "changed-during-download") {
            setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u4E2D\u306B\u30ED\u30FC\u30AB\u30EB\u8A2D\u5B9A\u304C\u5909\u66F4\u3055\u308C\u305F\u305F\u3081\u81EA\u52D5\u9069\u7528\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F\u3002", true);
          } else if (result && result.skipped && result.reason !== "up-to-date") {
            setSyncStatus("\u81EA\u52D5\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3092\u30B9\u30AD\u30C3\u30D7\u3057\u307E\u3057\u305F", true);
          }
        } catch (error) {
          setSyncStatus("\u81EA\u52D5\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u5931\u6557: " + error.message, true);
        }
      }, 1500);
    }
    scheduleSyncPoll();
  }
  function onSaveSyncSettings() {
    if (!uiRoot) return;
    const provider = uiRoot.querySelector("#uf-sync-provider").value === "gas" ? "gas" : "gist";
    const enabled = uiRoot.querySelector("#uf-sync-enabled").checked;
    const autoUpload = uiRoot.querySelector("#uf-sync-auto-upload").checked;
    const autoDownload = uiRoot.querySelector("#uf-sync-auto-download").checked;
    const tokenInput = uiRoot.querySelector("#uf-gist-token");
    const gistInput = uiRoot.querySelector("#uf-gist-id");
    const gasUrlInput = uiRoot.querySelector("#uf-gas-url");
    const gasTransportInput = uiRoot.querySelector("#uf-gas-transport");
    const keyInput = uiRoot.querySelector("#uf-gas-key");
    const token = tokenInput.value.trim();
    const gasKey = keyInput.value.trim();
    if (provider === "gas") {
      const gasUrl = gasUrlInput.value.trim();
      if (gasUrl && !isValidGasUrl(gasUrl)) {
        setSyncStatus("GAS URL \u306F https://script.google.com/macros/s/.../exec \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002", true);
        return;
      }
    }
    const snapshot = snapshotState();
    state.sync.provider = provider;
    state.sync.enabled = enabled;
    state.sync.autoUpload = autoUpload;
    state.sync.autoDownload = autoDownload;
    if (provider === "gist") {
      state.sync.gistId = normalizeGistId(gistInput.value);
    } else {
      state.sync.gasUrl = gasUrlInput.value.trim();
      state.sync.gasTransport = gasTransportInput && gasTransportInput.value === "post" ? "post" : "get";
    }
    if (!saveState({ skipSync: true })) {
      restoreStateSnapshot(snapshot);
      setSyncStatus("\u540C\u671F\u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002", true);
      return;
    }
    if (provider === "gist") {
      if (token) setSyncToken(token);
      tokenInput.value = "";
    } else {
      if (gasKey) setGasKey(gasKey);
      keyInput.value = "";
    }
    setSyncStatus("\u540C\u671F\u8A2D\u5B9A\u3092\u4FDD\u5B58\u3057\u307E\u3057\u305F");
    renderDataTab();
    scheduleSyncPoll();
  }
  function updateSyncProviderFields() {
    if (!uiRoot) return;
    const provider = uiRoot.querySelector("#uf-sync-provider").value;
    uiRoot.querySelector("#uf-gist-fields").hidden = provider !== "gist";
    uiRoot.querySelector("#uf-gas-fields").hidden = provider !== "gas";
  }
  async function onManualUpload() {
    if (syncBusy) return;
    setSyncStatus("\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u4E2D...");
    try {
      let result = await syncUpload();
      if (result && result.conflict) {
        const overwrite = await confirmAction(
          "\u30EA\u30E2\u30FC\u30C8\u306B\u65B0\u3057\u3044\u5909\u66F4\u304C\u3042\u308A\u307E\u3059\u3002\u30ED\u30FC\u30AB\u30EB\u306E\u5185\u5BB9\u3067\u4E0A\u66F8\u304D\u3057\u307E\u3059\u304B\uFF1F\n\uFF08\u5148\u306B\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3059\u308B\u3068\u30EA\u30E2\u30FC\u30C8\u306E\u5909\u66F4\u3092\u53D6\u308A\u8FBC\u3081\u307E\u3059\uFF09",
          { danger: true, okLabel: "\u4E0A\u66F8\u304D" }
        );
        if (!overwrite) {
          setSyncStatus("\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u3092\u30AD\u30E3\u30F3\u30BB\u30EB\u3057\u307E\u3057\u305F");
          return;
        }
        result = await syncUpload({ force: true });
      }
      setSyncStatus("\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u5B8C\u4E86: " + formatDateTime(result.at));
      renderDataTab();
    } catch (error) {
      setSyncStatus("\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u5931\u6557: " + error.message, true);
    }
  }
  async function onManualDownload() {
    if (syncBusy) return;
    if (state.sync.dirty && !await confirmAction("\u30ED\u30FC\u30AB\u30EB\u306B\u672A\u540C\u671F\u306E\u5909\u66F4\u304C\u3042\u308A\u307E\u3059\u3002\u30EA\u30E2\u30FC\u30C8\u306E\u5185\u5BB9\u3067\u4E0A\u66F8\u304D\u3057\u307E\u3059\u304B\uFF1F", { danger: true, okLabel: "\u4E0A\u66F8\u304D" })) {
      return;
    }
    setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u4E2D...");
    try {
      const result = await syncDownload({ force: true });
      if (result && result.applied) {
        setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u5B8C\u4E86");
        renderAll();
      } else if (result && result.canceled) {
        setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3092\u30AD\u30E3\u30F3\u30BB\u30EB\u3057\u307E\u3057\u305F");
      } else if (result && result.skipped) {
        if (result.reason === "changed-during-download") {
          setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u4E2D\u306B\u30ED\u30FC\u30AB\u30EB\u8A2D\u5B9A\u304C\u5909\u66F4\u3055\u308C\u305F\u305F\u3081\u4E2D\u6B62\u3057\u307E\u3057\u305F", true);
        } else {
          setSyncStatus("\u30EA\u30E2\u30FC\u30C8\u306B\u65B0\u3057\u3044\u5909\u66F4\u306F\u3042\u308A\u307E\u305B\u3093");
        }
      } else {
        setSyncStatus("\u30EA\u30E2\u30FC\u30C8\u306B\u65B0\u3057\u3044\u5909\u66F4\u306F\u3042\u308A\u307E\u305B\u3093");
      }
    } catch (error) {
      setSyncStatus("\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u5931\u6557: " + error.message, true);
    }
  }
  function getProfile(create) {
    const host = location.host;
    if (!host) return null;
    if (!state.sites[host]) {
      if (!create) return null;
      state.sites[host] = { enabled: true, rules: [], invalid: [] };
    }
    return state.sites[host];
  }
  function getActiveRules() {
    if (!state.globalEnabled) return [];
    if (isCurrentHostProtected()) return [];
    const profile = getProfile(false);
    if (!profile || !profile.enabled) return [];
    return profile.rules.filter((rule) => rule.enabled && rule.selector && pageMatches(rule));
  }
  function pageMatches(rule) {
    const pattern = String(rule.pagePattern || "").trim();
    if (!pattern) return true;
    return location.pathname.startsWith(pattern);
  }
  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
  function escapeCssIdent(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(String(value));
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => "\\" + char);
  }
  function isStableClass(name) {
    if (!name || name.length < 2 || name.length > 48) return false;
    if (/^\d/.test(name)) return false;
    if (/^(is-|has-|js-|active|open|selected|hover|focus|show|hidden|visible|disabled|loading)/i.test(name)) return false;
    if (/[0-9a-f]{8,}/i.test(name)) return false;
    if (/^(css|sc|jsx|emotion|svelte|astro|styled)-/i.test(name)) return false;
    if (/--/.test(name) && name.length > 20) return false;
    return true;
  }
  function safeCount(selector) {
    try {
      return document.querySelectorAll(selector).length;
    } catch (error) {
      return 0;
    }
  }
  function buildSelector(element) {
    if (!element || element.nodeType !== 1) return "";
    const attrNames = ["data-testid", "data-test", "data-cy", "data-qa", "data-component", "itemprop"];
    for (const attr of attrNames) {
      const value = element.getAttribute(attr);
      if (!value || value.length >= 80) continue;
      const selector = `[${attr}="${value.replace(/["\\]/g, "\\$&")}"]`;
      if (safeCount(selector) === 1) return selector;
    }
    if (element.id && isStableClass(element.id) && !/\d{3,}/.test(element.id)) {
      const idSelector = "#" + escapeCssIdent(element.id);
      if (safeCount(idSelector) === 1) return idSelector;
    }
    const parts = [];
    let current = element;
    let depth = 0;
    while (current && current.nodeType === 1 && depth < 7) {
      let part;
      if (current.id && isStableClass(current.id) && !/\d{3,}/.test(current.id)) {
        part = "#" + escapeCssIdent(current.id);
      } else {
        part = current.tagName.toLowerCase();
        const classes = Array.from(current.classList).filter(isStableClass).slice(0, 2);
        if (classes.length) part += "." + classes.map(escapeCssIdent).join(".");
        const parent = current.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
          if (sameTag.length > 1) {
            part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
          }
        }
      }
      parts.unshift(part);
      const candidate = parts.join(" > ");
      if (safeCount(candidate) === 1) return candidate;
      if (parts.length >= 6) break;
      current = current.parentElement;
      depth++;
    }
    return parts.join(" > ");
  }
  function buildRelativeSelector(ancestor, element) {
    if (!ancestor || !element || ancestor === element || !ancestor.contains(element)) return "";
    const parts = [];
    let current = element;
    let guard = 0;
    while (current && current !== ancestor && guard < 8) {
      let part;
      if (current.id && isStableClass(current.id) && !/\d{3,}/.test(current.id)) {
        part = "#" + escapeCssIdent(current.id);
      } else {
        part = current.tagName.toLowerCase();
        const classes = Array.from(current.classList).filter(isStableClass).slice(0, 1);
        if (classes.length) {
          part += "." + escapeCssIdent(classes[0]);
        } else {
          const parent = current.parentElement;
          if (parent) {
            const sameTag = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
            if (sameTag.length > 1) {
              part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
            }
          }
        }
      }
      parts.unshift(part);
      current = current.parentElement;
      guard++;
    }
    return parts.join(" > ");
  }
  function compileRegex(pattern, ignoreCase) {
    let source = String(pattern || "").trim();
    if (!source) return null;
    let flags = ignoreCase ? "i" : "";
    if (source.length > 2 && source.startsWith("/")) {
      const end = source.lastIndexOf("/");
      if (end > 0) {
        flags = source.slice(end + 1).replace(/[gy]/g, "");
        source = source.slice(1, end);
        if (ignoreCase && !flags.includes("i")) flags += "i";
      }
    }
    if (!source || source.length > MAX_PATTERN) return null;
    try {
      return new RegExp(source, flags);
    } catch (error) {
      return null;
    }
  }
  const regexCache = /* @__PURE__ */ new WeakMap();
  function getRegexes(rule) {
    const values = rule.match.values || [];
    const cacheKey = values.join("\n") + "|" + (rule.match.ignoreCase !== false);
    const cached = regexCache.get(rule);
    if (cached && cached.key === cacheKey) return cached.list;
    const list = values.map((pattern) => compileRegex(pattern, rule.match.ignoreCase !== false)).filter(Boolean);
    regexCache.set(rule, { key: cacheKey, list });
    return list;
  }
  function getProbeNodes(element, rule) {
    const selector = rule.probe && rule.probe.selector ? rule.probe.selector : "";
    if (!selector) return [element];
    try {
      return Array.from(element.querySelectorAll(selector));
    } catch (error) {
      return [];
    }
  }
  function getProbeStrings(element, rule) {
    const nodes = getProbeNodes(element, rule);
    if (rule.probe.type === "attr") {
      return nodes.map((node) => node.getAttribute(rule.probe.attr) || "");
    }
    return nodes.map((node) => normalizeText((node.textContent || "").slice(0, MAX_TEXT * 2)));
  }
  function ruleMatches(element, rule) {
    const match = rule.match || {};
    if (match.type === "count") {
      let count;
      if (rule.probe && rule.probe.selector) {
        try {
          count = element.querySelectorAll(rule.probe.selector).length;
        } catch (error) {
          count = 0;
        }
      } else {
        count = element.children.length;
      }
      const expected = Number(match.count);
      if (!Number.isFinite(expected)) return false;
      switch (match.op) {
        case ">=":
          return count >= expected;
        case "<=":
          return count <= expected;
        case "==":
          return count === expected;
        case ">":
          return count > expected;
        case "<":
          return count < expected;
        default:
          return false;
      }
    }
    if (!rule.probe || rule.probe.type === "none") return true;
    const values = getProbeStrings(element, rule).map((value) => value.slice(0, MAX_TEXT)).filter((value) => value.length > 0);
    if (!values.length) return false;
    const patterns = (match.values || []).map((value) => String(value).trim()).filter(Boolean).slice(0, MAX_PATTERNS);
    if (!patterns.length) return false;
    if (match.type === "regex") {
      const regexes = getRegexes(rule);
      return regexes.some((regex) => values.some((value) => {
        try {
          regex.lastIndex = 0;
          return regex.test(value);
        } catch (error) {
          return false;
        }
      }));
    }
    if (match.ignoreCase !== false) {
      const lowerValues = values.map((value) => value.toLowerCase());
      return patterns.some((pattern) => {
        const lowerPattern = pattern.toLowerCase();
        return lowerPattern.length > 0 && lowerValues.some((value) => value.includes(lowerPattern));
      });
    }
    return patterns.some((pattern) => values.some((value) => value.includes(pattern)));
  }
  const stats = { hidden: 0, styled: 0, removed: 0, capped: false };
  const appliedElements = /* @__PURE__ */ new Set();
  const savedHideDisplay = /* @__PURE__ */ new WeakMap();
  const selfMutationAt = /* @__PURE__ */ new WeakMap();
  let dynamicTimer = 0;
  let lastDynamicApply = 0;
  let dynamicPending = false;
  let pageStyleEl = null;
  let pageSheet = null;
  let lastPageCss = "";
  let observer = null;
  const MAX_PENDING = 2e3;
  const pendingNodes = /* @__PURE__ */ new Set();
  let needsFullApply = false;
  let flushScheduled = false;
  let flushRaf = 0;
  function cssClassFor(id) {
    return CSS_CLASS_PREFIX + String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  }
  function buildCombinedSelector(rules) {
    return rules.map((rule) => rule.selector).filter(Boolean).join(",");
  }
  function refreshPageCss() {
    const lines = ["." + HIDDEN_CLASS + "{display:none!important;}"];
    const profile = getProfile(false);
    if (state.globalEnabled && !isCurrentHostProtected() && profile && profile.enabled) {
      for (const rule of profile.rules) {
        if (!rule.enabled) continue;
        if (!rule.action || rule.action.type !== "css") continue;
        const css2 = String(rule.action.css || "").trim();
        if (!css2) continue;
        lines.push("." + cssClassFor(rule.id) + "{" + css2.replace(/<\/style/gi, "<\\/style") + "}");
      }
    }
    const css = lines.join("\n");
    const sheetActive = pageSheet && "adoptedStyleSheets" in document && document.adoptedStyleSheets.includes(pageSheet);
    const styleActive = pageStyleEl && pageStyleEl.isConnected;
    if (css === lastPageCss && (sheetActive || styleActive)) return;
    lastPageCss = css;
    try {
      if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in document) {
        if (!sheetActive) {
          pageSheet = new CSSStyleSheet();
          document.adoptedStyleSheets = document.adoptedStyleSheets.concat([pageSheet]);
        }
        pageSheet.replaceSync(css);
        return;
      }
    } catch (error) {
      console.warn("[Open Filter] adoptedStyleSheets \u3092\u5229\u7528\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F", error);
      pageSheet = null;
    }
    if (styleActive) {
      pageStyleEl.textContent = css;
      return;
    }
    pageStyleEl = store.addStyle(css);
    if (pageStyleEl) return;
    pageStyleEl = document.getElementById("open-filter-style");
    if (!pageStyleEl) {
      pageStyleEl = document.createElement("style");
      pageStyleEl.id = "open-filter-style";
      (document.head || document.documentElement).appendChild(pageStyleEl);
    }
    pageStyleEl.textContent = css;
  }
  function cleanupApplied() {
    for (const element of appliedElements) {
      if (!element || !element.isConnected) continue;
      selfMutationAt.set(element, Date.now());
      element.classList.remove(HIDDEN_CLASS);
      if (savedHideDisplay.has(element)) {
        const saved = savedHideDisplay.get(element);
        savedHideDisplay.delete(element);
        if (saved && saved.value) element.style.setProperty("display", saved.value, saved.priority || "");
        else element.style.removeProperty("display");
      }
      for (const className of Array.from(element.classList)) {
        if (className.startsWith(CSS_CLASS_PREFIX)) element.classList.remove(className);
      }
    }
    appliedElements.clear();
    stats.hidden = 0;
    stats.styled = 0;
    stats.removed = 0;
    stats.capped = false;
    pendingNodes.clear();
  }
  function applyToElement(element, rules) {
    if (!element || element.nodeType !== 1 || !element.isConnected) return;
    if (element === document.body || element === document.documentElement) return;
    if (element.id === HOST_ID || element.id === PICKER_ID) return;
    if (element.closest && (element.closest("#" + HOST_ID) || element.closest("#" + PICKER_ID))) return;
    if (appliedElements.has(element)) return;
    let matched = null;
    for (const rule of rules) {
      let hit = false;
      try {
        hit = element.matches(rule.selector) && ruleMatches(element, rule);
      } catch (error) {
        hit = false;
      }
      if (!hit) continue;
      if (!matched) matched = [];
      matched.push(rule);
    }
    if (!matched) return;
    if (matched.some((rule) => rule.action.type === "remove")) {
      element.remove();
      stats.removed++;
      return;
    }
    let hidden = false;
    for (const rule of matched) {
      if (rule.action.type === "hide") {
        if (!savedHideDisplay.has(element)) {
          savedHideDisplay.set(element, {
            value: element.style.getPropertyValue("display"),
            priority: element.style.getPropertyPriority("display")
          });
        }
        selfMutationAt.set(element, Date.now());
        element.classList.add(HIDDEN_CLASS);
        element.style.setProperty("display", "none", "important");
        hidden = true;
      } else if (rule.action.type === "css") {
        const className = cssClassFor(rule.id);
        if (!element.classList.contains(className)) {
          selfMutationAt.set(element, Date.now());
          element.classList.add(className);
          stats.styled++;
        }
      }
    }
    if (hidden) stats.hidden++;
    appliedElements.add(element);
  }
  function applyAll() {
    cleanupApplied();
    const rules = getActiveRules();
    if (!rules.length) {
      updateUiStats();
      return;
    }
    const combined = buildCombinedSelector(rules);
    if (!combined) {
      updateUiStats();
      return;
    }
    let candidates;
    try {
      candidates = document.querySelectorAll(combined);
    } catch (error) {
      console.warn("[Open Filter] \u30BB\u30EC\u30AF\u30BF\u306E\u8A55\u4FA1\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      updateUiStats();
      return;
    }
    const limit = Math.min(candidates.length, MAX_TARGETS);
    for (let index = 0; index < limit; index++) {
      applyToElement(candidates[index], rules);
    }
    if (candidates.length > MAX_TARGETS) {
      stats.capped = true;
      console.warn(`[Open Filter] \u5BFE\u8C61\u8981\u7D20\u304C\u591A\u3059\u304E\u308B\u305F\u3081 ${MAX_TARGETS} \u4EF6\u306B\u5236\u9650\u3057\u307E\u3057\u305F\uFF08${candidates.length} \u4EF6\uFF09`);
    }
    updateUiStats();
  }
  function scheduleApplyNodes(nodes) {
    for (const node of nodes) {
      if (pendingNodes.size >= MAX_PENDING) {
        stats.capped = true;
        needsFullApply = true;
        break;
      }
      pendingNodes.add(node);
    }
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => {
      flushScheduled = false;
      flushRaf = 0;
      const rules = getActiveRules();
      if (!rules.length) {
        pendingNodes.clear();
        return;
      }
      const combined = buildCombinedSelector(rules);
      for (const node of pendingNodes) {
        if (!node.isConnected) continue;
        if (node.id === HOST_ID || node.id === PICKER_ID) continue;
        if (node.closest && (node.closest("#" + HOST_ID) || node.closest("#" + PICKER_ID))) continue;
        try {
          if (node.matches && node.matches(combined)) applyToElement(node, rules);
        } catch (error) {
        }
        let descendants = [];
        try {
          descendants = node.querySelectorAll ? node.querySelectorAll(combined) : [];
        } catch (error) {
          descendants = [];
        }
        const limit = Math.min(descendants.length, MAX_TARGETS);
        if (descendants.length > MAX_TARGETS) {
          stats.capped = true;
          needsFullApply = true;
        }
        for (let index = 0; index < limit; index++) {
          applyToElement(descendants[index], rules);
        }
      }
      pendingNodes.clear();
      if (needsFullApply) {
        needsFullApply = false;
        applyAll();
        return;
      }
      updateUiStats();
    };
    if (typeof requestAnimationFrame === "function" && !document.hidden) {
      flushRaf = requestAnimationFrame(run);
    } else {
      flushRaf = setTimeout(run, 16);
    }
  }
  function collectSelectorAttributes(selector, target) {
    const text = String(selector || "");
    const regex = /\[\s*([a-zA-Z_][\w:-]*)/g;
    let match;
    while (match = regex.exec(text)) {
      target.add(match[1].toLowerCase());
    }
    if (/\.[A-Za-z_-][\w-]*/.test(text)) target.add("class");
    if (/#[A-Za-z_-][\w-]*/.test(text)) target.add("id");
    const pseudoAttributes = {
      ":checked": "checked",
      ":disabled": "disabled",
      ":hidden": "hidden",
      ":open": "open",
      ":selected": "selected",
      ":required": "required",
      ":read-only": "readonly",
      ":read-write": "readonly"
    };
    for (const [pseudo, attribute] of Object.entries(pseudoAttributes)) {
      if (text.includes(pseudo)) target.add(attribute);
    }
  }
  function buildObservationOptions(rules) {
    const attributeFilter = /* @__PURE__ */ new Set();
    let characterData = false;
    for (const rule of rules) {
      collectSelectorAttributes(rule.selector, attributeFilter);
      if (rule.probe) {
        collectSelectorAttributes(rule.probe.selector, attributeFilter);
        if (rule.probe.type === "attr" && rule.probe.attr) {
          attributeFilter.add(String(rule.probe.attr).toLowerCase());
        }
        if (rule.probe.type === "text") characterData = true;
      }
    }
    const options = { childList: true, subtree: true };
    if (attributeFilter.size) {
      options.attributes = true;
      options.attributeFilter = Array.from(attributeFilter);
    }
    if (characterData) options.characterData = true;
    return options;
  }
  function isSelfMutation(mutation) {
    const target = mutation.target;
    if (!target || target.nodeType !== 1) return false;
    if (target.id === HOST_ID || target.id === PICKER_ID) return true;
    if (target.closest && (target.closest("#" + HOST_ID) || target.closest("#" + PICKER_ID))) return true;
    if (mutation.attributeName === "class" || mutation.attributeName === "style") {
      const at = selfMutationAt.get(target);
      if (at && Date.now() - at < 1500) return true;
    }
    return false;
  }
  function scheduleDynamicApply() {
    if (dynamicTimer) return;
    const elapsed = Date.now() - lastDynamicApply;
    const delay = Math.max(1e3, 3e3 - elapsed);
    dynamicTimer = setTimeout(() => {
      dynamicTimer = 0;
      if (document.hidden) {
        dynamicPending = true;
        return;
      }
      if (!getActiveRules().length) return;
      lastDynamicApply = Date.now();
      applyAll();
    }, delay);
  }
  function onMutations(mutations) {
    ensureUiHost();
    const sheetMissing = pageSheet && "adoptedStyleSheets" in document && !document.adoptedStyleSheets.includes(pageSheet);
    if (pageStyleEl && !pageStyleEl.isConnected || sheetMissing) refreshPageCss();
    if (!state.globalEnabled) return;
    const rules = getActiveRules();
    if (!rules.length) return;
    const hasTextRules = rules.some((rule) => rule.probe && rule.probe.type === "text");
    const hasCountRules = rules.some((rule) => rule.match && rule.match.type === "count");
    const nodes = [];
    let dynamicChanged = false;
    for (const mutation of mutations) {
      if (mutation.type === "childList") {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.id === HOST_ID || node.id === PICKER_ID) continue;
          if (node.closest && (node.closest("#" + HOST_ID) || node.closest("#" + PICKER_ID))) continue;
          nodes.push(node);
        }
        if (hasTextRules) {
          const textChanged = Array.from(mutation.addedNodes).some((node) => node.nodeType === 3) || Array.from(mutation.removedNodes).some((node) => node.nodeType === 3);
          if (textChanged) dynamicChanged = true;
        }
        if (hasCountRules && (mutation.addedNodes.length || mutation.removedNodes.length)) {
          dynamicChanged = true;
        }
        continue;
      }
      if (mutation.type === "attributes") {
        if (isSelfMutation(mutation)) continue;
        dynamicChanged = true;
      } else if (mutation.type === "characterData") {
        dynamicChanged = true;
      }
    }
    if (dynamicChanged) scheduleDynamicApply();
    if (nodes.length) scheduleApplyNodes(nodes);
  }
  function syncObserver() {
    if (flushScheduled) {
      if (flushRaf) {
        cancelAnimationFrame(flushRaf);
        clearTimeout(flushRaf);
      }
      flushRaf = 0;
      flushScheduled = false;
    }
    pendingNodes.clear();
    const rules = getActiveRules();
    if (!rules.length) {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      return;
    }
    if (!observer) observer = new MutationObserver(onMutations);
    observer.disconnect();
    observer.observe(document.documentElement, buildObservationOptions(rules));
  }
  const UI_CSS = `
        :host { all: initial; color-scheme: light dark; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        #uf-trigger {
            position: fixed;
            right: 16px; bottom: 16px;
            right: calc(16px + env(safe-area-inset-right, 0px));
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483646;
            width: 52px; height: 52px; border-radius: 50%;
            background: #0066cc; color: #fff;
            display: flex; align-items: center; justify-content: center;
            font: 600 22px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
            cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.24);
            pointer-events: auto; user-select: none;
            opacity: .82; transition: opacity .15s, transform .15s;
        }
        #uf-trigger:hover { opacity: 1; transform: scale(1.04); }
        #uf-trigger:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
        #uf-badge {
            position: absolute; top: -2px; right: -2px; min-width: 18px; height: 18px;
            padding: 0 5px; border-radius: 9px; background: #d70015; color: #fff;
            font: 700 10px/18px system-ui, sans-serif; text-align: center;
        }
        #uf-overlay {
            position: fixed; inset: 0; z-index: 2147483647;
            background: rgba(0,0,0,.38);
            display: flex; align-items: center; justify-content: center;
            padding: 12px; pointer-events: auto;
        }
        #uf-confirm {
            position: fixed; inset: 0; z-index: 2147483647;
            background: rgba(0,0,0,.38);
            display: flex; align-items: center; justify-content: center;
            padding: 12px; pointer-events: auto;
        }
        .uf-confirm-panel {
            width: min(420px, 100%);
            display: flex; flex-direction: column; gap: 14px;
            background: #fff; color: #1c1c1e;
            border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.3);
            padding: 16px;
            font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
        }
        .uf-confirm-panel p { margin: 0; white-space: pre-wrap; }
        .uf-confirm-actions { display: flex; gap: 8px; justify-content: flex-end; }
        .uf-panel {
            width: min(600px, 100%); max-height: min(88vh, 900px);
            display: flex; flex-direction: column;
            background: #fff; color: #1c1c1e;
            border-radius: 18px; box-shadow: 0 20px 60px rgba(0,0,0,.3);
            overflow: hidden;
            font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
        }
        .uf-header {
            display: flex; align-items: center; justify-content: space-between;
            gap: 12px; padding: 12px 16px; border-bottom: 1px solid #e5e5ea;
        }
        .uf-brand { display: flex; align-items: center; gap: 8px; font-weight: 700; min-width: 0; }
        .uf-logo { font-size: 18px; }
        .uf-version { font-size: 10px; font-weight: 500; color: #6b6b70; }
        .uf-header-actions { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; }
        .uf-mini { display: flex; align-items: center; gap: 4px; font-size: 12px; color: #636366; cursor: pointer; }
        .uf-sitebar {
            padding: 6px 16px; font-size: 12px; color: #636366;
            background: #f2f2f7; border-bottom: 1px solid #e5e5ea;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .uf-tabs {
            display: flex; gap: 2px; padding: 0 12px;
            border-bottom: 1px solid #e5e5ea; overflow-x: auto;
        }
        .uf-tab {
            flex: 0 0 auto; padding: 10px 12px; border: none; background: none;
            color: #636366; font: 600 13px/1 system-ui, sans-serif;
            cursor: pointer; border-bottom: 2px solid transparent;
        }
        .uf-tab:hover { color: #1c1c1e; }
        .uf-tab.is-active { color: #0066cc; border-bottom-color: #0066cc; }
        .uf-main {
            flex: 1; overflow-y: auto; padding: 14px 16px;
            -webkit-overflow-scrolling: touch;
        }
        .uf-tabpanel { display: flex; flex-direction: column; gap: 12px; }
        .uf-footer {
            display: flex; justify-content: space-between; gap: 8px;
            padding: 8px 16px; border-top: 1px solid #e5e5ea;
            font-size: 11px; color: #6b6b70; background: #fafafa;
        }
        .uf-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .uf-muted { color: #6b6b70; font-size: 12px; }
        .uf-rule-list { display: flex; flex-direction: column; gap: 8px; }
        .uf-rule {
            display: flex; align-items: flex-start; gap: 8px;
            padding: 10px; border: 1px solid #e5e5ea; border-radius: 10px;
            background: #fff;
        }
        .uf-rule > input[type="checkbox"] { margin-top: 3px; flex: 0 0 auto; }
        .uf-rule-main { flex: 1; min-width: 0; }
        .uf-rule-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .uf-rule-desc { font-size: 11px; color: #636366; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .uf-rule-meta { font-size: 10px; color: #6b6b70; margin-top: 2px; }
        .uf-rule-actions { display: flex; gap: 4px; flex: 0 0 auto; }
        .uf-rule-actions .uf-btn { padding: 5px 8px; font-size: 11px; }
        .uf-empty { text-align: center; padding: 24px 8px; color: #636366; }
        .uf-empty p { margin: 6px 0; }
        .uf-form { display: flex; flex-direction: column; gap: 12px; }
        .uf-form-head { display: flex; align-items: center; justify-content: space-between; }
        .uf-form-head h3 { margin: 0; font-size: 16px; }
        .uf-field {
            display: flex; flex-direction: column; gap: 5px;
            font-size: 12px; font-weight: 600; color: #3a3a3c;
        }
        .uf-field input[type="text"], .uf-field input[type="number"],
        .uf-field input[type="password"], .uf-field select, .uf-field textarea {
            width: 100%; border: 1px solid #d1d1d6; border-radius: 8px;
            padding: 9px 10px; background: #fff; color: #1c1c1e;
            font: 400 16px/1.4 system-ui, sans-serif;
        }
        .uf-field textarea { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; resize: vertical; }
        .uf-field input[type="number"] { width: 90px; }
        .uf-input-row { display: flex; gap: 6px; align-items: stretch; }
        .uf-input-row input { flex: 1; min-width: 0; }
        .uf-fieldset {
            border: 1px solid #e5e5ea; border-radius: 10px;
            padding: 10px; margin: 0;
            display: flex; flex-direction: column; gap: 10px;
        }
        .uf-fieldset legend { font-size: 12px; font-weight: 700; color: #3a3a3c; padding: 0 4px; }
        .uf-check {
            display: flex; align-items: center; gap: 6px;
            font-size: 12px; font-weight: 500; color: #3a3a3c; cursor: pointer;
        }
        .uf-hint { margin: 0; font-size: 11px; color: #6b6b70; font-weight: 400; }
        .uf-error { color: #d70015; font-size: 12px; font-weight: 600; white-space: pre-wrap; }
        .uf-error.is-info { color: #0066cc; }
        #uf-sync-status.is-error { color: #d70015; font-weight: 600; }
        .uf-hint a { color: #0066cc; }
        .uf-actions { display: flex; gap: 8px; flex-wrap: wrap; }
        .uf-actions .uf-btn { flex: 1 1 auto; }
        .uf-presets { display: flex; gap: 6px; flex-wrap: wrap; }
        .uf-presets button {
            font-size: 11px; padding: 5px 8px; border: 1px solid #d1d1d6;
            border-radius: 6px; background: #f2f2f7; color: #1c1c1e; cursor: pointer;
        }
        .uf-card {
            border: 1px solid #e5e5ea; border-radius: 12px; padding: 12px;
            display: flex; flex-direction: column; gap: 8px;
        }
        .uf-card h3 { margin: 0; font-size: 14px; }
        .uf-help ol, .uf-help ul { margin: 0; padding-left: 20px; }
        .uf-help li { margin: 6px 0; font-size: 12px; }
        .uf-help h3 { margin-top: 8px; }
        code {
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 11px; background: #f2f2f7; padding: 1px 4px; border-radius: 4px;
        }
        .uf-btn {
            appearance: none; border: 1px solid #d1d1d6; background: #fff;
            color: #1c1c1e; border-radius: 8px; padding: 8px 12px;
            font: 600 13px/1.2 system-ui, sans-serif; cursor: pointer;
            white-space: nowrap;
        }
        .uf-btn:hover { background: #f2f2f7; }
        .uf-btn:active { transform: translateY(1px); }
        .uf-btn-primary { background: #0066cc; border-color: #0066cc; color: #fff; }
        .uf-btn-primary:hover { background: #0052a3; }
        .uf-btn-danger { background: #d70015; border-color: #d70015; color: #fff; }
        .uf-btn-danger:hover { background: #b00012; }
        .uf-icon-btn {
            appearance: none; border: none; background: transparent; color: #636366;
            font-size: 22px; line-height: 1; width: 36px; height: 36px;
            border-radius: 8px; cursor: pointer; flex: 0 0 auto;
        }
        .uf-icon-btn:hover { background: #f2f2f7; }
        @media (prefers-color-scheme: dark) {
            .uf-panel, .uf-confirm-panel { background: #1c1c1e; color: #f2f2f7; }
            .uf-header, .uf-tabs, .uf-footer, .uf-rule, .uf-card, .uf-fieldset { border-color: #38383a; }
            .uf-sitebar { background: #2c2c2e; border-color: #38383a; color: #aeaeb2; }
            .uf-footer { background: #1c1c1e; color: #aeaeb2; }
            .uf-btn { background: #2c2c2e; border-color: #48484a; color: #f2f2f7; }
            .uf-btn:hover { background: #3a3a3c; }
            .uf-btn-primary { background: #0066cc; border-color: #0066cc; }
            .uf-btn-primary:hover { background: #0052a3; }
            .uf-btn-danger { background: #b3261e; border-color: #b3261e; }
            .uf-icon-btn { color: #aeaeb2; }
            .uf-icon-btn:hover, .uf-tab:hover { background: #2c2c2e; color: #f2f2f7; }
            .uf-field input, .uf-field select, .uf-field textarea {
                background: #2c2c2e; border-color: #48484a; color: #f2f2f7;
            }
            .uf-muted, .uf-rule-desc, .uf-hint { color: #aeaeb2; }
            .uf-version { color: #aeaeb2; }
            .uf-rule-meta { color: #aeaeb2; }
            .uf-tab { color: #aeaeb2; }
            .uf-tab.is-active { color: #409cff; border-bottom-color: #409cff; }
            .uf-mini, .uf-empty { color: #aeaeb2; }
            .uf-error { color: #ff6961; }
            .uf-error.is-info { color: #409cff; }
            .uf-rule { background: #2c2c2e; }
            .uf-field { color: #d1d1d6; }
            .uf-fieldset legend { color: #d1d1d6; }
            .uf-check { color: #d1d1d6; }
            .uf-presets button { background: #3a3a3c; border-color: #48484a; color: #f2f2f7; }
            code { background: #3a3a3c; }
            #uf-sync-status.is-error { color: #ff453a; }
            .uf-hint a { color: #409cff; }
        }
    `;
  const UI_HTML = `
        <div id="uf-trigger" role="button" tabindex="0" aria-label="Open Filter \u8A2D\u5B9A\u3092\u958B\u304F">
            <span aria-hidden="true">\u2699</span>
            <span id="uf-badge" hidden></span>
        </div>
        <div id="uf-overlay" hidden>
            <div class="uf-panel" role="dialog" aria-modal="true" aria-label="Open Filter \u8A2D\u5B9A" tabindex="-1">
                <header class="uf-header">
                    <div class="uf-brand">
                        <span class="uf-logo" aria-hidden="true">\u2699</span>
                        <span>Open Filter</span>
                        <span class="uf-version">v${RUNTIME_VERSION}</span>
                    </div>
                    <div class="uf-header-actions">
                        <label class="uf-mini"><input type="checkbox" id="uf-global"> \u5168\u4F53</label>
                        <button type="button" id="uf-close" class="uf-icon-btn" aria-label="\u9589\u3058\u308B">\xD7</button>
                    </div>
                </header>
                <div class="uf-sitebar" id="uf-sitebar"></div>
                <nav class="uf-tabs" role="tablist">
                    <button type="button" class="uf-tab is-active" data-tab="rules" role="tab" tabindex="0" aria-selected="true" aria-controls="uf-tab-rules">\u30EB\u30FC\u30EB</button>
                    <button type="button" class="uf-tab" data-tab="site" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-site">\u30B5\u30A4\u30C8</button>
                    <button type="button" class="uf-tab" data-tab="data" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-data">\u30C7\u30FC\u30BF</button>
                    <button type="button" class="uf-tab" data-tab="help" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-help">\u30D8\u30EB\u30D7</button>
                </nav>
                <main class="uf-main">
                    <section id="uf-tab-rules" class="uf-tabpanel" role="tabpanel">
                        <div class="uf-toolbar">
                            <span class="uf-muted" id="uf-rule-summary"></span>
                            <button type="button" id="uf-add" class="uf-btn uf-btn-primary">\uFF0B \u65B0\u898F\u30EB\u30FC\u30EB</button>
                        </div>
                        <div id="uf-rule-list" class="uf-rule-list"></div>
                        <div id="uf-empty" class="uf-empty" hidden>
                            <p>\u3053\u306E\u30B5\u30A4\u30C8\u306B\u306F\u307E\u3060\u30EB\u30FC\u30EB\u304C\u3042\u308A\u307E\u305B\u3093\u3002</p>
                            <p class="uf-muted">\u300C\uFF0B \u65B0\u898F\u30EB\u30FC\u30EB\u300D\u304B\u3089\u3001\u975E\u8868\u793A\u306B\u3057\u305F\u3044\u8981\u7D20\u3092\u30DA\u30FC\u30B8\u4E0A\u3067\u9078\u629E\u3067\u304D\u307E\u3059\u3002</p>
                        </div>
                        <div id="uf-form-wrap" hidden></div>
                    </section>
                    <section id="uf-tab-site" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card">
                            <h3>\u3053\u306E\u30B5\u30A4\u30C8</h3>
                            <p class="uf-muted" id="uf-site-host"></p>
                            <label class="uf-check"><input type="checkbox" id="uf-site-enabled"> \u3053\u306E\u30B5\u30A4\u30C8\u3067\u30D5\u30A3\u30EB\u30BF\u3092\u6709\u52B9\u306B\u3059\u308B</label>
                            <p class="uf-muted" id="uf-site-count"></p>
                            <p class="uf-muted">\u8A2D\u5B9A\u306F\u30DB\u30B9\u30C8\u540D\u3054\u3068\u306B\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002\u30EB\u30FC\u30EB\u306E\u300C\u9069\u7528\u30D1\u30B9\u300D\u3067\u30DA\u30FC\u30B8\u3092\u9650\u5B9A\u3067\u304D\u307E\u3059\u3002</p>
                        </div>
                        <div class="uf-card">
                            <h3>\u30D5\u30EC\u30FC\u30E0</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-show-frames"> iframe \u5185\u306B\u3082\u8A2D\u5B9A\u30DC\u30BF\u30F3\u3092\u8868\u793A</label>
                            <p class="uf-muted">\u5168\u30B5\u30A4\u30C8\u5171\u901A\u306E\u8A2D\u5B9A\u3067\u3059\u3002\u5909\u66F4\u306F\u30EA\u30ED\u30FC\u30C9\u5F8C\u306B\u53CD\u6620\u3055\u308C\u307E\u3059\u3002iframe \u5185\u306E\u30EB\u30FC\u30EB\u306F\u3001\u305D\u306E iframe \u306E\u30DB\u30B9\u30C8\u540D\u3067\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002</p>
                        </div>
                        <div class="uf-card">
                            <h3>\u8868\u793A</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-hide-trigger"> \u6B6F\u8ECA\u30DC\u30BF\u30F3\uFF08\u2699\uFF09\u3092\u975E\u8868\u793A\u306B\u3059\u308B</label>
                            <p class="uf-muted">\u5168\u30B5\u30A4\u30C8\u5171\u901A\u306E\u8A2D\u5B9A\u3067\u3059\u3002\u975E\u8868\u793A\u306B\u3057\u3066\u3082\u3001\u30E6\u30FC\u30B6\u30FC\u30B9\u30AF\u30EA\u30D7\u30C8\u30E1\u30CB\u30E5\u30FC\u306E\u300COpen Filter \u8A2D\u5B9A\u3092\u958B\u304F\u300D\u307E\u305F\u306F <code>Alt+Shift+O</code> \u3067\u8A2D\u5B9A\u3092\u958B\u3051\u307E\u3059\u3002</p>
                        </div>
                        <div class="uf-card">
                            <h3>\u4FDD\u8B77</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-site-protected"> \u3053\u306E\u30B5\u30A4\u30C8\u3092\u4FDD\u8B77\u3059\u308B\uFF08\u30D5\u30A3\u30EB\u30BF\u3092\u9069\u7528\u3057\u306A\u3044\uFF09</label>
                            <p class="uf-muted" id="uf-site-protected-note">\u4FDD\u8B77\u4E2D\u306F\u30D5\u30A3\u30EB\u30BF\u3092\u9069\u7528\u305B\u305A\u3001\u6B6F\u8ECA\u30DC\u30BF\u30F3\u3082\u975E\u8868\u793A\u306B\u3057\u307E\u3059\u3002\u3053\u306E\u30DA\u30FC\u30B8\u306E\u5185\u5BB9\u304B\u3089\u65B0\u3057\u3044\u30EB\u30FC\u30EB\u3092\u4F5C\u308B\u64CD\u4F5C\u3082\u7121\u52B9\u306B\u306A\u308A\u307E\u3059\u3002\u4FDD\u8B77\u306F\u30DB\u30B9\u30C8\u5358\u4F4D\u3067\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002</p>
                        </div>
                        <div class="uf-card">
                            <h3>\u30DA\u30FC\u30B8</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-here-only"> \u73FE\u5728\u306E\u30DA\u30FC\u30B8\u306E\u30EB\u30FC\u30EB\u3060\u3051\u8868\u793A</label>
                            <p class="uf-muted">\u73FE\u5728\u306E\u30D1\u30B9: <code id="uf-site-path"></code></p>
                        </div>
                        <div class="uf-card">
                            <h3>\u5371\u967A\u306A\u64CD\u4F5C</h3>
                            <button type="button" id="uf-site-delete" class="uf-btn uf-btn-danger">\u3053\u306E\u30B5\u30A4\u30C8\u306E\u8A2D\u5B9A\u3092\u524A\u9664</button>
                        </div>
                    </section>
                    <section id="uf-tab-data" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card">
                            <h3>\u30AF\u30E9\u30A6\u30C9\u540C\u671F</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-enabled"> \u540C\u671F\u3092\u6709\u52B9\u306B\u3059\u308B</label>
                            <label class="uf-field">\u540C\u671F\u65B9\u6CD5
                                <select id="uf-sync-provider">
                                    <option value="gist">GitHub Gist</option>
                                    <option value="gas">Google Apps Script</option>
                                </select>
                            </label>
                            <div id="uf-gist-fields">
                                <label class="uf-field">GitHub \u30C8\u30FC\u30AF\u30F3\uFF08gist \u30B9\u30B3\u30FC\u30D7\uFF09
                                    <input type="password" id="uf-gist-token" autocomplete="off" placeholder="\u4FDD\u5B58\u6E08\u307F\u306E\u5834\u5408\u306F\u7A7A\u6B04">
                                </label>
                                <label class="uf-field">Gist ID\uFF08\u7A7A\u306A\u3089\u65B0\u898F\u4F5C\u6210\uFF09
                                    <input type="text" id="uf-gist-id" spellcheck="false" placeholder="\u81EA\u52D5\u3067\u8A2D\u5B9A\u3055\u308C\u307E\u3059">
                                </label>
                                <p class="uf-hint"><a href="https://github.com/settings/tokens/new?scopes=gist&amp;description=Open%20Filter" target="_blank" rel="noopener noreferrer">GitHub \u3067 gist \u30B9\u30B3\u30FC\u30D7\u306E\u30C8\u30FC\u30AF\u30F3\u3092\u767A\u884C</a></p>
                            </div>
                            <div id="uf-gas-fields" hidden>
                                <label class="uf-field">GAS Web \u30A2\u30D7\u30EA URL
                                    <input type="text" id="uf-gas-url" spellcheck="false" placeholder="https://script.google.com/macros/s/.../exec">
                                </label>
                                <label class="uf-field">\u5171\u6709\u30AD\u30FC
                                    <input type="password" id="uf-gas-key" autocomplete="off" placeholder="\u4FDD\u5B58\u6E08\u307F\u306E\u5834\u5408\u306F\u7A7A\u6B04">
                                </label>
                                <label class="uf-field">\u9001\u4FE1\u65B9\u5F0F
                                    <select id="uf-gas-transport">
                                        <option value="get">GET\uFF08\u65E7\u30B5\u30FC\u30D0\u4E92\u63DB\u30FB\u30AD\u30FC\u304CURL\u306B\u6B8B\u308B\uFF09</option>
                                        <option value="post">POST\uFF08\u63A8\u5968\u30FB\u30AD\u30FC\u3092\u672C\u6587\u3067\u9001\u4FE1\uFF09</option>
                                    </select>
                                </label>
                                <p class="uf-hint">POST\u306F\u65B0\u3057\u3044GAS\u30B9\u30AF\u30EA\u30D7\u30C8\uFF08gas/Code.gs\uFF09\u3092\u30C7\u30D7\u30ED\u30A4\u3057\u305F\u5F8C\u306B\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002OAuth \u306F\u4E0D\u8981\u3067\u3059\u3002</p>
                            </div>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-auto-upload"> \u5909\u66F4\u6642\u306B\u81EA\u52D5\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9</label>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-auto-download"> \u8D77\u52D5\u6642\u30FB5\u5206\u3054\u3068\u306B\u81EA\u52D5\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9</label>
                            <div class="uf-actions">
                                <button type="button" id="uf-sync-save" class="uf-btn">\u540C\u671F\u8A2D\u5B9A\u3092\u4FDD\u5B58</button>
                                <button type="button" id="uf-sync-upload" class="uf-btn">\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9</button>
                                <button type="button" id="uf-sync-download" class="uf-btn">\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9</button>
                            </div>
                            <p class="uf-muted" id="uf-sync-status" role="status" aria-live="polite"></p>
                            <p class="uf-hint">\u30C8\u30FC\u30AF\u30F3\u30FB\u5171\u6709\u30AD\u30FC\u30FBGist ID\u30FBGAS URL \u306F\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306B\u542B\u307E\u308C\u307E\u305B\u3093\u3002Gist \u306F secret \u3067\u3059\u304C\u3001URL \u3092\u77E5\u3063\u3066\u3044\u308B\u4EBA\u306F\u95B2\u89A7\u3067\u304D\u307E\u3059\u3002</p>
                            <p class="uf-hint">\u79D8\u5BC6\u60C5\u5831\u306F\u4FE1\u983C\u3067\u304D\u308B\u30DA\u30FC\u30B8\u3067\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u30DA\u30FC\u30B8\u5074\u306E\u30B9\u30AF\u30EA\u30D7\u30C8\u306B\u3088\u3063\u3066\u5165\u529B\u304C\u508D\u53D7\u3055\u308C\u308B\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059\u3002</p>
                        </div>
                        <div class="uf-card">
                            <h3>\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7</h3>
                            <p class="uf-muted">\u8A2D\u5B9A\u306F\u30D6\u30E9\u30A6\u30B6\u5185\uFF08GM\u30B9\u30C8\u30EC\u30FC\u30B8\uFF09\u306B\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002</p>
                            <div class="uf-actions">
                                <button type="button" id="uf-export-all" class="uf-btn">\u5168\u4F53\u3092\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8</button>
                                <button type="button" id="uf-import-all" class="uf-btn">\u5168\u4F53\u3092\u30A4\u30F3\u30DD\u30FC\u30C8</button>
                            </div>
                            <div class="uf-actions">
                                <button type="button" id="uf-export-site" class="uf-btn">\u3053\u306E\u30B5\u30A4\u30C8\u3092\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8</button>
                                <button type="button" id="uf-import-site" class="uf-btn">\u3053\u306E\u30B5\u30A4\u30C8\u306B\u30A4\u30F3\u30DD\u30FC\u30C8</button>
                            </div>
                            <input type="file" id="uf-file-all" accept="application/json,.json" hidden>
                            <input type="file" id="uf-file-site" accept="application/json,.json" hidden>
                        </div>
                        <div class="uf-card">
                            <h3>\u30B9\u30C8\u30EC\u30FC\u30B8</h3>
                            <p class="uf-muted" id="uf-storage-info"></p>
                            <button type="button" id="uf-reset" class="uf-btn uf-btn-danger">\u3059\u3079\u3066\u306E\u8A2D\u5B9A\u3092\u524A\u9664</button>
                        </div>
                    </section>
                    <section id="uf-tab-help" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card uf-help">
                            <h3>\u4F7F\u3044\u65B9</h3>
                            <ol>
                                <li>\u300C\uFF0B \u65B0\u898F\u30EB\u30FC\u30EB\u300D\u3092\u62BC\u3057\u307E\u3059\u3002</li>
                                <li>\u300C\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u300D\u306E\u300C\u9078\u629E\u300D\u3092\u62BC\u3057\u3001\u30DA\u30FC\u30B8\u4E0A\u3067\u975E\u8868\u793A\u306B\u3057\u305F\u3044\u8981\u7D20\u3092\u30AF\u30EA\u30C3\u30AF\u3057\u307E\u3059\u3002\u30BF\u30B0\u3060\u3051\u3092\u6D88\u3057\u305F\u3044\u5834\u5408\u306F\u30BF\u30B0\u3092\u3001\u30BF\u30B0\u3092\u542B\u3080\u30AB\u30FC\u30C9\u5168\u4F53\u3092\u6D88\u3057\u305F\u3044\u5834\u5408\u306F\u305D\u306E\u89AA\u3092\u30AF\u30EA\u30C3\u30AF\u3057\u307E\u3059\u3002</li>
                                <li>\u30BF\u30A4\u30C8\u30EB\u3084\u30BF\u30B0\u3067\u5224\u5B9A\u3059\u308B\u5834\u5408\u306F\u3001\u300C\u5224\u5B9A\u5BFE\u8C61\u300D\u306B\u30BF\u30A4\u30C8\u30EB\u8981\u7D20\u3084\u30BF\u30B0\u3092\u6307\u5B9A\u3057\u3001\u6761\u4EF6\u30BF\u30A4\u30D7\u3068\u30AD\u30FC\u30EF\u30FC\u30C9\u3092\u8A2D\u5B9A\u3057\u307E\u3059\u3002</li>
                                <li>\u300C\u4E00\u81F4\u3092\u78BA\u8A8D\u300D\u3067\u4EF6\u6570\u3092\u78BA\u8A8D\u3057\u3001\u300C\u4FDD\u5B58\u300D\u3057\u307E\u3059\u3002</li>
                                <li>\u4F8B: <code>&lt;span class="tag"&gt;\u5E83\u544A&lt;/span&gt;</code> \u3092\u542B\u3080 <code>.card</code> \u3060\u3051\u3092\u6D88\u3059\u5834\u5408\u306F\u3001\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF <code>.card</code>\u30FB\u6761\u4EF6\u30BF\u30A4\u30D7\u300C\u30C6\u30AD\u30B9\u30C8\u306B\u542B\u3080\u300D\u30FB\u5224\u5B9A\u5BFE\u8C61 <code>.tag</code>\u30FB\u6761\u4EF6\u5024 <code>\u5E83\u544A</code> \u3092\u8A2D\u5B9A\u3057\u307E\u3059\u3002</li>
                            </ol>
                            <h3>\u30DD\u30A4\u30F3\u30C8</h3>
                            <ul>
                                <li>\u8A2D\u5B9A\u306F\u30DB\u30B9\u30C8\u540D\u3054\u3068\u306B\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002\u300C\u9069\u7528\u30D1\u30B9\u300D\u3092\u6307\u5B9A\u3059\u308B\u3068\u3001\u7279\u5B9A\u306E\u30DA\u30FC\u30B8\u3060\u3051\u3067\u30EB\u30FC\u30EB\u3092\u6709\u52B9\u306B\u3067\u304D\u307E\u3059\u3002</li>
                                <li>\u300C\u5224\u5B9A\u5BFE\u8C61\u300D\u306F\u5BFE\u8C61\u8981\u7D20\u306E\u5B50\u5B6B\u304B\u3089\u9078\u3073\u307E\u3059\u3002\u7A7A\u306E\u5834\u5408\u306F\u5BFE\u8C61\u8981\u7D20\u5168\u4F53\u306E\u30C6\u30AD\u30B9\u30C8\u3092\u4F7F\u3044\u307E\u3059\u3002</li>
                                <li>\u8981\u7D20\u9078\u629E\u3067\u306F\u3001<code>Shift</code> \u3092\u62BC\u3057\u306A\u304C\u3089\u30AF\u30EA\u30C3\u30AF\u3059\u308B\u3068\u4E00\u6BB5\u4E0A\u306E\u89AA\u8981\u7D20\u3092\u9078\u3079\u307E\u3059\u3002\u300C\u89AA\u3092\u9078\u629E\u300D\u30DC\u30BF\u30F3\u3067\u3082\u540C\u3058\u3053\u3068\u304C\u3067\u304D\u307E\u3059\u3002\u30AD\u30FC\u30DC\u30FC\u30C9\u64CD\u4F5C\u3067\u306F\u77E2\u5370\u30AD\u30FC\u3067\u4F4D\u7F6E\u3092\u52D5\u304B\u3057\u3001<code>Shift+Enter</code> \u3067\u89AA\u3092\u78BA\u5B9A\u3067\u304D\u307E\u3059\u3002</li>
                                <li>\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u306B <code>.card:has(> .tag)</code> \u306E\u3088\u3046\u306B <code>:has()</code> \u3092\u4F7F\u3046\u3068\u3001\u6761\u4EF6\u306A\u3057\u3067\u300C\u30BF\u30B0\u3092\u542B\u3080\u89AA\u300D\u3092\u76F4\u63A5\u6307\u5B9A\u3067\u304D\u307E\u3059\uFF08Edge / Firefox / Chrome / Safari \u3067\u5229\u7528\u53EF\u80FD\uFF09\u3002</li>
                                <li>\u5C5E\u6027\u5024\u3067\u5224\u5B9A\u3059\u308B\u5834\u5408\u306F\u3001\u5C5E\u6027\u540D\uFF08\u4F8B: <code>href</code>, <code>data-tag</code>\uFF09\u3092\u6307\u5B9A\u3057\u307E\u3059\u3002</li>
                                <li>\u30AB\u30B9\u30BF\u30E0CSS\u306F\u5BA3\u8A00\u306E\u307F\u3067\u3059\u3002<code>display:none</code> \u4EE5\u5916\u306E\u898B\u305F\u76EE\u5909\u66F4\u306B\u4F7F\u3048\u307E\u3059\u3002\u5916\u90E8\u30EA\u30AF\u30A8\u30B9\u30C8\u3092\u9632\u3050\u305F\u3081 <code>url()</code> / <code>@import</code> / <code>expression()</code> \u306F\u4F7F\u7528\u3067\u304D\u307E\u305B\u3093\u3002</li>
                                <li>\u300CDOM\u304B\u3089\u524A\u9664\u300D\u306F\u518D\u8AAD\u307F\u8FBC\u307F\u3067\u5143\u306EDOM\u304C\u5FA9\u5143\u3055\u308C\u307E\u3059\u304C\u3001\u30EB\u30FC\u30EB\u304C\u6709\u52B9\u306A\u307E\u307E\u3060\u3068\u518D\u5EA6\u524A\u9664\u3055\u308C\u307E\u3059\u3002</li>
                                <li>\u6B6F\u8ECA\u30DC\u30BF\u30F3\u304C\u90AA\u9B54\u306A\u5834\u5408\u306F\u3001\u300C\u30B5\u30A4\u30C8\u300D\u30BF\u30D6\u306E\u300C\u8868\u793A\u300D\u3067\u975E\u8868\u793A\u306B\u3067\u304D\u307E\u3059\u3002\u975E\u8868\u793A\u4E2D\u306F\u30E6\u30FC\u30B6\u30FC\u30B9\u30AF\u30EA\u30D7\u30C8\u30E1\u30CB\u30E5\u30FC\u307E\u305F\u306F <code>Alt+Shift+O</code> \u3067\u8A2D\u5B9A\u3092\u958B\u3051\u307E\u3059\u3002\u3053\u306E\u8868\u793A\u8A2D\u5B9A\u306F\u7AEF\u672B\u3054\u3068\u3067\u3001\u540C\u671F\u30FB\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306E\u5BFE\u8C61\u5916\u3067\u3059\u3002</li>
                                <li>\u4E0D\u6B63\u306A\u30EB\u30FC\u30EB\u306F\u524A\u9664\u305B\u305A\u300C\u5FA9\u65E7\u5F85\u3061\u300D\u3068\u3057\u3066\u4FDD\u6301\u3057\u307E\u3059\u3002\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306B\u306F\u542B\u307E\u308C\u308B\u305F\u3081\u3001\u4FEE\u6B63\u3057\u3066\u518D\u30A4\u30F3\u30DD\u30FC\u30C8\u3067\u304D\u307E\u3059\u3002</li>
                                <li>\u30EB\u30FC\u30EB\u524A\u9664\u30FB\u30B5\u30A4\u30C8\u524A\u9664\u30FB\u30A4\u30F3\u30DD\u30FC\u30C8\u30FB\u5168\u524A\u9664\u306E\u76F4\u524D\u72B6\u614B\u306F\u81EA\u52D5\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u3055\u308C\u307E\u3059\u3002\u30E6\u30FC\u30B6\u30FC\u30B9\u30AF\u30EA\u30D7\u30C8\u30E1\u30CB\u30E5\u30FC\u306E\u300C\u76F4\u524D\u306E\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u304B\u3089\u5FA9\u5143\u300D\u3067\u623B\u305B\u307E\u3059\uFF08\u30C8\u30FC\u30AF\u30F3/\u5171\u6709\u30AD\u30FC\u306F\u5BFE\u8C61\u5916\uFF09\u3002</li>
                                <li>\u91D1\u878D\u30FB\u533B\u7642\u30FB\u7BA1\u7406\u753B\u9762\u306A\u3069\u306F\u300C\u30B5\u30A4\u30C8\u300D\u30BF\u30D6\u306E\u300C\u4FDD\u8B77\u300D\u3067\u30D5\u30A3\u30EB\u30BF\u3092\u505C\u6B62\u3067\u304D\u307E\u3059\u3002\u4FDD\u8B77\u4E2D\u306F\u6B6F\u8ECA\u30DC\u30BF\u30F3\u3082\u975E\u8868\u793A\u306B\u306A\u308A\u3001\u3053\u306E\u30DA\u30FC\u30B8\u304B\u3089\u65B0\u3057\u3044\u30EB\u30FC\u30EB\u3092\u4F5C\u308B\u64CD\u4F5C\u3082\u7121\u52B9\u306B\u306A\u308A\u307E\u3059\u3002\u4FDD\u8B77\u30B5\u30A4\u30C8\u306E\u4E00\u89A7\u306F\u540C\u671F\u30FB\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306B\u542B\u307E\u308C\u307E\u305B\u3093\u3002</li>
                                <li>SPA\u306EURL\u5909\u66F4\u306B\u3082\u8FFD\u5F93\u3057\u307E\u3059\u3002</li>
                            </ul>
                            <h3>\u30AF\u30E9\u30A6\u30C9\u540C\u671F</h3>
                            <ul>
                                <li>\u300C\u30C7\u30FC\u30BF\u300D\u30BF\u30D6\u3067 GitHub \u306E gist \u30B9\u30B3\u30FC\u30D7\u306E\u30C8\u30FC\u30AF\u30F3\u3092\u8A2D\u5B9A\u3057\u307E\u3059\u3002</li>
                                <li>\u300C\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u300D\u3067 Gist \u3092\u4F5C\u6210\u307E\u305F\u306F\u66F4\u65B0\u3057\u3001\u300C\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u300D\u3067\u53D6\u5F97\u3057\u307E\u3059\u3002</li>
                                <li>\u30C8\u30FC\u30AF\u30F3\u30FB\u5171\u6709\u30AD\u30FC\u30FBGist ID\u30FBGAS URL \u306F\u7AEF\u672B\u5185\u306B\u306E\u307F\u4FDD\u5B58\u3055\u308C\u3001\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306B\u306F\u542B\u307E\u308C\u307E\u305B\u3093\u3002</li>
                                <li>\u524A\u9664/CSS\u5909\u66F4\u30EB\u30FC\u30EB\u3092\u542B\u3080\u30EA\u30E2\u30FC\u30C8\u8A2D\u5B9A\u306F\u3001\u81EA\u52D5\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3067\u306F\u9069\u7528\u3057\u307E\u305B\u3093\u3002\u624B\u52D5\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u3067\u78BA\u8A8D\u3057\u3066\u9069\u7528\u3057\u3066\u304F\u3060\u3055\u3044\u3002</li>
                                <li>GAS\u306E\u9001\u4FE1\u65B9\u5F0F\u306F\u3001\u65B0\u3057\u3044GAS\u30B9\u30AF\u30EA\u30D7\u30C8\uFF08gas/Code.gs\uFF09\u3092\u30C7\u30D7\u30ED\u30A4\u3057\u305F\u3089\u300CPOST\uFF08\u63A8\u5968\uFF09\u300D\u306B\u5909\u66F4\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u5171\u6709\u30AD\u30FC\u306FURL\u3067\u306F\u306A\u304FPOST\u672C\u6587\u3067\u9001\u308B\u305F\u3081\u3001URL\u30AF\u30A8\u30EA\u306B\u306F\u6B8B\u308A\u307E\u305B\u3093\u3002</li>
                                <li>Gist \u306F secret \u3067\u3059\u304C\u3001URL \u3092\u77E5\u3063\u3066\u3044\u308B\u4EBA\u306F\u95B2\u89A7\u3067\u304D\u307E\u3059\u3002</li>
                            </ul>
                            <h3>\u56F0\u3063\u305F\u3068\u304D</h3>
                            <ul>
                                <li>\u30DA\u30FC\u30B8\u304C\u6D88\u3048\u305F\u30FB\u64CD\u4F5C\u3067\u304D\u306A\u3044\u5834\u5408\u306F\u3001\u30D8\u30C3\u30C0\u30FC\u306E\u300C\u5168\u4F53\u300D\u3092\u30AA\u30D5\u306B\u3057\u3066\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304F\u3060\u3055\u3044\u3002</li>
                                <li>\u524A\u9664\u3057\u305F\u8981\u7D20\u3092\u623B\u3059\u5834\u5408\u306F\u3001\u5148\u306B\u8A72\u5F53\u30EB\u30FC\u30EB\u3092\u7121\u52B9\u5316\u3057\u3066\u304B\u3089\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304F\u3060\u3055\u3044\u3002</li>
                                <li>\u8A2D\u5B9A\u306F\u30DB\u30B9\u30C8\u540D\u3054\u3068\u306B\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306F\u300C\u30C7\u30FC\u30BF\u300D\u30BF\u30D6\u304B\u3089\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u3067\u304D\u307E\u3059\u3002</li>
                            </ul>
                        </div>
                    </section>
                </main>
                <footer class="uf-footer">
                    <span id="uf-stats" aria-live="polite"></span>
                    <span class="uf-muted" id="uf-host"></span>
                </footer>
            </div>
        </div>
        <div id="uf-confirm" hidden>
            <div class="uf-confirm-panel" role="alertdialog" aria-modal="true" aria-labelledby="uf-confirm-message">
                <p id="uf-confirm-message"></p>
                <div class="uf-confirm-actions">
                    <button type="button" id="uf-confirm-cancel" class="uf-btn">\u30AD\u30E3\u30F3\u30BB\u30EB</button>
                    <button type="button" id="uf-confirm-ok" class="uf-btn uf-btn-primary">OK</button>
                </div>
            </div>
        </div>
    `;
  const FORM_HTML = `
        <div class="uf-form" id="uf-form">
            <div class="uf-form-head">
                <h3 id="uf-form-title">\u65B0\u898F\u30EB\u30FC\u30EB</h3>
                <button type="button" id="uf-form-back" class="uf-icon-btn" aria-label="\u7DE8\u96C6\u3092\u9589\u3058\u308B">\xD7</button>
            </div>
            <label class="uf-field">\u540D\u524D
                <input type="text" id="uf-f-name" maxlength="120" placeholder="\u4F8B: \u5E83\u544A\u30AB\u30FC\u30C9">
            </label>
            <label class="uf-field">\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\uFF08CSS\uFF09
                <span class="uf-input-row">
                    <input type="text" id="uf-f-selector" spellcheck="false" placeholder=".card, article.post">
                    <button type="button" id="uf-pick-target" class="uf-btn">\u9078\u629E</button>
                    <button type="button" id="uf-pick-target-parent" class="uf-btn">\u89AA\u3092\u9078\u629E</button>
                </span>
            </label>
            <p class="uf-hint">\u3053\u306E\u30BB\u30EC\u30AF\u30BF\u306B\u4E00\u81F4\u3059\u308B\u8981\u7D20\u304C\u3001\u975E\u8868\u793A\u307E\u305F\u306FCSS\u9069\u7528\u306E\u5BFE\u8C61\u306B\u306A\u308A\u307E\u3059\u3002\u30BF\u30B0\u3092\u542B\u3080\u89AA\u3092\u6D88\u3059\u5834\u5408\u306F\u3001\u89AA\u3092\u9078\u3093\u3067\u300C\u5224\u5B9A\u5BFE\u8C61\u300D\u306B\u30BF\u30B0\u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002</p>
            <label class="uf-field">\u9069\u7528\u30D1\u30B9\uFF08\u4EFB\u610F\u30FB\u524D\u65B9\u4E00\u81F4\uFF09
                <span class="uf-input-row">
                    <input type="text" id="uf-f-page" spellcheck="false" placeholder="/tags/\uFF08\u7A7A\u306A\u3089\u30B5\u30A4\u30C8\u5168\u4F53\uFF09">
                    <button type="button" id="uf-page-here" class="uf-btn">\u73FE\u5728</button>
                </span>
            </label>
            <fieldset class="uf-fieldset">
                <legend>\u5224\u5B9A\u6761\u4EF6</legend>
                <label class="uf-field">\u6761\u4EF6\u30BF\u30A4\u30D7
                    <select id="uf-f-cond">
                        <option value="always">\u6761\u4EF6\u306A\u3057\uFF08\u30BB\u30EC\u30AF\u30BF\u4E00\u81F4\u3067\u5E38\u306B\u9069\u7528\uFF09</option>
                        <option value="text-contains">\u30C6\u30AD\u30B9\u30C8\u306B\u542B\u3080</option>
                        <option value="text-regex">\u30C6\u30AD\u30B9\u30C8\u304C\u6B63\u898F\u8868\u73FE\u306B\u4E00\u81F4</option>
                        <option value="attr-contains">\u5C5E\u6027\u5024\u306B\u542B\u3080</option>
                        <option value="attr-regex">\u5C5E\u6027\u5024\u304C\u6B63\u898F\u8868\u73FE\u306B\u4E00\u81F4</option>
                        <option value="count">\u5B50\u8981\u7D20\u306E\u6570</option>
                    </select>
                </label>
                <label class="uf-field" id="uf-probe-field">\u5224\u5B9A\u5BFE\u8C61\uFF08\u4EFB\u610F\u306E\u5B50\u30BB\u30EC\u30AF\u30BF\uFF09
                    <span class="uf-input-row">
                        <input type="text" id="uf-f-probe" spellcheck="false" placeholder=".title\uFF08\u7A7A\u306A\u3089\u5BFE\u8C61\u8981\u7D20\u5168\u4F53\uFF09">
                        <button type="button" id="uf-pick-probe" class="uf-btn">\u9078\u629E</button>
                    </span>
                </label>
                <p class="uf-hint" id="uf-probe-hint">\u30BF\u30A4\u30C8\u30EB\u3084\u30BF\u30B0\u306A\u3069\u3001\u5224\u5B9A\u306B\u4F7F\u3046\u5B50\u8981\u7D20\u3092\u6307\u5B9A\u3057\u307E\u3059\u3002\u7A7A\u306A\u3089\u5BFE\u8C61\u8981\u7D20\u5168\u4F53\u306E\u30C6\u30AD\u30B9\u30C8\u3092\u4F7F\u3044\u307E\u3059\u3002</p>
                <label class="uf-field" id="uf-attr-field" hidden>\u5C5E\u6027\u540D
                    <input type="text" id="uf-f-attr" spellcheck="false" placeholder="href, data-tag, aria-label">
                </label>
                <label class="uf-field" id="uf-values-field"><span id="uf-values-label">\u6761\u4EF6\u5024\uFF081\u884C1\u4EF6\u30FBOR\uFF09</span>
                    <textarea id="uf-f-values" rows="3" spellcheck="false" placeholder="\u5E83\u544A&#10;PR"></textarea>
                </label>
                <label class="uf-check" id="uf-ignore-field"><input type="checkbox" id="uf-f-ignore" checked> \u5927\u6587\u5B57\u5C0F\u6587\u5B57\u3092\u7121\u8996</label>
                <div id="uf-count-field" hidden>
                    <label class="uf-field">\u6BD4\u8F03
                        <span class="uf-input-row">
                            <select id="uf-f-op">
                                <option value=">=">\u4EE5\u4E0A</option>
                                <option value="<=">\u4EE5\u4E0B</option>
                                <option value="==">\u7B49\u3057\u3044</option>
                                <option value=">">\u3088\u308A\u591A\u3044</option>
                                <option value="<">\u3088\u308A\u5C11\u306A\u3044</option>
                            </select>
                            <input type="number" id="uf-f-count" min="0" step="1" value="0">
                        </span>
                    </label>
                    <p class="uf-hint">\u5224\u5B9A\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u306B\u4E00\u81F4\u3059\u308B\u5B50\u8981\u7D20\u306E\u6570\uFF08\u7A7A\u306A\u3089\u76F4\u4E0B\u306E\u5B50\u8981\u7D20\u6570\uFF09\u3092\u6BD4\u8F03\u3057\u307E\u3059\u3002</p>
                </div>
            </fieldset>
            <label class="uf-field">\u30A2\u30AF\u30B7\u30E7\u30F3
                <select id="uf-f-action">
                    <option value="hide">\u975E\u8868\u793A\uFF08display: none\uFF09</option>
                    <option value="remove">DOM\u304B\u3089\u524A\u9664</option>
                    <option value="css">\u30AB\u30B9\u30BF\u30E0CSS\u3092\u9069\u7528</option>
                </select>
            </label>
            <label class="uf-field" id="uf-css-field" hidden>CSS\uFF08\u5BA3\u8A00\u306E\u307F\uFF09
                <textarea id="uf-f-css" rows="3" spellcheck="false" placeholder="opacity: .35; filter: grayscale(1);"></textarea>
            </label>
            <div id="uf-css-presets" class="uf-presets" hidden>
                <button type="button" data-css="opacity:.35;filter:grayscale(1);">\u8584\u304F\u8868\u793A</button>
                <button type="button" data-css="display:none!important;">\u975E\u8868\u793A</button>
                <button type="button" data-css="height:0;overflow:hidden;margin:0;padding:0;">\u6298\u308A\u305F\u305F\u3080</button>
            </div>
            <p class="uf-hint" id="uf-css-hint" hidden>CSS\u306F\u5BA3\u8A00\u306E\u307F\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u4F8B: <code>opacity:.3;</code>\uFF09\u3002\u6CE2\u62EC\u5F27\u306F\u4F7F\u7528\u3067\u304D\u307E\u305B\u3093\u3002</p>
            <div id="uf-form-error" class="uf-error" role="alert" aria-live="polite" hidden></div>
            <div class="uf-actions">
                <button type="button" id="uf-preview" class="uf-btn">\u4E00\u81F4\u3092\u78BA\u8A8D</button>
                <button type="button" id="uf-save" class="uf-btn uf-btn-primary">\u4FDD\u5B58</button>
                <button type="button" id="uf-cancel" class="uf-btn">\u30AD\u30E3\u30F3\u30BB\u30EB</button>
                <button type="button" id="uf-delete" class="uf-btn uf-btn-danger" hidden>\u524A\u9664</button>
            </div>
        </div>
    `;
  let uiHost = null;
  let uiRoot = null;
  let editingId = null;
  let pickerState = null;
  let lastUrl = location.href;
  let syncStatus = "";
  let syncStatusIsError = false;
  let syncBusy = false;
  let syncTimer = 0;
  let pollTimer = 0;
  function createUi() {
    if (uiHost) return;
    if (!IS_TOP_FRAME && !state.ui.showInFrames) return;
    uiHost = document.createElement("div");
    uiHost.id = HOST_ID;
    uiHost.setAttribute("lang", "ja");
    uiHost.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    uiRoot = uiHost.attachShadow({ mode: "closed" });
    applyShadowStyles(uiRoot, UI_CSS);
    const wrap = document.createElement("div");
    try {
      wrap.innerHTML = UI_HTML;
      uiRoot.appendChild(wrap);
      const formWrap = uiRoot.querySelector("#uf-form-wrap");
      formWrap.innerHTML = FORM_HTML;
    } catch (error) {
      uiHost.remove();
      uiHost = null;
      uiRoot = null;
      throw error;
    }
    ensureUiHost();
    bindUi();
    applyTriggerVisibility();
  }
  function applyShadowStyles(root, css) {
    if (!root) return false;
    try {
      if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in root) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        root.adoptedStyleSheets = [sheet];
        return true;
      }
    } catch (error) {
      console.warn("[Open Filter] adoptedStyleSheets \u3092\u5229\u7528\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F", error);
    }
    const style = document.createElement("style");
    style.textContent = css;
    root.appendChild(style);
    return false;
  }
  function ensureUiHost() {
    if (!uiHost) return;
    if (!uiHost.isConnected) {
      document.documentElement.appendChild(uiHost);
    }
  }
  function applyTriggerVisibility() {
    if (!uiRoot) return;
    const trigger = uiRoot.querySelector("#uf-trigger");
    if (!trigger) return;
    trigger.hidden = state.ui.hideTrigger === true || isCurrentHostProtected();
  }
  function toggleSiteProtection() {
    const host = location.host;
    if (!host) return;
    const pattern = host.toLowerCase();
    const currentlyProtected = isCurrentHostProtected();
    if (!currentlyProtected && state.ui.protectedSites.length >= MAX_PROTECTED_SITES) {
      alert("Open Filter: \u4FDD\u8B77\u30B5\u30A4\u30C8\u306E\u767B\u9332\u6570\u304C\u4E0A\u9650\u306B\u9054\u3057\u3066\u3044\u307E\u3059\u3002");
      return;
    }
    const changed = runStateChange(() => {
      if (currentlyProtected) {
        removeProtectedPatternsForCurrentHost();
      } else if (!state.ui.protectedSites.includes(pattern)) {
        state.ui.protectedSites.push(pattern);
      }
    });
    if (!changed) return;
    applyTriggerVisibility();
    if (uiRoot) renderAll();
    alert(currentlyProtected ? "Open Filter: \u3053\u306E\u30B5\u30A4\u30C8\u306E\u4FDD\u8B77\u3092\u89E3\u9664\u3057\u307E\u3057\u305F\u3002" : "Open Filter: \u3053\u306E\u30B5\u30A4\u30C8\u3092\u4FDD\u8B77\u3057\u307E\u3057\u305F\u3002\u30D5\u30A3\u30EB\u30BF\u306F\u9069\u7528\u3055\u308C\u307E\u305B\u3093\u3002");
  }
  function toggleTriggerVisibility() {
    runStateChange(() => {
      state.ui.hideTrigger = state.ui.hideTrigger !== true;
    }, { refreshCss: false, apply: false, sync: false, render: false });
    applyTriggerVisibility();
    if (uiRoot) renderSiteTab();
  }
  function bindUi() {
    const query = (selector) => uiRoot.querySelector(selector);
    const queryAll = (selector) => Array.from(uiRoot.querySelectorAll(selector));
    query("#uf-trigger").addEventListener("click", openPanel);
    query("#uf-trigger").addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openPanel();
      }
    });
    query("#uf-close").addEventListener("click", closePanel);
    query("#uf-overlay").addEventListener("click", (event) => {
      if (event.target === query("#uf-overlay")) closePanel();
    });
    query("#uf-confirm-ok").addEventListener("click", () => closeConfirm(true));
    query("#uf-confirm-cancel").addEventListener("click", () => closeConfirm(false));
    query("#uf-confirm").addEventListener("click", (event) => {
      if (event.target === query("#uf-confirm")) closeConfirm(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (!query("#uf-confirm").hidden) {
        event.preventDefault();
        closeConfirm(false);
        return;
      }
      if (!query("#uf-overlay").hidden) closePanel();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      if (!query("#uf-confirm").hidden) {
        trapTabKey(event, query("#uf-confirm").querySelector(".uf-confirm-panel"));
        return;
      }
      if (!query("#uf-overlay").hidden) {
        trapTabKey(event, query("#uf-overlay").querySelector(".uf-panel"));
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.repeat || pickerState) return;
      if (!query("#uf-confirm").hidden) return;
      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
      const isO = event.code === "KeyO" || String(event.key || "").toLowerCase() === "o";
      if (!isO) return;
      event.preventDefault();
      const overlay = query("#uf-overlay");
      if (overlay.hidden) openPanel();
      else closePanel();
    });
    queryAll(".uf-tab").forEach((button) => {
      button.addEventListener("click", () => switchTab(button.dataset.tab));
      button.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = queryAll(".uf-tab");
        const index = tabs.indexOf(button);
        let next = index;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else next = (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        const target = tabs[next];
        target.focus();
        switchTab(target.dataset.tab);
      });
    });
    query("#uf-global").addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      runStateChange(() => {
        state.globalEnabled = event.target.checked;
      });
    });
    query("#uf-add").addEventListener("click", () => showForm(null));
    query("#uf-form-back").addEventListener("click", hideForm);
    query("#uf-cancel").addEventListener("click", hideForm);
    query("#uf-save").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      onSave();
    });
    query("#uf-delete").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      onDeleteRule();
    });
    query("#uf-preview").addEventListener("click", onPreview);
    query("#uf-pick-target").addEventListener("click", () => pickTarget(false));
    query("#uf-pick-target-parent").addEventListener("click", () => pickTarget(true));
    query("#uf-pick-probe").addEventListener("click", pickProbe);
    query("#uf-page-here").addEventListener("click", () => {
      query("#uf-f-page").value = location.pathname;
    });
    query("#uf-f-cond").addEventListener("change", updateFormVisibility);
    query("#uf-f-action").addEventListener("change", updateFormVisibility);
    queryAll("#uf-css-presets button").forEach((button) => {
      button.addEventListener("click", () => {
        query("#uf-f-css").value = button.dataset.css || "";
      });
    });
    query("#uf-site-enabled").addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      runStateChange(() => {
        const profile = getProfile(true);
        profile.enabled = event.target.checked;
      });
    });
    query("#uf-show-frames").addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      runStateChange(() => {
        state.ui.showInFrames = event.target.checked;
      }, { refreshCss: false, apply: false, sync: false, render: false });
    });
    query("#uf-hide-trigger").addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      runStateChange(() => {
        state.ui.hideTrigger = event.target.checked;
      }, { refreshCss: false, apply: false, sync: false, render: false });
      applyTriggerVisibility();
      if (uiRoot) renderSiteTab();
    });
    query("#uf-site-protected").addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      const host = location.host;
      if (!host) return;
      runStateChange(() => {
        if (event.target.checked) {
          const pattern = host.toLowerCase();
          if (!state.ui.protectedSites.includes(pattern)) {
            if (state.ui.protectedSites.length < MAX_PROTECTED_SITES) state.ui.protectedSites.push(pattern);
          }
        } else {
          removeProtectedPatternsForCurrentHost();
        }
      });
      applyTriggerVisibility();
      if (uiRoot) renderSiteTab();
    });
    query("#uf-here-only").addEventListener("change", renderRuleList);
    query("#uf-site-delete").addEventListener("click", async (event) => {
      if (!event.isTrusted) return;
      if (!await confirmAction(`\u3053\u306E\u30B5\u30A4\u30C8\uFF08${location.host}\uFF09\u306E\u8A2D\u5B9A\u3092\u524A\u9664\u3057\u307E\u3059\u304B\uFF1F`, { danger: true, okLabel: "\u524A\u9664" })) return;
      deleteSite();
    });
    query("#uf-export-all").addEventListener("click", exportAll);
    query("#uf-import-all").addEventListener("click", () => query("#uf-file-all").click());
    query("#uf-export-site").addEventListener("click", exportSite);
    query("#uf-import-site").addEventListener("click", () => query("#uf-file-site").click());
    query("#uf-file-all").addEventListener("change", importAllFile);
    query("#uf-file-site").addEventListener("change", importSiteFile);
    query("#uf-sync-provider").addEventListener("change", updateSyncProviderFields);
    query("#uf-sync-save").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      onSaveSyncSettings();
    });
    query("#uf-sync-upload").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      onManualUpload();
    });
    query("#uf-sync-download").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      onManualDownload();
    });
    query("#uf-reset").addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      resetAll();
    });
  }
  let confirmResolver = null;
  let confirmLastFocus = null;
  let panelLastFocus = null;
  function confirmAction(message, options = {}) {
    if (!uiRoot) {
      console.warn("[Open Filter] \u78BA\u8A8DUI\u3092\u8868\u793A\u3067\u304D\u306A\u3044\u305F\u3081\u64CD\u4F5C\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F: " + message);
      return Promise.resolve(false);
    }
    if (confirmResolver) return Promise.resolve(false);
    const overlay = uiRoot.querySelector("#uf-confirm");
    const text = uiRoot.querySelector("#uf-confirm-message");
    const ok = uiRoot.querySelector("#uf-confirm-ok");
    const cancel = uiRoot.querySelector("#uf-confirm-cancel");
    if (!overlay || !text || !ok || !cancel) {
      console.warn("[Open Filter] \u78BA\u8A8DUI\u306E\u8981\u7D20\u304C\u898B\u3064\u304B\u3089\u306A\u3044\u305F\u3081\u64CD\u4F5C\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F: " + message);
      return Promise.resolve(false);
    }
    confirmLastFocus = uiRoot.activeElement || document.activeElement;
    text.textContent = String(message || "");
    ok.textContent = options.okLabel || "OK";
    ok.classList.toggle("uf-btn-danger", options.danger === true);
    ok.classList.toggle("uf-btn-primary", options.danger !== true);
    overlay.hidden = false;
    try {
      cancel.focus({ preventScroll: true });
    } catch (error) {
      cancel.focus();
    }
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }
  function closeConfirm(result) {
    if (!confirmResolver) return;
    const resolve = confirmResolver;
    confirmResolver = null;
    const overlay = uiRoot ? uiRoot.querySelector("#uf-confirm") : null;
    if (overlay) overlay.hidden = true;
    if (confirmLastFocus && typeof confirmLastFocus.focus === "function") {
      try {
        confirmLastFocus.focus({ preventScroll: true });
      } catch (error) {
      }
    }
    confirmLastFocus = null;
    resolve(result === true);
  }
  function getFocusable(container) {
    if (!container) return [];
    return Array.from(container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((element) => !element.disabled && !element.hidden && element.getClientRects().length > 0);
  }
  function trapTabKey(event, container) {
    const focusables = getFocusable(container);
    if (!focusables.length) return;
    const active = uiRoot && uiRoot.activeElement ? uiRoot.activeElement : null;
    const index = focusables.indexOf(active);
    if (event.shiftKey) {
      if (index <= 0) {
        event.preventDefault();
        focusables[focusables.length - 1].focus();
      }
    } else if (index === -1 || index === focusables.length - 1) {
      event.preventDefault();
      focusables[0].focus();
    }
  }
  function openPanel() {
    if (!uiRoot) {
      try {
        createUi();
      } catch (error) {
        console.error("[Open Filter] UI \u306E\u521D\u671F\u5316\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
        alert("Open Filter: UI \u3092\u521D\u671F\u5316\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u3053\u306E\u30DA\u30FC\u30B8\u3067\u306F\u8A2D\u5B9A\u753B\u9762\u3092\u958B\u3051\u307E\u305B\u3093\u3002");
        return;
      }
    }
    if (!uiRoot) return;
    ensureUiHost();
    const overlay = uiRoot.querySelector("#uf-overlay");
    if (!overlay) return;
    const wasHidden = overlay.hidden;
    overlay.hidden = false;
    renderAll();
    switchTab("rules");
    if (wasHidden) {
      panelLastFocus = uiRoot.activeElement || document.activeElement;
      const panel = uiRoot.querySelector(".uf-panel");
      if (panel) {
        try {
          panel.focus({ preventScroll: true });
        } catch (error) {
          panel.focus();
        }
      }
    }
  }
  function closePanel() {
    if (pickerState) {
      pickerState.finish();
      return;
    }
    if (!uiRoot) return;
    const overlay = uiRoot.querySelector("#uf-overlay");
    if (overlay) overlay.hidden = true;
    if (panelLastFocus && typeof panelLastFocus.focus === "function") {
      try {
        panelLastFocus.focus({ preventScroll: true });
      } catch (error) {
      }
    }
    panelLastFocus = null;
  }
  function switchTab(name) {
    const query = (selector) => uiRoot.querySelector(selector);
    Array.from(uiRoot.querySelectorAll(".uf-tab")).forEach((button) => {
      const selected = button.dataset.tab === name;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
    });
    for (const tab of ["rules", "site", "data", "help"]) {
      query("#uf-tab-" + tab).hidden = tab !== name;
    }
    if (name === "site") renderSiteTab();
    if (name === "data") renderDataTab();
  }
  function renderAll() {
    if (!uiRoot) return;
    uiRoot.querySelector("#uf-global").checked = state.globalEnabled;
    renderSiteBar();
    renderRuleList();
    renderSiteTab();
    renderDataTab();
    updateUiStats();
    applyTriggerVisibility();
  }
  function renderSiteBar() {
    const element = uiRoot.querySelector("#uf-sitebar");
    const profile = getProfile(false);
    const protectedHost = isCurrentHostProtected();
    const enabled = state.globalEnabled && profile && profile.enabled;
    const count = profile ? profile.rules.length : 0;
    const blocked = storageBlocked ? " \u2014 \u4FDD\u5B58\u505C\u6B62\u4E2D" : "";
    const stateText = protectedHost ? "\u4FDD\u8B77\u4E2D" : enabled ? "\u6709\u52B9" : "\u7121\u52B9";
    element.textContent = `${location.host}${location.pathname} \u2014 ${stateText} / \u30EB\u30FC\u30EB ${count} \u4EF6${blocked}`;
    uiRoot.querySelector("#uf-host").textContent = location.host;
  }
  function createQuarantineNotice(count) {
    const notice = document.createElement("p");
    notice.className = "uf-muted";
    notice.textContent = `\u5FA9\u65E7\u5F85\u3061\u306E\u30EB\u30FC\u30EB ${count} \u4EF6\uFF08\u4E0D\u6B63\u307E\u305F\u306F\u4E0A\u9650\u8D85\u904E\u306E\u305F\u3081\u9069\u7528\u3057\u3066\u3044\u307E\u305B\u3093\u3002\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306B\u306F\u542B\u307E\u308C\u307E\u3059\uFF09`;
    return notice;
  }
  function renderRuleList() {
    const list = uiRoot.querySelector("#uf-rule-list");
    const empty = uiRoot.querySelector("#uf-empty");
    const summary = uiRoot.querySelector("#uf-rule-summary");
    const hereOnly = uiRoot.querySelector("#uf-here-only").checked;
    const formOpen = !uiRoot.querySelector("#uf-form-wrap").hidden;
    const profile = getProfile(false);
    const rules = profile ? profile.rules : [];
    const invalidCount = profile ? profile.invalid.length : 0;
    const visible = hereOnly ? rules.filter((rule) => pageMatches(rule)) : rules;
    list.textContent = "";
    if (!rules.length) {
      empty.hidden = formOpen;
      summary.textContent = invalidCount ? `\u5FA9\u65E7\u5F85\u3061 ${invalidCount} \u4EF6` : "";
      if (invalidCount) list.appendChild(createQuarantineNotice(invalidCount));
      return;
    }
    empty.hidden = true;
    summary.textContent = `${rules.length} \u4EF6\u306E\u30EB\u30FC\u30EB${hereOnly ? `\uFF08\u3053\u306E\u30DA\u30FC\u30B8: ${visible.length} \u4EF6\uFF09` : ""}`;
    if (invalidCount) list.appendChild(createQuarantineNotice(invalidCount));
    for (const rule of visible) list.appendChild(createRuleRow(rule));
    if (!visible.length) {
      const message = document.createElement("p");
      message.className = "uf-muted";
      message.textContent = "\u3053\u306E\u30DA\u30FC\u30B8\u306B\u9069\u7528\u3055\u308C\u308B\u30EB\u30FC\u30EB\u306F\u3042\u308A\u307E\u305B\u3093\u3002";
      list.appendChild(message);
    }
  }
  function createRuleRow(rule) {
    const row = document.createElement("div");
    row.className = "uf-rule";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = rule.enabled;
    check.title = "\u3053\u306E\u30EB\u30FC\u30EB\u3092\u6709\u52B9\u306B\u3059\u308B";
    check.addEventListener("change", (event) => {
      if (!event.isTrusted) return;
      runStateChange(() => {
        rule.enabled = check.checked;
      });
    });
    const main = document.createElement("div");
    main.className = "uf-rule-main";
    const name = document.createElement("div");
    name.className = "uf-rule-name";
    name.textContent = rule.name || rule.selector;
    const desc = document.createElement("div");
    desc.className = "uf-rule-desc";
    desc.textContent = `${rule.selector} \u2014 ${describeRule(rule)}`;
    const meta = document.createElement("div");
    meta.className = "uf-rule-meta";
    const pageOk = pageMatches(rule);
    meta.textContent = pageOk ? `\u3053\u306E\u30DA\u30FC\u30B8\u306E\u4E00\u81F4: ${countRuleMatches(rule)} \u4EF6` : "\u3053\u306E\u30DA\u30FC\u30B8\u306E\u9069\u7528\u5BFE\u8C61\u5916";
    main.appendChild(name);
    main.appendChild(desc);
    main.appendChild(meta);
    const actions = document.createElement("div");
    actions.className = "uf-rule-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "uf-btn";
    edit.textContent = "\u7DE8\u96C6";
    edit.addEventListener("click", () => showForm(rule));
    actions.appendChild(edit);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "uf-btn uf-btn-danger";
    remove.textContent = "\u524A\u9664";
    remove.addEventListener("click", async () => {
      if (!await confirmAction(`\u30EB\u30FC\u30EB\u300C${rule.name || rule.selector}\u300D\u3092\u524A\u9664\u3057\u307E\u3059\u304B\uFF1F`, { danger: true, okLabel: "\u524A\u9664" })) return;
      removeRule(rule.id);
    });
    actions.appendChild(remove);
    row.appendChild(check);
    row.appendChild(main);
    row.appendChild(actions);
    return row;
  }
  function describeRule(rule) {
    let condition = "\u6761\u4EF6\u306A\u3057";
    if (rule.match.type === "count") {
      condition = `\u5B50\u8981\u7D20 ${rule.match.op} ${rule.match.count}`;
    } else if (rule.probe.type === "text") {
      condition = `${rule.match.type === "regex" ? "\u6B63\u898F\u8868\u73FE" : "\u30C6\u30AD\u30B9\u30C8"} ${(rule.match.values || []).join(" / ").slice(0, 60)}`;
    } else if (rule.probe.type === "attr") {
      condition = `${rule.probe.attr} ${rule.match.type === "regex" ? "\u6B63\u898F\u8868\u73FE" : "\u542B\u3080"} ${(rule.match.values || []).join(" / ").slice(0, 60)}`;
    }
    const action = rule.action.type === "hide" ? "\u975E\u8868\u793A" : rule.action.type === "remove" ? "\u524A\u9664" : "CSS";
    const page = rule.pagePattern ? ` \xB7 ${rule.pagePattern}` : "";
    return `${condition} \xB7 ${action}${page}`;
  }
  function countRuleMatches(rule) {
    if (!pageMatches(rule)) return 0;
    let nodes;
    try {
      nodes = document.querySelectorAll(rule.selector);
    } catch (error) {
      return 0;
    }
    const limit = Math.min(nodes.length, MAX_TARGETS);
    let count = 0;
    for (let index = 0; index < limit; index++) {
      const node = nodes[index];
      if (node === document.body || node === document.documentElement) continue;
      if (ruleMatches(node, rule)) count++;
    }
    return count;
  }
  function showForm(rule) {
    if (!rule && isCurrentHostProtected()) {
      alert("Open Filter: \u4FDD\u8B77\u4E2D\u306E\u30B5\u30A4\u30C8\u3067\u306F\u65B0\u3057\u3044\u30EB\u30FC\u30EB\u3092\u4F5C\u6210\u3067\u304D\u307E\u305B\u3093\u3002\u5148\u306B\u4FDD\u8B77\u3092\u89E3\u9664\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      return;
    }
    editingId = rule ? rule.id : null;
    const query = (selector) => uiRoot.querySelector(selector);
    query("#uf-form-title").textContent = rule ? "\u30EB\u30FC\u30EB\u3092\u7DE8\u96C6" : "\u65B0\u898F\u30EB\u30FC\u30EB";
    query("#uf-f-name").value = rule ? rule.name : "";
    query("#uf-f-selector").value = rule ? rule.selector : "";
    query("#uf-f-page").value = rule ? rule.pagePattern : "";
    query("#uf-f-probe").value = rule ? rule.probe.selector : "";
    query("#uf-f-attr").value = rule ? rule.probe.attr : "";
    query("#uf-f-values").value = rule ? (rule.match.values || []).join("\n") : "";
    query("#uf-f-ignore").checked = rule ? rule.match.ignoreCase !== false : true;
    query("#uf-f-op").value = rule ? rule.match.op : ">=";
    query("#uf-f-count").value = rule ? rule.match.count : 0;
    query("#uf-f-action").value = rule ? rule.action.type : "hide";
    query("#uf-f-css").value = rule ? rule.action.css : "";
    query("#uf-f-cond").value = rule ? deriveCond(rule) : "always";
    query("#uf-delete").hidden = !rule;
    const error = query("#uf-form-error");
    error.hidden = true;
    error.textContent = "";
    error.classList.remove("is-info");
    updateFormVisibility();
    query("#uf-rule-list").hidden = true;
    query("#uf-empty").hidden = true;
    query("#uf-form-wrap").hidden = false;
    uiRoot.querySelector(".uf-main").scrollTop = 0;
  }
  function hideForm() {
    editingId = null;
    uiRoot.querySelector("#uf-form-wrap").hidden = true;
    uiRoot.querySelector("#uf-rule-list").hidden = false;
    renderRuleList();
  }
  function deriveCond(rule) {
    if (rule.match.type === "count") return "count";
    if (rule.probe.type === "none") return "always";
    if (rule.probe.type === "attr") {
      return rule.match.type === "regex" ? "attr-regex" : "attr-contains";
    }
    return rule.match.type === "regex" ? "text-regex" : "text-contains";
  }
  function updateFormVisibility() {
    const query = (selector) => uiRoot.querySelector(selector);
    const condition = query("#uf-f-cond").value;
    const action = query("#uf-f-action").value;
    const isAlways = condition === "always";
    const isCount = condition === "count";
    const isAttr = condition === "attr-contains" || condition === "attr-regex";
    const isRegex = condition === "text-regex" || condition === "attr-regex";
    query("#uf-probe-field").hidden = isAlways;
    query("#uf-probe-hint").hidden = isAlways;
    query("#uf-attr-field").hidden = !isAttr;
    query("#uf-values-field").hidden = isAlways || isCount;
    query("#uf-ignore-field").hidden = isAlways || isCount;
    query("#uf-count-field").hidden = !isCount;
    query("#uf-css-field").hidden = action !== "css";
    query("#uf-css-presets").hidden = action !== "css";
    query("#uf-css-hint").hidden = action !== "css";
    const hint = query("#uf-probe-hint");
    if (isCount) {
      hint.textContent = "\u30AB\u30A6\u30F3\u30C8\u5BFE\u8C61\u306E\u5B50\u30BB\u30EC\u30AF\u30BF\u3067\u3059\u3002\u7A7A\u306A\u3089\u5BFE\u8C61\u8981\u7D20\u306E\u76F4\u4E0B\u306E\u5B50\u8981\u7D20\u6570\u3092\u6570\u3048\u307E\u3059\u3002";
    } else if (isAttr) {
      hint.textContent = "\u5224\u5B9A\u306B\u4F7F\u3046\u5B50\u8981\u7D20\u3092\u6307\u5B9A\u3057\u307E\u3059\u3002\u7A7A\u306A\u3089\u5BFE\u8C61\u8981\u7D20\u81EA\u8EAB\u306E\u5C5E\u6027\u3092\u4F7F\u3044\u307E\u3059\u3002";
    } else {
      hint.textContent = "\u30BF\u30A4\u30C8\u30EB\u3084\u30BF\u30B0\u306A\u3069\u3001\u5224\u5B9A\u306B\u4F7F\u3046\u5B50\u8981\u7D20\u3092\u6307\u5B9A\u3057\u307E\u3059\u3002\u7A7A\u306A\u3089\u5BFE\u8C61\u8981\u7D20\u5168\u4F53\u306E\u30C6\u30AD\u30B9\u30C8\u3092\u4F7F\u3044\u307E\u3059\u3002";
    }
    const label = query("#uf-values-label");
    if (isRegex) {
      label.textContent = "\u6761\u4EF6\u5024\uFF081\u884C1\u4EF6\u30FBOR\u3001/pattern/flags \u5F62\u5F0F\u3082\u53EF\uFF09";
    } else {
      label.textContent = "\u6761\u4EF6\u5024\uFF081\u884C1\u4EF6\u30FBOR\uFF09";
    }
  }
  function readForm() {
    const query = (selector2) => uiRoot.querySelector(selector2);
    const selector = query("#uf-f-selector").value.trim();
    if (!selector) throw new Error("\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    if (selector.length > 1e3) throw new Error("\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u304C\u9577\u3059\u304E\u307E\u3059\uFF081000\u6587\u5B57\u307E\u3067\uFF09\u3002");
    try {
      document.querySelectorAll(selector);
    } catch (error) {
      throw new Error("\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u304C\u4E0D\u6B63\u3067\u3059: " + error.message);
    }
    const probeSelector = query("#uf-f-probe").value.trim();
    if (probeSelector) {
      if (probeSelector.length > 1e3) throw new Error("\u5224\u5B9A\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u304C\u9577\u3059\u304E\u307E\u3059\uFF081000\u6587\u5B57\u307E\u3067\uFF09\u3002");
      try {
        document.createElement("div").querySelectorAll(probeSelector);
      } catch (error) {
        throw new Error("\u5224\u5B9A\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u304C\u4E0D\u6B63\u3067\u3059: " + error.message);
      }
    }
    const condition = query("#uf-f-cond").value;
    const action = query("#uf-f-action").value;
    const pagePattern = query("#uf-f-page").value.trim();
    if (pagePattern.length > 500) throw new Error("\u9069\u7528\u30D1\u30B9\u304C\u9577\u3059\u304E\u307E\u3059\uFF08500\u6587\u5B57\u307E\u3067\uFF09\u3002");
    const values = query("#uf-f-values").value.split(/[\r\n]+/).map((value) => value.trim()).filter(Boolean);
    const ignoreCase = query("#uf-f-ignore").checked;
    const attr = query("#uf-f-attr").value.trim();
    if (attr.length > 120) throw new Error("\u5C5E\u6027\u540D\u304C\u9577\u3059\u304E\u307E\u3059\uFF08120\u6587\u5B57\u307E\u3067\uFF09\u3002");
    const count = Number(query("#uf-f-count").value);
    const op = query("#uf-f-op").value;
    const css = query("#uf-f-css").value.trim();
    if (condition === "attr-contains" || condition === "attr-regex") {
      if (!attr) throw new Error("\u5C5E\u6027\u540D\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    }
    if (condition !== "always" && condition !== "count") {
      if (!values.length) throw new Error("\u6761\u4EF6\u5024\u30921\u884C\u4EE5\u4E0A\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      if (values.length > MAX_PATTERNS) throw new Error(`\u6761\u4EF6\u5024\u306F ${MAX_PATTERNS} \u884C\u307E\u3067\u3067\u3059\u3002`);
      if (values.some((value) => value.length > MAX_PATTERN)) {
        throw new Error(`\u6761\u4EF6\u5024\u306F1\u884C ${MAX_PATTERN} \u6587\u5B57\u307E\u3067\u3067\u3059\u3002`);
      }
      if (condition === "text-regex" || condition === "attr-regex") {
        const invalid = values.find((value) => !compileRegex(value, ignoreCase));
        if (invalid) throw new Error(`\u6B63\u898F\u8868\u73FE\u304C\u4E0D\u6B63\u3067\u3059: ${invalid}`);
      }
    }
    if (condition === "count" && (!Number.isFinite(count) || count < 0)) {
      throw new Error("\u5B50\u8981\u7D20\u306E\u6570\u306F0\u4EE5\u4E0A\u306E\u6574\u6570\u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    }
    if (action === "css") {
      if (!css) throw new Error("CSS\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      if (css.includes("{") || css.includes("}")) {
        throw new Error("CSS\u306B\u6CE2\u62EC\u5F27\u306F\u4F7F\u7528\u3067\u304D\u307E\u305B\u3093\u3002\u5BA3\u8A00\u306E\u307F\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      }
      if (/\burl\s*\(|@import|expression\s*\(/i.test(css)) {
        throw new Error("CSS\u306B url() / @import / expression() \u306F\u4F7F\u7528\u3067\u304D\u307E\u305B\u3093\u3002");
      }
      if (css.length > 4e3) throw new Error("CSS\u304C\u9577\u3059\u304E\u307E\u3059\u3002");
    }
    const rule = {
      id: editingId || newRuleId(),
      name: query("#uf-f-name").value.trim(),
      enabled: true,
      selector,
      pagePattern,
      probe: {
        selector: probeSelector,
        type: condition === "always" || condition === "count" ? "none" : condition.startsWith("attr") ? "attr" : "text",
        attr
      },
      match: {
        type: condition === "count" ? "count" : condition === "text-regex" || condition === "attr-regex" ? "regex" : "contains",
        values,
        ignoreCase,
        op,
        count
      },
      action: { type: action, css: action === "css" ? css : "" }
    };
    if (editingId) {
      const profile = getProfile(false);
      const previous = profile && profile.rules.find((item) => item.id === editingId);
      if (previous) rule.enabled = previous.enabled;
    }
    return rule;
  }
  function onSave() {
    try {
      if (!editingId && isCurrentHostProtected()) {
        alert("Open Filter: \u4FDD\u8B77\u4E2D\u306E\u30B5\u30A4\u30C8\u3067\u306F\u65B0\u3057\u3044\u30EB\u30FC\u30EB\u3092\u4F5C\u6210\u3067\u304D\u307E\u305B\u3093\u3002\u5148\u306B\u4FDD\u8B77\u3092\u89E3\u9664\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
        return;
      }
      const rule = readForm();
      const profile = getProfile(true);
      const editing = editingId;
      const saved = runStateChange(() => {
        if (editing) {
          const index = profile.rules.findIndex((item) => item.id === editing);
          if (index >= 0) profile.rules[index] = rule;
          else profile.rules.push(rule);
        } else {
          profile.rules.push(rule);
        }
        profile.enabled = true;
      });
      if (!saved) return;
      hideForm();
    } catch (error) {
      showFormError(error.message);
    }
  }
  async function onDeleteRule() {
    if (!editingId) return;
    if (!await confirmAction("\u3053\u306E\u30EB\u30FC\u30EB\u3092\u524A\u9664\u3057\u307E\u3059\u304B\uFF1F", { danger: true, okLabel: "\u524A\u9664" })) return;
    const id = editingId;
    if (removeRule(id)) hideForm();
  }
  function onPreview() {
    try {
      const rule = readForm();
      let nodes;
      try {
        nodes = document.querySelectorAll(rule.selector);
      } catch (error) {
        throw new Error("\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u304C\u4E0D\u6B63\u3067\u3059\u3002");
      }
      const limit = Math.min(nodes.length, MAX_TARGETS);
      let count = 0;
      for (let index = 0; index < limit; index++) {
        if (ruleMatches(nodes[index], rule)) count++;
      }
      const pageOk = pageMatches(rule);
      showFormInfo(
        `\u5019\u88DC ${nodes.length} \u4EF6 / \u4E00\u81F4 ${count} \u4EF6` + (pageOk ? "" : "\uFF08\u3053\u306E\u30DA\u30FC\u30B8\u306F\u9069\u7528\u30D1\u30B9\u5916\u3067\u3059\uFF09") + (nodes.length > MAX_TARGETS ? `\uFF08\u4E0A\u9650 ${MAX_TARGETS} \u4EF6\u3067\u6253\u3061\u5207\u308A\uFF09` : "")
      );
    } catch (error) {
      showFormError(error.message);
    }
  }
  function removeRule(id) {
    const profile = getProfile(false);
    if (!profile) return false;
    if (!createBackup("\u30EB\u30FC\u30EB\u524A\u9664")) {
      alert("Open Filter: \u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u30EB\u30FC\u30EB\u524A\u9664\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      return false;
    }
    return runStateChange(() => {
      profile.rules = profile.rules.filter((rule) => rule.id !== id);
    });
  }
  function deleteSite() {
    if (!createBackup("\u30B5\u30A4\u30C8\u524A\u9664")) {
      alert("Open Filter: \u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u30B5\u30A4\u30C8\u8A2D\u5B9A\u306E\u524A\u9664\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      return false;
    }
    const changed = runStateChange(() => {
      delete state.sites[location.host];
    });
    if (changed) hideForm();
    return changed;
  }
  function showFormError(message) {
    const error = uiRoot.querySelector("#uf-form-error");
    error.textContent = message;
    error.hidden = false;
    error.classList.remove("is-info");
  }
  function showFormInfo(message) {
    const error = uiRoot.querySelector("#uf-form-error");
    error.textContent = message;
    error.hidden = false;
    error.classList.add("is-info");
  }
  function startPicker(onPick, options = {}) {
    if (pickerState) return;
    const pickerHost = document.createElement("div");
    pickerHost.id = PICKER_ID;
    pickerHost.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    const root = pickerHost.attachShadow({ mode: "closed" });
    applyShadowStyles(root, `
            :host { all: initial; }
            .box {
                position: fixed; display: none; border: 2px solid #0066cc;
                background: rgba(0,102,204,.14); border-radius: 3px;
                pointer-events: none; box-sizing: border-box; z-index: 2;
            }
            .label {
                position: fixed; display: none; max-width: min(90vw, 560px);
                padding: 2px 6px; border-radius: 4px; background: #0066cc; color: #fff;
                font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                pointer-events: none; z-index: 3;
            }
            .tip {
                position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
                max-width: min(92vw, 640px); padding: 8px 14px; border-radius: 10px;
                background: rgba(20,20,22,.92); color: #fff;
                font: 12px/1.5 system-ui, -apple-system, sans-serif;
                text-align: center; pointer-events: none; z-index: 4;
                box-shadow: 0 4px 16px rgba(0,0,0,.3);
            }
        `);
    const box = document.createElement("div");
    box.className = "box";
    const label = document.createElement("div");
    label.className = "label";
    const tip = document.createElement("div");
    tip.className = "tip";
    tip.textContent = options.tip || "\u30AF\u30EA\u30C3\u30AF\u307E\u305F\u306F\u77E2\u5370\u30AD\u30FC\u3067\u9078\u629E / Shift+\u30AF\u30EA\u30C3\u30AF\u3067\u89AA\u3078 / Enter\u3067\u6C7A\u5B9A / Esc\u3067\u30AD\u30E3\u30F3\u30BB\u30EB";
    root.appendChild(box);
    root.appendChild(label);
    root.appendChild(tip);
    document.documentElement.appendChild(pickerHost);
    const uiWasHidden = uiHost ? uiHost.style.display : "";
    if (uiHost) uiHost.style.display = "none";
    let current = null;
    let lastX = 0;
    let lastY = 0;
    let raf = 0;
    let shiftHeld = false;
    const isOwn = (element) => {
      if (!element) return true;
      if (element === pickerHost || element === uiHost) return true;
      if (element.closest && (element.closest("#" + HOST_ID) || element.closest("#" + PICKER_ID))) return true;
      return false;
    };
    const isTopLevel = (element) => {
      return !element || element === document.body || element === document.documentElement || element === pickerHost || element === uiHost || element.closest && (element.closest("#" + HOST_ID) || element.closest("#" + PICKER_ID));
    };
    const resolveTarget = () => {
      if (!current) return null;
      const parent = current.parentElement;
      const target = shiftHeld && parent && !isOwn(parent) ? parent : current;
      return isTopLevel(target) ? current : target;
    };
    const describe = (element) => {
      let text = element.tagName.toLowerCase();
      if (element.id) text += "#" + element.id;
      const classes = Array.from(element.classList || []).slice(0, 2);
      if (classes.length) text += "." + classes.join(".");
      const content = normalizeText(element.textContent || "").slice(0, 40);
      return content ? `${text} \u2014 ${content}` : text;
    };
    const update = () => {
      raf = 0;
      const element = document.elementFromPoint(lastX, lastY);
      if (!element || isOwn(element)) {
        current = null;
        box.style.display = "none";
        label.style.display = "none";
        return;
      }
      current = element;
      const target = resolveTarget();
      if (!target || isTopLevel(target)) {
        box.style.display = "none";
        label.style.display = "none";
        return;
      }
      const rect = target.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = rect.left + "px";
      box.style.top = rect.top + "px";
      box.style.width = rect.width + "px";
      box.style.height = rect.height + "px";
      label.textContent = describe(target);
      label.style.display = "block";
      const labelWidth = label.getBoundingClientRect().width;
      const left = Math.max(0, Math.min(rect.left, window.innerWidth - labelWidth - 4));
      const top = rect.top > 24 ? rect.top - 22 : rect.bottom + 4;
      label.style.left = left + "px";
      label.style.top = top + "px";
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onMove = (event) => {
      lastX = event.clientX;
      lastY = event.clientY;
      schedule();
    };
    const onDown = (event) => {
      lastX = event.clientX;
      lastY = event.clientY;
      update();
    };
    const onClick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (!event.isTrusted) return;
      if (!current) return;
      const picked = resolveTarget();
      finish();
      try {
        onPick(picked);
      } catch (error) {
        console.warn("[Open Filter] \u30D4\u30C3\u30AB\u30FC\u306E\u51E6\u7406\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
      }
    };
    const onKey = (event) => {
      if (event.type === "keyup") {
        if (event.key === "Shift") {
          shiftHeld = false;
          schedule();
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish();
        return;
      }
      if (event.key === "Shift") {
        shiftHeld = event.type === "keydown";
        schedule();
        return;
      }
      const step = event.shiftKey ? 2 : 24;
      const moves = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step]
      };
      if (moves[event.key]) {
        event.preventDefault();
        event.stopPropagation();
        if (lastX === 0 && lastY === 0) {
          lastX = window.innerWidth / 2;
          lastY = window.innerHeight / 2;
        }
        lastX = Math.max(0, Math.min(window.innerWidth - 1, lastX + moves[event.key][0]));
        lastY = Math.max(0, Math.min(window.innerHeight - 1, lastY + moves[event.key][1]));
        update();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (!current) update();
        if (!current) return;
        const picked = resolveTarget();
        finish();
        try {
          onPick(picked);
        } catch (error) {
          console.warn("[Open Filter] \u30D4\u30C3\u30AB\u30FC\u306E\u51E6\u7406\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
        }
      }
    };
    const onContext = (event) => event.preventDefault();
    const onScroll = () => schedule();
    const self = { finish };
    function finish() {
      if (pickerState !== self) return;
      pickerState = null;
      shiftHeld = false;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onKey, true);
      document.removeEventListener("contextmenu", onContext, true);
      window.removeEventListener("scroll", onScroll, true);
      pickerHost.remove();
      if (uiHost) uiHost.style.display = uiWasHidden;
    }
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKey, true);
    document.addEventListener("contextmenu", onContext, true);
    window.addEventListener("scroll", onScroll, true);
    pickerState = self;
  }
  function pickTarget(fromParent = false) {
    if (isCurrentHostProtected()) {
      alert("Open Filter: \u4FDD\u8B77\u4E2D\u306E\u30B5\u30A4\u30C8\u3067\u306F\u8981\u7D20\u3092\u9078\u629E\u3067\u304D\u307E\u305B\u3093\u3002\u5148\u306B\u4FDD\u8B77\u3092\u89E3\u9664\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      return;
    }
    startPicker((element) => {
      const target = fromParent ? element.parentElement || element : element;
      const parentMode = fromParent && target !== element;
      const selector = buildSelector(target);
      uiRoot.querySelector("#uf-f-selector").value = selector;
      const nameInput = uiRoot.querySelector("#uf-f-name");
      if (!nameInput.value) {
        const text = normalizeText(target.textContent || "").slice(0, 40);
        if (text) nameInput.value = text;
      }
      showFormInfo(`${parentMode ? "\u89AA\u8981\u7D20\u3092\u9078\u629E" : "\u9078\u629E"}: ${selector}\uFF08\u4E00\u81F4 ${safeCount(selector)} \u4EF6\uFF09`);
    }, { tip: fromParent ? "\u6D88\u3057\u305F\u3044\u8981\u7D20\u306E\u89AA\u3092\u30AF\u30EA\u30C3\u30AF / Shift+\u30AF\u30EA\u30C3\u30AF\u3067\u3055\u3089\u306B\u4E0A\u306E\u89AA\u3078 / Enter\u3067\u6C7A\u5B9A / Esc\u3067\u30AD\u30E3\u30F3\u30BB\u30EB" : "\u975E\u8868\u793A\u306B\u3057\u305F\u3044\u8981\u7D20\u3092\u30AF\u30EA\u30C3\u30AF / Shift+\u30AF\u30EA\u30C3\u30AF\u3067\u89AA\u3078 / \u77E2\u5370\u30AD\u30FC\u3067\u79FB\u52D5 / Enter\u3067\u6C7A\u5B9A / Esc\u3067\u30AD\u30E3\u30F3\u30BB\u30EB" });
  }
  function pickProbe() {
    if (isCurrentHostProtected()) {
      alert("Open Filter: \u4FDD\u8B77\u4E2D\u306E\u30B5\u30A4\u30C8\u3067\u306F\u8981\u7D20\u3092\u9078\u629E\u3067\u304D\u307E\u305B\u3093\u3002\u5148\u306B\u4FDD\u8B77\u3092\u89E3\u9664\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      return;
    }
    const targetSelector = uiRoot.querySelector("#uf-f-selector").value.trim();
    if (!targetSelector) {
      showFormError("\u5148\u306B\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
      return;
    }
    let hasTarget = false;
    try {
      hasTarget = document.querySelectorAll(targetSelector).length > 0;
    } catch (error) {
      hasTarget = false;
    }
    if (!hasTarget) {
      showFormError("\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u306B\u4E00\u81F4\u3059\u308B\u8981\u7D20\u304C\u3053\u306E\u30DA\u30FC\u30B8\u306B\u3042\u308A\u307E\u305B\u3093\u3002");
      return;
    }
    startPicker((element) => {
      let ancestor = null;
      try {
        ancestor = element.closest(targetSelector);
      } catch (error) {
        ancestor = null;
      }
      if (!ancestor) {
        showFormError("\u9078\u629E\u3057\u305F\u8981\u7D20\u306F\u5BFE\u8C61\u30BB\u30EC\u30AF\u30BF\u306E\u5B50\u5B6B\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002\u5BFE\u8C61\u8981\u7D20\u306E\u4E2D\u304B\u3089\u9078\u3093\u3067\u304F\u3060\u3055\u3044\u3002");
        return;
      }
      const relative = buildRelativeSelector(ancestor, element);
      uiRoot.querySelector("#uf-f-probe").value = relative;
      showFormInfo(relative ? `\u5224\u5B9A\u5BFE\u8C61: ${relative}` : "\u5224\u5B9A\u5BFE\u8C61: \u5BFE\u8C61\u8981\u7D20\u81EA\u8EAB");
    }, { tip: "\u5224\u5B9A\u306B\u4F7F\u3046\u30BF\u30A4\u30C8\u30EB\u30FB\u30BF\u30B0\u306A\u3069\u306E\u8981\u7D20\u3092\u30AF\u30EA\u30C3\u30AF\u307E\u305F\u306F\u77E2\u5370\u30AD\u30FC\u3067\u9078\u629E / Enter\u3067\u6C7A\u5B9A / Esc\u3067\u30AD\u30E3\u30F3\u30BB\u30EB" });
  }
  function renderSiteTab() {
    if (!uiRoot) return;
    const query = (selector) => uiRoot.querySelector(selector);
    const profile = getProfile(false);
    query("#uf-site-host").textContent = location.host;
    const protectedHost = isCurrentHostProtected();
    query("#uf-site-enabled").checked = profile ? profile.enabled : false;
    query("#uf-site-protected").checked = protectedHost;
    query("#uf-show-frames").checked = state.ui.showInFrames;
    query("#uf-hide-trigger").checked = state.ui.hideTrigger === true;
    const protectedNote = query("#uf-site-protected-note");
    if (protectedNote) {
      const matched = (state.ui.protectedSites || []).filter((pattern) => {
        return hostMatchesProtectedPattern(location.host, pattern) || hostMatchesProtectedPattern(location.hostname, pattern);
      });
      protectedNote.textContent = matched.length ? `\u4FDD\u8B77\u4E2D\u3067\u3059\uFF08${matched.join(", ")}\uFF09\u3002\u30D5\u30A3\u30EB\u30BF\u306F\u9069\u7528\u3055\u308C\u307E\u305B\u3093\u3002\u89E3\u9664\u3059\u308B\u306B\u306F\u30C1\u30A7\u30C3\u30AF\u3092\u5916\u3057\u3066\u304F\u3060\u3055\u3044\u3002` : "\u4FDD\u8B77\u4E2D\u306F\u30D5\u30A3\u30EB\u30BF\u3092\u9069\u7528\u305B\u305A\u3001\u6B6F\u8ECA\u30DC\u30BF\u30F3\u3082\u975E\u8868\u793A\u306B\u3057\u307E\u3059\u3002\u3053\u306E\u30DA\u30FC\u30B8\u306E\u5185\u5BB9\u304B\u3089\u65B0\u3057\u3044\u30EB\u30FC\u30EB\u3092\u4F5C\u308B\u64CD\u4F5C\u3082\u7121\u52B9\u306B\u306A\u308A\u307E\u3059\u3002\u4FDD\u8B77\u306F\u30DB\u30B9\u30C8\u5358\u4F4D\u3067\u4FDD\u5B58\u3055\u308C\u307E\u3059\u3002";
    }
    query("#uf-site-path").textContent = location.pathname;
    const count = profile ? profile.rules.length : 0;
    const active = profile ? profile.rules.filter((rule) => rule.enabled && pageMatches(rule)).length : 0;
    const invalid = profile ? profile.invalid.length : 0;
    query("#uf-site-count").textContent = `\u30EB\u30FC\u30EB ${count} \u4EF6 / \u3053\u306E\u30DA\u30FC\u30B8\u3067\u6709\u52B9 ${active} \u4EF6` + (invalid ? ` / \u5FA9\u65E7\u5F85\u3061 ${invalid} \u4EF6` : "");
  }
  function renderDataTab() {
    if (!uiRoot) return;
    const element = uiRoot.querySelector("#uf-storage-info");
    try {
      const json = JSON.stringify(state);
      const bytes = new Blob([json]).size;
      const sites = Object.keys(state.sites).length;
      const rules = Object.values(state.sites).reduce((total, profile) => {
        return total + (profile.rules ? profile.rules.length : 0);
      }, 0);
      const invalid = Object.values(state.sites).reduce((total, profile) => {
        return total + (profile.invalid ? profile.invalid.length : 0);
      }, 0);
      element.textContent = `${sites} \u30B5\u30A4\u30C8 / ${rules} \u30EB\u30FC\u30EB / \u5FA9\u65E7\u5F85\u3061 ${invalid} \u4EF6 / \u7D04 ${formatBytes(bytes)}` + (storageBlocked ? "\uFF08\u4FDD\u5B58\u505C\u6B62\u4E2D\uFF09" : "");
    } catch (error) {
      element.textContent = "\u30B5\u30A4\u30BA\u3092\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002";
    }
    const query = (selector) => uiRoot.querySelector(selector);
    const syncEnabled = query("#uf-sync-enabled");
    if (syncEnabled) {
      syncEnabled.checked = state.sync.enabled;
      query("#uf-sync-auto-upload").checked = state.sync.autoUpload;
      query("#uf-sync-auto-download").checked = state.sync.autoDownload;
      query("#uf-sync-provider").value = getSyncProvider();
      const gistInput = query("#uf-gist-id");
      if (uiRoot.activeElement !== gistInput) gistInput.value = state.sync.gistId;
      const token = getSyncToken();
      query("#uf-gist-token").placeholder = token ? "\u4FDD\u5B58\u6E08\u307F\uFF08\u5909\u66F4\u3059\u308B\u5834\u5408\u306E\u307F\u5165\u529B\uFF09" : "ghp_...";
      const gasUrlInput = query("#uf-gas-url");
      if (uiRoot.activeElement !== gasUrlInput) gasUrlInput.value = state.sync.gasUrl;
      const gasKey = getGasKey();
      query("#uf-gas-key").placeholder = gasKey ? "\u4FDD\u5B58\u6E08\u307F\uFF08\u5909\u66F4\u3059\u308B\u5834\u5408\u306E\u307F\u5165\u529B\uFF09" : "\u5171\u6709\u30AD\u30FC";
      const gasTransport = query("#uf-gas-transport");
      if (gasTransport) gasTransport.value = getGasTransport();
      updateSyncProviderFields();
      const status = query("#uf-sync-status");
      status.textContent = syncStatus || (state.sync.lastSyncAt ? "\u6700\u7D42\u540C\u671F: " + formatDateTime(state.sync.lastSyncAt) : "\u672A\u540C\u671F");
      status.classList.toggle("is-error", syncStatusIsError);
    }
  }
  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(2) + " MB";
  }
  function buildExportState() {
    const exported = JSON.parse(JSON.stringify(state));
    if (exported.ui) {
      exported.ui.protectedSites = [];
      exported.ui.hideTrigger = false;
    }
    if (exported.sync) {
      exported.sync.gistId = "";
      exported.sync.gasUrl = "";
    }
    return exported;
  }
  function exportAll() {
    downloadJson(buildExportState(), `open-filter-all-${dateStamp()}.json`);
  }
  function exportSite() {
    const profile = getProfile(false);
    if (!profile) {
      alert("\u3053\u306E\u30B5\u30A4\u30C8\u306B\u306F\u8A2D\u5B9A\u304C\u3042\u308A\u307E\u305B\u3093\u3002");
      return;
    }
    const host = location.host.replace(/[^a-z0-9.-]/gi, "_");
    downloadJson({ version: SCHEMA_VERSION, host: location.host, profile }, `open-filter-${host}-${dateStamp()}.json`);
  }
  function dateStamp() {
    const date = /* @__PURE__ */ new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  }
  function downloadJson(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    (document.body || document.documentElement).appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2e3);
  }
  function readJsonFile(file, callback) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        callback(JSON.parse(String(reader.result)));
      } catch (error) {
        alert("JSON\u306E\u8AAD\u307F\u8FBC\u307F\u306B\u5931\u6557\u3057\u307E\u3057\u305F: " + error.message);
      }
    };
    reader.onerror = () => alert("\u30D5\u30A1\u30A4\u30EB\u306E\u8AAD\u307F\u8FBC\u307F\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002");
    reader.readAsText(file);
  }
  function validateImportData(data, kind) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return "JSON\u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059\u3002";
    }
    const version = Number(data.version);
    if (Number.isFinite(version) && version > SCHEMA_VERSION) {
      return "\u3053\u306E\u30B9\u30AF\u30EA\u30D7\u30C8\u3088\u308A\u65B0\u3057\u3044\u30D0\u30FC\u30B8\u30E7\u30F3\u306E\u8A2D\u5B9A\u3067\u3059\uFF08version " + version + "\uFF09\u3002\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3002";
    }
    if (kind === "all") {
      if (!data.sites || typeof data.sites !== "object" || Array.isArray(data.sites)) {
        return "\u5168\u4F53\u8A2D\u5B9A\u306EJSON\u3067\u306F\u3042\u308A\u307E\u305B\u3093\uFF08sites \u304C\u3042\u308A\u307E\u305B\u3093\uFF09\u3002\n\u30B5\u30A4\u30C8\u5225\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u306F\u300C\u3053\u306E\u30B5\u30A4\u30C8\u306B\u30A4\u30F3\u30DD\u30FC\u30C8\u300D\u3092\u4F7F\u7528\u3057\u3066\u304F\u3060\u3055\u3044\u3002";
      }
      if (Object.keys(data.sites).length > MAX_SITES) {
        return "\u30B5\u30A4\u30C8\u6570\u304C\u4E0A\u9650\uFF08" + MAX_SITES + "\uFF09\u3092\u8D85\u3048\u3066\u3044\u308B\u305F\u3081\u8AAD\u307F\u8FBC\u3081\u307E\u305B\u3093\u3002";
      }
    }
    return "";
  }
  function countImported(imported) {
    const profiles = Object.values(imported.sites || {});
    return {
      sites: profiles.length,
      rules: profiles.reduce((total, profile) => total + profile.rules.length, 0),
      quarantined: profiles.reduce((total, profile) => total + profile.invalid.length, 0)
    };
  }
  function importAllFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    readJsonFile(file, (data) => {
      const error = validateImportData(data, "all");
      if (error) {
        alert(error);
        return;
      }
      const imported = normalizeState(data);
      imported.sync = Object.assign({}, state.sync);
      imported.ui.protectedSites = state.ui.protectedSites.slice();
      imported.ui.hideTrigger = state.ui.hideTrigger;
      const counts = countImported(imported);
      const quarantineNote = counts.quarantined ? `
\u4E0D\u6B63\u306A\u30EB\u30FC\u30EB ${counts.quarantined} \u4EF6\u306F\u5FA9\u65E7\u5F85\u3061\u3068\u3057\u3066\u4FDD\u6301\u3057\u307E\u3059\u3002` : "";
      confirmAction(`\u73FE\u5728\u306E\u3059\u3079\u3066\u306E\u8A2D\u5B9A\u3092\u3001${counts.sites} \u30B5\u30A4\u30C8 / ${counts.rules} \u30EB\u30FC\u30EB\u3067\u7F6E\u304D\u63DB\u3048\u307E\u3059\u304B\uFF1F
\u73FE\u5728\u306E\u8A2D\u5B9A\u306F\u81EA\u52D5\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u3057\u307E\u3059\u3002${quarantineNote}`, { danger: true, okLabel: "\u7F6E\u304D\u63DB\u3048\u308B" }).then((ok) => {
        if (!ok) return;
        if (!createBackup("\u5168\u4F53\u30A4\u30F3\u30DD\u30FC\u30C8")) {
          alert("\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u30A4\u30F3\u30DD\u30FC\u30C8\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
          return;
        }
        if (!runStateChange(() => {
          state = imported;
        })) {
          alert("\u30A4\u30F3\u30DD\u30FC\u30C8\u3057\u305F\u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002");
          return;
        }
        hideForm();
      });
    });
  }
  function importSiteFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    readJsonFile(file, (data) => {
      const error = validateImportData(data, "site");
      if (error) {
        alert(error);
        return;
      }
      const profile = data.profile && typeof data.profile === "object" ? data.profile : Array.isArray(data.rules) ? data : null;
      if (!profile) {
        alert("\u30B5\u30A4\u30C8\u8A2D\u5B9A\u306EJSON\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002");
        return;
      }
      const host = String(data.host || "").trim();
      const message = host && host !== location.host ? `\u3053\u306E\u8A2D\u5B9A\u306F ${host} \u7528\u3067\u3059\u3002\u73FE\u5728\u306E\u30B5\u30A4\u30C8\uFF08${location.host}\uFF09\u306E\u8A2D\u5B9A\u3092\u4E0A\u66F8\u304D\u3057\u3066\u30A4\u30F3\u30DD\u30FC\u30C8\u3057\u307E\u3059\u304B\uFF1F
\u73FE\u5728\u306E\u8A2D\u5B9A\u306F\u81EA\u52D5\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u3057\u307E\u3059\u3002` : "\u3053\u306E\u30B5\u30A4\u30C8\u306E\u8A2D\u5B9A\u3092\u4E0A\u66F8\u304D\u3057\u3066\u30A4\u30F3\u30DD\u30FC\u30C8\u3057\u307E\u3059\u304B\uFF1F\n\u73FE\u5728\u306E\u8A2D\u5B9A\u306F\u81EA\u52D5\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u3057\u307E\u3059\u3002";
      confirmAction(message, { danger: true, okLabel: "\u4E0A\u66F8\u304D" }).then((ok) => {
        if (!ok) return;
        if (!createBackup("\u30B5\u30A4\u30C8\u30A4\u30F3\u30DD\u30FC\u30C8")) {
          alert("\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u30A4\u30F3\u30DD\u30FC\u30C8\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
          return;
        }
        const importedProfile = normalizeProfile(profile);
        if (!runStateChange(() => {
          state.sites[location.host] = importedProfile;
        })) {
          alert("\u30A4\u30F3\u30DD\u30FC\u30C8\u3057\u305F\u8A2D\u5B9A\u306E\u4FDD\u5B58\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002");
          return;
        }
        hideForm();
      });
    });
  }
  async function resetAll() {
    if (!await confirmAction("\u3059\u3079\u3066\u306E\u30B5\u30A4\u30C8\u306E\u8A2D\u5B9A\u3092\u524A\u9664\u3057\u307E\u3059\u3002\u3088\u308D\u3057\u3044\u3067\u3059\u304B\uFF1F\n\uFF08Gist/GAS \u306E\u30C8\u30FC\u30AF\u30F3\u30FB\u5171\u6709\u30AD\u30FC\u3082\u524A\u9664\u3055\u308C\u307E\u3059\uFF09", { danger: true, okLabel: "\u524A\u9664" })) return;
    if (!createBackup("\u5168\u8A2D\u5B9A\u524A\u9664")) {
      alert("\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u306B\u5931\u6557\u3057\u305F\u305F\u3081\u3001\u524A\u9664\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002");
      return;
    }
    if (!runStateChange(() => {
      state = createDefaultState();
    }, { skipSync: true })) {
      alert("\u8A2D\u5B9A\u306E\u524A\u9664\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002");
      return;
    }
    store.set(SYNC_TOKEN_KEY, "");
    store.set(SYNC_GAS_KEY, "");
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = 0;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = 0;
    }
    syncStatus = "";
    syncStatusIsError = false;
    hideForm();
    renderAll();
  }
  function updateUiStats() {
    if (!uiRoot) return;
    const statsElement = uiRoot.querySelector("#uf-stats");
    if (statsElement) {
      const parts = [];
      if (stats.hidden) parts.push(`\u975E\u8868\u793A ${stats.hidden}`);
      if (stats.styled) parts.push(`CSS ${stats.styled}`);
      if (stats.removed) parts.push(`\u524A\u9664 ${stats.removed}`);
      if (stats.capped) parts.push("\u4E0A\u9650\u5230\u9054");
      statsElement.textContent = parts.join(" / ");
    }
    const badge = uiRoot.querySelector("#uf-badge");
    if (badge) {
      badge.textContent = stats.hidden ? String(stats.hidden) : "";
      badge.hidden = !stats.hidden;
    }
  }
  function hookHistory() {
    const onChange = () => {
      if (location.href === lastUrl) return;
      let previousPath = "";
      try {
        previousPath = new URL(lastUrl).pathname;
      } catch (error) {
        previousPath = "";
      }
      lastUrl = location.href;
      let currentPath = "";
      try {
        currentPath = new URL(lastUrl).pathname;
      } catch (error) {
        currentPath = "";
      }
      if (previousPath === currentPath) return;
      refreshPageCss();
      applyAll();
      syncObserver();
      if (uiRoot) renderAll();
    };
    try {
      const wrap = (name) => {
        const original = history[name];
        if (typeof original !== "function") return;
        history[name] = function(...args) {
          const result = original.apply(this, args);
          setTimeout(onChange, 0);
          return result;
        };
      };
      wrap("pushState");
      wrap("replaceState");
    } catch (error) {
      console.warn("[Open Filter] history \u306E\u30D5\u30C3\u30AF\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
    }
    window.addEventListener("popstate", () => setTimeout(onChange, 0));
    window.addEventListener("hashchange", () => setTimeout(onChange, 0));
  }
  function registerMenu() {
    try {
      if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand("Open Filter \u8A2D\u5B9A\u3092\u958B\u304F", openPanel);
        GM_registerMenuCommand("\u6B6F\u8ECA\u30DC\u30BF\u30F3\uFF08\u2699\uFF09\u306E\u8868\u793A\u3092\u5207\u308A\u66FF\u3048\u308B", toggleTriggerVisibility);
        GM_registerMenuCommand("\u76F4\u524D\u306E\u30D0\u30C3\u30AF\u30A2\u30C3\u30D7\u304B\u3089\u5FA9\u5143", restoreLatestBackup);
        GM_registerMenuCommand("\u3053\u306E\u30B5\u30A4\u30C8\u306E\u4FDD\u8B77\u3092\u5207\u308A\u66FF\u3048\u308B", toggleSiteProtection);
      }
    } catch (error) {
    }
  }
  function watchStorage() {
    try {
      if (typeof GM_addValueChangeListener !== "function") return;
      GM_addValueChangeListener(STORAGE_KEY, (name, oldValue, newValue, remote) => {
        if (!remote || newValue == null) return;
        if (storageBlocked) return;
        try {
          if (newValue === JSON.stringify(state)) return;
        } catch (error) {
        }
        const previous = state;
        state = loadState();
        if (storageBlocked) {
          state = previous;
          if (uiRoot) renderAll();
          return;
        }
        refreshPageCss();
        applyAll();
        syncObserver();
        scheduleSyncUpload();
        if (!uiRoot) return;
        renderAll();
        if (editingId) {
          showFormInfo("\u5225\u306E\u30BF\u30D6\u3067\u8A2D\u5B9A\u304C\u5909\u66F4\u3055\u308C\u307E\u3057\u305F\u3002\u7DE8\u96C6\u4E2D\u306E\u5185\u5BB9\u306F\u4FDD\u5B58\u6642\u306B\u4E0A\u66F8\u304D\u3055\u308C\u307E\u3059\u3002");
        }
      });
    } catch (error) {
    }
  }
  function init() {
    if (IS_TOP_FRAME) registerMenu();
    if (loadedCorrupt) saveState({ skipSync: true });
    try {
      createUi();
    } catch (error) {
      console.error("[Open Filter] UI \u306E\u521D\u671F\u5316\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
    }
    try {
      refreshPageCss();
      applyAll();
      syncObserver();
    } catch (error) {
      console.error("[Open Filter] \u30D5\u30A3\u30EB\u30BF\u306E\u521D\u671F\u5316\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
    }
    try {
      hookHistory();
    } catch (error) {
      console.warn("[Open Filter] history \u306E\u30D5\u30C3\u30AF\u306B\u5931\u6557\u3057\u307E\u3057\u305F", error);
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !dynamicPending) return;
      dynamicPending = false;
      if (getActiveRules().length) applyAll();
    });
    watchStorage();
    initSync();
    if (loadedCorrupt) notifyCorruptOnce();
    if (storageBlocked) notifyStorageBlocked();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
