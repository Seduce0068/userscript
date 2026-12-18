(function () {
    'use strict';

    // --- ここを編集してください ---

    // あなたのPCにインストールされている好きなフォント名に書き換えてください。
    const MY_FONTS =
        '"Noto Sans JP", "BIZ UDPGothic", sans-serif, "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji"';

    // ログ出力フラグ。true にすると最小限の動作ログを console に出す。
    const DEBUG_LOG = false;

    // --- 編集はここまで ---

    const INIT_FLAG = Symbol.for('global-font-changer-v1.5-initialized');
    const win = window as unknown as Record<symbol, boolean>;
    if (win[INIT_FLAG]) {
        return;
    }
    win[INIT_FLAG] = true;

    const STYLE_ID = 'global-font-changer-style';

    type StyleContainer = HTMLElement | ShadowRoot | Document;

    // アイコンフォント・等幅（コードブロック/エディタ）・数式レンダラーを保護する除外セレクタ
    const EXCLUDE_SELECTORS = [
        'code',
        'code *',
        'pre',
        'pre *',
        'kbd',
        'kbd *',
        'samp',
        'samp *',
        'tt',
        'tt *',
        'var',
        'var *',
        '[class*="icon"]',
        '[class*="Icon"]',
        '[class*="fa-"]',
        '.fa',
        '.fas',
        '.far',
        '.fab',
        '.fal',
        '.fad',
        '.material-icons',
        '[class*="material-symbols"]',
        '.codicon',
        '.glyphicon',
        '.octicon',
        '.katex',
        '.katex *',
        '.MathJax',
        '.MathJax *',
        'mjx-container',
        'mjx-container *',
        '.monaco-editor',
        '.monaco-editor *',
        '.CodeMirror',
        '.CodeMirror *',
        '.cm-editor',
        '.cm-editor *',
        '.ace_editor',
        '.ace_editor *',
    ];

    const targetSelector =
        '*' + EXCLUDE_SELECTORS.map((sel) => `:not(${sel})`).join('');

    // Noto Sans JP / BIZ UDPGothic などの日本語フォントは「…」(U+2026) を
    // 仮想ボディの中央に描画する仕様のため、三点リーダー・二点リーダーのみを
    // ベースライン寄りに描画される欧文フォントへ unicode-range で局所的に差し替える。
    // ※ U+22EF (⋯) は数式記号の中央三点リーダー保護のため除外。必要なら U+2025-2026, U+22EF に変更。
    // 参考: MDN unicode-range https://developer.mozilla.org/ja/docs/Web/CSS/@font-face/unicode-range
    const ellipsisFontFaceCss = `
@font-face {
    font-family: "EllipsisBaselineFix";
    src: local("Arial"), local("Helvetica Neue"), local("Helvetica"), local("Segoe UI"), local("Liberation Sans");
    unicode-range: U+2025-2026;
    font-weight: 100 900;
    font-style: normal;
}
@font-face {
    font-family: "EllipsisBaselineFix";
    src: local("Arial"), local("Helvetica Neue"), local("Helvetica"), local("Segoe UI"), local("Liberation Sans");
    unicode-range: U+2025-2026;
    font-weight: 100 900;
    font-style: italic;
}
`;

    const sharedRuleCss = `
${targetSelector} {
    font-family: "EllipsisBaselineFix", ${MY_FONTS} !important;
}
`;

    // Shadow DOM 内では @font-face を重複定義せず、ドキュメントルート側の定義を参照させる
    const documentCss = ellipsisFontFaceCss + sharedRuleCss;
    const shadowCss = sharedRuleCss;

    function log(...args: unknown[]): void {
        if (DEBUG_LOG) {
            console.log('[GlobalFontChanger]', ...args);
        }
    }

    function createConstructableSheet(cssText: string): CSSStyleSheet | null {
        if (typeof CSSStyleSheet === 'undefined') {
            return null;
        }
        try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(cssText);
            return sheet;
        } catch (e) {
            log('CSSStyleSheet creation failed, falling back to <style>:', e);
            return null;
        }
    }

    const documentSheet = createConstructableSheet(documentCss);
    const shadowSheet = createConstructableSheet(shadowCss);

    function injectStyleTag(container: StyleContainer | null, cssText: string): boolean {
        if (!container || typeof container.appendChild !== 'function') {
            return false;
        }
        if (
            typeof container.querySelector === 'function' &&
            container.querySelector(`#${STYLE_ID}`)
        ) {
            return true;
        }
        try {
            const style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = cssText;
            container.appendChild(style);
            return true;
        } catch (e) {
            log('style tag injection failed:', e);
            return false;
        }
    }

    function applyToDocument(): void {
        if (documentSheet && 'adoptedStyleSheets' in document) {
            try {
                if (!document.adoptedStyleSheets.includes(documentSheet)) {
                    document.adoptedStyleSheets = [
                        ...document.adoptedStyleSheets,
                        documentSheet,
                    ];
                }
                log('document adoptedStyleSheets applied');
                return;
            } catch (e) {
                log('document adoptedStyleSheets failed, falling back to <style>:', e);
            }
        }

        if (document.getElementById(STYLE_ID)) {
            return;
        }

        const container: HTMLElement | null = document.head || document.documentElement;
        if (container) {
            injectStyleTag(container, documentCss);
            log('document <style> applied');
        } else {
            document.addEventListener(
                'DOMContentLoaded',
                () => {
                    const fallbackContainer: HTMLElement | null =
                        document.head || document.documentElement;
                    if (fallbackContainer && !document.getElementById(STYLE_ID)) {
                        injectStyleTag(fallbackContainer, documentCss);
                        log('document <style> applied on DOMContentLoaded');
                    }
                },
                { once: true }
            );
        }
    }

    function injectStyleIntoShadowRoot(root: ShadowRoot | null): void {
        if (!root) {
            return;
        }
        const hostTag = root.host && root.host.tagName ? root.host.tagName : 'unknown';

        if (shadowSheet && 'adoptedStyleSheets' in root) {
            try {
                if (!root.adoptedStyleSheets.includes(shadowSheet)) {
                    root.adoptedStyleSheets = [...root.adoptedStyleSheets, shadowSheet];
                    log('shadow root adoptedStyleSheets applied:', hostTag);
                }
                return;
            } catch (e) {
                log('shadow root adoptedStyleSheets failed, falling back:', hostTag, e);
            }
        }

        if (typeof root.getElementById === 'function' && root.getElementById(STYLE_ID)) {
            return;
        }
        if (injectStyleTag(root, shadowCss)) {
            log('shadow root <style> applied:', hostTag);
        }
    }

    function injectIntoExistingShadowRoots(root: StyleContainer | null): void {
        if (!root || typeof root.querySelectorAll !== 'function') {
            return;
        }
        let elements: NodeListOf<Element>;
        try {
            elements = root.querySelectorAll('*');
        } catch (_) {
            return;
        }
        elements.forEach((el) => {
            if (el.shadowRoot) {
                injectStyleIntoShadowRoot(el.shadowRoot);
                injectIntoExistingShadowRoots(el.shadowRoot);
            }
        });
    }

    // 1. document-start 時点で attachShadow をフック（closed Shadow DOM 含む）
    if (
        typeof Element !== 'undefined' &&
        Element.prototype &&
        typeof Element.prototype.attachShadow === 'function'
    ) {
        const originalAttachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (
            this: Element,
            init: ShadowRootInit
        ): ShadowRoot {
            const shadowRoot = originalAttachShadow.call(this, init);
            injectStyleIntoShadowRoot(shadowRoot);
            return shadowRoot;
        };
    }

    // 2. ドキュメント全体へ即時適用
    applyToDocument();

    // 3. Declarative Shadow DOM および既存 Shadow DOM を補完走査
    if (document.readyState === 'loading') {
        document.addEventListener(
            'DOMContentLoaded',
            () => injectIntoExistingShadowRoots(document),
            { once: true }
        );
    } else {
        injectIntoExistingShadowRoots(document);
    }

    log('initialized (v1.5)');
})();
