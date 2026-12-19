(function () {
  'use strict';

  // ログは最小限。trueにするとコンソールに動作ログが出る。
  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.debug('[shorts-blocker]', ...args);
  };

  /* ---------------------------------------------------------------
   * 1) /shorts/<id> を通常再生 /watch?v=<id> に置換する
   *    - 初回ロード、SPA遷移（pushState / popstate / yt-navigate）、
   *      Shortsリンクのクリック捕捉の3層で拾う
   *    - 置換は location.replace を使い、履歴にShortsを残さない
   * ------------------------------------------------------------- */
  const SHORTS_PATH = /^\/shorts\/([A-Za-z0-9_-]{6,})(?:\/|$)/;

  function shortsIdFromPath(pathname) {
    const m = pathname.match(SHORTS_PATH);
    return m ? m[1] : null;
  }

  function shortsWatchUrl(urlLike) {
    let parsed;
    try {
      parsed = new URL(urlLike, location.origin);
    } catch (_) {
      return null;
    }
    const id = shortsIdFromPath(parsed.pathname);
    if (!id) return null;
    const params = new URLSearchParams();
    params.set('v', id);
    for (const key of ['t', 'list']) {
      const value = parsed.searchParams.get(key);
      if (value) params.set(key, value);
    }
    return '/watch?' + params.toString() + (parsed.hash || '');
  }

  function redirectIfShorts() {
    const target = shortsWatchUrl(location.href);
    if (target) {
      log('redirect', location.pathname, '->', target);
      location.replace(target);
      return true;
    }
    return false;
  }

  // SPA遷移を拾う
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;
  history.pushState = function (...args) {
    const r = origPushState.apply(this, args);
    updateHistoryFlag();
    redirectIfShorts();
    return r;
  };
  history.replaceState = function (...args) {
    const r = origReplaceState.apply(this, args);
    updateHistoryFlag();
    redirectIfShorts();
    return r;
  };
  window.addEventListener('popstate', () => {
    updateHistoryFlag();
    redirectIfShorts();
  });
  document.addEventListener('yt-navigate-start', redirectIfShorts);
  document.addEventListener('yt-navigate-finish', () => {
    updateHistoryFlag();
    redirectIfShorts();
  });

  // Shortsリンクのクリックを捕捉し、通常再生に飛ばす（SPA内のクリック対策）
  const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);

  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      if (!(e.target instanceof Element)) return;
      const a = e.target.closest('a[href^="/shorts/"], a[href*="youtube.com/shorts/"]');
      if (!a) return;
      let target = null;
      try {
        const url = new URL(a.href, location.origin);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
        if (!YOUTUBE_HOSTS.has(url.hostname)) return;
        target = shortsWatchUrl(url.href);
      } catch (_) {
        return;
      }
      if (target) {
        e.preventDefault();
        e.stopPropagation();
        log('click redirect', a.href, '->', target);
        location.href = target;
      }
    },
    true
  );

  /* ---------------------------------------------------------------
   * 2) Shortsの入口をCSSで非表示にする
   *    - デスクトップ（ytd-*）とモバイルWeb/PWA（ytm-*）の両対応
   *    - 履歴ページ（/feed/history）だけは対象外にする
   * ------------------------------------------------------------- */
  function updateHistoryFlag() {
    const root = document.documentElement;
    if (!root) return;
    const off = location.pathname === '/feed/history' || location.pathname.startsWith('/feed/history/');
    if (off) {
      root.setAttribute('data-shorts-block', 'off');
    } else {
      root.removeAttribute('data-shorts-block');
    }
  }
  updateHistoryFlag();

  const SELECTORS = [
    // --- デスクトップ ---
    'ytd-reel-shelf-renderer',
    'ytd-rich-shelf-renderer[is-shorts]',
    'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
    'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
    'ytd-video-renderer:has(a[href^="/shorts/"])',
    'ytd-compact-video-renderer:has(a[href^="/shorts/"])',
    'ytd-grid-video-renderer:has(a[href^="/shorts/"])',
    'ytd-guide-entry-renderer:has(a[href^="/shorts"])',
    'ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])',
    // --- モバイルWeb / PWA ---
    'ytm-reel-shelf-renderer',
    'ytm-rich-section-renderer:has(ytm-reel-shelf-renderer)',
    'ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model)',
    'ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model-v2)',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'grid-shelf-view-model:has(ytm-shorts-lockup-view-model)',
    'grid-shelf-view-model:has(ytm-shorts-lockup-view-model-v2)',
    'ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
    'ytm-video-with-context-renderer:has(a[href^="/shorts/"])',
  ];

  const css =
    SELECTORS.map(
      (s) => `html:not([data-shorts-block="off"]) ${s}`
    ).join(',\n') + '\n{ display: none !important; }';

  function injectStyle() {
    if (document.getElementById('shorts-blocker-style')) return;
    const container = document.head || document.documentElement;
    if (!container) return;
    const style = document.createElement('style');
    style.id = 'shorts-blocker-style';
    style.textContent = css;
    container.appendChild(style);
    log('style injected');
  }

  if (document.head) {
    injectStyle();
  } else {
    const observeTarget = document.documentElement || document;
    const headObserver = new MutationObserver(() => {
      updateHistoryFlag();
      if (document.head) {
        injectStyle();
        headObserver.disconnect();
      }
    });
    headObserver.observe(observeTarget, { childList: true, subtree: observeTarget === document });
  }
  document.addEventListener('DOMContentLoaded', () => {
    updateHistoryFlag();
    injectStyle();
  });

  // 初回ロード時のリダイレクト
  redirectIfShorts();
  log('loaded on', location.href);
})();
