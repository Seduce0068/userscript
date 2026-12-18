(function () {
  'use strict';

  // ログは最小限。trueにするとコンソールに動作ログが出る。
  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.debug('[niconico-shorts-blocker]', ...args);
  };

  /* ---------------------------------------------------------------
   * /shorts/<id> を通常の視聴ページ /watch/<id> に置換する
   *   - ショート動画のIDは ss から始まる（例: ss46236001）
   *   - 初回ロード、SPA遷移（pushState / popstate）、
   *     ショートリンクのクリック捕捉で拾う
   *   - 置換は location.replace を使い、履歴に /shorts/ を残さない
   * ------------------------------------------------------------- */
  const SHORTS_PATH = /^\/shorts\/([a-z]{2}\d+)(?:\/|$)/;

  function shortsIdFromPath(pathname) {
    const m = pathname.match(SHORTS_PATH);
    return m ? m[1] : null;
  }

  function redirectIfShorts() {
    const id = shortsIdFromPath(location.pathname);
    if (id) {
      const target = '/watch/' + id + location.search + location.hash;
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
    redirectIfShorts();
    return r;
  };
  history.replaceState = function (...args) {
    const r = origReplaceState.apply(this, args);
    redirectIfShorts();
    return r;
  };
  window.addEventListener('popstate', redirectIfShorts);

  // ショートリンクのクリックを捕捉し、通常の視聴ページに飛ばす
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      if (!(e.target instanceof Element)) return;
      const a = e.target.closest('a[href*="/shorts/"]');
      if (!a) return;
      let url = null;
      let id = null;
      try {
        url = new URL(a.href, location.origin);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
        if (url.origin !== location.origin) return;
        id = shortsIdFromPath(url.pathname);
      } catch (_) {
        return;
      }
      if (id) {
        const target = '/watch/' + id + url.search + url.hash;
        e.preventDefault();
        e.stopPropagation();
        log('click redirect', a.href, '->', target);
        location.href = target;
      }
    },
    true
  );

  // 初回ロード時のリダイレクト
  redirectIfShorts();
  log('loaded on', location.href);
})();
