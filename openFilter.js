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
// @connect      api.github.com
// @connect      gist.githubusercontent.com
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '3.9.3';
    const SCHEMA_VERSION = 3;
    const STORAGE_KEY = 'open_filter_state_v3';
    const SYNC_TOKEN_KEY = 'open_filter_gist_token';
    const SYNC_GAS_KEY = 'open_filter_gas_key';
    const BACKUP_LATEST_KEY = 'open_filter_backup_latest';
    const BACKUP_PREVIOUS_KEY = 'open_filter_backup_previous';
    const HOST_ID = 'open-filter-root';
    const PICKER_ID = 'open-filter-picker';
    const HIDDEN_CLASS = 'open-filter-hidden';
    const CSS_CLASS_PREFIX = 'open-filter-css-';
    const MAX_TARGETS = 5000;
    const MAX_TEXT = 4000;
    const MAX_PATTERN = 500;
    const MAX_PATTERNS = 50;
    const MAX_SITES = 300;
    const MAX_RULES_PER_SITE = 500;
    const MAX_QUARANTINE = 100;
    const MAX_QUARANTINE_BYTES = 20000;
    const MAX_PROTECTED_SITES = 100;
    const IS_TOP_FRAME = window.top === window.self;
    const RUNTIME_VERSION = (() => {
        try {
            if (typeof GM_info !== 'undefined' && GM_info && GM_info.script && GM_info.script.version) {
                return String(GM_info.script.version);
            }
        } catch (error) {
            // GM_info 非対応環境では定数へフォールバック
        }
        return VERSION;
    })();

    // ------------------------------------------------------------------
    // ストレージ (GM_* API / localStorage フォールバック)
    // ------------------------------------------------------------------

    const store = {
        get(key, fallback) {
            try {
                if (typeof GM_getValue === 'function') {
                    const value = GM_getValue(key, null);
                    return value == null ? fallback : value;
                }
                const value = localStorage.getItem(key);
                return value == null ? fallback : value;
            } catch (error) {
                return fallback;
            }
        },
        read(key) {
            try {
                if (typeof GM_getValue === 'function') {
                    return { ok: true, value: GM_getValue(key, null) };
                }
                return { ok: true, value: localStorage.getItem(key) };
            } catch (error) {
                return { ok: false, error };
            }
        },
        set(key, value) {
            try {
                if (typeof GM_setValue === 'function') {
                    GM_setValue(key, value);
                    return true;
                }
                localStorage.setItem(key, value);
                return true;
            } catch (error) {
                console.warn('[Open Filter] 設定の保存に失敗しました', error);
                return false;
            }
        },
        addStyle(css) {
            try {
                if (typeof GM_addStyle === 'function') {
                    const element = GM_addStyle(css);
                    if (element && element.nodeType === 1) return element;
                }
            } catch (error) {
                console.warn('[Open Filter] CSSの注入に失敗しました', error);
            }
            return null;
        }
    };

    // ------------------------------------------------------------------
    // 設定
    // ------------------------------------------------------------------

    let loadedCorrupt = false;
    let storageBlocked = false;
    let storageBlockedReason = '';
    let storageBlockedNotified = false;
    let state = loadState();

    function newRuleId() {
        return 'uf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function createDefaultState() {
        return {
            version: SCHEMA_VERSION,
            globalEnabled: true,
            sites: Object.create(null),
            ui: { showInFrames: false, hideTrigger: false, protectedSites: [] },
            sync: {
                enabled: false,
                provider: 'gist',
                gistId: '',
                gasUrl: '',
                gasTransport: 'get',
                autoUpload: true,
                autoDownload: true,
                dirty: false,
                lastSyncAt: ''
            }
        };
    }

    function normalizeState(raw) {
        const out = createDefaultState();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
        if (raw.globalEnabled === false) out.globalEnabled = false;
        if (raw.ui && raw.ui.showInFrames === true) out.ui.showInFrames = true;
        if (raw.ui && raw.ui.hideTrigger === true) out.ui.hideTrigger = true;
        if (raw.ui && Array.isArray(raw.ui.protectedSites)) {
            out.ui.protectedSites = normalizeProtectedSites(raw.ui.protectedSites);
        }
        if (raw.sync && typeof raw.sync === 'object') {
            out.sync.enabled = raw.sync.enabled === true;
            out.sync.provider = raw.sync.provider === 'gas' ? 'gas' : 'gist';
            out.sync.gistId = String(raw.sync.gistId || '').slice(0, 100);
            out.sync.gasUrl = String(raw.sync.gasUrl || '').slice(0, 1000);
            out.sync.gasTransport = raw.sync.gasTransport === 'post' ? 'post' : 'get';
            out.sync.autoUpload = raw.sync.autoUpload !== false;
            out.sync.autoDownload = raw.sync.autoDownload !== false;
            out.sync.dirty = raw.sync.dirty === true;
            out.sync.lastSyncAt = String(raw.sync.lastSyncAt || '').slice(0, 40);
        }
        if (raw.sites && typeof raw.sites === 'object' && !Array.isArray(raw.sites)) {
            let siteCount = 0;
            for (const [host, profile] of Object.entries(raw.sites)) {
                if (siteCount >= MAX_SITES) break;
                if (!host || !profile || typeof profile !== 'object') continue;
                out.sites[host] = normalizeProfile(profile);
                siteCount++;
            }
        }
        return out;
    }

    function normalizeProtectedHost(value) {
        let host = String(value || '').trim().toLowerCase();
        if (!host || host.length > 253) return '';
        const wildcard = host.startsWith('*.');
        if (wildcard) host = host.slice(2);
        if (!/^[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(host)) return '';
        if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return '';
        return wildcard ? '*.' + host : host;
    }

    function normalizeProtectedSites(list) {
        const out = [];
        const seen = new Set();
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
        if (rule.startsWith('*.')) {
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
        return list.some((pattern) => hostMatchesProtectedPattern(host, pattern) ||
            hostMatchesProtectedPattern(hostname, pattern));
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
        const seen = new Set();
        for (const rawRule of profile.rules) {
            if (out.rules.length >= MAX_RULES_PER_SITE) {
                addQuarantined(out, rawRule, '上限超過');
                continue;
            }
            const rule = normalizeRule(rawRule);
            if (!rule) {
                addQuarantined(out, rawRule, '不正なルール');
                continue;
            }
            while (seen.has(rule.id)) rule.id = newRuleId();
            seen.add(rule.id);
            out.rules.push(rule);
        }
        if (Array.isArray(profile.invalid)) {
            for (const entry of profile.invalid) addQuarantined(out, entry, '復旧待ち');
        }
        return out;
    }

    function addQuarantined(profile, rawRule, reason) {
        if (!profile || !Array.isArray(profile.invalid)) return;
        if (profile.invalid.length >= MAX_QUARANTINE) return;
        if (!rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) return;
        let entry;
        try {
            const json = JSON.stringify(rawRule);
            if (json.length > MAX_QUARANTINE_BYTES) {
                entry = {
                    id: String(rawRule.id || '').slice(0, 120),
                    selector: String(rawRule.selector || '').slice(0, 200),
                    reason: reason + '（サイズ超過のため要約）'
                };
            } else {
                entry = Object.assign(Object.create(null), rawRule, { reason: String(rawRule.reason || reason) });
            }
        } catch (error) {
            return;
        }
        profile.invalid.push(entry);
    }

    function normalizeRule(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const selector = String(raw.selector || '').trim();
        if (!selector || selector.length > 1000) return null;
        try {
            document.querySelectorAll(selector);
        } catch (error) {
            return null;
        }
        const probe = raw.probe && typeof raw.probe === 'object' ? raw.probe : {};
        const probeSelector = String(probe.selector || '');
        if (probeSelector.length > 1000) return null;
        if (probeSelector) {
            try {
                document.createElement('div').querySelectorAll(probeSelector);
            } catch (error) {
                return null;
            }
        }
        const match = raw.match && typeof raw.match === 'object' ? raw.match : {};
        const action = raw.action && typeof raw.action === 'object' ? raw.action : {};
        const actionType = ['hide', 'remove', 'css'].includes(action.type) ? action.type : 'hide';
        const actionCss = String(action.css || '');
        if (actionCss.length > 4000) return null;
        if (actionType === 'css' && (actionCss.includes('{') || actionCss.includes('}'))) return null;
        if (actionType === 'css' && /\burl\s*\(|@import|expression\s*\(/i.test(actionCss)) return null;
        const probeType = ['none', 'text', 'attr'].includes(probe.type) ? probe.type : 'none';
        const matchType = ['contains', 'regex', 'count'].includes(match.type) ? match.type : 'contains';
        return {
            id: String(raw.id || newRuleId()).replace(/[^a-zA-Z0-9_-]/g, '') || newRuleId(),
            name: String(raw.name || '').slice(0, 120),
            enabled: raw.enabled !== false,
            selector: selector,
            pagePattern: String(raw.pagePattern || '').slice(0, 500),
            probe: {
                selector: probeSelector,
                type: probeType,
                attr: String(probe.attr || '').slice(0, 120)
            },
            match: {
                type: matchType,
                values: Array.isArray(match.values)
                    ? match.values.map((value) => String(value).slice(0, MAX_PATTERN)).slice(0, MAX_PATTERNS)
                    : [],
                ignoreCase: match.ignoreCase !== false,
                op: ['>=', '<=', '==', '>', '<'].includes(match.op) ? match.op : '>=',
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
            blockStorage('設定の読み込みに失敗したため、');
            return createDefaultState();
        }
        const raw = read.value;
        let parsed = null;
        if (raw) {
            try {
                parsed = JSON.parse(raw);
            } catch (error) {
                console.warn('[Open Filter] 設定の読み込みに失敗しました', error);
                // 破損データを上書きせず退避し、復旧の手掛かりを残す
                try {
                    store.set(STORAGE_KEY + '_corrupt_' + Date.now(), String(raw));
                } catch (backupError) {
                    console.warn('[Open Filter] 破損設定のバックアップに失敗しました', backupError);
                }
                loadedCorrupt = true;
                parsed = null;
            }
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const version = Number(parsed.version);
            if (Number.isFinite(version) && version > SCHEMA_VERSION) {
                // 未知の新スキーマを既定値へ変換して保存するとデータを壊すため、書込みを停止する
                blockStorage('このスクリプトより新しいバージョンの設定データを検出したため、');
            }
        }
        return normalizeState(parsed);
    }

    function blockStorage(reason) {
        storageBlocked = true;
        if (reason) storageBlockedReason = reason;
        console.warn('[Open Filter] ' + storageBlockedReason + '設定の保存を停止します。');
    }

    function notifyStorageBlocked() {
        if (storageBlockedNotified) return;
        storageBlockedNotified = true;
        const message = 'Open Filter: ' + (storageBlockedReason || '設定データを保護するため、') +
            '設定の保存を停止しています。ページを再読み込みしてから操作してください。';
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
            console.warn('[Open Filter] 設定の保存に失敗しました', error);
            notifySaveFailure();
            return false;
        }
        if (!skipSync) scheduleSyncUpload();
        return true;
    }

    function notifySaveFailure() {
        try {
            alert('Open Filter: 設定の保存に失敗しました。ストレージの空きを確認してください。');
        } catch (error) {
            console.warn('[Open Filter] 設定を保存できませんでした', error);
        }
    }

    function notifyCorruptOnce() {
        try {
            alert('Open Filter: 設定データが破損していたため退避し、初期状態で起動しました。');
        } catch (error) {
            console.warn('[Open Filter] 設定データが破損していました', error);
        }
    }

    // 変更前スナップショットを取り、保存に失敗したらメモリ上の状態も元へ戻す
    function snapshotState() {
        try {
            return JSON.stringify(state);
        } catch (error) {
            return '';
        }
    }

    function restoreStateSnapshot(snapshot) {
        if (!snapshot) return false;
        try {
            state = normalizeState(JSON.parse(snapshot));
            return true;
        } catch (error) {
            console.warn('[Open Filter] 変更前の状態へ戻せませんでした', error);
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
            console.warn('[Open Filter] 設定の変更に失敗しました', error);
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

    // 破壊的操作の直前に直前状態を退避する（最新と1つ前の2世代を保持）
    function createBackup(reason) {
        try {
            const previous = store.get(BACKUP_LATEST_KEY, '');
            if (typeof previous === 'string' && previous) store.set(BACKUP_PREVIOUS_KEY, previous);
            const payload = JSON.stringify({
                at: new Date().toISOString(),
                reason: String(reason || ''),
                state
            });
            return store.set(BACKUP_LATEST_KEY, payload);
        } catch (error) {
            console.warn('[Open Filter] バックアップの作成に失敗しました', error);
            return false;
        }
    }

    function readLatestBackup() {
        try {
            const raw = store.get(BACKUP_LATEST_KEY, '');
            if (typeof raw !== 'string' || !raw) return null;
            const data = JSON.parse(raw);
            if (!data || typeof data !== 'object' || !data.state || typeof data.state !== 'object') return null;
            return data;
        } catch (error) {
            return null;
        }
    }

    async function restoreLatestBackup() {
        const backup = readLatestBackup();
        if (!backup) {
            alert('Open Filter: 復元できるバックアップがありません。');
            return;
        }
        const backupVersion = Number(backup.state.version);
        if (Number.isFinite(backupVersion) && backupVersion > SCHEMA_VERSION) {
            alert('Open Filter: このバックアップは新しいバージョンの設定のため復元できません。');
            return;
        }
        const when = formatDateTime(backup.at);
        const reason = backup.reason ? '（' + backup.reason + '）' : '';
        if (!(await confirmAction('バックアップ ' + when + reason + ' から設定を復元しますか？\n現在の設定は上書きされます。', { danger: true, okLabel: '復元' }))) return;
        if (!createBackup('復元前')) {
            alert('Open Filter: 現在の設定のバックアップに失敗したため、復元を中止しました。');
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
        alert('Open Filter: バックアップから復元しました（トークン/共有キーは復元されません）。');
    }

    // ------------------------------------------------------------------
    // クラウド同期 (GitHub Gist)
    // ------------------------------------------------------------------

    function getSyncToken() {
        if (typeof GM_getValue !== 'function') return '';
        const value = GM_getValue(SYNC_TOKEN_KEY, '');
        return typeof value === 'string' ? value : '';
    }

    function setSyncToken(token) {
        if (typeof GM_setValue !== 'function') {
            throw new Error('GM_setValue unavailable; refusing insecure localStorage fallback');
        }
        GM_setValue(SYNC_TOKEN_KEY, String(token || ''));
    }

    function getGasKey() {
        if (typeof GM_getValue !== 'function') return '';
        const value = GM_getValue(SYNC_GAS_KEY, '');
        return typeof value === 'string' ? value : '';
    }

    function setGasKey(key) {
        if (typeof GM_setValue !== 'function') {
            throw new Error('GM_setValue unavailable; refusing insecure localStorage fallback');
        }
        GM_setValue(SYNC_GAS_KEY, String(key || ''));
    }

    function getSyncProvider() {
        return state.sync.provider === 'gas' ? 'gas' : 'gist';
    }

    function getGasTransport() {
        return state.sync.gasTransport === 'post' ? 'post' : 'get';
    }

    function syncReady() {
        if (getSyncProvider() === 'gas') {
            return Boolean(String(state.sync.gasUrl || '').trim() && getGasKey());
        }
        return Boolean(getSyncToken());
    }

    function isValidGasUrl(value) {
        try {
            const url = new URL(String(value || '').trim());
            return url.protocol === 'https:' &&
                url.hostname === 'script.google.com' &&
                url.pathname.startsWith('/macros/');
        } catch (error) {
            return false;
        }
    }

    function isValidGistRawUrl(value) {
        try {
            const url = new URL(String(value || '').trim());
            return url.protocol === 'https:' && url.hostname === 'gist.githubusercontent.com';
        } catch (error) {
            return false;
        }
    }

    function isDestructiveRule(rule) {
        const type = rule && rule.action ? rule.action.type : '';
        return type === 'remove' || type === 'css';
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
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return '同期データの形式が不正です。';
        }
        const version = Number(data.version);
        if (Number.isFinite(version) && version > SCHEMA_VERSION) {
            return 'リモート設定がこのスクリプトより新しいバージョンです。';
        }
        if (!data.sites || typeof data.sites !== 'object' || Array.isArray(data.sites)) {
            return '同期データに sites がありません。';
        }
        if (Object.keys(data.sites).length > MAX_SITES) {
            return '同期データのサイト数が上限（' + MAX_SITES + '）を超えています。';
        }
        return '';
    }

    function normalizeGistId(value) {
        const text = String(value || '').trim();
        const match = text.match(/([0-9a-f]{20,})/i);
        return match ? match[1] : text;
    }

    function formatDateTime(value) {
        try {
            const date = new Date(value);
            if (Number.isNaN(date.getTime())) return String(value || '');
            return date.toLocaleString();
        } catch (error) {
            return String(value || '');
        }
    }

    function setSyncStatus(message, isError) {
        syncStatus = String(message || '');
        syncStatusIsError = isError === true;
        if (!uiRoot) return;
        const element = uiRoot.querySelector('#uf-sync-status');
        if (!element) return;
        element.textContent = syncStatus;
        element.classList.toggle('is-error', syncStatusIsError);
    }

    function githubRequest(method, url, body, token) {
        return new Promise((resolve, reject) => {
            const headers = {
                'Accept': 'application/vnd.github+json',
                'Authorization': 'Bearer ' + token,
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'OpenFilter/' + RUNTIME_VERSION
            };
            if (body) headers['Content-Type'] = 'application/json';
            GM_xmlhttpRequest({
                method,
                url,
                headers,
                data: body ? JSON.stringify(body) : undefined,
                timeout: 20000,
                onload: (response) => {
                    if (response.status >= 200 && response.status < 300) {
                        try {
                            resolve(response.responseText ? JSON.parse(response.responseText) : null);
                        } catch (error) {
                            reject(new Error('GitHub API 応答の解析に失敗しました。'));
                        }
                        return;
                    }
                    let message = 'GitHub API エラー (' + response.status + ')';
                    try {
                        const errorData = JSON.parse(response.responseText);
                        if (errorData && errorData.message) message += ': ' + errorData.message;
                    } catch (error) {
                        // JSON でないエラー応答はステータスのみ表示
                    }
                    reject(new Error(message));
                },
                onerror: () => reject(new Error('GitHub API への接続に失敗しました。')),
                ontimeout: () => reject(new Error('GitHub API がタイムアウトしました。'))
            });
        });
    }

    function githubRequestText(url, token) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                headers: {
                    'Authorization': 'Bearer ' + token,
                    'User-Agent': 'OpenFilter/' + RUNTIME_VERSION
                },
                timeout: 20000,
                onload: (response) => {
                    if (response.status >= 200 && response.status < 300) {
                        resolve(response.responseText);
                        return;
                    }
                    reject(new Error('Gist ファイルの取得に失敗しました (' + response.status + ')'));
                },
                onerror: () => reject(new Error('Gist ファイルへの接続に失敗しました。')),
                ontimeout: () => reject(new Error('Gist ファイルの取得がタイムアウトしました。'))
            });
        });
    }

    function gasRequest(method, content) {
        return new Promise((resolve, reject) => {
            const url = String(state.sync.gasUrl || '').trim();
            const key = getGasKey();
            if (!url) {
                reject(new Error('GAS の Web アプリ URL が設定されていません。'));
                return;
            }
            if (!isValidGasUrl(url)) {
                reject(new Error('GAS の URL は https://script.google.com/macros/s/.../exec を指定してください。'));
                return;
            }
            if (!key) {
                reject(new Error('GAS の共有キーが設定されていません。'));
                return;
            }

            const headers = { 'User-Agent': 'OpenFilter/' + RUNTIME_VERSION };
            let requestMethod = method;
            let requestUrl = url;
            let data;
            if (method === 'GET') {
                if (getGasTransport() === 'post') {
                    // 新しい GAS スクリプトでは、キーを URL ではなく本文で送る
                    requestMethod = 'POST';
                    headers['Content-Type'] = 'text/plain;charset=UTF-8';
                    data = JSON.stringify({ key, action: 'fetch' });
                } else {
                    requestUrl += (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key);
                }
            } else {
                headers['Content-Type'] = 'text/plain;charset=UTF-8';
                data = JSON.stringify({ key, content });
            }

            GM_xmlhttpRequest({
                method: requestMethod,
                url: requestUrl,
                headers,
                data,
                timeout: 20000,
                onload: (response) => {
                    if (response.status >= 200 && response.status < 300) {
                        try {
                            const parsed = JSON.parse(response.responseText);
                            if (parsed && parsed.error) {
                                reject(new Error('GAS: ' + parsed.error));
                                return;
                            }
                            resolve(parsed);
                        } catch (error) {
                            reject(new Error('GAS の応答を解析できませんでした。'));
                        }
                        return;
                    }
                    reject(new Error('GAS エラー (' + response.status + ')'));
                },
                onerror: () => reject(new Error('GAS への接続に失敗しました。')),
                ontimeout: () => reject(new Error('GAS がタイムアウトしました。'))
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
            syncedAt: syncedAt || new Date().toISOString()
        };
    }

    async function fetchRemotePayload() {
        const provider = getSyncProvider();
        if (provider === 'gas') {
            return gasRequest('GET');
        }
        const token = getSyncToken();
        const gistId = normalizeGistId(state.sync.gistId);
        if (!gistId) throw new Error('Gist ID が設定されていません。');
        const gist = await githubRequest('GET', 'https://api.github.com/gists/' + encodeURIComponent(gistId), null, token);
        const file = gist.files && gist.files['open-filter.json'];
        if (!file) throw new Error('Gist に open-filter.json がありません。');
        let content = file.content;
        if (file.truncated && file.raw_url) {
            if (!isValidGistRawUrl(file.raw_url)) {
                throw new Error('Gist の raw URL が不正なため取得を中止しました。');
            }
            content = await githubRequestText(file.raw_url, token);
        }
        try {
            return JSON.parse(content);
        } catch (error) {
            throw new Error('同期データの JSON が不正です。');
        }
    }

    function hasRemoteConflict(remote) {
        if (!remote || typeof remote !== 'object') return false;
        if (!remote.sites || typeof remote.sites !== 'object') return false;
        const remoteSyncedAt = typeof remote.syncedAt === 'string' ? remote.syncedAt : '';
        if (!state.sync.lastSyncAt) return true;
        if (!remoteSyncedAt) return true;
        return remoteSyncedAt > state.sync.lastSyncAt;
    }

    async function checkRemoteConflict() {
        const provider = getSyncProvider();
        if (provider === 'gist' && !normalizeGistId(state.sync.gistId)) return null;
        let remote;
        try {
            remote = await fetchRemotePayload();
        } catch (error) {
            // リモートにファイルがまだない場合は競合なしとして新規アップロードを許可する
            if (/open-filter\.json/.test(String(error && error.message))) return null;
            throw error;
        }
        if (!hasRemoteConflict(remote)) return null;
        return { remoteSyncedAt: typeof remote.syncedAt === 'string' ? remote.syncedAt : '' };
    }

    async function syncUpload(options = {}) {
        if (typeof GM_xmlhttpRequest !== 'function') {
            throw new Error('GM_xmlhttpRequest が利用できません。');
        }
        if (syncBusy) throw new Error('別の同期処理が実行中です。');
        const force = options.force === true;
        if (storageBlocked) {
            throw new Error('設定の保存が停止中のため、アップロードを中止しました。');
        }

        const provider = getSyncProvider();
        if (provider === 'gist' && !getSyncToken()) {
            throw new Error('GitHub トークンが設定されていません。');
        }
        if (provider === 'gas') {
            if (!String(state.sync.gasUrl || '').trim()) {
                throw new Error('GAS の Web アプリ URL が設定されていません。');
            }
            if (!getGasKey()) throw new Error('GAS の共有キーが設定されていません。');
        }

        syncBusy = true;
        try {
            if (!force) {
                const conflict = await checkRemoteConflict();
                if (conflict) {
                    return { conflict: true, remoteSyncedAt: conflict.remoteSyncedAt };
                }
            }
            const syncedAt = new Date().toISOString();
            const payload = buildSyncPayload(syncedAt);
            const content = JSON.stringify(payload, null, 2);
            let result;

            if (provider === 'gas') {
                await gasRequest('POST', content);
                const current = JSON.stringify(buildSyncPayload(syncedAt), null, 2);
                if (current === content) state.sync.dirty = false;
                result = { provider, at: syncedAt };
            } else {
                const token = getSyncToken();
                state.sync.gistId = normalizeGistId(state.sync.gistId);
                let gistId = state.sync.gistId;
                let created = false;

                if (!gistId) {
                    const response = await githubRequest('POST', 'https://api.github.com/gists', {
                        description: 'Open Filter settings',
                        public: false,
                        files: { 'open-filter.json': { content } }
                    }, token);
                    gistId = response.id;
                    state.sync.gistId = gistId;
                    created = true;
                } else {
                    await githubRequest('PATCH', 'https://api.github.com/gists/' + encodeURIComponent(gistId), {
                        files: { 'open-filter.json': { content } }
                    }, token);
                }

                if (created) {
                    state.sync.dirty = false;
                } else {
                    // アップロード中に変更がなければ未同期フラグを解除
                    const current = JSON.stringify(buildSyncPayload(syncedAt), null, 2);
                    if (current === content) state.sync.dirty = false;
                }
                result = { provider, gistId, at: syncedAt, created };
            }

            state.sync.lastSyncAt = syncedAt;
            saveState({ skipSync: true });
            scheduleSyncPoll();

            if (uiRoot) {
                if (provider === 'gist' && result.gistId) {
                    const gistInput = uiRoot.querySelector('#uf-gist-id');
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
        if (typeof GM_xmlhttpRequest !== 'function') {
            throw new Error('GM_xmlhttpRequest が利用できません。');
        }
        if (syncBusy) throw new Error('別の同期処理が実行中です。');
        const silent = options.silent === true;
        const force = options.force === true;
        const provider = getSyncProvider();

        if (provider === 'gist' && !getSyncToken()) {
            throw new Error('GitHub トークンが設定されていません。');
        }
        if (provider === 'gas') {
            if (!String(state.sync.gasUrl || '').trim()) {
                throw new Error('GAS の Web アプリ URL が設定されていません。');
            }
            if (!getGasKey()) throw new Error('GAS の共有キーが設定されていません。');
        }
        if (provider === 'gist') {
            state.sync.gistId = normalizeGistId(state.sync.gistId);
            if (!state.sync.gistId) throw new Error('Gist ID が設定されていません。');
        }

        if (state.sync.dirty && !force) {
            if (silent) return { skipped: true, reason: 'dirty' };
            if (!(await confirmAction('ローカルに未同期の変更があります。リモートの内容で上書きしますか？', { danger: true, okLabel: '上書き' }))) {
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
                return { skipped: true, reason: 'up-to-date' };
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
                // 空のリモートデータでローカル設定を静かに消さない
                if (silent) return { skipped: true, reason: 'empty-remote' };
                if (!(await confirmAction('リモートの設定が空です。ローカルの設定を空にしますか？', { danger: true, okLabel: '空にする' }))) {
                    return { canceled: true };
                }
            }

            const destructiveCount = countDestructiveRules(normalized.sites);
            if (destructiveCount > 0) {
                if (silent) return { skipped: true, reason: 'destructive', destructiveCount };
                if (!(await confirmAction(
                    'リモート設定に削除/CSS変更ルールが ' + destructiveCount + ' 件含まれています。適用しますか？\n適用前に現在の設定を自動バックアップします。',
                    { danger: true, okLabel: '適用' }
                ))) {
                    return { canceled: true };
                }
            }

            if (snapshotState() !== startedSnapshot) {
                // ダウンロード中にローカル設定が変わった場合は、黙って上書きしない
                if (silent) return { skipped: true, reason: 'changed-during-download' };
                if (!(await confirmAction('ダウンロード中にローカル設定が変更されました。リモートの内容で上書きしますか？', { danger: true, okLabel: '上書き' }))) {
                    return { canceled: true };
                }
            }

            normalized.ui.protectedSites = state.ui.protectedSites.slice();
            // 歯車の表示設定は端末ごとのUI設定のため、同期で上書きしない
            normalized.ui.hideTrigger = state.ui.hideTrigger;
            normalized.sync = {
                enabled: state.sync.enabled,
                provider: provider,
                gistId: state.sync.gistId,
                gasUrl: state.sync.gasUrl,
                autoUpload: state.sync.autoUpload,
                autoDownload: state.sync.autoDownload,
                dirty: false,
                lastSyncAt: data.syncedAt || new Date().toISOString()
            };
            if (!createBackup('同期ダウンロード')) {
                throw new Error('バックアップに失敗したため、同期の適用を中止しました。');
            }
            if (!runStateChange(() => { state = normalized; }, { skipSync: true })) {
                throw new Error('同期設定の保存に失敗しました。');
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
        }, 5000);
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
                setSyncStatus('同期競合: リモートに新しい変更があります。手動でアップロードまたはダウンロードしてください。', true);
                return;
            }
            setSyncStatus('自動アップロード完了');
        } catch (error) {
            setSyncStatus('自動アップロード失敗: ' + error.message, true);
        }
    }

    function scheduleSyncPoll() {
        if (!IS_TOP_FRAME) return;
        if (!state.sync.enabled || !state.sync.autoDownload) return;
        if (!syncReady()) return;
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = setTimeout(runSyncPoll, 5 * 60 * 1000);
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
                    setSyncStatus('リモートの変更を適用しました');
                } else if (result && result.skipped && result.reason === 'destructive') {
                    setSyncStatus('削除/CSS変更ルールを含むリモート設定のため自動適用をスキップしました。', true);
                } else if (result && result.skipped && result.reason === 'changed-during-download') {
                    setSyncStatus('ダウンロード中にローカル設定が変更されたため自動適用をスキップしました。', true);
                }
            } catch (error) {
                setSyncStatus('定期同期に失敗: ' + error.message, true);
            }
        }
        scheduleSyncPoll();
    }

    function initSync() {
        if (!IS_TOP_FRAME) return;
        if (storageBlocked) return;

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            if (pollTimer) clearTimeout(pollTimer);
            runSyncPoll();
        });
        window.addEventListener('online', () => {
            if (document.hidden) return;
            if (pollTimer) clearTimeout(pollTimer);
            runSyncPoll();
        });

        if (!state.sync.enabled) return;
        if (!syncReady()) return;
        if (state.sync.dirty) {
            setSyncStatus('未同期の変更があります。アップロードしてください。', true);
            return;
        }
        if (state.sync.autoDownload && (state.sync.gistId || state.sync.gasUrl)) {
            setTimeout(async () => {
                try {
                    const result = await syncDownload({ silent: true });
                    if (result && result.applied) {
                        setSyncStatus('起動時にリモート設定を適用しました');
                    } else if (result && result.skipped && result.reason === 'empty-remote') {
                        setSyncStatus('空のリモート設定をスキップしました');
                    } else if (result && result.skipped && result.reason === 'destructive') {
                        setSyncStatus('削除/CSS変更ルールを含むリモート設定のため自動適用をスキップしました。手動でダウンロードしてください。', true);
                    } else if (result && result.skipped && result.reason === 'changed-during-download') {
                        setSyncStatus('ダウンロード中にローカル設定が変更されたため自動適用をスキップしました。', true);
                    } else if (result && result.skipped && result.reason !== 'up-to-date') {
                        setSyncStatus('自動ダウンロードをスキップしました', true);
                    }
                } catch (error) {
                    setSyncStatus('自動ダウンロード失敗: ' + error.message, true);
                }
            }, 1500);
        }
        scheduleSyncPoll();
    }

    function onSaveSyncSettings() {
        if (!uiRoot) return;
        const provider = uiRoot.querySelector('#uf-sync-provider').value === 'gas' ? 'gas' : 'gist';
        const enabled = uiRoot.querySelector('#uf-sync-enabled').checked;
        const autoUpload = uiRoot.querySelector('#uf-sync-auto-upload').checked;
        const autoDownload = uiRoot.querySelector('#uf-sync-auto-download').checked;
        const tokenInput = uiRoot.querySelector('#uf-gist-token');
        const gistInput = uiRoot.querySelector('#uf-gist-id');
        const gasUrlInput = uiRoot.querySelector('#uf-gas-url');
        const gasTransportInput = uiRoot.querySelector('#uf-gas-transport');
        const keyInput = uiRoot.querySelector('#uf-gas-key');
        const token = tokenInput.value.trim();
        const gasKey = keyInput.value.trim();

        if (provider === 'gas') {
            const gasUrl = gasUrlInput.value.trim();
            // 空欄は「未設定」として許可し、設定済みの場合は GAS の URL だけを許可する
            if (gasUrl && !isValidGasUrl(gasUrl)) {
                setSyncStatus('GAS URL は https://script.google.com/macros/s/.../exec を指定してください。', true);
                return;
            }
        }

        const snapshot = snapshotState();
        state.sync.provider = provider;
        state.sync.enabled = enabled;
        state.sync.autoUpload = autoUpload;
        state.sync.autoDownload = autoDownload;
        if (provider === 'gist') {
            state.sync.gistId = normalizeGistId(gistInput.value);
        } else {
            state.sync.gasUrl = gasUrlInput.value.trim();
            state.sync.gasTransport = gasTransportInput && gasTransportInput.value === 'post' ? 'post' : 'get';
        }
        if (!saveState({ skipSync: true })) {
            restoreStateSnapshot(snapshot);
            setSyncStatus('同期設定の保存に失敗しました。', true);
            return;
        }

        // 秘密情報は設定本体の保存が成功してから更新する
        if (provider === 'gist') {
            if (token) setSyncToken(token);
            tokenInput.value = '';
        } else {
            if (gasKey) setGasKey(gasKey);
            keyInput.value = '';
        }

        setSyncStatus('同期設定を保存しました');
        renderDataTab();
        scheduleSyncPoll();
    }

    function updateSyncProviderFields() {
        if (!uiRoot) return;
        const provider = uiRoot.querySelector('#uf-sync-provider').value;
        uiRoot.querySelector('#uf-gist-fields').hidden = provider !== 'gist';
        uiRoot.querySelector('#uf-gas-fields').hidden = provider !== 'gas';
    }

    async function onManualUpload() {
        if (syncBusy) return;
        setSyncStatus('アップロード中...');
        try {
            let result = await syncUpload();
            if (result && result.conflict) {
                const overwrite = await confirmAction(
                    'リモートに新しい変更があります。ローカルの内容で上書きしますか？\n（先にダウンロードするとリモートの変更を取り込めます）',
                    { danger: true, okLabel: '上書き' }
                );
                if (!overwrite) {
                    setSyncStatus('アップロードをキャンセルしました');
                    return;
                }
                result = await syncUpload({ force: true });
            }
            setSyncStatus('アップロード完了: ' + formatDateTime(result.at));
            renderDataTab();
        } catch (error) {
            setSyncStatus('アップロード失敗: ' + error.message, true);
        }
    }

    async function onManualDownload() {
        if (syncBusy) return;
        if (state.sync.dirty && !(await confirmAction('ローカルに未同期の変更があります。リモートの内容で上書きしますか？', { danger: true, okLabel: '上書き' }))) {
            return;
        }
        setSyncStatus('ダウンロード中...');
        try {
            const result = await syncDownload({ force: true });
            if (result && result.applied) {
                setSyncStatus('ダウンロード完了');
                renderAll();
            } else if (result && result.canceled) {
                setSyncStatus('ダウンロードをキャンセルしました');
            } else if (result && result.skipped) {
                if (result.reason === 'changed-during-download') {
                    setSyncStatus('ダウンロード中にローカル設定が変更されたため中止しました', true);
                } else {
                    setSyncStatus('リモートに新しい変更はありません');
                }
            } else {
                setSyncStatus('リモートに新しい変更はありません');
            }
        } catch (error) {
            setSyncStatus('ダウンロード失敗: ' + error.message, true);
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
        const pattern = String(rule.pagePattern || '').trim();
        if (!pattern) return true;
        return location.pathname.startsWith(pattern);
    }

    // ------------------------------------------------------------------
    // 文字列・セレクタ・正規表現ユーティリティ
    // ------------------------------------------------------------------

    function normalizeText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function escapeCssIdent(value) {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            return CSS.escape(String(value));
        }
        return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => '\\' + char);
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
        if (!element || element.nodeType !== 1) return '';

        const attrNames = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'data-component', 'itemprop'];
        for (const attr of attrNames) {
            const value = element.getAttribute(attr);
            if (!value || value.length >= 80) continue;
            const selector = `[${attr}="${value.replace(/["\\]/g, '\\$&')}"]`;
            if (safeCount(selector) === 1) return selector;
        }

        if (element.id && isStableClass(element.id) && !/\d{3,}/.test(element.id)) {
            const idSelector = '#' + escapeCssIdent(element.id);
            if (safeCount(idSelector) === 1) return idSelector;
        }

        const parts = [];
        let current = element;
        let depth = 0;
        while (current && current.nodeType === 1 && depth < 7) {
            let part;
            if (current.id && isStableClass(current.id) && !/\d{3,}/.test(current.id)) {
                part = '#' + escapeCssIdent(current.id);
            } else {
                part = current.tagName.toLowerCase();
                const classes = Array.from(current.classList).filter(isStableClass).slice(0, 2);
                if (classes.length) part += '.' + classes.map(escapeCssIdent).join('.');

                const parent = current.parentElement;
                if (parent) {
                    const sameTag = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
                    if (sameTag.length > 1) {
                        part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
                    }
                }
            }

            parts.unshift(part);
            const candidate = parts.join(' > ');
            if (safeCount(candidate) === 1) return candidate;
            if (parts.length >= 6) break;
            current = current.parentElement;
            depth++;
        }
        return parts.join(' > ');
    }

    function buildRelativeSelector(ancestor, element) {
        if (!ancestor || !element || ancestor === element || !ancestor.contains(element)) return '';
        const parts = [];
        let current = element;
        let guard = 0;
        while (current && current !== ancestor && guard < 8) {
            let part;
            if (current.id && isStableClass(current.id) && !/\d{3,}/.test(current.id)) {
                part = '#' + escapeCssIdent(current.id);
            } else {
                part = current.tagName.toLowerCase();
                const classes = Array.from(current.classList).filter(isStableClass).slice(0, 1);
                if (classes.length) {
                    part += '.' + escapeCssIdent(classes[0]);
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
        return parts.join(' > ');
    }

    function compileRegex(pattern, ignoreCase) {
        let source = String(pattern || '').trim();
        if (!source) return null;
        let flags = ignoreCase ? 'i' : '';
        if (source.length > 2 && source.startsWith('/')) {
            const end = source.lastIndexOf('/');
            if (end > 0) {
                flags = source.slice(end + 1).replace(/[gy]/g, '');
                source = source.slice(1, end);
                if (ignoreCase && !flags.includes('i')) flags += 'i';
            }
        }
        if (!source || source.length > MAX_PATTERN) return null;
        try {
            return new RegExp(source, flags);
        } catch (error) {
            return null;
        }
    }

    // ------------------------------------------------------------------
    // 判定エンジン
    // ------------------------------------------------------------------

    const regexCache = new WeakMap();

    function getRegexes(rule) {
        const values = rule.match.values || [];
        const cacheKey = values.join('\n') + '|' + (rule.match.ignoreCase !== false);
        const cached = regexCache.get(rule);
        if (cached && cached.key === cacheKey) return cached.list;
        const list = values
            .map((pattern) => compileRegex(pattern, rule.match.ignoreCase !== false))
            .filter(Boolean);
        regexCache.set(rule, { key: cacheKey, list });
        return list;
    }

    function getProbeNodes(element, rule) {
        const selector = rule.probe && rule.probe.selector ? rule.probe.selector : '';
        if (!selector) return [element];
        try {
            return Array.from(element.querySelectorAll(selector));
        } catch (error) {
            return [];
        }
    }

    function getProbeStrings(element, rule) {
        const nodes = getProbeNodes(element, rule);
        if (rule.probe.type === 'attr') {
            return nodes.map((node) => node.getAttribute(rule.probe.attr) || '');
        }
        return nodes.map((node) => normalizeText((node.textContent || '').slice(0, MAX_TEXT * 2)));
    }

    function ruleMatches(element, rule) {
        const match = rule.match || {};

        if (match.type === 'count') {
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
                case '>=': return count >= expected;
                case '<=': return count <= expected;
                case '==': return count === expected;
                case '>': return count > expected;
                case '<': return count < expected;
                default: return false;
            }
        }

        if (!rule.probe || rule.probe.type === 'none') return true;

        const values = getProbeStrings(element, rule)
            .map((value) => value.slice(0, MAX_TEXT))
            .filter((value) => value.length > 0);
        if (!values.length) return false;

        const patterns = (match.values || [])
            .map((value) => String(value).trim())
            .filter(Boolean)
            .slice(0, MAX_PATTERNS);
        if (!patterns.length) return false;

        if (match.type === 'regex') {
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

    // ------------------------------------------------------------------
    // 適用エンジン
    // ------------------------------------------------------------------

    const stats = { hidden: 0, styled: 0, removed: 0, capped: false };
    const appliedElements = new Set();
    const savedHideDisplay = new WeakMap();
    const selfMutationAt = new WeakMap();
    let dynamicTimer = 0;
    let lastDynamicApply = 0;
    let dynamicPending = false;
    let pageStyleEl = null;
    let pageSheet = null;
    let lastPageCss = '';
    let observer = null;
    const MAX_PENDING = 2000;
    const pendingNodes = new Set();
    let needsFullApply = false;
    let flushScheduled = false;
    let flushRaf = 0;

    function cssClassFor(id) {
        return CSS_CLASS_PREFIX + String(id).replace(/[^a-zA-Z0-9_-]/g, '');
    }

    function buildCombinedSelector(rules) {
        return rules.map((rule) => rule.selector).filter(Boolean).join(',');
    }

    function refreshPageCss() {
        const lines = ['.' + HIDDEN_CLASS + '{display:none!important;}'];
        const profile = getProfile(false);
        if (state.globalEnabled && !isCurrentHostProtected() && profile && profile.enabled) {
            for (const rule of profile.rules) {
                if (!rule.enabled) continue;
                if (!rule.action || rule.action.type !== 'css') continue;
                const css = String(rule.action.css || '').trim();
                if (!css) continue;
                lines.push('.' + cssClassFor(rule.id) + '{' + css.replace(/<\/style/gi, '<\\/style') + '}');
            }
        }
        const css = lines.join('\n');
        const sheetActive = pageSheet && 'adoptedStyleSheets' in document &&
            document.adoptedStyleSheets.includes(pageSheet);
        const styleActive = pageStyleEl && pageStyleEl.isConnected;
        if (css === lastPageCss && (sheetActive || styleActive)) return;
        lastPageCss = css;

        // CSP の style-src 制限を避けるため、まず constructable stylesheet を試す
        try {
            if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
                if (!sheetActive) {
                    pageSheet = new CSSStyleSheet();
                    document.adoptedStyleSheets = document.adoptedStyleSheets.concat([pageSheet]);
                }
                pageSheet.replaceSync(css);
                return;
            }
        } catch (error) {
            console.warn('[Open Filter] adoptedStyleSheets を利用できませんでした', error);
            pageSheet = null;
        }

        if (styleActive) {
            pageStyleEl.textContent = css;
            return;
        }

        pageStyleEl = store.addStyle(css);
        if (pageStyleEl) return;

        pageStyleEl = document.getElementById('open-filter-style');
        if (!pageStyleEl) {
            pageStyleEl = document.createElement('style');
            pageStyleEl.id = 'open-filter-style';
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
                if (saved && saved.value) element.style.setProperty('display', saved.value, saved.priority || '');
                else element.style.removeProperty('display');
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
        // body/html への適用はページ全体（UI を含む）を失うため常に対象外とする
        if (element === document.body || element === document.documentElement) return;
        if (element.id === HOST_ID || element.id === PICKER_ID) return;
        if (element.closest && (element.closest('#' + HOST_ID) || element.closest('#' + PICKER_ID))) return;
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

        if (matched.some((rule) => rule.action.type === 'remove')) {
            element.remove();
            stats.removed++;
            return;
        }

        let hidden = false;
        for (const rule of matched) {
            if (rule.action.type === 'hide') {
                if (!savedHideDisplay.has(element)) {
                    savedHideDisplay.set(element, {
                        value: element.style.getPropertyValue('display'),
                        priority: element.style.getPropertyPriority('display')
                    });
                }
                selfMutationAt.set(element, Date.now());
                element.classList.add(HIDDEN_CLASS);
                // ページ側の display:block!important に負けないよう inline !important を併用する
                element.style.setProperty('display', 'none', 'important');
                hidden = true;
            } else if (rule.action.type === 'css') {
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
            console.warn('[Open Filter] セレクタの評価に失敗しました', error);
            updateUiStats();
            return;
        }

        const limit = Math.min(candidates.length, MAX_TARGETS);
        for (let index = 0; index < limit; index++) {
            applyToElement(candidates[index], rules);
        }
        if (candidates.length > MAX_TARGETS) {
            stats.capped = true;
            console.warn(`[Open Filter] 対象要素が多すぎるため ${MAX_TARGETS} 件に制限しました（${candidates.length} 件）`);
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
                if (node.closest && (node.closest('#' + HOST_ID) || node.closest('#' + PICKER_ID))) continue;
                try {
                    if (node.matches && node.matches(combined)) applyToElement(node, rules);
                } catch (error) {
                    // 個別ノードの失敗は無視して継続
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
                // 上限で取りこぼした可能性があるため、全体を再適用して整合させる
                needsFullApply = false;
                applyAll();
                return;
            }
            updateUiStats();
        };

        if (typeof requestAnimationFrame === 'function' && !document.hidden) {
            flushRaf = requestAnimationFrame(run);
        } else {
            flushRaf = setTimeout(run, 16);
        }
    }

    function collectSelectorAttributes(selector, target) {
        const text = String(selector || '');
        const regex = /\[\s*([a-zA-Z_][\w:-]*)/g;
        let match;
        while ((match = regex.exec(text))) {
            target.add(match[1].toLowerCase());
        }
        // クラス/IDセレクタはclass/id属性の変化に依存する
        if (/\.[A-Za-z_-][\w-]*/.test(text)) target.add('class');
        if (/#[A-Za-z_-][\w-]*/.test(text)) target.add('id');
        const pseudoAttributes = {
            ':checked': 'checked',
            ':disabled': 'disabled',
            ':hidden': 'hidden',
            ':open': 'open',
            ':selected': 'selected',
            ':required': 'required',
            ':read-only': 'readonly',
            ':read-write': 'readonly'
        };
        for (const [pseudo, attribute] of Object.entries(pseudoAttributes)) {
            if (text.includes(pseudo)) target.add(attribute);
        }
    }

    function buildObservationOptions(rules) {
        const attributeFilter = new Set();
        let characterData = false;
        for (const rule of rules) {
            collectSelectorAttributes(rule.selector, attributeFilter);
            if (rule.probe) {
                collectSelectorAttributes(rule.probe.selector, attributeFilter);
                if (rule.probe.type === 'attr' && rule.probe.attr) {
                    attributeFilter.add(String(rule.probe.attr).toLowerCase());
                }
                if (rule.probe.type === 'text') characterData = true;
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
        if (target.closest && (target.closest('#' + HOST_ID) || target.closest('#' + PICKER_ID))) return true;
        if (mutation.attributeName === 'class' || mutation.attributeName === 'style') {
            const at = selfMutationAt.get(target);
            if (at && Date.now() - at < 1500) return true;
        }
        return false;
    }

    function scheduleDynamicApply() {
        if (dynamicTimer) return;
        const elapsed = Date.now() - lastDynamicApply;
        const delay = Math.max(1000, 3000 - elapsed);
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
        const sheetMissing = pageSheet && 'adoptedStyleSheets' in document &&
            !document.adoptedStyleSheets.includes(pageSheet);
        if ((pageStyleEl && !pageStyleEl.isConnected) || sheetMissing) refreshPageCss();
        if (!state.globalEnabled) return;
        const rules = getActiveRules();
        if (!rules.length) return;
        const hasTextRules = rules.some((rule) => rule.probe && rule.probe.type === 'text');
        const hasCountRules = rules.some((rule) => rule.match && rule.match.type === 'count');

        const nodes = [];
        let dynamicChanged = false;
        for (const mutation of mutations) {
            if (mutation.type === 'childList') {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.id === HOST_ID || node.id === PICKER_ID) continue;
                    if (node.closest && (node.closest('#' + HOST_ID) || node.closest('#' + PICKER_ID))) continue;
                    nodes.push(node);
                }
                if (hasTextRules) {
                    const textChanged = Array.from(mutation.addedNodes).some((node) => node.nodeType === 3) ||
                        Array.from(mutation.removedNodes).some((node) => node.nodeType === 3);
                    if (textChanged) dynamicChanged = true;
                }
                if (hasCountRules && (mutation.addedNodes.length || mutation.removedNodes.length)) {
                    dynamicChanged = true;
                }
                continue;
            }
            if (mutation.type === 'attributes') {
                if (isSelfMutation(mutation)) continue;
                dynamicChanged = true;
            } else if (mutation.type === 'characterData') {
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

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------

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
        <div id="uf-trigger" role="button" tabindex="0" aria-label="Open Filter 設定を開く">
            <span aria-hidden="true">⚙</span>
            <span id="uf-badge" hidden></span>
        </div>
        <div id="uf-overlay" hidden>
            <div class="uf-panel" role="dialog" aria-modal="true" aria-label="Open Filter 設定" tabindex="-1">
                <header class="uf-header">
                    <div class="uf-brand">
                        <span class="uf-logo" aria-hidden="true">⚙</span>
                        <span>Open Filter</span>
                        <span class="uf-version">v${RUNTIME_VERSION}</span>
                    </div>
                    <div class="uf-header-actions">
                        <label class="uf-mini"><input type="checkbox" id="uf-global"> 全体</label>
                        <button type="button" id="uf-close" class="uf-icon-btn" aria-label="閉じる">×</button>
                    </div>
                </header>
                <div class="uf-sitebar" id="uf-sitebar"></div>
                <nav class="uf-tabs" role="tablist">
                    <button type="button" class="uf-tab is-active" data-tab="rules" role="tab" tabindex="0" aria-selected="true" aria-controls="uf-tab-rules">ルール</button>
                    <button type="button" class="uf-tab" data-tab="site" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-site">サイト</button>
                    <button type="button" class="uf-tab" data-tab="data" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-data">データ</button>
                    <button type="button" class="uf-tab" data-tab="help" role="tab" tabindex="-1" aria-selected="false" aria-controls="uf-tab-help">ヘルプ</button>
                </nav>
                <main class="uf-main">
                    <section id="uf-tab-rules" class="uf-tabpanel" role="tabpanel">
                        <div class="uf-toolbar">
                            <span class="uf-muted" id="uf-rule-summary"></span>
                            <button type="button" id="uf-add" class="uf-btn uf-btn-primary">＋ 新規ルール</button>
                        </div>
                        <div id="uf-rule-list" class="uf-rule-list"></div>
                        <div id="uf-empty" class="uf-empty" hidden>
                            <p>このサイトにはまだルールがありません。</p>
                            <p class="uf-muted">「＋ 新規ルール」から、非表示にしたい要素をページ上で選択できます。</p>
                        </div>
                        <div id="uf-form-wrap" hidden></div>
                    </section>
                    <section id="uf-tab-site" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card">
                            <h3>このサイト</h3>
                            <p class="uf-muted" id="uf-site-host"></p>
                            <label class="uf-check"><input type="checkbox" id="uf-site-enabled"> このサイトでフィルタを有効にする</label>
                            <p class="uf-muted" id="uf-site-count"></p>
                            <p class="uf-muted">設定はホスト名ごとに保存されます。ルールの「適用パス」でページを限定できます。</p>
                        </div>
                        <div class="uf-card">
                            <h3>フレーム</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-show-frames"> iframe 内にも設定ボタンを表示</label>
                            <p class="uf-muted">全サイト共通の設定です。変更はリロード後に反映されます。iframe 内のルールは、その iframe のホスト名で保存されます。</p>
                        </div>
                        <div class="uf-card">
                            <h3>表示</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-hide-trigger"> 歯車ボタン（⚙）を非表示にする</label>
                            <p class="uf-muted">全サイト共通の設定です。非表示にしても、ユーザースクリプトメニューの「Open Filter 設定を開く」または <code>Alt+Shift+O</code> で設定を開けます。</p>
                        </div>
                        <div class="uf-card">
                            <h3>保護</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-site-protected"> このサイトを保護する（フィルタを適用しない）</label>
                            <p class="uf-muted" id="uf-site-protected-note">保護中はフィルタを適用せず、歯車ボタンも非表示にします。このページの内容から新しいルールを作る操作も無効になります。保護はホスト単位で保存されます。</p>
                        </div>
                        <div class="uf-card">
                            <h3>ページ</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-here-only"> 現在のページのルールだけ表示</label>
                            <p class="uf-muted">現在のパス: <code id="uf-site-path"></code></p>
                        </div>
                        <div class="uf-card">
                            <h3>危険な操作</h3>
                            <button type="button" id="uf-site-delete" class="uf-btn uf-btn-danger">このサイトの設定を削除</button>
                        </div>
                    </section>
                    <section id="uf-tab-data" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card">
                            <h3>クラウド同期</h3>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-enabled"> 同期を有効にする</label>
                            <label class="uf-field">同期方法
                                <select id="uf-sync-provider">
                                    <option value="gist">GitHub Gist</option>
                                    <option value="gas">Google Apps Script</option>
                                </select>
                            </label>
                            <div id="uf-gist-fields">
                                <label class="uf-field">GitHub トークン（gist スコープ）
                                    <input type="password" id="uf-gist-token" autocomplete="off" placeholder="保存済みの場合は空欄">
                                </label>
                                <label class="uf-field">Gist ID（空なら新規作成）
                                    <input type="text" id="uf-gist-id" spellcheck="false" placeholder="自動で設定されます">
                                </label>
                                <p class="uf-hint"><a href="https://github.com/settings/tokens/new?scopes=gist&amp;description=Open%20Filter" target="_blank" rel="noopener noreferrer">GitHub で gist スコープのトークンを発行</a></p>
                            </div>
                            <div id="uf-gas-fields" hidden>
                                <label class="uf-field">GAS Web アプリ URL
                                    <input type="text" id="uf-gas-url" spellcheck="false" placeholder="https://script.google.com/macros/s/.../exec">
                                </label>
                                <label class="uf-field">共有キー
                                    <input type="password" id="uf-gas-key" autocomplete="off" placeholder="保存済みの場合は空欄">
                                </label>
                                <label class="uf-field">送信方式
                                    <select id="uf-gas-transport">
                                        <option value="get">GET（旧サーバ互換・キーがURLに残る）</option>
                                        <option value="post">POST（推奨・キーを本文で送信）</option>
                                    </select>
                                </label>
                                <p class="uf-hint">POSTは新しいGASスクリプト（gas/Code.gs）をデプロイした後に選択してください。OAuth は不要です。</p>
                            </div>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-auto-upload"> 変更時に自動アップロード</label>
                            <label class="uf-check"><input type="checkbox" id="uf-sync-auto-download"> 起動時・5分ごとに自動ダウンロード</label>
                            <div class="uf-actions">
                                <button type="button" id="uf-sync-save" class="uf-btn">同期設定を保存</button>
                                <button type="button" id="uf-sync-upload" class="uf-btn">アップロード</button>
                                <button type="button" id="uf-sync-download" class="uf-btn">ダウンロード</button>
                            </div>
                            <p class="uf-muted" id="uf-sync-status" role="status" aria-live="polite"></p>
                            <p class="uf-hint">トークン・共有キー・Gist ID・GAS URL はエクスポートに含まれません。Gist は secret ですが、URL を知っている人は閲覧できます。</p>
                            <p class="uf-hint">秘密情報は信頼できるページで入力してください。ページ側のスクリプトによって入力が傍受される可能性があります。</p>
                        </div>
                        <div class="uf-card">
                            <h3>バックアップ</h3>
                            <p class="uf-muted">設定はブラウザ内（GMストレージ）に保存されます。</p>
                            <div class="uf-actions">
                                <button type="button" id="uf-export-all" class="uf-btn">全体をエクスポート</button>
                                <button type="button" id="uf-import-all" class="uf-btn">全体をインポート</button>
                            </div>
                            <div class="uf-actions">
                                <button type="button" id="uf-export-site" class="uf-btn">このサイトをエクスポート</button>
                                <button type="button" id="uf-import-site" class="uf-btn">このサイトにインポート</button>
                            </div>
                            <input type="file" id="uf-file-all" accept="application/json,.json" hidden>
                            <input type="file" id="uf-file-site" accept="application/json,.json" hidden>
                        </div>
                        <div class="uf-card">
                            <h3>ストレージ</h3>
                            <p class="uf-muted" id="uf-storage-info"></p>
                            <button type="button" id="uf-reset" class="uf-btn uf-btn-danger">すべての設定を削除</button>
                        </div>
                    </section>
                    <section id="uf-tab-help" class="uf-tabpanel" role="tabpanel" hidden>
                        <div class="uf-card uf-help">
                            <h3>使い方</h3>
                            <ol>
                                <li>「＋ 新規ルール」を押します。</li>
                                <li>「対象セレクタ」の「選択」を押し、ページ上で非表示にしたい要素をクリックします。タグだけを消したい場合はタグを、タグを含むカード全体を消したい場合はその親をクリックします。</li>
                                <li>タイトルやタグで判定する場合は、「判定対象」にタイトル要素やタグを指定し、条件タイプとキーワードを設定します。</li>
                                <li>「一致を確認」で件数を確認し、「保存」します。</li>
                                <li>例: <code>&lt;span class="tag"&gt;広告&lt;/span&gt;</code> を含む <code>.card</code> だけを消す場合は、対象セレクタ <code>.card</code>・条件タイプ「テキストに含む」・判定対象 <code>.tag</code>・条件値 <code>広告</code> を設定します。</li>
                            </ol>
                            <h3>ポイント</h3>
                            <ul>
                                <li>設定はホスト名ごとに保存されます。「適用パス」を指定すると、特定のページだけでルールを有効にできます。</li>
                                <li>「判定対象」は対象要素の子孫から選びます。空の場合は対象要素全体のテキストを使います。</li>
                                <li>要素選択では、<code>Shift</code> を押しながらクリックすると一段上の親要素を選べます。「親を選択」ボタンでも同じことができます。キーボード操作では矢印キーで位置を動かし、<code>Shift+Enter</code> で親を確定できます。</li>
                                <li>対象セレクタに <code>.card:has(> .tag)</code> のように <code>:has()</code> を使うと、条件なしで「タグを含む親」を直接指定できます（Edge / Firefox / Chrome / Safari で利用可能）。</li>
                                <li>属性値で判定する場合は、属性名（例: <code>href</code>, <code>data-tag</code>）を指定します。</li>
                                <li>カスタムCSSは宣言のみです。<code>display:none</code> 以外の見た目変更に使えます。外部リクエストを防ぐため <code>url()</code> / <code>@import</code> / <code>expression()</code> は使用できません。</li>
                                <li>「DOMから削除」は再読み込みで元のDOMが復元されますが、ルールが有効なままだと再度削除されます。</li>
                                <li>歯車ボタンが邪魔な場合は、「サイト」タブの「表示」で非表示にできます。非表示中はユーザースクリプトメニューまたは <code>Alt+Shift+O</code> で設定を開けます。この表示設定は端末ごとで、同期・エクスポートの対象外です。</li>
                                <li>不正なルールは削除せず「復旧待ち」として保持します。エクスポートには含まれるため、修正して再インポートできます。</li>
                                <li>ルール削除・サイト削除・インポート・全削除の直前状態は自動バックアップされます。ユーザースクリプトメニューの「直前のバックアップから復元」で戻せます（トークン/共有キーは対象外）。</li>
                                <li>金融・医療・管理画面などは「サイト」タブの「保護」でフィルタを停止できます。保護中は歯車ボタンも非表示になり、このページから新しいルールを作る操作も無効になります。保護サイトの一覧は同期・エクスポートに含まれません。</li>
                                <li>SPAのURL変更にも追従します。</li>
                            </ul>
                            <h3>クラウド同期</h3>
                            <ul>
                                <li>「データ」タブで GitHub の gist スコープのトークンを設定します。</li>
                                <li>「アップロード」で Gist を作成または更新し、「ダウンロード」で取得します。</li>
                                <li>トークン・共有キー・Gist ID・GAS URL は端末内にのみ保存され、エクスポートには含まれません。</li>
                                <li>削除/CSS変更ルールを含むリモート設定は、自動ダウンロードでは適用しません。手動ダウンロードで確認して適用してください。</li>
                                <li>GASの送信方式は、新しいGASスクリプト（gas/Code.gs）をデプロイしたら「POST（推奨）」に変更してください。GETは旧サーバ互換で、共有キーがURLに残ります。</li>
                                <li>Gist は secret ですが、URL を知っている人は閲覧できます。</li>
                            </ul>
                            <h3>困ったとき</h3>
                            <ul>
                                <li>ページが消えた・操作できない場合は、ヘッダーの「全体」をオフにして再読み込みしてください。</li>
                                <li>削除した要素を戻す場合は、先に該当ルールを無効化してから再読み込みしてください。</li>
                                <li>設定はホスト名ごとに保存されます。バックアップは「データ」タブからエクスポートできます。</li>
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
                    <button type="button" id="uf-confirm-cancel" class="uf-btn">キャンセル</button>
                    <button type="button" id="uf-confirm-ok" class="uf-btn uf-btn-primary">OK</button>
                </div>
            </div>
        </div>
    `;

    const FORM_HTML = `
        <div class="uf-form" id="uf-form">
            <div class="uf-form-head">
                <h3 id="uf-form-title">新規ルール</h3>
                <button type="button" id="uf-form-back" class="uf-icon-btn" aria-label="編集を閉じる">×</button>
            </div>
            <label class="uf-field">名前
                <input type="text" id="uf-f-name" maxlength="120" placeholder="例: 広告カード">
            </label>
            <label class="uf-field">対象セレクタ（CSS）
                <span class="uf-input-row">
                    <input type="text" id="uf-f-selector" spellcheck="false" placeholder=".card, article.post">
                    <button type="button" id="uf-pick-target" class="uf-btn">選択</button>
                    <button type="button" id="uf-pick-target-parent" class="uf-btn">親を選択</button>
                </span>
            </label>
            <p class="uf-hint">このセレクタに一致する要素が、非表示またはCSS適用の対象になります。タグを含む親を消す場合は、親を選んで「判定対象」にタグを指定してください。</p>
            <label class="uf-field">適用パス（任意・前方一致）
                <span class="uf-input-row">
                    <input type="text" id="uf-f-page" spellcheck="false" placeholder="/tags/（空ならサイト全体）">
                    <button type="button" id="uf-page-here" class="uf-btn">現在</button>
                </span>
            </label>
            <fieldset class="uf-fieldset">
                <legend>判定条件</legend>
                <label class="uf-field">条件タイプ
                    <select id="uf-f-cond">
                        <option value="always">条件なし（セレクタ一致で常に適用）</option>
                        <option value="text-contains">テキストに含む</option>
                        <option value="text-regex">テキストが正規表現に一致</option>
                        <option value="attr-contains">属性値に含む</option>
                        <option value="attr-regex">属性値が正規表現に一致</option>
                        <option value="count">子要素の数</option>
                    </select>
                </label>
                <label class="uf-field" id="uf-probe-field">判定対象（任意の子セレクタ）
                    <span class="uf-input-row">
                        <input type="text" id="uf-f-probe" spellcheck="false" placeholder=".title（空なら対象要素全体）">
                        <button type="button" id="uf-pick-probe" class="uf-btn">選択</button>
                    </span>
                </label>
                <p class="uf-hint" id="uf-probe-hint">タイトルやタグなど、判定に使う子要素を指定します。空なら対象要素全体のテキストを使います。</p>
                <label class="uf-field" id="uf-attr-field" hidden>属性名
                    <input type="text" id="uf-f-attr" spellcheck="false" placeholder="href, data-tag, aria-label">
                </label>
                <label class="uf-field" id="uf-values-field"><span id="uf-values-label">条件値（1行1件・OR）</span>
                    <textarea id="uf-f-values" rows="3" spellcheck="false" placeholder="広告&#10;PR"></textarea>
                </label>
                <label class="uf-check" id="uf-ignore-field"><input type="checkbox" id="uf-f-ignore" checked> 大文字小文字を無視</label>
                <div id="uf-count-field" hidden>
                    <label class="uf-field">比較
                        <span class="uf-input-row">
                            <select id="uf-f-op">
                                <option value=">=">以上</option>
                                <option value="<=">以下</option>
                                <option value="==">等しい</option>
                                <option value=">">より多い</option>
                                <option value="<">より少ない</option>
                            </select>
                            <input type="number" id="uf-f-count" min="0" step="1" value="0">
                        </span>
                    </label>
                    <p class="uf-hint">判定対象セレクタに一致する子要素の数（空なら直下の子要素数）を比較します。</p>
                </div>
            </fieldset>
            <label class="uf-field">アクション
                <select id="uf-f-action">
                    <option value="hide">非表示（display: none）</option>
                    <option value="remove">DOMから削除</option>
                    <option value="css">カスタムCSSを適用</option>
                </select>
            </label>
            <label class="uf-field" id="uf-css-field" hidden>CSS（宣言のみ）
                <textarea id="uf-f-css" rows="3" spellcheck="false" placeholder="opacity: .35; filter: grayscale(1);"></textarea>
            </label>
            <div id="uf-css-presets" class="uf-presets" hidden>
                <button type="button" data-css="opacity:.35;filter:grayscale(1);">薄く表示</button>
                <button type="button" data-css="display:none!important;">非表示</button>
                <button type="button" data-css="height:0;overflow:hidden;margin:0;padding:0;">折りたたむ</button>
            </div>
            <p class="uf-hint" id="uf-css-hint" hidden>CSSは宣言のみ指定してください（例: <code>opacity:.3;</code>）。波括弧は使用できません。</p>
            <div id="uf-form-error" class="uf-error" role="alert" aria-live="polite" hidden></div>
            <div class="uf-actions">
                <button type="button" id="uf-preview" class="uf-btn">一致を確認</button>
                <button type="button" id="uf-save" class="uf-btn uf-btn-primary">保存</button>
                <button type="button" id="uf-cancel" class="uf-btn">キャンセル</button>
                <button type="button" id="uf-delete" class="uf-btn uf-btn-danger" hidden>削除</button>
            </div>
        </div>
    `;

    let uiHost = null;
    let uiRoot = null;
    let editingId = null;
    let pickerState = null;
    let lastUrl = location.href;
    let syncStatus = '';
    let syncStatusIsError = false;
    let syncBusy = false;
    let syncTimer = 0;
    let pollTimer = 0;

    function createUi() {
        if (uiHost) return;
        // iframe 内は既定で適用のみ。設定で明示的に有効化した場合だけ UI を出す
        if (!IS_TOP_FRAME && !state.ui.showInFrames) return;
        uiHost = document.createElement('div');
        uiHost.id = HOST_ID;
        uiHost.setAttribute('lang', 'ja');
        uiHost.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
        // トークンを扱うため、ページスクリプトから shadow root を参照できない closed にする
        uiRoot = uiHost.attachShadow({ mode: 'closed' });

        applyShadowStyles(uiRoot, UI_CSS);

        const wrap = document.createElement('div');
        try {
            wrap.innerHTML = UI_HTML;
            uiRoot.appendChild(wrap);
            const formWrap = uiRoot.querySelector('#uf-form-wrap');
            formWrap.innerHTML = FORM_HTML;
        } catch (error) {
            // Trusted Types 等で HTML を構築できない場合は UI を諦め、フィルタ適用は継続する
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
            if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in root) {
                const sheet = new CSSStyleSheet();
                sheet.replaceSync(css);
                root.adoptedStyleSheets = [sheet];
                return true;
            }
        } catch (error) {
            console.warn('[Open Filter] adoptedStyleSheets を利用できませんでした', error);
        }
        const style = document.createElement('style');
        style.textContent = css;
        root.appendChild(style);
        return false;
    }

    function ensureUiHost() {
        if (!uiHost) return;
        if (!uiHost.isConnected) {
            // body の置換や非表示の影響を受けないよう html 直下に置く
            document.documentElement.appendChild(uiHost);
        }
    }

    function applyTriggerVisibility() {
        if (!uiRoot) return;
        const trigger = uiRoot.querySelector('#uf-trigger');
        if (!trigger) return;
        trigger.hidden = state.ui.hideTrigger === true || isCurrentHostProtected();
    }

    function toggleSiteProtection() {
        const host = location.host;
        if (!host) return;
        const pattern = host.toLowerCase();
        const currentlyProtected = isCurrentHostProtected();
        if (!currentlyProtected && state.ui.protectedSites.length >= MAX_PROTECTED_SITES) {
            alert('Open Filter: 保護サイトの登録数が上限に達しています。');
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
        alert(currentlyProtected
            ? 'Open Filter: このサイトの保護を解除しました。'
            : 'Open Filter: このサイトを保護しました。フィルタは適用されません。');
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

        query('#uf-trigger').addEventListener('click', openPanel);
        query('#uf-trigger').addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openPanel();
            }
        });
        query('#uf-close').addEventListener('click', closePanel);
        query('#uf-overlay').addEventListener('click', (event) => {
            if (event.target === query('#uf-overlay')) closePanel();
        });
        query('#uf-confirm-ok').addEventListener('click', () => closeConfirm(true));
        query('#uf-confirm-cancel').addEventListener('click', () => closeConfirm(false));
        query('#uf-confirm').addEventListener('click', (event) => {
            if (event.target === query('#uf-confirm')) closeConfirm(false);
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            if (!query('#uf-confirm').hidden) {
                event.preventDefault();
                closeConfirm(false);
                return;
            }
            if (!query('#uf-overlay').hidden) closePanel();
        });
        // ダイアログ内でTabフォーカスを循環させる
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Tab') return;
            if (!query('#uf-confirm').hidden) {
                trapTabKey(event, query('#uf-confirm').querySelector('.uf-confirm-panel'));
                return;
            }
            if (!query('#uf-overlay').hidden) {
                trapTabKey(event, query('#uf-overlay').querySelector('.uf-panel'));
            }
        });
        // 歯車ボタンを非表示にしていても開けるよう、キーボードショートカットを用意する
        document.addEventListener('keydown', (event) => {
            if (event.repeat || pickerState) return;
            if (!query('#uf-confirm').hidden) return;
            if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
            const isO = event.code === 'KeyO' || String(event.key || '').toLowerCase() === 'o';
            if (!isO) return;
            event.preventDefault();
            const overlay = query('#uf-overlay');
            if (overlay.hidden) openPanel();
            else closePanel();
        });

        queryAll('.uf-tab').forEach((button) => {
            button.addEventListener('click', () => switchTab(button.dataset.tab));
            button.addEventListener('keydown', (event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const tabs = queryAll('.uf-tab');
                const index = tabs.indexOf(button);
                let next = index;
                if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = tabs.length - 1;
                else next = (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                const target = tabs[next];
                target.focus();
                switchTab(target.dataset.tab);
            });
        });

        query('#uf-global').addEventListener('change', (event) => {
            if (!event.isTrusted) return;
            runStateChange(() => {
                state.globalEnabled = event.target.checked;
            });
        });

        query('#uf-add').addEventListener('click', () => showForm(null));
        query('#uf-form-back').addEventListener('click', hideForm);
        query('#uf-cancel').addEventListener('click', hideForm);
        query('#uf-save').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            onSave();
        });
        query('#uf-delete').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            onDeleteRule();
        });
        query('#uf-preview').addEventListener('click', onPreview);
        query('#uf-pick-target').addEventListener('click', () => pickTarget(false));
        query('#uf-pick-target-parent').addEventListener('click', () => pickTarget(true));
        query('#uf-pick-probe').addEventListener('click', pickProbe);
        query('#uf-page-here').addEventListener('click', () => {
            query('#uf-f-page').value = location.pathname;
        });
        query('#uf-f-cond').addEventListener('change', updateFormVisibility);
        query('#uf-f-action').addEventListener('change', updateFormVisibility);
        queryAll('#uf-css-presets button').forEach((button) => {
            button.addEventListener('click', () => {
                query('#uf-f-css').value = button.dataset.css || '';
            });
        });

        query('#uf-site-enabled').addEventListener('change', (event) => {
            if (!event.isTrusted) return;
            runStateChange(() => {
                const profile = getProfile(true);
                profile.enabled = event.target.checked;
            });
        });
        query('#uf-show-frames').addEventListener('change', (event) => {
            if (!event.isTrusted) return;
            runStateChange(() => {
                state.ui.showInFrames = event.target.checked;
            }, { refreshCss: false, apply: false, sync: false, render: false });
        });
        query('#uf-hide-trigger').addEventListener('change', (event) => {
            if (!event.isTrusted) return;
            runStateChange(() => {
                state.ui.hideTrigger = event.target.checked;
            }, { refreshCss: false, apply: false, sync: false, render: false });
            applyTriggerVisibility();
            if (uiRoot) renderSiteTab();
        });
        query('#uf-site-protected').addEventListener('change', (event) => {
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
        query('#uf-here-only').addEventListener('change', renderRuleList);
        query('#uf-site-delete').addEventListener('click', async (event) => {
            if (!event.isTrusted) return;
            if (!(await confirmAction(`このサイト（${location.host}）の設定を削除しますか？`, { danger: true, okLabel: '削除' }))) return;
            deleteSite();
        });

        query('#uf-export-all').addEventListener('click', exportAll);
        query('#uf-import-all').addEventListener('click', () => query('#uf-file-all').click());
        query('#uf-export-site').addEventListener('click', exportSite);
        query('#uf-import-site').addEventListener('click', () => query('#uf-file-site').click());
        query('#uf-file-all').addEventListener('change', importAllFile);
        query('#uf-file-site').addEventListener('change', importSiteFile);
        query('#uf-sync-provider').addEventListener('change', updateSyncProviderFields);
        query('#uf-sync-save').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            onSaveSyncSettings();
        });
        query('#uf-sync-upload').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            onManualUpload();
        });
        query('#uf-sync-download').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            onManualDownload();
        });
        query('#uf-reset').addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            resetAll();
        });
    }

    let confirmResolver = null;
    let confirmLastFocus = null;
    let panelLastFocus = null;

    function confirmAction(message, options = {}) {
        if (!uiRoot) {
            // 確認UIが使えない環境で window.confirm にフォールバックすると
            // ページ側の上書きで確認を回避され得るため、操作を中止する
            console.warn('[Open Filter] 確認UIを表示できないため操作を中止しました: ' + message);
            return Promise.resolve(false);
        }
        if (confirmResolver) return Promise.resolve(false);
        const overlay = uiRoot.querySelector('#uf-confirm');
        const text = uiRoot.querySelector('#uf-confirm-message');
        const ok = uiRoot.querySelector('#uf-confirm-ok');
        const cancel = uiRoot.querySelector('#uf-confirm-cancel');
        if (!overlay || !text || !ok || !cancel) {
            console.warn('[Open Filter] 確認UIの要素が見つからないため操作を中止しました: ' + message);
            return Promise.resolve(false);
        }
        confirmLastFocus = uiRoot.activeElement || document.activeElement;
        text.textContent = String(message || '');
        ok.textContent = options.okLabel || 'OK';
        ok.classList.toggle('uf-btn-danger', options.danger === true);
        ok.classList.toggle('uf-btn-primary', options.danger !== true);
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
        const overlay = uiRoot ? uiRoot.querySelector('#uf-confirm') : null;
        if (overlay) overlay.hidden = true;
        if (confirmLastFocus && typeof confirmLastFocus.focus === 'function') {
            try {
                confirmLastFocus.focus({ preventScroll: true });
            } catch (error) {
                // フォーカス復帰に失敗しても処理は継続する
            }
        }
        confirmLastFocus = null;
        resolve(result === true);
    }

    function getFocusable(container) {
        if (!container) return [];
        return Array.from(container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter((element) => !element.disabled && !element.hidden && element.getClientRects().length > 0);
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
                console.error('[Open Filter] UI の初期化に失敗しました', error);
                alert('Open Filter: UI を初期化できませんでした。このページでは設定画面を開けません。');
                return;
            }
        }
        if (!uiRoot) return;
        ensureUiHost();
        const overlay = uiRoot.querySelector('#uf-overlay');
        if (!overlay) return;
        const wasHidden = overlay.hidden;
        overlay.hidden = false;
        renderAll();
        switchTab('rules');
        if (wasHidden) {
            panelLastFocus = uiRoot.activeElement || document.activeElement;
            const panel = uiRoot.querySelector('.uf-panel');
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
        const overlay = uiRoot.querySelector('#uf-overlay');
        if (overlay) overlay.hidden = true;
        if (panelLastFocus && typeof panelLastFocus.focus === 'function') {
            try {
                panelLastFocus.focus({ preventScroll: true });
            } catch (error) {
                // フォーカス復帰に失敗しても処理は継続する
            }
        }
        panelLastFocus = null;
    }

    function switchTab(name) {
        const query = (selector) => uiRoot.querySelector(selector);
        Array.from(uiRoot.querySelectorAll('.uf-tab')).forEach((button) => {
            const selected = button.dataset.tab === name;
            button.classList.toggle('is-active', selected);
            button.setAttribute('aria-selected', selected ? 'true' : 'false');
            button.tabIndex = selected ? 0 : -1;
        });
        for (const tab of ['rules', 'site', 'data', 'help']) {
            query('#uf-tab-' + tab).hidden = tab !== name;
        }
        if (name === 'site') renderSiteTab();
        if (name === 'data') renderDataTab();
    }

    function renderAll() {
        if (!uiRoot) return;
        uiRoot.querySelector('#uf-global').checked = state.globalEnabled;
        renderSiteBar();
        renderRuleList();
        renderSiteTab();
        renderDataTab();
        updateUiStats();
        applyTriggerVisibility();
    }

    function renderSiteBar() {
        const element = uiRoot.querySelector('#uf-sitebar');
        const profile = getProfile(false);
        const protectedHost = isCurrentHostProtected();
        const enabled = state.globalEnabled && profile && profile.enabled;
        const count = profile ? profile.rules.length : 0;
        const blocked = storageBlocked ? ' — 保存停止中' : '';
        const stateText = protectedHost ? '保護中' : (enabled ? '有効' : '無効');
        element.textContent = `${location.host}${location.pathname} — ${stateText} / ルール ${count} 件${blocked}`;
        uiRoot.querySelector('#uf-host').textContent = location.host;
    }

    function createQuarantineNotice(count) {
        const notice = document.createElement('p');
        notice.className = 'uf-muted';
        notice.textContent = `復旧待ちのルール ${count} 件（不正または上限超過のため適用していません。エクスポートには含まれます）`;
        return notice;
    }

    function renderRuleList() {
        const list = uiRoot.querySelector('#uf-rule-list');
        const empty = uiRoot.querySelector('#uf-empty');
        const summary = uiRoot.querySelector('#uf-rule-summary');
        const hereOnly = uiRoot.querySelector('#uf-here-only').checked;
        const formOpen = !uiRoot.querySelector('#uf-form-wrap').hidden;
        const profile = getProfile(false);
        const rules = profile ? profile.rules : [];
        const invalidCount = profile ? profile.invalid.length : 0;
        const visible = hereOnly ? rules.filter((rule) => pageMatches(rule)) : rules;

        list.textContent = '';
        if (!rules.length) {
            empty.hidden = formOpen;
            summary.textContent = invalidCount ? `復旧待ち ${invalidCount} 件` : '';
            if (invalidCount) list.appendChild(createQuarantineNotice(invalidCount));
            return;
        }
        empty.hidden = true;
        summary.textContent = `${rules.length} 件のルール${hereOnly ? `（このページ: ${visible.length} 件）` : ''}`;

        if (invalidCount) list.appendChild(createQuarantineNotice(invalidCount));
        for (const rule of visible) list.appendChild(createRuleRow(rule));
        if (!visible.length) {
            const message = document.createElement('p');
            message.className = 'uf-muted';
            message.textContent = 'このページに適用されるルールはありません。';
            list.appendChild(message);
        }
    }

    function createRuleRow(rule) {
        const row = document.createElement('div');
        row.className = 'uf-rule';

        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = rule.enabled;
        check.title = 'このルールを有効にする';
        check.addEventListener('change', (event) => {
            if (!event.isTrusted) return;
            runStateChange(() => {
                rule.enabled = check.checked;
            });
        });

        const main = document.createElement('div');
        main.className = 'uf-rule-main';

        const name = document.createElement('div');
        name.className = 'uf-rule-name';
        name.textContent = rule.name || rule.selector;

        const desc = document.createElement('div');
        desc.className = 'uf-rule-desc';
        desc.textContent = `${rule.selector} — ${describeRule(rule)}`;

        const meta = document.createElement('div');
        meta.className = 'uf-rule-meta';
        const pageOk = pageMatches(rule);
        meta.textContent = pageOk ? `このページの一致: ${countRuleMatches(rule)} 件` : 'このページの適用対象外';

        main.appendChild(name);
        main.appendChild(desc);
        main.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'uf-rule-actions';

        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'uf-btn';
        edit.textContent = '編集';
        edit.addEventListener('click', () => showForm(rule));
        actions.appendChild(edit);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'uf-btn uf-btn-danger';
        remove.textContent = '削除';
        remove.addEventListener('click', async () => {
            if (!(await confirmAction(`ルール「${rule.name || rule.selector}」を削除しますか？`, { danger: true, okLabel: '削除' }))) return;
            removeRule(rule.id);
        });
        actions.appendChild(remove);

        row.appendChild(check);
        row.appendChild(main);
        row.appendChild(actions);
        return row;
    }

    function describeRule(rule) {
        let condition = '条件なし';
        if (rule.match.type === 'count') {
            condition = `子要素 ${rule.match.op} ${rule.match.count}`;
        } else if (rule.probe.type === 'text') {
            condition = `${rule.match.type === 'regex' ? '正規表現' : 'テキスト'} ${(rule.match.values || []).join(' / ').slice(0, 60)}`;
        } else if (rule.probe.type === 'attr') {
            condition = `${rule.probe.attr} ${rule.match.type === 'regex' ? '正規表現' : '含む'} ${(rule.match.values || []).join(' / ').slice(0, 60)}`;
        }
        const action = rule.action.type === 'hide' ? '非表示' : rule.action.type === 'remove' ? '削除' : 'CSS';
        const page = rule.pagePattern ? ` · ${rule.pagePattern}` : '';
        return `${condition} · ${action}${page}`;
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

    // ------------------------------------------------------------------
    // ルール編集フォーム
    // ------------------------------------------------------------------

    function showForm(rule) {
        if (!rule && isCurrentHostProtected()) {
            alert('Open Filter: 保護中のサイトでは新しいルールを作成できません。先に保護を解除してください。');
            return;
        }
        editingId = rule ? rule.id : null;
        const query = (selector) => uiRoot.querySelector(selector);

        query('#uf-form-title').textContent = rule ? 'ルールを編集' : '新規ルール';
        query('#uf-f-name').value = rule ? rule.name : '';
        query('#uf-f-selector').value = rule ? rule.selector : '';
        query('#uf-f-page').value = rule ? rule.pagePattern : '';
        query('#uf-f-probe').value = rule ? rule.probe.selector : '';
        query('#uf-f-attr').value = rule ? rule.probe.attr : '';
        query('#uf-f-values').value = rule ? (rule.match.values || []).join('\n') : '';
        query('#uf-f-ignore').checked = rule ? rule.match.ignoreCase !== false : true;
        query('#uf-f-op').value = rule ? rule.match.op : '>=';
        query('#uf-f-count').value = rule ? rule.match.count : 0;
        query('#uf-f-action').value = rule ? rule.action.type : 'hide';
        query('#uf-f-css').value = rule ? rule.action.css : '';
        query('#uf-f-cond').value = rule ? deriveCond(rule) : 'always';
        query('#uf-delete').hidden = !rule;

        const error = query('#uf-form-error');
        error.hidden = true;
        error.textContent = '';
        error.classList.remove('is-info');

        updateFormVisibility();
        query('#uf-rule-list').hidden = true;
        query('#uf-empty').hidden = true;
        query('#uf-form-wrap').hidden = false;
        uiRoot.querySelector('.uf-main').scrollTop = 0;
    }

    function hideForm() {
        editingId = null;
        uiRoot.querySelector('#uf-form-wrap').hidden = true;
        uiRoot.querySelector('#uf-rule-list').hidden = false;
        renderRuleList();
    }

    function deriveCond(rule) {
        if (rule.match.type === 'count') return 'count';
        if (rule.probe.type === 'none') return 'always';
        if (rule.probe.type === 'attr') {
            return rule.match.type === 'regex' ? 'attr-regex' : 'attr-contains';
        }
        return rule.match.type === 'regex' ? 'text-regex' : 'text-contains';
    }

    function updateFormVisibility() {
        const query = (selector) => uiRoot.querySelector(selector);
        const condition = query('#uf-f-cond').value;
        const action = query('#uf-f-action').value;
        const isAlways = condition === 'always';
        const isCount = condition === 'count';
        const isAttr = condition === 'attr-contains' || condition === 'attr-regex';
        const isRegex = condition === 'text-regex' || condition === 'attr-regex';

        query('#uf-probe-field').hidden = isAlways;
        query('#uf-probe-hint').hidden = isAlways;
        query('#uf-attr-field').hidden = !isAttr;
        query('#uf-values-field').hidden = isAlways || isCount;
        query('#uf-ignore-field').hidden = isAlways || isCount;
        query('#uf-count-field').hidden = !isCount;
        query('#uf-css-field').hidden = action !== 'css';
        query('#uf-css-presets').hidden = action !== 'css';
        query('#uf-css-hint').hidden = action !== 'css';

        const hint = query('#uf-probe-hint');
        if (isCount) {
            hint.textContent = 'カウント対象の子セレクタです。空なら対象要素の直下の子要素数を数えます。';
        } else if (isAttr) {
            hint.textContent = '判定に使う子要素を指定します。空なら対象要素自身の属性を使います。';
        } else {
            hint.textContent = 'タイトルやタグなど、判定に使う子要素を指定します。空なら対象要素全体のテキストを使います。';
        }

        const label = query('#uf-values-label');
        if (isRegex) {
            label.textContent = '条件値（1行1件・OR、/pattern/flags 形式も可）';
        } else {
            label.textContent = '条件値（1行1件・OR）';
        }
    }

    function readForm() {
        const query = (selector) => uiRoot.querySelector(selector);
        const selector = query('#uf-f-selector').value.trim();
        if (!selector) throw new Error('対象セレクタを入力してください。');
        if (selector.length > 1000) throw new Error('対象セレクタが長すぎます（1000文字まで）。');
        try {
            document.querySelectorAll(selector);
        } catch (error) {
            throw new Error('対象セレクタが不正です: ' + error.message);
        }

        const probeSelector = query('#uf-f-probe').value.trim();
        if (probeSelector) {
            if (probeSelector.length > 1000) throw new Error('判定対象セレクタが長すぎます（1000文字まで）。');
            try {
                document.createElement('div').querySelectorAll(probeSelector);
            } catch (error) {
                throw new Error('判定対象セレクタが不正です: ' + error.message);
            }
        }

        const condition = query('#uf-f-cond').value;
        const action = query('#uf-f-action').value;
        const pagePattern = query('#uf-f-page').value.trim();
        if (pagePattern.length > 500) throw new Error('適用パスが長すぎます（500文字まで）。');
        const values = query('#uf-f-values').value
            .split(/[\r\n]+/)
            .map((value) => value.trim())
            .filter(Boolean);
        const ignoreCase = query('#uf-f-ignore').checked;
        const attr = query('#uf-f-attr').value.trim();
        if (attr.length > 120) throw new Error('属性名が長すぎます（120文字まで）。');
        const count = Number(query('#uf-f-count').value);
        const op = query('#uf-f-op').value;
        const css = query('#uf-f-css').value.trim();

        if (condition === 'attr-contains' || condition === 'attr-regex') {
            if (!attr) throw new Error('属性名を入力してください。');
        }
        if (condition !== 'always' && condition !== 'count') {
            if (!values.length) throw new Error('条件値を1行以上入力してください。');
            if (values.length > MAX_PATTERNS) throw new Error(`条件値は ${MAX_PATTERNS} 行までです。`);
            if (values.some((value) => value.length > MAX_PATTERN)) {
                throw new Error(`条件値は1行 ${MAX_PATTERN} 文字までです。`);
            }
            if (condition === 'text-regex' || condition === 'attr-regex') {
                const invalid = values.find((value) => !compileRegex(value, ignoreCase));
                if (invalid) throw new Error(`正規表現が不正です: ${invalid}`);
            }
        }
        if (condition === 'count' && (!Number.isFinite(count) || count < 0)) {
            throw new Error('子要素の数は0以上の整数で指定してください。');
        }
        if (action === 'css') {
            if (!css) throw new Error('CSSを入力してください。');
            if (css.includes('{') || css.includes('}')) {
                throw new Error('CSSに波括弧は使用できません。宣言のみ指定してください。');
            }
            if (/\burl\s*\(|@import|expression\s*\(/i.test(css)) {
                throw new Error('CSSに url() / @import / expression() は使用できません。');
            }
            if (css.length > 4000) throw new Error('CSSが長すぎます。');
        }

        const rule = {
            id: editingId || newRuleId(),
            name: query('#uf-f-name').value.trim(),
            enabled: true,
            selector,
            pagePattern,
            probe: {
                selector: probeSelector,
                type: condition === 'always' || condition === 'count'
                    ? 'none'
                    : (condition.startsWith('attr') ? 'attr' : 'text'),
                attr
            },
            match: {
                type: condition === 'count'
                    ? 'count'
                    : ((condition === 'text-regex' || condition === 'attr-regex') ? 'regex' : 'contains'),
                values,
                ignoreCase,
                op,
                count
            },
            action: { type: action, css: action === 'css' ? css : '' }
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
                alert('Open Filter: 保護中のサイトでは新しいルールを作成できません。先に保護を解除してください。');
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
        if (!(await confirmAction('このルールを削除しますか？', { danger: true, okLabel: '削除' }))) return;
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
                throw new Error('対象セレクタが不正です。');
            }
            const limit = Math.min(nodes.length, MAX_TARGETS);
            let count = 0;
            for (let index = 0; index < limit; index++) {
                if (ruleMatches(nodes[index], rule)) count++;
            }
            const pageOk = pageMatches(rule);
            showFormInfo(
                `候補 ${nodes.length} 件 / 一致 ${count} 件` +
                (pageOk ? '' : '（このページは適用パス外です）') +
                (nodes.length > MAX_TARGETS ? `（上限 ${MAX_TARGETS} 件で打ち切り）` : '')
            );
        } catch (error) {
            showFormError(error.message);
        }
    }

    function removeRule(id) {
        const profile = getProfile(false);
        if (!profile) return false;
        if (!createBackup('ルール削除')) {
            alert('Open Filter: バックアップに失敗したため、ルール削除を中止しました。');
            return false;
        }
        return runStateChange(() => {
            profile.rules = profile.rules.filter((rule) => rule.id !== id);
        });
    }

    function deleteSite() {
        if (!createBackup('サイト削除')) {
            alert('Open Filter: バックアップに失敗したため、サイト設定の削除を中止しました。');
            return false;
        }
        const changed = runStateChange(() => {
            delete state.sites[location.host];
        });
        if (changed) hideForm();
        return changed;
    }

    function showFormError(message) {
        const error = uiRoot.querySelector('#uf-form-error');
        error.textContent = message;
        error.hidden = false;
        error.classList.remove('is-info');
    }

    function showFormInfo(message) {
        const error = uiRoot.querySelector('#uf-form-error');
        error.textContent = message;
        error.hidden = false;
        error.classList.add('is-info');
    }

    // ------------------------------------------------------------------
    // ピッカー
    // ------------------------------------------------------------------

    function startPicker(onPick, options = {}) {
        if (pickerState) return;

        const pickerHost = document.createElement('div');
        pickerHost.id = PICKER_ID;
        pickerHost.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
        const root = pickerHost.attachShadow({ mode: 'closed' });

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

        const box = document.createElement('div');
        box.className = 'box';
        const label = document.createElement('div');
        label.className = 'label';
        const tip = document.createElement('div');
        tip.className = 'tip';
        tip.textContent = options.tip || 'クリックまたは矢印キーで選択 / Shift+クリックで親へ / Enterで決定 / Escでキャンセル';
        root.appendChild(box);
        root.appendChild(label);
        root.appendChild(tip);
        document.documentElement.appendChild(pickerHost);

        const uiWasHidden = uiHost ? uiHost.style.display : '';
        if (uiHost) uiHost.style.display = 'none';

        let current = null;
        let lastX = 0;
        let lastY = 0;
        let raf = 0;
        let shiftHeld = false;

        const isOwn = (element) => {
            if (!element) return true;
            if (element === pickerHost || element === uiHost) return true;
            if (element.closest && (element.closest('#' + HOST_ID) || element.closest('#' + PICKER_ID))) return true;
            return false;
        };

        const isTopLevel = (element) => {
            return !element || element === document.body || element === document.documentElement ||
                element === pickerHost || element === uiHost ||
                (element.closest && (element.closest('#' + HOST_ID) || element.closest('#' + PICKER_ID)));
        };
        const resolveTarget = () => {
            if (!current) return null;
            const parent = current.parentElement;
            const target = shiftHeld && parent && !isOwn(parent) ? parent : current;
            return isTopLevel(target) ? current : target;
        };

        const describe = (element) => {
            let text = element.tagName.toLowerCase();
            if (element.id) text += '#' + element.id;
            const classes = Array.from(element.classList || []).slice(0, 2);
            if (classes.length) text += '.' + classes.join('.');
            const content = normalizeText(element.textContent || '').slice(0, 40);
            return content ? `${text} — ${content}` : text;
        };

        const update = () => {
            raf = 0;
            const element = document.elementFromPoint(lastX, lastY);
            if (!element || isOwn(element)) {
                current = null;
                box.style.display = 'none';
                label.style.display = 'none';
                return;
            }
            current = element;
            const target = resolveTarget();
            if (!target || isTopLevel(target)) {
                box.style.display = 'none';
                label.style.display = 'none';
                return;
            }
            const rect = target.getBoundingClientRect();
            box.style.display = 'block';
            box.style.left = rect.left + 'px';
            box.style.top = rect.top + 'px';
            box.style.width = rect.width + 'px';
            box.style.height = rect.height + 'px';

            label.textContent = describe(target);
            label.style.display = 'block';
            const labelWidth = label.getBoundingClientRect().width;
            const left = Math.max(0, Math.min(rect.left, window.innerWidth - labelWidth - 4));
            const top = rect.top > 24 ? rect.top - 22 : rect.bottom + 4;
            label.style.left = left + 'px';
            label.style.top = top + 'px';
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
                console.warn('[Open Filter] ピッカーの処理に失敗しました', error);
            }
        };
        const onKey = (event) => {
            if (event.type === 'keyup') {
                if (event.key === 'Shift') {
                    shiftHeld = false;
                    schedule();
                }
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                finish();
                return;
            }
            if (event.key === 'Shift') {
                shiftHeld = event.type === 'keydown';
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
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                if (!current) update();
                if (!current) return;
                const picked = resolveTarget();
                finish();
                try {
                    onPick(picked);
                } catch (error) {
                    console.warn('[Open Filter] ピッカーの処理に失敗しました', error);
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
            document.removeEventListener('pointermove', onMove, true);
            document.removeEventListener('pointerdown', onDown, true);
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('keyup', onKey, true);
            document.removeEventListener('contextmenu', onContext, true);
            window.removeEventListener('scroll', onScroll, true);
            pickerHost.remove();
            if (uiHost) uiHost.style.display = uiWasHidden;
        }

        document.addEventListener('pointermove', onMove, true);
        document.addEventListener('pointerdown', onDown, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('keyup', onKey, true);
        document.addEventListener('contextmenu', onContext, true);
        window.addEventListener('scroll', onScroll, true);
        pickerState = self;
    }

    function pickTarget(fromParent = false) {
        if (isCurrentHostProtected()) {
            alert('Open Filter: 保護中のサイトでは要素を選択できません。先に保護を解除してください。');
            return;
        }
        startPicker((element) => {
            const target = fromParent ? (element.parentElement || element) : element;
            const parentMode = fromParent && target !== element;
            const selector = buildSelector(target);
            uiRoot.querySelector('#uf-f-selector').value = selector;

            const nameInput = uiRoot.querySelector('#uf-f-name');
            if (!nameInput.value) {
                const text = normalizeText(target.textContent || '').slice(0, 40);
                if (text) nameInput.value = text;
            }
            showFormInfo(`${parentMode ? '親要素を選択' : '選択'}: ${selector}（一致 ${safeCount(selector)} 件）`);
        }, { tip: fromParent
            ? '消したい要素の親をクリック / Shift+クリックでさらに上の親へ / Enterで決定 / Escでキャンセル'
            : '非表示にしたい要素をクリック / Shift+クリックで親へ / 矢印キーで移動 / Enterで決定 / Escでキャンセル' });
    }

    function pickProbe() {
        if (isCurrentHostProtected()) {
            alert('Open Filter: 保護中のサイトでは要素を選択できません。先に保護を解除してください。');
            return;
        }
        const targetSelector = uiRoot.querySelector('#uf-f-selector').value.trim();
        if (!targetSelector) {
            showFormError('先に対象セレクタを指定してください。');
            return;
        }
        let hasTarget = false;
        try {
            hasTarget = document.querySelectorAll(targetSelector).length > 0;
        } catch (error) {
            hasTarget = false;
        }
        if (!hasTarget) {
            showFormError('対象セレクタに一致する要素がこのページにありません。');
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
                showFormError('選択した要素は対象セレクタの子孫ではありません。対象要素の中から選んでください。');
                return;
            }
            const relative = buildRelativeSelector(ancestor, element);
            uiRoot.querySelector('#uf-f-probe').value = relative;
            showFormInfo(relative ? `判定対象: ${relative}` : '判定対象: 対象要素自身');
        }, { tip: '判定に使うタイトル・タグなどの要素をクリックまたは矢印キーで選択 / Enterで決定 / Escでキャンセル' });
    }

    // ------------------------------------------------------------------
    // サイト・データ管理
    // ------------------------------------------------------------------

    function renderSiteTab() {
        if (!uiRoot) return;
        const query = (selector) => uiRoot.querySelector(selector);
        const profile = getProfile(false);
        query('#uf-site-host').textContent = location.host;
        const protectedHost = isCurrentHostProtected();
        query('#uf-site-enabled').checked = profile ? profile.enabled : false;
        query('#uf-site-protected').checked = protectedHost;
        query('#uf-show-frames').checked = state.ui.showInFrames;
        query('#uf-hide-trigger').checked = state.ui.hideTrigger === true;
        const protectedNote = query('#uf-site-protected-note');
        if (protectedNote) {
            const matched = (state.ui.protectedSites || []).filter((pattern) => {
                return hostMatchesProtectedPattern(location.host, pattern) ||
                    hostMatchesProtectedPattern(location.hostname, pattern);
            });
            protectedNote.textContent = matched.length
                ? `保護中です（${matched.join(', ')}）。フィルタは適用されません。解除するにはチェックを外してください。`
                : '保護中はフィルタを適用せず、歯車ボタンも非表示にします。このページの内容から新しいルールを作る操作も無効になります。保護はホスト単位で保存されます。';
        }
        query('#uf-site-path').textContent = location.pathname;
        const count = profile ? profile.rules.length : 0;
        const active = profile ? profile.rules.filter((rule) => rule.enabled && pageMatches(rule)).length : 0;
        const invalid = profile ? profile.invalid.length : 0;
        query('#uf-site-count').textContent = `ルール ${count} 件 / このページで有効 ${active} 件` +
            (invalid ? ` / 復旧待ち ${invalid} 件` : '');
    }

    function renderDataTab() {
        if (!uiRoot) return;
        const element = uiRoot.querySelector('#uf-storage-info');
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
            element.textContent = `${sites} サイト / ${rules} ルール / 復旧待ち ${invalid} 件 / 約 ${formatBytes(bytes)}` +
                (storageBlocked ? '（保存停止中）' : '');
        } catch (error) {
            element.textContent = 'サイズを取得できませんでした。';
        }

        const query = (selector) => uiRoot.querySelector(selector);
        const syncEnabled = query('#uf-sync-enabled');
        if (syncEnabled) {
            syncEnabled.checked = state.sync.enabled;
            query('#uf-sync-auto-upload').checked = state.sync.autoUpload;
            query('#uf-sync-auto-download').checked = state.sync.autoDownload;
            query('#uf-sync-provider').value = getSyncProvider();
            const gistInput = query('#uf-gist-id');
            if (uiRoot.activeElement !== gistInput) gistInput.value = state.sync.gistId;
            const token = getSyncToken();
            query('#uf-gist-token').placeholder = token ? '保存済み（変更する場合のみ入力）' : 'ghp_...';
            const gasUrlInput = query('#uf-gas-url');
            if (uiRoot.activeElement !== gasUrlInput) gasUrlInput.value = state.sync.gasUrl;
            const gasKey = getGasKey();
            query('#uf-gas-key').placeholder = gasKey ? '保存済み（変更する場合のみ入力）' : '共有キー';
            const gasTransport = query('#uf-gas-transport');
            if (gasTransport) gasTransport.value = getGasTransport();
            updateSyncProviderFields();
            const status = query('#uf-sync-status');
            status.textContent = syncStatus || (state.sync.lastSyncAt
                ? '最終同期: ' + formatDateTime(state.sync.lastSyncAt)
                : '未同期');
            status.classList.toggle('is-error', syncStatusIsError);
        }
    }

    function formatBytes(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    }

    function buildExportState() {
        const exported = JSON.parse(JSON.stringify(state));
        if (exported.ui) {
            // 保護サイトの一覧は閲覧先の傾向を含むため共有用エクスポートには含めない
            exported.ui.protectedSites = [];
            // 歯車の表示設定は端末ごとの設定のため共有用エクスポートには含めない
            exported.ui.hideTrigger = false;
        }
        if (exported.sync) {
            // Gist ID / GAS URL は秘密に近い識別子のため共有用エクスポートには含めない
            exported.sync.gistId = '';
            exported.sync.gasUrl = '';
        }
        return exported;
    }

    function exportAll() {
        downloadJson(buildExportState(), `open-filter-all-${dateStamp()}.json`);
    }

    function exportSite() {
        const profile = getProfile(false);
        if (!profile) {
            alert('このサイトには設定がありません。');
            return;
        }
        const host = location.host.replace(/[^a-z0-9.-]/gi, '_');
        downloadJson({ version: SCHEMA_VERSION, host: location.host, profile }, `open-filter-${host}-${dateStamp()}.json`);
    }

    function dateStamp() {
        const date = new Date();
        const pad = (value) => String(value).padStart(2, '0');
        return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
    }

    function downloadJson(data, filename) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = 'none';
        (document.body || document.documentElement).appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function readJsonFile(file, callback) {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                callback(JSON.parse(String(reader.result)));
            } catch (error) {
                alert('JSONの読み込みに失敗しました: ' + error.message);
            }
        };
        reader.onerror = () => alert('ファイルの読み込みに失敗しました。');
        reader.readAsText(file);
    }

    function validateImportData(data, kind) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return 'JSONの形式が不正です。';
        }
        const version = Number(data.version);
        if (Number.isFinite(version) && version > SCHEMA_VERSION) {
            return 'このスクリプトより新しいバージョンの設定です（version ' + version + '）。読み込めません。';
        }
        if (kind === 'all') {
            if (!data.sites || typeof data.sites !== 'object' || Array.isArray(data.sites)) {
                return '全体設定のJSONではありません（sites がありません）。\nサイト別エクスポートは「このサイトにインポート」を使用してください。';
            }
            if (Object.keys(data.sites).length > MAX_SITES) {
                return 'サイト数が上限（' + MAX_SITES + '）を超えているため読み込めません。';
            }
        }
        return '';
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
        event.target.value = '';
        if (!file) return;
        readJsonFile(file, (data) => {
            const error = validateImportData(data, 'all');
            if (error) {
                alert(error);
                return;
            }
            const imported = normalizeState(data);
            // 同期設定はローカルのものを保持する（インポート経由の外部送信・設定ハイジャックを防ぐ）
            imported.sync = Object.assign({}, state.sync);
            // 保護サイトの一覧と歯車の表示設定は端末ごとの設定としてローカルを保持する
            imported.ui.protectedSites = state.ui.protectedSites.slice();
            imported.ui.hideTrigger = state.ui.hideTrigger;
            const counts = countImported(imported);
            const quarantineNote = counts.quarantined
                ? `\n不正なルール ${counts.quarantined} 件は復旧待ちとして保持します。`
                : '';
            confirmAction(`現在のすべての設定を、${counts.sites} サイト / ${counts.rules} ルールで置き換えますか？\n現在の設定は自動バックアップします。${quarantineNote}`, { danger: true, okLabel: '置き換える' }).then((ok) => {
                if (!ok) return;
                if (!createBackup('全体インポート')) {
                    alert('バックアップに失敗したため、インポートを中止しました。');
                    return;
                }
                if (!runStateChange(() => { state = imported; })) {
                    alert('インポートした設定の保存に失敗しました。');
                    return;
                }
                hideForm();
            });
        });
    }

    function importSiteFile(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        readJsonFile(file, (data) => {
            const error = validateImportData(data, 'site');
            if (error) {
                alert(error);
                return;
            }
            const profile = data.profile && typeof data.profile === 'object'
                ? data.profile
                : (Array.isArray(data.rules) ? data : null);
            if (!profile) {
                alert('サイト設定のJSONではありません。');
                return;
            }
            const host = String(data.host || '').trim();
            const message = host && host !== location.host
                ? `この設定は ${host} 用です。現在のサイト（${location.host}）の設定を上書きしてインポートしますか？\n現在の設定は自動バックアップします。`
                : 'このサイトの設定を上書きしてインポートしますか？\n現在の設定は自動バックアップします。';
            confirmAction(message, { danger: true, okLabel: '上書き' }).then((ok) => {
                if (!ok) return;
                if (!createBackup('サイトインポート')) {
                    alert('バックアップに失敗したため、インポートを中止しました。');
                    return;
                }
                const importedProfile = normalizeProfile(profile);
                if (!runStateChange(() => { state.sites[location.host] = importedProfile; })) {
                    alert('インポートした設定の保存に失敗しました。');
                    return;
                }
                hideForm();
            });
        });
    }

    async function resetAll() {
        if (!(await confirmAction('すべてのサイトの設定を削除します。よろしいですか？\n（Gist/GAS のトークン・共有キーも削除されます）', { danger: true, okLabel: '削除' }))) return;
        if (!createBackup('全設定削除')) {
            alert('バックアップに失敗したため、削除を中止しました。');
            return;
        }
        if (!runStateChange(() => { state = createDefaultState(); }, { skipSync: true })) {
            alert('設定の削除に失敗しました。');
            return;
        }
        // 保存が成功してから秘密情報を削除する
        store.set(SYNC_TOKEN_KEY, '');
        store.set(SYNC_GAS_KEY, '');
        if (syncTimer) {
            clearTimeout(syncTimer);
            syncTimer = 0;
        }
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = 0;
        }
        syncStatus = '';
        syncStatusIsError = false;
        hideForm();
        renderAll();
    }

    // ------------------------------------------------------------------
    // 統計・SPA・初期化
    // ------------------------------------------------------------------

    function updateUiStats() {
        if (!uiRoot) return;
        const statsElement = uiRoot.querySelector('#uf-stats');
        if (statsElement) {
            const parts = [];
            if (stats.hidden) parts.push(`非表示 ${stats.hidden}`);
            if (stats.styled) parts.push(`CSS ${stats.styled}`);
            if (stats.removed) parts.push(`削除 ${stats.removed}`);
            if (stats.capped) parts.push('上限到達');
            statsElement.textContent = parts.join(' / ');
        }
        const badge = uiRoot.querySelector('#uf-badge');
        if (badge) {
            badge.textContent = stats.hidden ? String(stats.hidden) : '';
            badge.hidden = !stats.hidden;
        }
    }

    function hookHistory() {
        const onChange = () => {
            if (location.href === lastUrl) return;
            let previousPath = '';
            try {
                previousPath = new URL(lastUrl).pathname;
            } catch (error) {
                previousPath = '';
            }
            lastUrl = location.href;
            let currentPath = '';
            try {
                currentPath = new URL(lastUrl).pathname;
            } catch (error) {
                currentPath = '';
            }
            // クエリやハッシュだけの変更では再適用しない
            if (previousPath === currentPath) return;
            refreshPageCss();
            applyAll();
            syncObserver();
            if (uiRoot) renderAll();
        };

        try {
            const wrap = (name) => {
                const original = history[name];
                if (typeof original !== 'function') return;
                history[name] = function (...args) {
                    const result = original.apply(this, args);
                    setTimeout(onChange, 0);
                    return result;
                };
            };
            wrap('pushState');
            wrap('replaceState');
        } catch (error) {
            console.warn('[Open Filter] history のフックに失敗しました', error);
        }

        window.addEventListener('popstate', () => setTimeout(onChange, 0));
        window.addEventListener('hashchange', () => setTimeout(onChange, 0));
    }

    function registerMenu() {
        try {
            if (typeof GM_registerMenuCommand === 'function') {
                GM_registerMenuCommand('Open Filter 設定を開く', openPanel);
                GM_registerMenuCommand('歯車ボタン（⚙）の表示を切り替える', toggleTriggerVisibility);
                GM_registerMenuCommand('直前のバックアップから復元', restoreLatestBackup);
                GM_registerMenuCommand('このサイトの保護を切り替える', toggleSiteProtection);
            }
        } catch (error) {
            // 未対応環境では何もしない
        }
    }

    function watchStorage() {
        try {
            if (typeof GM_addValueChangeListener !== 'function') return;
            GM_addValueChangeListener(STORAGE_KEY, (name, oldValue, newValue, remote) => {
                if (!remote || newValue == null) return;
                if (storageBlocked) return;
                // FireMonkey は同一タブの変更も remote=true で通知するため、
                // 自分の保存と同一内容なら再読み込みしない
                try {
                    if (newValue === JSON.stringify(state)) return;
                } catch (error) {
                    // 比較できない場合は通常の再読み込みに進む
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
                    showFormInfo('別のタブで設定が変更されました。編集中の内容は保存時に上書きされます。');
                }
            });
        } catch (error) {
            // 未対応環境では何もしない
        }
    }

    function init() {
        // UI の初期化に失敗してもメニューから復帰できるよう、先に登録する
        if (IS_TOP_FRAME) registerMenu();
        // 破損時は退避済みのデータを壊さないよう、同期アップロードは行わない
        if (loadedCorrupt) saveState({ skipSync: true });
        try {
            createUi();
        } catch (error) {
            console.error('[Open Filter] UI の初期化に失敗しました', error);
        }
        try {
            refreshPageCss();
            applyAll();
            syncObserver();
        } catch (error) {
            console.error('[Open Filter] フィルタの初期化に失敗しました', error);
        }
        try {
            hookHistory();
        } catch (error) {
            console.warn('[Open Filter] history のフックに失敗しました', error);
        }
        document.addEventListener('visibilitychange', () => {
            if (document.hidden || !dynamicPending) return;
            dynamicPending = false;
            if (getActiveRules().length) applyAll();
        });
        watchStorage();
        initSync();
        if (loadedCorrupt) notifyCorruptOnce();
        if (storageBlocked) notifyStorageBlocked();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
