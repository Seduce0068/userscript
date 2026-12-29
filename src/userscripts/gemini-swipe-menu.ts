(function () {
  'use strict';

  const GUARD_KEY = '__geminiSwipeMenuLoaded';
  const globalWin = window as unknown as Record<string, unknown>;
  if (globalWin[GUARD_KEY]) return;
  globalWin[GUARD_KEY] = true;

  const DEBUG = false;
  const log = (...args: unknown[]) => {
    if (DEBUG) console.debug('[gemini-swipe-menu]', ...args);
  };

  // Android のシステム戻るジェスチャ（画面左端 0〜24px 付近）と競合しにくいよう、
  // 画面左端に限らず広い領域からの左→右スワイプでハンバーガーメニューを開けるようにする。
  const MIN_SWIPE_X = 64;
  const MAX_SWIPE_Y = 56;
  const HORIZONTAL_RATIO = 1.6;
  const MAX_DURATION_MS = 650;
  const COOLDOWN_MS = 400;
  const OPEN_MAX_START_X_RATIO = 0.85;

  const MENU_BUTTON_SELECTORS = [
    'button[data-test-id="side-nav-menu-button"]',
    'side-nav-menu-button button',
    'chat-app-side-nav-menu-button button',
    'button[data-test-id="main-menu-button"]',
  ];

  const SIDENAV_SELECTORS = [
    'bard-sidenav',
    'mat-sidenav',
    '[data-test-id="side-nav-container"]',
    'side-navigation-content',
  ];

  const BACKDROP_SELECTORS = [
    '.mat-drawer-backdrop.mat-drawer-shown',
    '.cdk-overlay-backdrop.cdk-overlay-backdrop-showing',
  ];

  const MENU_LABEL_RE =
    /^(main\s*menu|open\s*(main\s*)?menu|close\s*(main\s*)?menu|expand\s*menu|collapse\s*menu|open\s*sidebar|close\s*sidebar|show\s*sidebar|hide\s*sidebar|navigation\s*menu|メイン\s*メニュー|メニューを開く|メニューを閉じる|ナビゲーション\s*メニュー|サイドバーを開く|サイドバーを閉じる)$/i;

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const asElement = (target: EventTarget | null): HTMLElement | null => {
    if (!target || typeof target !== 'object') return null;
    const node = target as { nodeType?: number; parentElement?: HTMLElement | null };
    if (node.nodeType === 3) {
      return node.parentElement || null;
    }
    return target as HTMLElement;
  };

  const isVisible = (el: Element | null): el is HTMLElement => {
    if (!el || typeof (el as HTMLElement).getBoundingClientRect !== 'function') {
      return false;
    }
    const htmlEl = el as HTMLElement;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(htmlEl);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) {
        return false;
      }
      if (style && style.opacity === '0') {
        return false;
      }
    }
    const rect = htmlEl.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const findMenuButton = (): HTMLElement | null => {
    for (const selector of MENU_BUTTON_SELECTORS) {
      const candidates = Array.from(document.querySelectorAll(selector));
      const visible = candidates.find((el) => isVisible(el));
      if (visible) return visible as HTMLElement;
    }

    const viewportW = window.innerWidth || 1024;
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const label = norm(
        btn.getAttribute('aria-label') ||
          btn.getAttribute('mattooltip') ||
          btn.getAttribute('title'),
      );
      if (!label || !MENU_LABEL_RE.test(label)) continue;
      const rect = btn.getBoundingClientRect();
      if (
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.top >= 0 &&
        rect.top < 140 &&
        rect.left >= 0 &&
        rect.left < viewportW * 0.5
      ) {
        return btn;
      }
    }
    return null;
  };

  const findVisibleBackdrop = (): HTMLElement | null => {
    for (const selector of BACKDROP_SELECTORS) {
      const el = document.querySelector(selector);
      if (isVisible(el)) return el;
    }
    return null;
  };

  const isSidenavOpen = (menuButton: HTMLElement | null): boolean | null => {
    if (menuButton) {
      const expanded = menuButton.getAttribute('aria-expanded');
      if (expanded === 'true') return true;
      if (expanded === 'false') return false;
    }

    let sawClosed = false;
    for (const selector of SIDENAV_SELECTORS) {
      const nav = document.querySelector(selector) as HTMLElement | null;
      if (!nav) continue;

      const cls = String(nav.className || '');
      if (/(^|\s)(mat-drawer-opened|sidenav-opened|expanded)(\s|$)/i.test(cls)) {
        return true;
      }

      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(nav);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) {
          sawClosed = true;
          continue;
        }
      }

      if (typeof nav.getBoundingClientRect === 'function') {
        const rect = nav.getBoundingClientRect();
        if (rect.width >= 160 && rect.right >= 120) return true;
        if (rect.right <= 80 || rect.width <= 80) {
          sawClosed = true;
        }
      }
    }

    if (findVisibleBackdrop()) return true;
    return sawClosed ? false : null;
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    const el = asElement(target);
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""], .ql-editor, [role="textbox"]',
      ),
    );
  };

  const hasOpenDialog = (): boolean => {
    const dialogs = Array.from(
      document.querySelectorAll('[role="dialog"], mat-dialog-container, dialog[open]'),
    );
    return dialogs.some((el) => isVisible(el));
  };

  const hasTextSelection = (): boolean => {
    if (typeof window.getSelection !== 'function') return false;
    const sel = window.getSelection();
    return Boolean(sel && norm(sel.toString()).length > 0);
  };

  // 横スクロール可能なコードブロック・テーブル等の操作を妨げない。
  // direction: 1 = 左→右スワイプ（左方向へスクロールを戻す操作）, -1 = 右→左スワイプ
  const isInsideHorizontallyScrollable = (
    target: EventTarget | null,
    direction: 1 | -1,
  ): boolean => {
    let cur = asElement(target);
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const scrollWidth = cur.scrollWidth || 0;
      const clientWidth = cur.clientWidth || 0;
      if (scrollWidth > clientWidth + 2) {
        let canScrollX = false;
        if (typeof getComputedStyle === 'function') {
          const ox = getComputedStyle(cur)?.overflowX;
          canScrollX = ox === 'auto' || ox === 'scroll' || ox === 'overlay';
        } else {
          canScrollX = true;
        }
        if (canScrollX) {
          const scrollLeft = cur.scrollLeft || 0;
          if (direction === 1 && scrollLeft > 1) return true;
          if (direction === -1 && scrollLeft + clientWidth < scrollWidth - 1) return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const triggerClick = (el: HTMLElement): void => {
    el.click();
  };

  interface GestureState {
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTime: number;
    target: EventTarget | null;
    aborted: boolean;
  }

  const gesture: GestureState = {
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startTime: 0,
    target: null,
    aborted: false,
  };

  let lastTriggerAt = 0;

  const resetGesture = (): void => {
    gesture.active = false;
    gesture.aborted = false;
    gesture.target = null;
  };

  const onTouchStart = (e: TouchEvent): void => {
    if (!e.touches || e.touches.length !== 1) {
      resetGesture();
      return;
    }
    if (isEditableTarget(e.target) || hasTextSelection()) {
      resetGesture();
      return;
    }
    const t = e.touches[0];
    gesture.active = true;
    gesture.aborted = false;
    gesture.startX = t.clientX;
    gesture.startY = t.clientY;
    gesture.lastX = t.clientX;
    gesture.lastY = t.clientY;
    gesture.startTime = Date.now();
    gesture.target = e.target;
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (!gesture.active || gesture.aborted) return;
    if (!e.touches || e.touches.length !== 1) {
      gesture.aborted = true;
      return;
    }
    const t = e.touches[0];
    gesture.lastX = t.clientX;
    gesture.lastY = t.clientY;
    if (Math.abs(gesture.lastY - gesture.startY) > MAX_SWIPE_Y) {
      gesture.aborted = true;
    }
  };

  const onTouchEnd = (e: TouchEvent): void => {
    if (!gesture.active || gesture.aborted) {
      resetGesture();
      return;
    }

    const t = (e.changedTouches && e.changedTouches[0]) || null;
    const endX = t ? t.clientX : gesture.lastX;
    const endY = t ? t.clientY : gesture.lastY;
    const dx = endX - gesture.startX;
    const dy = endY - gesture.startY;
    const elapsed = Date.now() - gesture.startTime;
    const startX = gesture.startX;
    const target = gesture.target;
    resetGesture();

    if (elapsed > MAX_DURATION_MS) return;
    if (Math.abs(dy) > MAX_SWIPE_Y) return;
    if (Math.abs(dx) < MIN_SWIPE_X) return;
    if (Math.abs(dx) < Math.abs(dy) * HORIZONTAL_RATIO) return;
    if (hasTextSelection() || hasOpenDialog()) return;

    const now = Date.now();
    if (now - lastTriggerAt < COOLDOWN_MS) return;

    const direction: 1 | -1 = dx > 0 ? 1 : -1;
    if (isInsideHorizontallyScrollable(target, direction)) {
      log('skip: inside horizontally scrollable element');
      return;
    }

    const menuButton = findMenuButton();
    const open = isSidenavOpen(menuButton);

    if (direction === 1) {
      const viewportW = window.innerWidth || 1024;
      if (startX > viewportW * OPEN_MAX_START_X_RATIO) return;
      if (open === true) {
        log('skip open: sidenav already open');
        return;
      }
      if (!menuButton) {
        log('skip open: menu button not found');
        return;
      }
      lastTriggerAt = now;
      log('open menu via swipe', { dx, dy, elapsed });
      triggerClick(menuButton);
      return;
    }

    // 右→左スワイプはサイドバーが開いているときのみ閉じる
    if (open !== true) {
      log('skip close: sidenav not confirmed open');
      return;
    }
    const closeTarget = menuButton || findVisibleBackdrop();
    if (!closeTarget) {
      log('skip close: close target not found');
      return;
    }
    lastTriggerAt = now;
    log('close menu via swipe', { dx, dy, elapsed });
    triggerClick(closeTarget);
  };

  const LISTEN_OPTS: AddEventListenerOptions = { passive: true, capture: true };
  window.addEventListener('touchstart', onTouchStart, LISTEN_OPTS);
  window.addEventListener('touchmove', onTouchMove, LISTEN_OPTS);
  window.addEventListener('touchend', onTouchEnd, LISTEN_OPTS);
  window.addEventListener('touchcancel', resetGesture, LISTEN_OPTS);

  log('loaded on', location.href);
})();
