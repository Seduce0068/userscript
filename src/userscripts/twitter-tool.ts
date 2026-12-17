(function() {
    'use strict';

    // =================================================================
    // ⚙️ 設定: ミュートリスト (この部分を編集してください)
    // =================================================================

    // 1. ミュートするアカウントのリスト (小文字で入力してください。@は不要です)
    // 例: ['spamaccount123', 'annoyingbot']
    const MUTED_ACCOUNTS = [
        // ここにミュートしたいアカウントのスクリーンネーム (例: 'example_user') を追加してください
    ];

    // 2. ミュートする単語のリスト (大文字・小文字を区別しません)
    // 例: ['広告', 'プロモーション', '懸賞', 'おすすめトレンド']
    const MUTED_WORDS = [];

    // ログ出力フラグ (true にすると非表示時の最小限の動作ログを console に出力)
    const DEBUG_LOG = false;

    // =================================================================
    // 🔍 ポスト要素のセレクタ & 正規化済み設定
    // =================================================================

    const CELL_SELECTOR = '[data-testid="cellInnerDiv"]';
    const TWEET_SELECTOR = 'article[data-testid="tweet"]';
    const POST_SELECTOR = `${CELL_SELECTOR}, ${TWEET_SELECTOR}`;

    const normalizedMutedAccounts = new Set(
        MUTED_ACCOUNTS
            .filter((acc) => typeof acc === 'string')
            .map((acc) => acc.replace(/^@/, '').trim().toLowerCase())
            .filter((acc) => acc.length > 0)
    );

    const normalizedMutedWords = MUTED_WORDS
        .filter((word) => typeof word === 'string')
        .map((word) => ({ raw: word, normalized: word.trim().toLowerCase() }))
        .filter((entry) => entry.normalized.length > 0);

    const hasRules = normalizedMutedAccounts.size > 0 || normalizedMutedWords.length > 0;

    // =================================================================
    // 🛠️ 機能実装
    // =================================================================

    function resolvePostContainer(element) {
        if (!element || typeof element.matches !== 'function') return null;
        if (element.matches(CELL_SELECTOR)) return element;
        if (element.matches(TWEET_SELECTOR)) {
            return (typeof element.closest === 'function' && element.closest(CELL_SELECTOR)) || element;
        }
        return null;
    }

    function getPostSignature(container) {
        const tweet = container.matches && container.matches(TWEET_SELECTOR)
            ? container
            : (container.querySelector ? container.querySelector(TWEET_SELECTOR) : null);
        if (!tweet) return '';
        const statusLink = tweet.querySelector ? tweet.querySelector('a[href*="/status/"]') : null;
        const statusHref = statusLink ? statusLink.getAttribute('href') : '';
        if (statusHref) {
            return statusHref.split(/[?#]/, 1)[0];
        }
        const text = (tweet.textContent || '').trim();
        return text ? `text:${text.slice(0, 64)}` : '';
    }

    function extractScreenName(href) {
        if (!href || !href.startsWith('/')) return '';
        const pathOnly = href.split(/[?#]/, 1)[0];
        const parts = pathOnly.split('/');
        if (parts.length === 2 && parts[1].length > 0) {
            return parts[1].toLowerCase();
        }
        return '';
    }

    /**
     * 与えられた要素がミュート対象のアカウントまたは単語に一致するかチェックします。
     * @param {HTMLElement} postElement - ポストのDOM要素
     */
    function checkAndMutePost(postElement) {
        const container = resolvePostContainer(postElement);
        if (!container) return;

        // 空セル・スケルトン段階ではチェック済みにせず、内容ハイドレーション後に再評価する
        const signature = getPostSignature(container);
        if (!signature) return;

        // 仮想スクロールで再利用されたセルが異なるポストを保持する場合は再評価する
        if (container.getAttribute('data-muted-signature') === signature) {
            return;
        }
        container.setAttribute('data-muted-signature', signature);

        let shouldMute = false;
        let muteReason = '';

        // 1. アカウントミュートのチェック
        if (normalizedMutedAccounts.size > 0) {
            try {
                const userLinks = container.querySelectorAll('a[href^="/"][role="link"]');
                for (const link of userLinks) {
                    const screenName = extractScreenName(link.getAttribute('href'));
                    if (screenName && normalizedMutedAccounts.has(screenName)) {
                        shouldMute = true;
                        muteReason = `アカウント: @${screenName}`;
                        break;
                    }
                }
            } catch (e) {
                if (DEBUG_LOG) {
                    console.error('[X Mute Script] Mute Check (Account) Error:', e);
                }
            }
        }

        // 2. ミュートワードのチェック (リフロー回避のため textContent を使用)
        if (!shouldMute && normalizedMutedWords.length > 0) {
            const normalizedText = (container.textContent || '').toLowerCase();
            for (const entry of normalizedMutedWords) {
                if (normalizedText.includes(entry.normalized)) {
                    shouldMute = true;
                    muteReason = `単語: "${entry.raw}"`;
                    break;
                }
            }
        }

        // 3. ミュート（非表示化）の実行、および再利用セルの復元
        if (shouldMute) {
            if (DEBUG_LOG) {
                console.log(`[X Mute Script] ポストを非表示にしました: ${muteReason}`);
            }
            container.style.display = 'none';
            container.setAttribute('data-muted-hidden', 'true');
        } else if (container.getAttribute('data-muted-hidden') === 'true') {
            container.style.display = '';
            container.removeAttribute('data-muted-hidden');
        }
    }

    /**
     * 現在ページに存在するすべてのポスト要素に対してチェックを実行します。
     */
    function muteExistingPosts() {
        const posts = document.querySelectorAll(POST_SELECTOR);
        posts.forEach(checkAndMutePost);
    }

    // =================================================================
    // 🔄 MutationObserver で動的なポストの読み込みと SPA 遷移を監視
    // =================================================================

    let lastUrl = location.href;
    let urlRecheckTimer = null;

    function handleUrlChange() {
        const url = location.href;
        if (url === lastUrl) return;
        lastUrl = url;
        if (urlRecheckTimer !== null) {
            clearTimeout(urlRecheckTimer);
        }
        urlRecheckTimer = setTimeout(() => {
            urlRecheckTimer = null;
            muteExistingPosts();
        }, 1000);
    }

    function handleAddedNode(node) {
        if (!(node instanceof Element)) return;
        if (node.matches(POST_SELECTOR)) {
            checkAndMutePost(node);
            return;
        }
        // 既存セル内部へ非同期に追加された子要素の場合も親コンテナを再評価する
        const parentContainer = node.closest(POST_SELECTOR);
        if (parentContainer) {
            // 本文spanなどが既存の空ポスト枠へ後から追加された場合も再判定する
            if (parentContainer.hasAttribute('data-muted-signature')) {
                parentContainer.removeAttribute('data-muted-signature');
            }
            checkAndMutePost(parentContainer);
            return;
        }
        node.querySelectorAll(POST_SELECTOR).forEach(checkAndMutePost);
    }

    function observeNewPosts() {
        const targetNode = document.body;
        if (!targetNode) return;

        const observer = new MutationObserver((mutationsList) => {
            for (const mutation of mutationsList) {
                if (mutation.type === 'childList') {
                    mutation.addedNodes.forEach(handleAddedNode);
                }
            }
            handleUrlChange();
        });

        observer.observe(targetNode, { childList: true, subtree: true });
        window.addEventListener('popstate', handleUrlChange);
    }

    function startMuting() {
        if (!hasRules || !document.body) return;
        muteExistingPosts();
        observeNewPosts();
    }

    if (document.readyState === 'complete') {
        startMuting();
    } else {
        window.addEventListener('load', startMuting, { once: true });
    }
})();
