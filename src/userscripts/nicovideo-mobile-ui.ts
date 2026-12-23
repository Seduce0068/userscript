(function () {
  'use strict';

  /**
   * ニコニコ動画 PC版 → スマホUI化
   *
   * 背景 (2026-10 時点の実測):
   *  - モバイルUAで PC版URL を開くと、サーバ側 302 で sp.nicovideo.jp
   *    (スマホ版) へ転送される。
   *  - ただし次の場合は PC版レイアウト(www.nicovideo.jp)のまま表示される。
   *      1. sp 版の「引き続きWeb版で視聴する」を選んだ場合
   *         (URL に ?redirected=1 が付き、以降は SPA 遷移でPC版のまま)
   *      2. Firefox Android の「デスクトップサイト表示」等で UA が PC の場合
   *         (sp 版は PC版UAを 302 で www へ戻すため、行き来が発生する)
   *  - PC版レイアウトは #root 直下の min-width: min-content と
   *    視聴ページの --watch-player-min-width: 728px 等により
   *    横幅約1240pxを前提に組まれており、スマホ幅では横スクロールになる。
   *
   * 方針:
   *  - sp 版へは転送しない(転送しても PC版UAでは差し戻されるため成立しない)。
   *    PC版の機能を保ったまま、CSSのみでスマホ向け1カラムUIへ組み替える。
   *  - ニコニコのデザイントークン/構造(class名の意味的部分、CSS変数、
   *    data属性)を利用し、ハッシュ化されたclassには依存しない。
   *  - 旧レイアウト(.BaseLayout-*)のページは viewport 指定が無く、
   *    スマホで980px幅に縮小表示されるため、viewport メタを補完する。
   *  - Android 版 Chrome/Edge の「デスクトップサイト表示」では、
   *    viewport メタが無視され、レイアウト viewport が 980px のまま
   *    実画面幅(例: 360px)へ縮小される。この状態では本スクリプトの
   *    CSS は一致するが、CSS px 自体が約0.37倍で描画されるため
   *    文字・操作部が読めない。この場合のみ html に
   *    zoom = レイアウト幅 / 実画面幅 を掛け、実効レイアウト幅を
   *    実画面幅へ戻す(CONFIG.compensateDesktopViewport)。
   *    zoom は Chromium と Firefox 126+ で利用できる。
   *  - すべての上書きは @media (max-width: 1239px) 内に限定し、
   *    広い画面では自動的に無効化される。JS の適用ゲートも
   *    matchMedia('(max-width: 1239px)') で同じしきい値を使う。
   *    このしきい値は「PC版キャンバス(約1240px)より狭い」の意味で、
   *    1024〜1112px の横長タブレットも対象に含まれる(同幅ではPC版
   *    レイアウトが収まらず横スクロールになるため)。CONFIG.pcCanvasWidth
   *    は PC版キャンバス幅として残し、zoom 判定側(< 1240)では
   *    従来どおり使用する。
   */

  const CONFIG = {
    // PC版レイアウトが前提とする最小キャンバス幅(px)。
    // これより狭い画面でのみ有効化する。
    pcCanvasWidth: 1240,
    // 「デスクトップサイト表示」でレイアウト幅(通常980px)が実画面幅より
    // 大きい場合、ルート zoom で実効レイアウト幅を実画面幅へ戻す。
    // 誤爆を避けるため、タッチ端末・短辺600px以下・DPR2以上・
    // レイアウト幅700px以上のときだけ適用する。
    compensateDesktopViewport: true,
    // 補正倍率の上限。想定外の画面で過大に拡大しないための保険。
    maxDesktopZoom: 3.5,
    // true にすると最小限の動作ログを console に出す。
    debug: false
  };

  const log = (...args) => {
    if (CONFIG.debug) {
      console.log('[NicoMobileUI]', ...args);
    }
  };

  // --- 適用条件 ---------------------------------------------------------
  // タッチ端末またはモバイルUAであり、かつ画面幅が CSS と同じ
  // 1239px ゲートに一致すること。CONFIG.pcCanvasWidth(1240) は
  // PC版キャンバス幅として zoom 判定側に残し、ここでのゲートには使わない。
  // 「デスクトップサイト表示」ではUAがPCになるため、UAだけでなく
  // タッチ判定(pointer: coarse / maxTouchPoints)も併用する。
  const hasTouch =
    (navigator.maxTouchPoints || 0) > 0 ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches);
  const isMobileUA =
    /Android|iPhone|iPad|iPod|Windows Phone|Mobile/i.test(navigator.userAgent);
  // CSS 側の @media (max-width: 1239px) と同じしきい値を JS ゲートにも使う。
  // matchMedia が無い環境だけ innerWidth でフォールバックする。
  const narrowScreen =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1239px)').matches
      : (window.innerWidth || Number.MAX_SAFE_INTEGER) < 1239;

  if (!narrowScreen || !(hasTouch || isMobileUA)) {
    log('skip: narrow=' + narrowScreen, 'touch=' + hasTouch, 'ua=' + isMobileUA);
    return;
  }

  // --- viewport メタの補完 ---------------------------------------------
  // 旧レイアウトのページ(/video_top 等)は <meta name="viewport"> を持たず、
  // スマホでは端末幅ではなく既定の980px幅でレイアウトされ、全体が縮小表示
  // されてしまう。読み込み直後に width=device-width を補い、ページ自身の
  // viewport 指定がある場合は読み込み後にそちらへ委ねる。
  function ensureViewportMeta() {
    const INJECTED_ATTR = 'data-nui-viewport-injected';
    // 再実行時は自スクリプトが付けた補完 meta を再利用し、1個に正規化する。
    // 属性セレクタは [attr] または [attr="値"] の形式。
    // ["attr"] は無効な CSS セレクタなので注意。
    const injected = document.querySelectorAll(
      'meta[name="viewport"][' + INJECTED_ATTR + ']'
    );
    let ours: HTMLMetaElement | null = injected.length ? (injected[0] as HTMLMetaElement) : null;
    for (let i = 1; i < injected.length; i++) {
      injected[i].remove();
    }
    if (!ours) {
      ours = document.createElement('meta');
      ours.name = 'viewport';
      ours.content = 'width=device-width, initial-scale=1';
    }
    // マーカーは補完分を見分けるためのもの。他スクリプトの meta は触らない。
    ours.setAttribute(INJECTED_ATTR, '1');

    // 補完分(マーカー付き)以外の(ページ自身の) viewport メタを探す。
    const findSiteMeta = () =>
      Array.prototype.find.call(
        document.querySelectorAll('meta[name="viewport"]'),
        (m) => m !== ours && !m.hasAttribute(INJECTED_ATTR)
      );

    // head が生成される前は documentElement 直下に置き、head が
    // 生成された後に head 先頭へ移す(head 内で先頭の viewport 指定が
    // 優先されるため、常に先頭へ入れる)。
    const place = () => {
      const parent = document.head || document.documentElement;
      if (!parent) {
        return false;
      }
      if (ours.parentElement !== parent) {
        parent.insertBefore(ours, parent.firstChild);
      }
      return true;
    };

    place();

    // DCL 後にページ自身の viewport メタが追加されるケースへの保険。
    // addedNodes を軽くふるい分けてから照合し、見つかれば補完分を
    // 外す。監視は10秒で打ち切り、その時点でも最終照合を行う。
    let timer = 0;
    const observer = new MutationObserver((records) => {
      const maybeMeta = records.some((record) =>
        Array.prototype.some.call(
          record.addedNodes,
          (node) =>
            node.nodeType === 1 &&
            (node.nodeName === 'META' ||
              (typeof node.querySelector === 'function' &&
                node.querySelector('meta[name="viewport"]')))
        )
      );
      if (!maybeMeta || !findSiteMeta()) {
        return;
      }
      // ページ自身の viewport 指定が現れたら、こちらは役目を終える。
      ours.remove();
      observer.disconnect();
      clearTimeout(timer);
    });

    const start = () => {
      place();
      if (findSiteMeta()) {
        // ページ自身の指定が既にある場合は補完分を外す。
        ours.remove();
        return;
      }
      observer.observe(document, { childList: true, subtree: true });
      timer = setTimeout(() => {
        observer.disconnect();
        // 最終照合: サイト側 meta が追加されていれば補完分を除去する。
        if (findSiteMeta()) {
          ours.remove();
        }
      }, 10000);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
  }

  ensureViewportMeta();

  // --- デスクトップサイト表示の補正 ---------------------------------------
  // Android 版 Chrome/Edge の「デスクトップサイト表示」では、レイアウト
  // viewport が 980px のまま実画面幅(例: 360px)へ縮小される。この状態
  // では @media (max-width: 1239px) は一致するが、CSS px が約0.37倍で
  // 描画されるため、文字・操作部が読めない。ルート zoom を
  // レイアウト幅 / 実画面幅 にすると、実効レイアウト幅が実画面幅と
  // 一致し、PC版の機能を保ったまま等倍で表示できる。
  //
  // document-start 時点ではページ自身の viewport メタが未解析で
  // innerWidth が 980 のことがあり、通常のモバイル表示を誤判定する。
  // 判定は DOMContentLoaded 以降に行い、遅れて適用される viewport
  // メタや画面回転にも追従する。
  const getPhysicalWidth = () => {
    const sw = (window.screen && window.screen.width) || 0;
    const sh = (window.screen && window.screen.height) || 0;
    if (!sw || !sh) {
      return 0;
    }
    const landscape =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(orientation: landscape)').matches;
    return landscape ? Math.max(sw, sh) : Math.min(sw, sh);
  };

  const isPhoneSizedScreen = () => {
    const sw = (window.screen && window.screen.width) || 0;
    const sh = (window.screen && window.screen.height) || 0;
    return sw > 0 && sh > 0 && Math.min(sw, sh) <= 600;
  };

  // CSS zoom が使えるエンジンだけ補正する(未対応なら class/変数を付けない)。
  const supportsZoom =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('zoom', '1.5');

  // 適用/解除の境目での揺れを吸収するヒステリシス。
  const ZOOM_HYSTERESIS = 0.002;
  // zoom 書き換え直後にブラウザが発火する resize を無視する時間(ms)。
  const SELF_RESIZE_SUPPRESS_MS = 200;
  // 高速点滅防止: 付与後 1000ms は解除しない、
  // 解除後 1000ms は再付与しないラッチ(ms)。
  const CLASS_LATCH_MS = 1000;
  // scale が基準へ戻ってから「操作完了」とみなすまでの安定時間(ms)。
  const USER_ZOOM_STABLE_MS = 500;
  // visualViewport.height の基準からの差分でソフトキーボードを検知する。
  const KEYBOARD_HEIGHT_DELTA = 120;
  // focusout 後に visualViewport.height が基準へ戻らない場合の
  // キーボード非表示フォールバック時間(ms)。
  const KEYBOARD_FALLBACK_MS = 1000;
  // visualViewport.scale の変化とみなす最小差分。
  const VISUAL_SCALE_CHANGE_THRESHOLD = 0.01;
  // 前回 scale が未初期化(0)の初回は変化なしとして現在値を記録し、
  // しきい値未満の微小変化は無視する。
  const detectVisualScaleChange = (
    visualScale: number,
    lastVisualScale: number
  ): { changed: boolean; lastVisualScale: number } => {
    if (lastVisualScale === 0) {
      return { changed: false, lastVisualScale: visualScale };
    }
    const changed =
      Math.abs(visualScale - lastVisualScale) >= VISUAL_SCALE_CHANGE_THRESHOLD;
    return {
      changed,
      lastVisualScale: changed ? visualScale : lastVisualScale
    };
  };

  let appliedZoom = 0;
  let baseLayoutWidth = 0;
  // ユーザーのピンチズーム判定用の基準 scale と、ズーム中フラグ。
  let baselineVisualScale = 0;
  let lastVisualScale = 0;
  let scaleStableSince = 0;
  let userZooming = false;
  // クラス付け外しのラッチ用タイムスタンプ。
  let lastClassApplyAt = 0;
  let lastClassRemoveAt = 0;
  // ソフトキーボード検知用の基準高さと状態。
  let baselineVisualViewportHeight = 0;
  let keyboardVisible = false;
  let suppressResizeUntil = 0;
  let compensationTimer = 0;
  let compensationFrame = 0;
  // focusout 後のキーボード非表示フォールバック用タイマー。
  let keyboardFallbackTimer = 0;
  // ピンチズーム判定用: 複数指タッチの最終検出時刻。
  // ダブルタップズームをピンチと誤判定すると補正が解除されて
  // ページ全体が縮むため、複数指のときだけピンチ扱いにする。
  let lastMultiTouchAt = 0;

  // visualViewport.height が基準より大幅に縮んだらキーボード表示中。
  // 基準はキーボードが閉じたときに追従させる。
  const updateKeyboardState = () => {
    const vv = window.visualViewport;
    if (!vv || typeof vv.height !== 'number' || vv.height <= 0) {
      keyboardVisible = false;
      return;
    }
    if (!baselineVisualViewportHeight) {
      baselineVisualViewportHeight = vv.height;
      return;
    }
    keyboardVisible =
      baselineVisualViewportHeight - vv.height > KEYBOARD_HEIGHT_DELTA;
    if (!keyboardVisible && vv.height > baselineVisualViewportHeight) {
      baselineVisualViewportHeight = vv.height;
    }
  };

  // 入力欄へフォーカスがある間もキーボード表示中と同じく補正を止める。
  const isTextEntryFocused = () => {
    const el = document.activeElement;
    if (!el || el.nodeType !== 1) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  };

  // force は画面回転の即時再判定にだけ使う。
  const removeDesktopViewportCompensation = (force?: boolean) => {
    if (!appliedZoom) {
      return;
    }
    // 付与直後の解除は 1000ms 待つ(高速点滅防止)。
    if (!force && Date.now() - lastClassApplyAt < CLASS_LATCH_MS) {
      return;
    }
    if (!force && (keyboardVisible || isTextEntryFocused())) {
      return;
    }
    const root = document.documentElement;
    if (root) {
      root.classList.remove('nui-desktop-compensated');
      root.style.removeProperty('--nui-desktop-zoom');
      // class/var を外した直後の resize で即座に再適用されないよう抑制する。
      suppressResizeUntil = Date.now() + SELF_RESIZE_SUPPRESS_MS;
      lastClassRemoveAt = Date.now();
    }
    appliedZoom = 0;
    log('desktop-viewport compensation removed');
  };

  const applyDesktopViewportCompensation = () => {
    updateKeyboardState();
    // キーボード表示中・入力欄フォーカス中は適用/解除の両方をスキップする。
    if (keyboardVisible || isTextEntryFocused()) {
      return;
    }
    // zoom 書き換え直後の自己発火 resize は無視する。
    if (Date.now() < suppressResizeUntil) {
      return;
    }
    // 解除直後の再付与も 1000ms 待つ(高速点滅防止)。
    if (Date.now() - lastClassRemoveAt < CLASS_LATCH_MS) {
      return;
    }

    const root = document.documentElement;
    if (!root) {
      return;
    }

    const visualScale = window.visualViewport && window.visualViewport.scale;
    const hasVisualScale = typeof visualScale === 'number';
    if (hasVisualScale) {
      // scale が変化したら安定タイマーをリセットする。
      const scaleChange = detectVisualScaleChange(visualScale, lastVisualScale);
      lastVisualScale = scaleChange.lastVisualScale;
      if (scaleChange.changed) {
        scaleStableSince = Date.now();
      }
      const scaleStable =
        !scaleStableSince || Date.now() - scaleStableSince >= USER_ZOOM_STABLE_MS;

      // visualViewport.scale が基準から 0.1 以上逸脱していたら
      // ユーザーのピンチズームとみなし、基準は上書きせず補正を解除する。
      // ただし複数指のタッチを伴わない変化（ダブルタップズーム等）は
      // ピンチではないので解除しない。解除すると補正が外れてページ全体が
      // 縮み、「レイアウトが遠くなる」症状になるため。
      // 窓を広げすぎると直前の2本指操作で単指タップまで誤判定するため短くする。
      const pinchLikely = Date.now() - lastMultiTouchAt < 300;
      if (!userZooming && pinchLikely && baselineVisualScale > 0 &&
          Math.abs(visualScale - baselineVisualScale) >= 0.1) {
        userZooming = true;
        scaleStableSince = Date.now();
        removeDesktopViewportCompensation();
        return;
      }
      // 基準へ戻ってから最低 500ms 安定するまで「操作完了」へ戻さない。
      if (userZooming) {
        if (scaleStable && Math.abs(visualScale - baselineVisualScale) < 0.1) {
          userZooming = false;
          scaleStableSince = Date.now();
        } else {
          // ズーム中は再適用しない(解除はラッチ満了後に再試行)。
          removeDesktopViewportCompensation();
          return;
        }
      }
      // 基準の上書きは操作完了後(キーボード非表示・scale 安定時)のみ。
      if (appliedZoom === 0 && scaleStable) {
        baselineVisualScale = visualScale;
      }
    }

    // zoom 適用後は innerWidth が zoom の影響で変わるため、初回適用前の
    // innerWidth を安定幅として保持し、未適用時だけ更新する。
    if (appliedZoom === 0) {
      baseLayoutWidth = window.innerWidth || 0;
    }
    const layoutWidth = baseLayoutWidth;
    const physicalWidth = getPhysicalWidth();

    // 解除側にもヒステリシスを入れる。適用中は境目(1.15倍)より
    // 0.002 低くなるまで解除しないことで、境目付近の揺れによる
    // 適用/解除の繰り返しを防ぐ。
    const widthRatio = physicalWidth > 0 ? layoutWidth / physicalWidth : 0;
    const ratioThreshold =
      appliedZoom > 0 ? 1.15 - ZOOM_HYSTERESIS : 1.15;
    const shouldCompensate =
      supportsZoom &&
      CONFIG.compensateDesktopViewport &&
      !userZooming &&
      hasTouch &&
      isPhoneSizedScreen() &&
      (window.devicePixelRatio || 1) >= 2 &&
      physicalWidth > 0 &&
      layoutWidth >= 700 &&
      layoutWidth < CONFIG.pcCanvasWidth &&
      widthRatio > ratioThreshold;

    if (!shouldCompensate) {
      removeDesktopViewportCompensation();
      return;
    }

    const zoom = Math.min(
      CONFIG.maxDesktopZoom,
      Math.max(1.05, layoutWidth / physicalWidth)
    );
    if (
      root.classList.contains('nui-desktop-compensated') &&
      Math.abs(zoom - appliedZoom) < ZOOM_HYSTERESIS
    ) {
      return;
    }
    appliedZoom = zoom;
    root.style.setProperty('--nui-desktop-zoom', zoom.toFixed(3));
    root.classList.add('nui-desktop-compensated');
    lastClassApplyAt = Date.now();
    // ここで innerWidth が変わり resize が飛ぶため短時間だけ無視する。
    suppressResizeUntil = Date.now() + SELF_RESIZE_SUPPRESS_MS;
    log(
      'desktop-viewport compensation',
      'layout=' + layoutWidth,
      'physical=' + physicalWidth,
      'zoom=' + zoom.toFixed(3)
    );
  };

   const scheduleCompensation = () => {
     updateKeyboardState();
     // 即時適用は行わず requestAnimationFrame で1フレーム1回に集約する。
    if (typeof window.requestAnimationFrame === 'function') {
      if (!compensationFrame) {
        compensationFrame = window.requestAnimationFrame(() => {
          compensationFrame = 0;
          applyDesktopViewportCompensation();
        });
      }
    } else {
      applyDesktopViewportCompensation();
    }
     // trailing timer を 100ms に短縮する。自己発火 suppression が
     // 残っている間に満了しても再計算せず、切れてから改めてスケジュールする。
     clearTimeout(compensationTimer);
     compensationTimer = setTimeout(() => {
       compensationTimer = 0;
       if (Date.now() < suppressResizeUntil) {
         scheduleCompensation();
         return;
       }
       applyDesktopViewportCompensation();
     }, 100);
   };

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        scheduleCompensation();
        // ページ自身の viewport メタが遅れて適用されるケースの保険。
        setTimeout(() => {
          if (!appliedZoom && !userZooming) scheduleCompensation();
        }, 1200);
      },
      { once: true }
    );
  } else {
    scheduleCompensation();
    setTimeout(() => {
      if (!appliedZoom && !userZooming) scheduleCompensation();
    }, 1200);
  }

  window.addEventListener('resize', scheduleCompensation, { passive: true });
   if (window.visualViewport) {
     window.visualViewport.addEventListener('resize', scheduleCompensation, {
       passive: true
     });
   }
   // 入力欄のフォーカス/ブラーでもキーボード状態を見直して再評価する。
   const alignSearchPanel = () => {
      const form = document.querySelector('header form[role="search"]');
      const panel = Array.prototype.find.call(
        document.querySelectorAll('[class*="z_webHeader"]'),
        (e) => e.tagName !== 'HEADER'
      );
      if (!form || !panel) {
        return;
      }
      const zoomValue = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          '--nui-desktop-zoom'
        )
      );
      const zoom = zoomValue > 0 ? zoomValue : 1;
      const left = form.getBoundingClientRect().left / zoom;
      const width = 'calc(100vw / ' + zoom.toFixed(3) + ' - ' + left.toFixed(1) + 'px - 8px)';
      panel.style.setProperty('left', left.toFixed(1) + 'px', 'important');
      panel.style.setProperty('width', width, 'important');
      panel.style.setProperty('max-width', width, 'important');
    };
    const onTextEntryFocusChange = (event) => {
     clearTimeout(keyboardFallbackTimer);
     keyboardFallbackTimer = 0;
     updateKeyboardState();
     scheduleCompensation();
     if (!event || event.type !== 'focusout') {
        setTimeout(alignSearchPanel, 0);
        setTimeout(alignSearchPanel, 150);
       return;
     }
     // focusout 直後は activeElement が入力欄のままになることがある。
     // 次のフレームで再確認し、入力欄でなくなった時点で必ず再評価する。
     const recheckFocus = () => {
       if (isTextEntryFocused()) {
         return;
       }
       updateKeyboardState();
       scheduleCompensation();
     };
     if (typeof window.requestAnimationFrame === 'function') {
       window.requestAnimationFrame(recheckFocus);
     } else {
       setTimeout(recheckFocus, 0);
     }
     // visualViewport.height が基準へ戻らない場合の保険。
     // タイムアウト後もフォーカスが外れていればキーボード非表示とみなす。
     keyboardFallbackTimer = setTimeout(() => {
       keyboardFallbackTimer = 0;
       if (isTextEntryFocused()) {
         return;
       }
       const vv = window.visualViewport;
       if (vv && typeof vv.height === 'number' && vv.height > 0) {
         // 現在の高さを新基準にして、以降の再計算で true に戻らないようにする。
         baselineVisualViewportHeight = vv.height;
       }
       keyboardVisible = false;
       scheduleCompensation();
     }, KEYBOARD_FALLBACK_MS);
   };
   document.addEventListener('focusin', onTextEntryFocusChange, true);
   document.addEventListener('focusout', onTextEntryFocusChange, true);
  // 複数指タッチを記録し、ピンチとダブルタップを区別する。
  const markMultiTouch = (event) => {
    if (event.touches && event.touches.length > 1) {
      lastMultiTouchAt = Date.now();
    }
  };
  window.addEventListener('touchstart', markMultiTouch, {
    passive: true,
    capture: true
  });
  window.addEventListener('touchmove', markMultiTouch, {
    passive: true,
    capture: true
  });
  window.addEventListener('touchend', markMultiTouch, {
    passive: true,
    capture: true
  });
  // タップ起点で補正が外れていたら即座に戻す。解除→再付与のラッチで
  // 1秒以上「縮んだまま」が残るのを防ぐ。ピンチ中は邪魔しない。
  const restoreOnInteraction = () => {
    if (appliedZoom || userZooming) {
      return;
    }
    lastClassRemoveAt = 0;
    suppressResizeUntil = 0;
    scheduleCompensation();
  };
  document.addEventListener('pointerdown', restoreOnInteraction, {
    passive: true,
    capture: true
  });
   // 画面回転は自己発火抑制・rAF 集約の対象外として即座に再判定する。
   window.addEventListener(
     'orientationchange',
     () => {
       suppressResizeUntil = 0;
       // 回転は明示的なユーザー操作なのでラッチを外して即座に再判定する。
       lastClassApplyAt = 0;
       lastClassRemoveAt = 0;
       baselineVisualViewportHeight = 0;
       keyboardVisible = false;
       scaleStableSince = 0;
       if (compensationFrame && typeof window.cancelAnimationFrame === 'function') {
         window.cancelAnimationFrame(compensationFrame);
         compensationFrame = 0;
       }
       // 一旦解除して appliedZoom=0 を経由させ、baseLayoutWidth を
       // 回転後の新しい innerWidth で採取し直す。
       removeDesktopViewportCompensation(true);
       lastClassRemoveAt = 0;
       suppressResizeUntil = 0;
       applyDesktopViewportCompensation();
     },
    { passive: true }
  );

  // --- スマホ向けスタイル ------------------------------------------------
  // 上書きは「PC版レイアウトの固定幅・2カラム組み」の解除に限定し、
  // 色・書体などは本体のデザインをそのまま使う。
  const MOBILE_CSS = String.raw`
@media (max-width: 1239px) {
  /* ================================================================
   * 1. ページ全体
   * ================================================================ */

  /* PC版固定キャンバスの解除。
     #root 直下の div は min-w_[min-content] を持ち、中の固定幅要素に
     押されてページ全体が約1240pxに広がる(横スクロールの根本原因)。 */
  #root > div {
    min-width: 0 !important;
  }

  /* テキストの自動拡大(iOS/Firefox)を無効化し、PC版の文字サイズを維持 */
  html {
    -webkit-text-size-adjust: 100% !important;
    text-size-adjust: 100% !important;
  }

  /* 旧レイアウトのページ(video_top 等)は body 自体に
     min-width: max-content が指定されており、横スクロールの原因になる */
  body {
    min-width: 0 !important;
  }

  /* セーフティ: 万一の横はみ出し(空の固定要素のマージン等)で
     ページが左右にパンされないようにする。 */
  html,
  body {
    overflow-x: hidden !important;
  }

  /* デスクトップサイト表示の補正。
     JS が「レイアウト幅 / 実画面幅」を --nui-desktop-zoom に入れ、
     html.nui-desktop-compensated を付与したときだけ有効化する。
     実効レイアウト幅が実画面幅と一致するため、PC版レイアウトを
     保ったまま等倍で表示できる。 */
  html.nui-desktop-compensated {
    zoom: var(--nui-desktop-zoom, 1) !important;
  }

  /* 左の常設ミニナビ(webDrawer.miniWidth = 88px)を0幅に潰す。
     幅はデザイントークン由来なので、トークンを上書きする。
     ハンバーガーから開くオーバーレイ側のドロワーは別ノードのため
     この上書きの影響を受けない(実測確認済み)。 */
  html {
    --sizes-web-drawer-mini-width: 0px !important;
  }

  /* ================================================================
   * 2. Webヘッダー (高さ56px)
   *    ロゴ136px + 検索欄(min 240px) + 右側アイコン群 + 装飾バナー684px
   *    で横幅が決まるため、端末幅に収まるよう圧縮する。
   * ================================================================ */

  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header']) {
     width: 100% !important;
     min-width: 0 !important;
     padding-left: 8px !important;
     padding-right: 4px !important;
   }

   /* ロゴ: 136x20 の SVG を縮小 */
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header'])
     > a[data-anchor-area='web_header'] svg {
     width: 84px !important;
     min-width: 0 !important;
     height: 12px !important;
   }

   /* 検索欄: min-width: 240px を解除し、余り幅を吸収させる */
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header'])
     div:has(> form[role='search']) {
     flex: 1 1 0 !important;
     min-width: 0 !important;
     margin-left: 8px !important;
   }
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header']) form[role='search'] {
     min-width: 0 !important;
     max-width: 100% !important;
   }

   /* 右側アイコン群: 内容幅を維持したまま縮小を許可。
      ※ ヘッダー直下の最後の div を右クラスタとして扱う(構造が
         変わった場合はここを追従する)。 */
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header']) > div:last-child {
     flex: 0 1 auto !important;
     min-width: 0 !important;
     padding-right: 0 !important;
   }

   /* ヘッダー右側の装飾バナー(左に-64px張り出す684px幅)は非表示 */
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header'])
     > div:last-child
     > div[class*='z_backward'] {
     display: none !important;
   }
  /* 現行ヘッダーにも同じ装飾層が残っており、右端で切れて
     赤い断片のように見える。旧ヘッダーと同じ方針で非表示にする。 */
  header[class*='h_webHeader.height'] [class*='z_backward'] {
    display: none !important;
  }

   /* ヘッダー右側の外部広告バナー(例: Amazon)は非表示。
      広告画像が約230〜525px を占有し、検索欄が幅0に潰れてしまうため。
      ※ 右クラスタ内のニコニコ外リンクをまとめて隠すため、将来ここに
         正当な外部リンクが増えた場合は巻き添えになる。
         (qa.nicovideo.jp 等のニコニコ系外部リンクは対象外)
         広告を表示したい場合はこのブロックを削除する。 */
  header:not([class*='h_webHeader.height']):has(> a[data-anchor-area='web_header'])
     > div:last-child
     a[target='_blank']:not([href*='nicovideo.jp']) {
     display: none !important;
   }

  /* --- 現行(2026-10)のPC版ヘッダー --------------------------------
     旧 header:has(> a[data-anchor-area='web_header']) とは別に、
     現行PC版は次の2段で組まれている。
       div[class*='nico-CommonHeaderRoot']  36px カテゴリナビ
       header[class*='h_webHeader.height']  56px ロゴ/検索/アカウント
     どちらも980px前提の固定幅を持ち、デスクトップサイト補正で
     実効幅360pxになると横にはみ出す。補正時のみ次を行う。
       - ナビは非表示にし、ハンバーガーメニューへ集約する
       - ページヘッダーは48pxへ縮め、検索欄に残り幅を割り当てる */
  /* 旧ヘッダー(h_webHeader)があるページでは、36px カテゴリナビを
     隠して1段ヘッダーにする。ホーム/ユーザーページなど旧ヘッダーが
     無いページは、ナビが唯一のヘッダーなので残す。 */
  html.nui-desktop-compensated:has(header[class*='h_webHeader.height'])
    [class*='nico-CommonHeaderRoot'] {
    display: none !important;
  }
  html.nui-desktop-compensated:has(header[class*='h_webHeader.height'])
    div:has(> [class*='nico-CommonHeaderRoot']) {
    display: none !important;
  }

  /* 旧ヘッダーが無いページのナビは、従来どおり横スクロール可能に
     して 360px 実効幅に収める。 */
  html.nui-desktop-compensated [class*='nico-CommonHeaderRoot'] {
    overflow-x: auto !important;
    overflow-y: hidden !important;
    scrollbar-width: none !important;
    -webkit-overflow-scrolling: touch;
  }
  html.nui-desktop-compensated
    [class*='nico-CommonHeaderRoot']::-webkit-scrollbar {
    display: none !important;
  }
  html.nui-desktop-compensated [class*='nico-CommonHeaderRoot'] > div,
  html.nui-desktop-compensated
    [class*='nico-CommonHeaderRoot'] > div > div {
    min-width: 0 !important;
  }
  /* ナビの行だけ内容幅を維持し、ルート側で横スクロールさせる。
     min-width:100% を各項目へ与えると、旧ヘッダー(#CommonHeader)では
     1項目が容器幅まで広がって1行1項目で縦積みになり、右クラスタ
     (通知/アカウント)が overflow-y:hidden で切られる。
     潰さないためには「内容幅 + 縮小禁止」で足りる。 */
  html.nui-desktop-compensated
    [class*='nico-CommonHeaderRoot']
    [class*='common-header-'] {
    width: max-content !important;
    min-width: 0 !important;
    max-width: none !important;
    flex: 0 0 auto !important;
    flex-wrap: nowrap !important;
    white-space: nowrap !important;
  }
  /* 行コンテナも折り返さず1段を保つ(折り返すと 36px の枠から溢れる)。 */
  html.nui-desktop-compensated [class*='nico-CommonHeaderRoot'] > div,
  html.nui-desktop-compensated
    [class*='nico-CommonHeaderRoot'] > div > div {
    flex-wrap: nowrap !important;
  }
  /* ページヘッダー: 56px → 48px。ロゴを縮小し、検索欄に残り幅を
     割り当てる。ルートの zoom とサイト側 overflow の併用で
     sticky が効かないため、補正時は fixed で常時表示する。 */
  html.nui-desktop-compensated header[class*='h_webHeader.height'] {
    position: fixed !important;
    top: 0 !important;
    left: 0 !important;
    right: 0 !important;
    width: 100% !important;
    min-width: 0 !important;
    height: 48px !important;
    min-height: 48px !important;
    padding-left: 8px !important;
    padding-right: 4px !important;
    gap: 4px !important;
  }
  /* fixed ヘッダー分の余白を親へ確保し、本文の先頭を隠さない。 */
  html.nui-desktop-compensated
    div:has(> header[class*='h_webHeader.height']) {
    padding-top: 48px !important;
  }
  /* fixed ヘッダー下へアンカー移動/フォーカスしたときも
     ヘッダーに隠れないよう、スクロール側の余白も確保する。 */
  html.nui-desktop-compensated {
    scroll-padding-top: 48px !important;
  }
  html.nui-desktop-compensated header[class*='h_webHeader.height'] > a svg {
    width: 84px !important;
    min-width: 0 !important;
    height: 12px !important;
  }
  /* 検索欄の幅確保は補正の有無にかかわらず常時適用する。
     48px 縮小/fixed 化(上)は補正時のみのまま維持する。 */
  header[class*='h_webHeader.height']
     > div[class*='flex-b_webHeaderSearchBar'] {
     flex: 1 1 auto !important;
     min-width: min(200px, 100%) !important;
     margin-left: 4px !important;
   }
  header[class*='h_webHeader.height']
     > div[class*='flex-b_webHeaderSearchBar'] *:not(form[role='search']) {
     min-width: 0 !important;
   }
  header[class*='h_webHeader.height']
     > div[class*='flex-b_webHeaderSearchBar'] form {
     min-width: 0 !important;
     max-width: 100% !important;
   }
  /* 検索フォームへ実効下限を与え、検索ボタンが入力欄へ被らないようにする。 */
  header[class*='h_webHeader.height'] form[role='search'] {
    min-width: min(200px, 100%) !important;
    max-width: 100% !important;
    flex: 1 1 auto !important;
  }
  header[class*='h_webHeader.height'] form[role='search'] input {
    min-width: 0 !important;
    flex: 1 1 auto !important;
  }
  header[class*='h_webHeader.height'] form[role='search'] button {
    min-width: 0 !important;
    flex: 0 0 auto !important;
  }
  /* 検索候補パネルはサイト側が position:absolute の 384px 固定幅で
     出すため、360px 画面では右へはみ出す。ヘッダー幅に収める。 */
  [class*='z_webHeader']:not(header) {
    /* サイト側が位置決めに transform を使っており、1カラム化で
       基準がずれると候補が画面外へ飛ぶ。transform を無効化して
       top/left で画面内へ配置する。 */
    transform: none !important;
    top: 56px !important;
    /* zoom 補正時は 100vw が 980px のままなので係数で割り、
       実画面幅に相当する CSS 幅へ戻す。 */
    width: calc(100vw / var(--nui-desktop-zoom, 1) - 16px) !important;
    min-width: 0 !important;
    max-width: calc(100vw / var(--nui-desktop-zoom, 1) - 16px) !important;
    left: 8px !important;
    right: auto !important;
    /* 候補・履歴が画面いっぱいに広がると、外側の空白をタップして
       閉じられなくなる。zoom 補正時は dvh も係数で割り、
       常に画面のおよそ半分に収める。 */
    max-height: calc(50dvh / var(--nui-desktop-zoom, 1)) !important;
    overflow-y: auto !important;
    overscroll-behavior: contain !important;
    -webkit-overflow-scrolling: touch;
  }
  /* 「…」メニュー(共有隣の3点)は、サイトが body 直下のラッパーに
     transform: translate(x, y) を当てて位置決めする。zoom 補正下では
     座標系が二重スケールになり、実測 y=-4050 の画面外へ飛んで
     「押しても何も出ない」状態になる。transform を切り、画面下部の
     シートとして表示する。 */
  body > div:has(> [class*='z_dropdown']) {
    position: fixed !important;
    top: auto !important;
    left: 8px !important;
    right: 8px !important;
    bottom: 8px !important;
    transform: none !important;
    width: auto !important;
  }
  body > div:has(> [class*='z_dropdown'])
    > [class*='z_dropdown'] {
    width: 100% !important;
    max-height: calc(60dvh / var(--nui-desktop-zoom, 1)) !important;
    overflow-y: auto !important;
    overscroll-behavior: contain !important;
  }
  /* モーダルの全画面ラッパーは w_[100vw] h_[100vh] で作られており、
     html の zoom 補正下では 100vw/100vh も倍率分だけ拡大されて
     実測 4169x5105 になる。中央寄せのダイアログが画面外へ出て
     背景だけ暗転し、「押しても反応がない」「レイアウトが遠い」に
     見える。実画面サイズへ割り戻す。 */
  html.nui-desktop-compensated
    body
    > div[class*='pos_fixed'][class*='inset_0'] {
    width: calc(100vw / var(--nui-desktop-zoom, 1)) !important;
    height: calc(100vh / var(--nui-desktop-zoom, 1)) !important;
    max-width: calc(100vw / var(--nui-desktop-zoom, 1)) !important;
    max-height: calc(100vh / var(--nui-desktop-zoom, 1)) !important;
  }
  /* 現行ヘッダーの外部リンクも従来の方針どおり非表示にする
     (ニコニコ系ドメインは残す)。 */
  header[class*='h_webHeader.height']
    a[target='_blank']:not([href*='nicovideo.jp']) {
    display: none !important;
  }

  /* ================================================================
   * 3. 視聴ページ (watch): 2カラムグリッド → 1カラム縦積み
   *    本体は section の CSS Grid で
   *      grid-template-areas: "player sidebar" "bottom sidebar" "bottom sidebar"
   *      grid-template-columns: var(--watch-player-width) var(--watch-sidebar-width)
   *    として組まれている。エリア名はそのままに1カラムへ組み替える。
   *    section + grid-template-areas_ の組み合わせは実測では視聴ページ
   *    のみに一致する(一覧系の2カラムは div 組み)。万一将来他ページで
   *    一致しても1カラム縦積みになるだけで、モバイル方針と矛盾しない。
   * ================================================================ */

  section[class*='grid-template-areas_'] {
    grid-template-areas: 'player' 'bottom' 'sidebar' !important;
    grid-template-columns: minmax(0, 1fr) !important;
    grid-template-rows: auto auto auto !important;
    width: 100% !important;
    min-width: 0 !important;
    column-gap: 0 !important;
    row-gap: 12px !important;
    padding-bottom: 8px !important;
  }

  /* プレイヤーの親 (w_fit-content / px_x3) を全幅化し余白を詰める。
     max-width は 100% にしておく。デスクトップサイト補正時は
     サイトJSが inline で 980px 等を設定しても実効幅へ収まる。 */
  [aria-label='nicovideo-content'] > div:first-child {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    padding: 8px 8px 0 !important;
  }

  /* 共有パネルはサイト側が position:fixed のサイドバー(z_docked)内に
     ドッキングして表示する。上記で sidebar を下へ回すと fixed の基準が
     ずれ、パネルが画面外上部に出て「押しても反応がない」ように見える。
     1カラム時はパネルを画面内へ戻す。 */
  section[class*='grid-template-areas_']
    [class*='grid-area_[sidebar]']
    [class*='z_docked'] {
    top: 56px !important;
    left: 8px !important;
    right: 8px !important;
    width: auto !important;
    height: auto !important;
    max-height: calc(100dvh - 72px) !important;
    overflow-y: auto !important;
  }

  /* player / bottom / sidebar の各エリアを全幅化 */
  section[class*='grid-template-areas_'] > [class*='grid-area_[player]'],
  section[class*='grid-template-areas_'] > [class*='grid-area_[bottom]'],
  section[class*='grid-template-areas_'] > [class*='grid-area_[sidebar]'] {
    width: auto !important;
    min-width: 0 !important;
  }

  /* 動画情報(タイトル・投稿日時)と投稿者情報の横並び行は縦積みにする。
     PC版は「タイトル(可変) + 投稿者情報(340px固定)」の1行で組まれており、
     狭い画面ではタイトル側が10px程度まで潰れて読めなくなるため。 */
  [class*='grid-area_[bottom]']
    > [class*='jc_space-between'][class*='ai_flex-start'] {
    flex-direction: column !important;
    align-items: stretch !important;
  }

  /* 投稿者情報は --watch-owner-information-width (340px) 固定幅のため、
     端末幅ではみ出さないよう縮小と折り返しを許可し、行全体を左寄せにする */
  [class*='watch-owner-information-width'] {
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
    justify-content: flex-start !important;
    flex-wrap: wrap !important;
  }

  /* コメント入力欄: JSがinline styleで min-width: 380px を設定するため、
     そのままだとスマホ幅で横にはみ出す。textarea を含む構造に絞り、
      プレイヤー枠等の正当な inline min-width は守る。 */
  /* 深さに依存せず、textarea を含む inline min-width を確実に解除する。 */
  [class*='grid-area_[player]'] [style*='min-width']:has(textarea),
  [class*='grid-area_[player]'] textarea[style*='min-width'] {
     min-width: 0 !important;
   }

   /* プレイヤー直下の操作バー(コメント入力 + いいね/共有等)は
      PC版では「入力欄 + ボタン群」の1行・高さ40px固定で組まれており、
      狭い画面ではボタン群がはみ出して下のタイトル行に重なる。
      入力欄を1段目、ボタン群を2段目に縦積みし、高さ制約を解除する。 */
   /* DOM の深さが変わっても効くよう :is() の複候補で受ける。 */
   section[class*='grid-template-areas_'] :is(
     div:has(> div > div > textarea),
     div:has(> div > textarea),
     div:has(> textarea)
   ) {
     flex-direction: column !important;
     align-items: stretch !important;
     flex-wrap: nowrap !important;
     height: auto !important;
     row-gap: 8px !important;
   }
   /* 2段目のボタン群(textarea を含まない兄弟)も端末幅で折り返す。
      親の column / nowrap は維持したまま、ボタン群内部だけを折り返す。 */
   section[class*='grid-template-areas_'] :is(
     div:has(> div > div > textarea),
     div:has(> div > textarea),
     div:has(> textarea)
   ) > div:not(:has(textarea)) {
     flex-wrap: wrap !important;
     max-width: 100% !important;
     min-width: 0 !important;
     height: auto !important;
     min-height: 0 !important;
     row-gap: 8px !important;
     /* auto はスクロールコンテナ化してボタンをクリップし、clip も
        直交軸が clip に計算されるため、いいね/… が開くポップオーバー
        まで切り取られる。折り返しだけで収まるので visible にする。 */
     overflow: visible !important;
   }
   /* ダブルタップズームを全面抑止する。
      touch-action は「タップ開始点」の要素で決まるため、ボタン個別に
      指定しても余白・メニュー項目・ポップオーバー・トーストが漏れ、
      そこでダブルタップされると visualViewport.scale が動いて補正が
      解除され、ページ全体が縮んで「レイアウトが遠く」なる。
      ピンチズーム(pan/pinch)は維持され、ダブルタップのみ無効になる。 */
   html,
   body {
     touch-action: manipulation !important;
   }
   section[class*='grid-template-areas_'] :is(
     div:has(> div > div > textarea),
     div:has(> div > textarea),
     div:has(> textarea)
   ),
   section[class*='grid-template-areas_'] :is(
     button,
     a,
     [role='button'],
     summary,
     label,
     [tabindex]:not([tabindex='-1'])
   ),
   header button,
   header a,
   #CommonHeader [class*='common-header-'] {
     touch-action: manipulation !important;
   }
  section[class*='grid-template-areas_'] div:has(> div > textarea) {
    flex: 1 1 auto !important;
    min-width: 0 !important;
  }
  section[class*='grid-template-areas_'] textarea {
    min-width: 0 !important;
  }

  /* ================================================================
   * 4. 一覧ページ (検索/ランキング/タグ等) の本体
   * ================================================================ */

  main {
    min-width: 0 !important;
  }

  /* 中央寄せラッパー(px_x3 / w_100%)の押し出しを解除 */
  main > div,
  main > div > div {
    min-width: 0 !important;
  }
  /* 深い階層の flex/grid ボックスも、中の内容幅で突っ張らないようにする */
  main [class*='flex-d_column'],
  main [class*='d_grid'] {
    min-width: 0 !important;
  }

  /* 「コンテンツ + 440px広告カラム」等の2カラムグリッドを1カラム化。
     grid-tc_[1fr_auto] は本文 + 468pxの広告枠の組み合わせ。
     grid-template-areas を消すだけでは、子要素の grid-area 名が
     存在しない名前付きエリアを参照して暗黙のラインを作り、
     各エリア(header/main/right/bottom 等)が同じセルに重なって
     しまうため、子側の grid-area も auto に戻して縦に並べる。 */
  main [class*='grid-tc_'][class*='440px'],
  main [class*='grid-tc_[1fr_auto]'] {
    grid-template-columns: minmax(0, 1fr) !important;
    grid-template-areas: none !important;
  }
  main [class*='grid-tc_'][class*='440px'] > [class*='grid-area_'],
  main [class*='grid-tc_[1fr_auto]'] > [class*='grid-area_'] {
    grid-area: auto !important;
  }

  /* 検索結果上部の「件数」行。PC版は絞り込みチップと1行に並べるため、
     狭い画面では件数テキストが1行クランプで途中までしか見えない。
     折り返しを許可し、件数テキストのクランプを解除する。 */
  main [class*='grid-area_header'] [class*='h_x4'][class*='ai_center'] {
    flex-wrap: wrap !important;
    height: auto !important;
    row-gap: 8px !important;
  }
  main [class*='grid-area_header'] [class*='lc_1'] {
    -webkit-line-clamp: unset !important;
    line-clamp: unset !important;
    overflow: visible !important;
  }

  /* 固定最小幅・固定幅の枠(広告・案内枠など)を端末幅に従わせる。
     970px のバナー等、個別列挙では漏れていたため接頭辞一致へ広げる。 */
  main [class*='min-w_['] {
    min-width: 0 !important;
  }
  main [class*='w_['] {
    max-width: 100% !important;
  }

  /* 横並びのチップ/タブ/ページャ行は折り返しを許可する。
     PC版は1行に収まっている前提のため、そのままだと行の最小幅が
     ページ幅を押し広げ、横スクロールの原因になる。 */
  main [class*='d_flex'][class*='gap_base'],
  main [class*='d_flex'][class*='gap_x0_5'] {
    flex-wrap: wrap !important;
    max-width: 100% !important;
    min-width: 0 !important;
  }

  /* ================================================================
   * 4b. デスクトップサイト補正時の固定幅ページ (/user/* 等)
   *     現行のユーザーページは main.UserPage-main が1280px固定、
   *     その中の TimelinePage が932px、TimelinePage-content が716px
   *     で組まれる。980pxレイアウトのまま実効幅360pxへ縮小される
   *     補正時は、これらを実効幅に従わせて縦積みにする。通常の
   *     モバイル表示ではサイト自身のレスポンシブCSSが働くため、
   *     この指定は補正時のみに限定する。
   * ================================================================ */
  html.nui-desktop-compensated main[class*='UserPage-main'] {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    /* PC版は右側バナー(300px)用に padding-right を確保している。
       補正時は解除し、本文を実効幅いっぱいに使う。 */
    padding-right: 0 !important;
  }
  /* ユーザーページのヘッダーは PC版で「左(アバター/統計) +
     右(プロフィール文)」の1行 flex。実効幅360pxでは両者が
     0〜1pxへ収縮し、本文が1文字幅で縦積みになって読めないため、
     縦積みに切り替えて全幅を与える。 */
  html.nui-desktop-compensated [class*='UserDetailsHeader'] {
    flex-wrap: wrap !important;
    align-items: flex-start !important;
  }
  html.nui-desktop-compensated [class*='UserDetailsHeader-left'],
  html.nui-desktop-compensated [class*='UserDetailsHeader-body'] {
    flex: 0 0 100% !important;
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    margin-left: 0 !important;
  }
  /* overflow を hidden 系にするとタブのポップオーバーが切れるため
      見切れを許可し、タブ行ごと折り返す。 */
  html.nui-desktop-compensated [class*='MainMenuContainer-menuList'] {
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    overflow: visible !important;
    flex-wrap: wrap !important;
    row-gap: 8px !important;
  }
  html.nui-desktop-compensated
    [class*='MainMenuContainer-menuList']::-webkit-scrollbar {
    display: none !important;
  }
  html.nui-desktop-compensated
    [class*='MainMenuContainer-menuList']
    [class*='NC-Tabs'] {
    flex: 0 0 auto !important;
    width: auto !important;
    max-width: 100% !important;
    min-width: 0 !important;
    flex-wrap: wrap !important;
    row-gap: 8px !important;
  }
  html.nui-desktop-compensated
    [class*='MainMenuContainer-menuList']
    [class*='NC-Tab'] {
    flex: 0 0 auto !important;
    white-space: nowrap !important;
  }
  html.nui-desktop-compensated [class*='TimelinePage'] {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
  }
  html.nui-desktop-compensated [class*='TimelinePage-content'] {
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    margin-left: 0 !important;
  }
  html.nui-desktop-compensated [class*='TimelineSideContainer'] {
    position: static !important;
    top: auto !important;
    width: 100% !important;
    max-width: 100% !important;
    height: auto !important;
    overflow: visible !important;
  }
  /* SimpleBar は内部を絶対配置で上部(共通ヘッダー直下)に固定する。
     補正時は通常フローに戻し、ヘッダーへの重なりを解消する。 */
  html.nui-desktop-compensated
    [class*='TimelineSideContainer']
    [class*='simplebar-offset'],
  html.nui-desktop-compensated
    [class*='TimelineSideContainer']
    [class*='simplebar-mask'] {
    position: static !important;
    top: auto !important;
    height: auto !important;
  }
  html.nui-desktop-compensated
    [class*='TimelineSideContainer']
    [class*='simplebar-content-wrapper'] {
    position: static !important;
    height: auto !important;
    /* 全件を visible で見せると追加読み込みが止まるため、
       スクロールは中身に戻して追加読み込みのトリガーを保つ。 */
    overflow-y: auto !important;
    max-height: calc(100dvh - 64px) !important;
    overscroll-behavior: contain !important;
  }
  /* ユーザーページの右側バナー枠は PC版で position:absolute の
     右カラムとして配置される。補正時は通常フローに戻し、
     メイン内容の下へ縦積みする。 */
  html.nui-desktop-compensated [class*='RightSideContainer'] {
    position: static !important;
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    margin: 0 0 16px !important;
    left: auto !important;
    right: auto !important;
    top: auto !important;
  }
  /* ユーザーページの空状態メッセージは PC版で 520px 固定のため、
     補正時は実効幅に収める。 */
  html.nui-desktop-compensated [class*='BlankState-title'] {
    width: 100% !important;
    max-width: 100% !important;
    min-width: 0 !important;
    margin-left: 0 !important;
  }
  html.nui-desktop-compensated [class*='EditBannerFrame'] {
    max-width: 100% !important;
  }

  /* ================================================================
   * 5. 旧レイアウトのページ (/video_top、ログアウト時のトップ等)
   *    #root ベースの新レイアウトとは別系統の HTML で、.BaseLayout-* /
   *    .BaseUniLayout-* (1024〜1048px固定) と 80px の常設ドロワーで
   *    組まれている。
   * ================================================================ */

  .BaseLayout-container {
    display: block !important;
  }
  .BaseLayout-contents {
    min-width: 0 !important;
  }
  /* トップ(/)は .BaseLayout-container を持たず body 直下が
     .BaseUniLayout-main のため、上の解除が効かない。自分自身にも
     適用して PC の多カラム・固定幅を解除する。 */
  .BaseUniLayout-main,
  .BaseUniLayout-footer {
    display: block !important;
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
  }
  /* トップの各セクションは 1007px 固定 + 左右 109px 余白で中央寄せ
     されている。端末幅いっぱいに広げる。 */
  .TopPage-section,
  .TopPage-wideSection,
  .TopPage-stageArea,
  .TopPage-footer {
    width: auto !important;
    min-width: 0 !important;
    max-width: 100% !important;
    margin-left: 0 !important;
    margin-right: 0 !important;
    padding-left: 8px !important;
    padding-right: 8px !important;
  }
  /* フッターの左右カラムは親が flex で、左カラムが実測 1px まで
     収縮して文字が1字ずつ縦積みになる。折り返し可能な幅を与える。 */
  .FooterAreaContainer,
  .FooterAreaContainer-left,
  .FooterAreaContainer-right {
    display: block !important;
    flex: 1 1 auto !important;
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
  }
  .TopPage-section:has(.FooterAreaContainer) {
    display: block !important;
  }

  /* 旧レイアウトの本文・フッター内に残る固定幅コンポーネント
     (1024pxのセクション、672pxのプレイヤー枠、670pxのランキング枠等)
     を端末幅に従わせる。固定幅グリッドは下の個別規則で列数を組み直す
     (BaseUniLayout のログアウト時トップもこの一括指定でカード列が
     2列に組み直り、5枚すべてが見える状態になる)。 */
  .BaseLayout-main *,
  .BaseLayout-footer *,
  .BaseUniLayout-main *,
  .BaseUniLayout-footer * {
    min-width: 0 !important;
    max-width: 100% !important;
  }
  /* 置換要素は属性の width が残り、max-width だけでは
     ページ幅を超えることがあるため実寸も抑える。 */
  .BaseLayout-main :is(iframe, img, video),
  .BaseUniLayout-main :is(iframe, img, video) {
    max-width: 100% !important;
    height: auto !important;
  }
  /* 広告 iframe は属性の width が親より大きく、親が overflow:visible
     のためページ全体を横へ広げてしまう。親幅に従わせる。 */
  iframe[src*='ads.nicovideo.jp'] {
    max-width: 100% !important;
  }

  /* 例外: BaseUniLayout ページのユーザーページ一式と、タブ行・
     タイムラインのサイド一覧は、上の一括指定で min-width/max-width を
     上書きされると次のように崩れる(いずれも実測)。
       - タブ行: 約57px まで潰れて1文字ずつ縦積み
       - サイド一覧(SimpleBar): 約2px まで潰れて同じく縦積み
     ページ自体(390px)には収まっているため、この範囲だけ元の寸法を
     保つ(min-width:auto / max-width:none に戻す)。 */
  .BaseUniLayout-main [class*='UserPage-main'],
  .BaseUniLayout-main [class*='UserPage-main'] *,
  .BaseUniLayout-main [class*='MainMenuContainer'],
  .BaseUniLayout-main [class*='MainMenuContainer'] *,
  .BaseUniLayout-main [class*='TimelineSideContainer'],
  .BaseUniLayout-main [class*='TimelineSideContainer'] * {
    min-width: initial !important;
    max-width: initial !important;
  }

  /* グリッド組みのカードリスト(4列×224px固定等)を端末幅に合わせる。
     Container-wakuItems はログアウト時のトップ等にある「運営のおすすめ」
     「ピックアップ生放送」のカード列で、PC版の列数(6列等)のままだと
     1枚が50px程度に潰れてタイトルが縦書き状に折り返される。 */
  .BaseLayout-main [class*='Container-list'],
  .BaseUniLayout-main [class*='Container-list'],
  .BaseLayout-main [class*='Container-wakuItems'],
  .BaseUniLayout-main [class*='Container-wakuItems'] {
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)) !important;
    grid-template-areas: none !important;
  }
  /* 新レイアウト側(L603-606)と同じく、子の grid-area も auto に戻す。
     消したエリア名を参照した暗黙ラインでカードが重なり、
     下のカードがクリック不能になるのを防ぐ。 */
  .BaseLayout-main [class*='Container-list'] > [class*='grid-area_'],
  .BaseUniLayout-main [class*='Container-list'] > [class*='grid-area_'],
  .BaseLayout-main [class*='Container-wakuItems'] > [class*='grid-area_'],
  .BaseUniLayout-main [class*='Container-wakuItems'] > [class*='grid-area_'] {
    grid-area: auto !important;
  }

  /* お知らせ欄: PC版は2カラム(ulを2本横並び)で、狭い画面では
     1件あたり10文字程度しか見えないため1カラムに縦積みする。
     列は50%幅で指定されているため、全幅に広げる。 */
  .BaseLayout-main .NewsNotificationContainer,
  .BaseUniLayout-main .NewsNotificationContainer {
    flex-direction: column !important;
    row-gap: 8px !important;
  }
  .BaseLayout-main .NewsNotificationContainer > *,
  .BaseUniLayout-main .NewsNotificationContainer > * {
    width: 100% !important;
    min-width: 0 !important;
  }

  /* 横並び(flex)のカードリストは折り返す。PC版は1行に4枚程度を
     前提としており、そのままでは行がページ幅を押し広げる。 */
  .BaseLayout-main [class*='-videos'],
  .BaseUniLayout-main [class*='-videos'] {
    flex-wrap: wrap !important;
    min-width: 0 !important;
    max-width: 100% !important;
  }

  /* 「話題のタグ」の横並びカードは、狭い画面では4枚が1行に圧縮され
     タグ名が数文字で切れるため、折り返して2列に並べる */
  .BaseLayout-main .HotTagsContainer-list,
  .BaseUniLayout-main .HotTagsContainer-list {
    flex-wrap: wrap !important;
  }
  .BaseLayout-main .HotTagsContainer-list > *,
  .BaseUniLayout-main .HotTagsContainer-list > * {
    flex: 1 1 40% !important;
    min-width: 0 !important;
  }
  /* タグ名がチップ幅を超える場合は省略記号で切らず、チップ内で
     折り返して全体を表示する(PC版のチップ幅222pxでは収まる名前でも、
     スマホ幅の約183pxでは切れるケースがあるため)。
     TagItem-link は元々 white-space: nowrap + text-overflow: ellipsis の
     ため、折り返し可能にした上で任意位置での改行を許可する。 */
  .BaseLayout-main .HotTagsContainer-list [class*='TagItem-link'],
  .BaseUniLayout-main .HotTagsContainer-list [class*='TagItem-link'] {
    white-space: normal !important;
    overflow-wrap: anywhere !important;
  }

  /* 旧レイアウトのヘッダー(1024px固定・折り返し不可の行)を
     端末幅に従わせる。
     common-header-* は CSS Modules の「接頭辞+ハッシュ」classで、
     ハッシュが変わっても接頭辞は安定するためここだけ例外として
     依存する(コンポーネントごと改名された場合は要追従)。 */
  /* 旧ヘッダー(#CommonHeader)は端末幅に収め、ナビは1段のまま
     横スクロールで受ける。高さを自動にしておかないと、折り返した
     行や右クラスタ(通知/アカウント)が切れる。 */
  #CommonHeader,
  .CommonHeader {
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
    height: auto !important;
    min-height: 44px !important;
    overflow: visible !important;
  }
  .CommonHeader > [class*='common-header-'],
  .CommonHeader .HeaderContainer {
    overflow-x: auto !important;
    overflow-y: hidden !important;
    flex-wrap: nowrap !important;
    scrollbar-width: none !important;
  }
  /* 葉の項目は縮小させない(潰れると文字が1字ずつ縦積みになる)。 */
  .CommonHeader :is(a, button, li, summary) {
    flex: 0 0 auto !important;
    min-width: auto !important;
    white-space: nowrap !important;
  }
  .HeaderContainer {
    width: auto !important;
    min-width: 0 !important;
    flex-wrap: wrap !important;
    row-gap: 4px !important;
  }
  .HeaderContainer-searchBox {
    flex: 1 1 200px !important;
    min-width: 0 !important;
    max-width: 100% !important;
  }
  /* ヘッダー右側の広告枠は非表示 */
  .HeaderContainer-ads {
    display: none !important;
  }
  /* ジャンル一覧は折り返す */
  .VideoTopGenreListContainer {
    width: auto !important;
    min-width: 0 !important;
    max-width: 100% !important;
    white-space: normal !important;
  }
  /* 左の常設ドロワー(80pxのレール)は非表示にする。
     ページ内ヘッダーに各コーナーへのリンクがあるため主要な導線は
     維持される。レールを残したい場合はこのブロックを削除する。 */
  .NC-VideoMenuDrawerPlaceHolder {
    display: none !important;
  }
}
`;

  // --- CSS注入 ----------------------------------------------------------
  // document-start では document.head が未生成のことがあるため、
  // 常に存在する documentElement へ追加する。documentElement すら
  // 無い注入タイミング(拡張機能等)では生成を待って追加する。
  const STYLE_ID = 'nicovideo-mobile-ui-style';
  const STYLE_OWNER = 'nicovideo-mobile-ui';
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.setAttribute('data-nui-owner', STYLE_OWNER);
  style.textContent = MOBILE_CSS;

  const mountStyle = () => {
    const parent = document.head || document.documentElement;
    if (!parent) {
      return false;
    }
    // 自スクリプトが付けたマーカー付き style を探す。
    const marked = document.querySelectorAll(
      'style#' + STYLE_ID + '[data-nui-owner="' + STYLE_OWNER + '"]'
    );
    if (marked.length) {
      // 再実行時は既存要素を再利用し、内容を更新して1個に正規化する。
      const ours = marked[0];
      ours.textContent = MOBILE_CSS;
      for (let i = 1; i < marked.length; i++) {
        marked[i].remove();
      }
      if (ours.parentElement !== parent) {
        parent.appendChild(ours);
      }
      return true;
    }
    // マーカーが無い同名 id は他スクリプトのものなので触らない。
    parent.appendChild(style);
    return true;
  };

  if (mountStyle()) {
    log('style injected');
  } else {
    const observer = new MutationObserver(() => {
      if (mountStyle()) {
        observer.disconnect();
        log('style injected (deferred)');
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }
})();
