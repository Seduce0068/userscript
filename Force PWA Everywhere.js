// ==UserScript==
// @name         Force PWA Everywhere (Full Custom)
// @namespace    force-pwa-everywhere-full
// @version      3.1.1
// @updateURL    https://github.com/Seduce0068/userscript/raw/master/Force%20PWA%20Everywhere.js
// @downloadURL  https://github.com/Seduce0068/userscript/raw/master/Force%20PWA%20Everywhere.js
// @description  PWA manifestを動的に注入し、ユーザー操作でインストールプロンプトを表示します。
// @author       Seduce0068
// @license      AGPL-3.0-or-later
// @homepageURL  https://github.com/Seduce0068/userscript
// @supportURL   https://github.com/Seduce0068/userscript/issues
// @match        *://*/*
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// ==/UserScript==

(function() {
  "use strict";
  const NS = "forcePwaEverywhere";
  const OWN_MARK = "force-pwa-everywhere";
  const getSetting = (key, fallback) => {
    try {
      if (typeof GM_getValue !== "function") return fallback;
      const value = GM_getValue(NS + "." + key, fallback);
      return value === void 0 ? fallback : value;
    } catch (_) {
      return fallback;
    }
  };
  const setSetting = (key, value) => {
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(NS + "." + key, value);
      }
    } catch (_) {
    }
  };
  let debug = Boolean(getSetting("debug", false));
  let deferredPrompt = null;
  let ui = null;
  let ownLink = null;
  let replacedForeignLink = null;
  let replacedForeignHref = "";
  let replacedForeignType = null;
  let manifestUrl = "";
  let manifestObserver = null;
  let overrideObserver = null;
  let refreshTimer = 0;
  let cspBlocked = false;
  let cspWatcherAttached = false;
  const ownLinks = /* @__PURE__ */ new WeakSet();
  const processingLinks = /* @__PURE__ */ new WeakSet();
  const colorCache = /* @__PURE__ */ new Map();
  const log = (...args) => {
    if (!debug) return;
    console.log("[ForcePWA]", ...args);
  };
  const warn = (...args) => {
    console.warn("[ForcePWA]", ...args);
  };
  if (location.protocol !== "http:" && location.protocol !== "https:") {
    return;
  }
  if (!window.isSecureContext) {
    log("skip: insecure context");
    return;
  }
  const isStandalone = () => {
    try {
      if (window.matchMedia("(display-mode: standalone)").matches) {
        return true;
      }
      if (window.navigator.standalone === true) {
        return true;
      }
    } catch (_) {
    }
    return false;
  };
  const isErrorPageResponse = () => {
    try {
      if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
        return false;
      }
      const entries = performance.getEntriesByType("navigation");
      if (!entries || entries.length === 0) return false;
      const status = entries[0].responseStatus;
      return typeof status === "number" && status >= 400;
    } catch (_) {
      return false;
    }
  };
  const originHideKey = () => "hideInstallButton." + location.origin;
  const isInstallButtonEnabled = () => {
    if (!getSetting("showInstallButton", true)) return false;
    return !getSetting(originHideKey(), false);
  };
  const metaContent = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return "";
    const content = element.getAttribute("content");
    return content ? content.trim() : "";
  };
  const resolveColor = (value, fallback) => {
    if (!value) return fallback;
    if (colorCache.has(value)) {
      return colorCache.get(value) || fallback;
    }
    const probe = document.createElement("span");
    probe.style.display = "none";
    probe.style.color = value;
    const parent = document.body || document.documentElement;
    if (!parent) return fallback;
    parent.appendChild(probe);
    let computed = "";
    try {
      computed = getComputedStyle(probe).color;
    } finally {
      probe.remove();
    }
    const match = computed.match(
      /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/
    );
    if (!match) {
      colorCache.set(value, "");
      return fallback;
    }
    if (match[4] !== void 0 && parseFloat(match[4]) === 0) {
      colorCache.set(value, "");
      return fallback;
    }
    const result = "#" + match.slice(1, 4).map((part) => {
      return parseInt(part, 10).toString(16).padStart(2, "0");
    }).join("");
    colorCache.set(value, result);
    return result;
  };
  const pageBackground = () => {
    const theme = resolveColor(metaContent('meta[name="theme-color"]'), "");
    if (theme) return theme;
    try {
      if (document.body) {
        const background = getComputedStyle(document.body).backgroundColor;
        const resolved = resolveColor(background, "");
        if (resolved) return resolved;
      }
    } catch (_) {
    }
    return "#ffffff";
  };
  const contrastText = (hex) => {
    const value = hex.replace("#", "");
    const channels = [0, 2, 4].map((index) => {
      return parseInt(value.slice(index, index + 2), 16) / 255;
    });
    const linear = channels.map((channel) => {
      if (channel <= 0.03928) return channel / 12.92;
      return Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    return luminance > 0.5 ? "#111111" : "#ffffff";
  };
  const buildStartUrl = () => {
    const url = new URL(location.href);
    url.hash = "";
    if (!getSetting("keepQuery", false)) {
      url.search = "";
    }
    return url.href;
  };
  const buildName = () => {
    const title = (document.title || "").trim();
    if (title) return title;
    const siteName = metaContent('meta[property="og:site_name"]');
    if (siteName) return siteName;
    const appName = metaContent('meta[name="application-name"]');
    if (appName) return appName;
    return location.hostname || "PWA";
  };
  const buildShortName = (name) => {
    const host = location.hostname.replace(/^www\./i, "").replace(/^m\./i, "");
    const isAddress = /^[\d.]+$/.test(host) || host.includes(":");
    const label = isAddress ? name : host.split(".")[0] || name;
    const candidate = label.trim();
    const chars = Array.from(candidate);
    if (chars.length > 0 && chars.length <= 20) return candidate;
    return Array.from(name).slice(0, 20).join("").trim() || "PWA";
  };
  const buildDescription = () => {
    const description = metaContent('meta[name="description"]');
    if (!description) return "";
    return Array.from(description).slice(0, 160).join("");
  };
  const buildLang = () => {
    const lang = (document.documentElement.lang || navigator.language || "").trim();
    return lang || "";
  };
  const buildDir = () => {
    const dir = (document.documentElement.dir || "").toLowerCase();
    return dir === "rtl" || dir === "ltr" || dir === "auto" ? dir : "";
  };
  const drawIcon = (size, background, foreground, label, maskable) => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return "";
    context.fillStyle = background;
    context.fillRect(0, 0, size, size);
    const safeRatio = maskable ? 0.8 : 1;
    const fontSize = Math.max(12, Math.round(size * 0.48 * safeRatio));
    context.fillStyle = foreground;
    context.font = "700 " + fontSize + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(label, size / 2, size * 0.52);
    try {
      return canvas.toDataURL("image/png");
    } catch (_) {
      return "";
    }
  };
  const buildGeneratedIcons = (background, foreground, label) => {
    const icons = [];
    const sizes = [192, 512];
    for (const size of sizes) {
      const any = drawIcon(size, background, foreground, label, false);
      if (any) {
        icons.push({
          src: any,
          sizes: size + "x" + size,
          type: "image/png",
          purpose: "any"
        });
      }
    }
    for (const size of sizes) {
      const maskable = drawIcon(size, background, foreground, label, true);
      if (maskable) {
        icons.push({
          src: maskable,
          sizes: size + "x" + size,
          type: "image/png",
          purpose: "maskable"
        });
      }
    }
    return icons;
  };
  const parseSizes = (value) => {
    if (!value) return 0;
    let max = 0;
    for (const part of value.split(/\s+/)) {
      if (part === "any") continue;
      const match = part.match(/^(\d+)x(\d+)$/i);
      if (!match) continue;
      const width = parseInt(match[1], 10);
      const height = parseInt(match[2], 10);
      max = Math.max(max, Math.min(width, height));
    }
    return max;
  };
  const findIconCandidates = () => {
    const candidates = [];
    for (const link of document.querySelectorAll("link[rel][href]")) {
      const rels = link.relList;
      if (!rels) continue;
      let score = 0;
      if (rels.contains("apple-touch-icon") || rels.contains("apple-touch-icon-precomposed")) {
        score = 1e3;
      } else if (rels.contains("icon")) {
        score = 100;
      } else {
        continue;
      }
      score += parseSizes(link.getAttribute("sizes"));
      const safeLinkUrl = resolveSafeIconUrl(link.href);
      if (safeLinkUrl) {
        candidates.push({ href: safeLinkUrl.href, score });
      }
    }
    const tile = metaContent('meta[name="msapplication-TileImage"]');
    if (tile) {
      const safeTileUrl = resolveSafeIconUrl(tile);
      if (safeTileUrl) {
        candidates.push({
          href: safeTileUrl.href,
          score: 500
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates;
  };
  const resolveSafeIconUrl = (rawUrl) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
    let parsed;
    try {
      parsed = new URL(rawUrl, location.href);
    } catch {
      return null;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
    if (parsed.protocol === "data:" && /^data:image\//i.test(parsed.href)) {
      return parsed;
    }
    return null;
  };
  const loadImage = (url) => new Promise((resolve) => {
    const absolute = resolveSafeIconUrl(url);
    if (!absolute) {
      resolve(null);
      return;
    }
    const image = new Image();
    if (absolute.origin !== location.origin) {
      image.crossOrigin = "anonymous";
    }
    const timer = window.setTimeout(() => {
      image.src = "";
      resolve(null);
    }, 1500);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    image.src = absolute.href;
  });
  const findIconImage = async () => {
    for (const candidate of findIconCandidates()) {
      const image = await loadImage(candidate.href);
      if (image && image.width > 0 && image.height > 0) {
        log("using page icon", candidate.href);
        return image;
      }
    }
    return null;
  };
  const drawImageIcon = (image, size, background, maskable) => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return "";
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    if (background) {
      context.fillStyle = background;
      context.fillRect(0, 0, size, size);
    }
    const safeRatio = maskable ? 0.8 : 1;
    const max = size * safeRatio;
    const scale = Math.min(max / image.width, max / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.drawImage(
      image,
      (size - width) / 2,
      (size - height) / 2,
      width,
      height
    );
    try {
      return canvas.toDataURL("image/png");
    } catch (_) {
      return "";
    }
  };
  const buildIcons = async (background, foreground, label) => {
    const image = await findIconImage();
    if (image) {
      const icons = [];
      const sizes = [192, 512];
      for (const size of sizes) {
        const any = drawImageIcon(image, size, null, false);
        if (any) {
          icons.push({
            src: any,
            sizes: size + "x" + size,
            type: "image/png",
            purpose: "any"
          });
        }
      }
      for (const size of sizes) {
        const maskable = drawImageIcon(image, size, background, true);
        if (maskable) {
          icons.push({
            src: maskable,
            sizes: size + "x" + size,
            type: "image/png",
            purpose: "maskable"
          });
        }
      }
      if (icons.length > 0) return icons;
    }
    return buildGeneratedIcons(background, foreground, label);
  };
  const buildManifest = async () => {
    const startUrl = buildStartUrl();
    const name = buildName();
    const background = pageBackground();
    const foreground = contrastText(background);
    const label = Array.from(name.trim())[0] || "P";
    const manifest = {
      id: new URL(location.pathname, location.origin).href,
      name,
      short_name: buildShortName(name),
      start_url: startUrl,
      scope: new URL(".", startUrl).href,
      display: "standalone",
      background_color: background,
      theme_color: background,
      prefer_related_applications: false,
      icons: await buildIcons(background, foreground, label)
    };
    const description = buildDescription();
    if (description) manifest.description = description;
    const lang = buildLang();
    if (lang) manifest.lang = lang;
    const dir = buildDir();
    if (dir) manifest.dir = dir;
    return manifest;
  };
  const fetchManifestJson = async (sourceUrl, crossOrigin) => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3e3);
    const credentials = crossOrigin === "use-credentials" ? "include" : "same-origin";
    try {
      const response = await fetch(sourceUrl, {
        credentials,
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) return null;
      return await response.json();
    } catch (error) {
      warn("failed to fetch existing manifest", error);
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  };
  const needsManifestOverride = (raw) => {
    const currentDisplay = typeof raw.display === "string" ? raw.display.toLowerCase() : "browser";
    if (currentDisplay === "browser") return true;
    if (raw.prefer_related_applications === true) return true;
    const validIcons = Array.isArray(raw.icons) ? raw.icons.filter(
      (icon) => icon && typeof icon.src === "string" && icon.src.trim() !== ""
    ) : [];
    return validIcons.length === 0;
  };
  const buildOverriddenManifest = async (foreignLink) => {
    const sourceUrl = foreignLink.href;
    const crossOrigin = foreignLink.crossOrigin || (typeof foreignLink.getAttribute === "function" ? foreignLink.getAttribute("crossorigin") : null);
    const raw = await fetchManifestJson(sourceUrl, crossOrigin);
    if (!raw || typeof raw !== "object") {
      return { status: "failed", manifest: null };
    }
    if (!needsManifestOverride(raw)) {
      return { status: "installable", manifest: null };
    }
    const existingStartUrl = new URL(
      typeof raw.start_url === "string" ? raw.start_url : "/",
      sourceUrl
    ).href;
    const scope = raw.scope ? new URL(raw.scope, sourceUrl).href : new URL(".", existingStartUrl).href;
    const currentUrl = buildStartUrl();
    const startUrl = currentUrl.startsWith(scope) ? currentUrl : existingStartUrl;
    const id = raw.id ? new URL(raw.id, sourceUrl).href : existingStartUrl;
    const name = raw.name || buildName();
    const background = raw.background_color || pageBackground();
    const manifest = Object.assign({}, raw, {
      id,
      name,
      short_name: raw.short_name || buildShortName(name),
      start_url: startUrl,
      scope,
      display: "standalone",
      prefer_related_applications: false,
      theme_color: raw.theme_color || pageBackground(),
      background_color: background,
      icons: []
    });
    delete manifest.display_override;
    if (Array.isArray(raw.icons)) {
      manifest.icons = raw.icons.filter((icon) => icon && typeof icon.src === "string").map((icon) => Object.assign({}, icon, {
        src: new URL(icon.src, sourceUrl).href
      }));
    }
    if (manifest.icons.length === 0) {
      const foreground = contrastText(background);
      const label = Array.from(name.trim())[0] || "P";
      manifest.icons = await buildIcons(background, foreground, label);
    }
    return { status: "override", manifest };
  };
  const findForeignManifest = () => {
    const links = document.querySelectorAll("link[rel]");
    for (const link of links) {
      if (ownLinks.has(link)) continue;
      if (link.relList && link.relList.contains("manifest")) return link;
    }
    return null;
  };
  const hasForeignManifest = () => findForeignManifest() !== null;
  const removeOwnManifest = () => {
    if (manifestObserver) {
      manifestObserver.disconnect();
      manifestObserver = null;
    }
    if (overrideObserver) {
      overrideObserver.disconnect();
      overrideObserver = null;
    }
    if (replacedForeignLink) {
      if (replacedForeignHref) {
        replacedForeignLink.setAttribute("href", replacedForeignHref);
      }
      if (replacedForeignType === null) {
        replacedForeignLink.removeAttribute("type");
      } else {
        replacedForeignLink.setAttribute("type", replacedForeignType);
      }
      delete replacedForeignLink.dataset.forcePwa;
      ownLinks.delete(replacedForeignLink);
      replacedForeignLink = null;
      replacedForeignHref = "";
      replacedForeignType = null;
    }
    if (ownLink) {
      ownLink.remove();
      ownLinks.delete(ownLink);
      ownLink = null;
    }
    if (manifestUrl) {
      try {
        URL.revokeObjectURL(manifestUrl);
      } catch (_) {
      }
      manifestUrl = "";
    }
  };
  const insertManifest = (manifest, before, replaceLink) => {
    let nextUrl = "";
    try {
      nextUrl = URL.createObjectURL(new Blob(
        [JSON.stringify(manifest)],
        { type: "application/manifest+json" }
      ));
    } catch (error) {
      warn("failed to create manifest blob", error);
      return false;
    }
    if (manifestUrl) {
      try {
        URL.revokeObjectURL(manifestUrl);
      } catch (_) {
      }
    }
    manifestUrl = nextUrl;
    if (replaceLink) {
      if (replacedForeignLink !== replaceLink) {
        replacedForeignLink = replaceLink;
        replacedForeignHref = replaceLink.getAttribute("href") || replaceLink.href || "";
        replacedForeignType = replaceLink.getAttribute("type");
      }
      replaceLink.href = manifestUrl;
      replaceLink.type = "application/manifest+json";
      replaceLink.dataset.forcePwa = OWN_MARK;
      ownLinks.add(replaceLink);
      log("manifest replaced", manifest);
      return true;
    }
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = manifestUrl;
    link.type = "application/manifest+json";
    link.dataset.forcePwa = OWN_MARK;
    const target = document.head || document.documentElement;
    if (!target) {
      URL.revokeObjectURL(manifestUrl);
      manifestUrl = "";
      return false;
    }
    if (before && before.parentNode) {
      before.parentNode.insertBefore(link, before);
    } else {
      target.appendChild(link);
    }
    ownLink = link;
    ownLinks.add(link);
    log("manifest injected", manifest);
    return true;
  };
  const injectManifest = async () => {
    if (cspBlocked) {
      log("skip: manifest blocked by CSP");
      return false;
    }
    if (isErrorPageResponse()) {
      log("skip: error page response");
      return false;
    }
    if (ownLink && ownLink.isConnected || replacedForeignLink && replacedForeignLink.isConnected) {
      return true;
    }
    const foreignLink = findForeignManifest();
    if (foreignLink) {
      if (!getSetting("overrideDisplay", true)) {
        log("skip: foreign manifest exists");
        return false;
      }
      let result;
      try {
        result = await buildOverriddenManifest(foreignLink);
      } catch (error) {
        warn("failed to override manifest", error);
        return false;
      }
      if (result.status === "failed") {
        log("skip: failed to fetch or parse existing manifest");
        return false;
      }
      if (result.status === "installable") {
        log("skip: existing manifest is already installable");
        return false;
      }
      const overridden = result.manifest;
      if (!overridden || !overridden.icons || overridden.icons.length === 0) {
        warn("skip: overridden manifest has no icons");
        return false;
      }
      return insertManifest(overridden, null, foreignLink);
    }
    let manifest;
    try {
      manifest = await buildManifest();
    } catch (error) {
      warn("failed to build manifest", error);
      return false;
    }
    if (!manifest.icons || manifest.icons.length === 0) {
      warn("skip: no icons generated");
      return false;
    }
    return insertManifest(manifest, null);
  };
  const watchForeignManifest = () => {
    const target = document.head || document.documentElement;
    if (!target) return null;
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.tagName !== "LINK") continue;
          if (ownLinks.has(node)) continue;
          if (!node.relList || !node.relList.contains("manifest")) {
            continue;
          }
          log("foreign manifest appeared; removing own manifest");
          removeOwnManifest();
          return;
        }
      }
    });
    observer.observe(target, { childList: true });
    return observer;
  };
  const handleForeignLink = async (link) => {
    if (cspBlocked || isErrorPageResponse()) return;
    if (!link.href || processingLinks.has(link)) return;
    processingLinks.add(link);
    try {
      const result = await buildOverriddenManifest(link);
      if (result.status === "failed") {
        log("skip: failed to fetch or parse existing manifest");
        return;
      }
      if (result.status === "installable") {
        log("skip: existing manifest is already installable");
        return;
      }
      const overridden = result.manifest;
      if (!overridden || !overridden.icons || overridden.icons.length === 0) {
        warn("skip: overridden manifest has no icons");
        return;
      }
      if (!cspBlocked && link.isConnected) {
        insertManifest(overridden, null, link);
      }
    } catch (error) {
      warn("failed to override manifest", error);
    } finally {
      processingLinks.delete(link);
    }
  };
  const interceptForeignManifest = () => {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.tagName !== "LINK") continue;
          if (ownLinks.has(node)) continue;
          if (!node.relList || !node.relList.contains("manifest")) {
            continue;
          }
          log("intercepting foreign manifest", node.href);
          handleForeignLink(node);
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    return observer;
  };
  const watchCsp = () => {
    if (cspWatcherAttached) return;
    cspWatcherAttached = true;
    document.addEventListener("securitypolicyviolation", (event) => {
      if (!manifestUrl) return;
      const directive = event.effectiveDirective || event.violatedDirective || "";
      if (directive.indexOf("manifest-src") !== 0) return;
      const blocked = event.blockedURI || "";
      if (blocked && blocked !== "blob" && blocked !== manifestUrl) return;
      cspBlocked = true;
      warn("manifest blocked by CSP", directive);
      removeOwnManifest();
    });
  };
  const buildUi = () => {
    const host = document.createElement("div");
    host.id = "force-pwa-install-host";
    host.style.cssText = [
      "all: initial",
      "position: fixed",
      "right: 16px",
      "bottom: calc(16px + env(safe-area-inset-bottom, 0px))",
      "z-index: 2147483647"
    ].join("; ");
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = [
      ".wrap { display: flex; align-items: center; gap: 4px; }",
      ".install, .close {",
      "  appearance: none;",
      "  border: 0;",
      "  font: inherit;",
      "  cursor: pointer;",
      '  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;',
      "}",
      ".install {",
      "  max-width: 260px;",
      "  padding: 10px 16px;",
      "  border-radius: 999px;",
      "  background: #1a73e8;",
      "  color: #ffffff;",
      "  font-size: 13px;",
      "  font-weight: 600;",
      "  line-height: 1.2;",
      "  text-align: center;",
      "  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);",
      "}",
      ".install:hover { background: #1765cc; }",
      ".install:focus-visible {",
      "  outline: 2px solid #ffffff;",
      "  outline-offset: 2px;",
      "}",
      ".install[disabled] { opacity: 0.7; cursor: default; }",
      ".close {",
      "  width: 28px;",
      "  height: 28px;",
      "  border-radius: 999px;",
      "  background: rgba(0, 0, 0, 0.55);",
      "  color: #ffffff;",
      "  font-size: 16px;",
      "  line-height: 1;",
      "}",
      ".close:hover { background: rgba(0, 0, 0, 0.75); }",
      ".close:focus-visible {",
      "  outline: 2px solid #ffffff;",
      "  outline-offset: 2px;",
      "}",
      "@media (prefers-color-scheme: dark) {",
      "  .install { background: #8ab4f8; color: #202124; }",
      "  .install:hover { background: #aecbfa; }",
      "}"
    ].join("\n");
    const wrap = document.createElement("div");
    wrap.className = "wrap";
    const install = document.createElement("button");
    install.type = "button";
    install.className = "install";
    install.textContent = "\u30A2\u30D7\u30EA\u3068\u3057\u3066\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB";
    install.setAttribute(
      "aria-label",
      "\u3053\u306E\u30B5\u30A4\u30C8\u3092\u30A2\u30D7\u30EA\u3068\u3057\u3066\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB"
    );
    const close = document.createElement("button");
    close.type = "button";
    close.className = "close";
    close.textContent = "\xD7";
    close.setAttribute("aria-label", "\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB\u30DC\u30BF\u30F3\u3092\u9589\u3058\u308B");
    wrap.append(install, close);
    shadow.append(style, wrap);
    return { host, install, close };
  };
  const hideUi = () => {
    if (!ui) return;
    ui.host.remove();
    ui = null;
  };
  const tearDown = () => {
    if (refreshTimer) {
      window.clearTimeout(refreshTimer);
      refreshTimer = 0;
    }
    deferredPrompt = null;
    hideUi();
    removeOwnManifest();
  };
  const bindUi = (target) => {
    target.install.addEventListener("click", async () => {
      if (!deferredPrompt) {
        target.install.disabled = true;
        target.install.textContent = "\u30D6\u30E9\u30A6\u30B6\u306E\u30E1\u30CB\u30E5\u30FC\u304B\u3089\u8FFD\u52A0\u3057\u3066\u304F\u3060\u3055\u3044";
        return;
      }
      target.install.disabled = true;
      target.install.textContent = "\u78BA\u8A8D\u4E2D\u2026";
      const promptEvent = deferredPrompt;
      let result = null;
      try {
        result = await promptEvent.prompt();
        if (!result && promptEvent.userChoice) {
          result = await promptEvent.userChoice;
        }
      } catch (error) {
        warn("install prompt failed", error);
      } finally {
        deferredPrompt = null;
      }
      if (result && result.outcome === "accepted") {
        tearDown();
        return;
      }
      target.install.textContent = "\u30D6\u30E9\u30A6\u30B6\u306E\u30E1\u30CB\u30E5\u30FC\u304B\u3089\u8FFD\u52A0\u3057\u3066\u304F\u3060\u3055\u3044";
    });
    target.close.addEventListener("click", () => {
      setSetting(originHideKey(), true);
      hideUi();
    });
  };
  const showUi = () => {
    if (isStandalone()) return;
    if (!isInstallButtonEnabled()) return;
    if (ui) {
      ui.install.disabled = false;
      ui.install.textContent = "\u30A2\u30D7\u30EA\u3068\u3057\u3066\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB";
      return;
    }
    const parent = document.body || document.documentElement;
    if (!parent) return;
    ui = buildUi();
    bindUi(ui);
    parent.appendChild(ui.host);
  };
  const scheduleRefresh = () => {
    if (refreshTimer) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      if (isStandalone()) return;
      if (!getSetting("injectManifest", true)) return;
      removeOwnManifest();
      injectManifest().then((injected) => {
        if (!injected) return;
        if (!getSetting("overrideDisplay", true)) {
          manifestObserver = watchForeignManifest();
        }
      }).catch((error) => warn("manifest refresh failed", error));
    }, 500);
  };
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    log("beforeinstallprompt captured");
    showUi();
  });
  window.addEventListener("appinstalled", () => {
    log("appinstalled");
    tearDown();
  });
  window.addEventListener("popstate", scheduleRefresh);
  window.addEventListener("hashchange", scheduleRefresh);
  try {
    const standaloneMedia = window.matchMedia("(display-mode: standalone)");
    const onChange = (event) => {
      if (!event.matches) return;
      tearDown();
    };
    if (typeof standaloneMedia.addEventListener === "function") {
      standaloneMedia.addEventListener("change", onChange);
    } else if (typeof standaloneMedia.addListener === "function") {
      standaloneMedia.addListener(onChange);
    }
  } catch (_) {
  }
  const init = () => {
    if (overrideObserver) {
      overrideObserver.disconnect();
      overrideObserver = null;
    }
    if (isStandalone()) {
      log("skip: already standalone");
      return;
    }
    if (!getSetting("injectManifest", true)) {
      log("skip: manifest injection disabled");
      return;
    }
    injectManifest().then((injected) => {
      if (!injected) return;
      if (!getSetting("overrideDisplay", true)) {
        manifestObserver = watchForeignManifest();
      }
    }).catch((error) => warn("manifest injection failed", error));
  };
  watchCsp();
  if (!isStandalone() && getSetting("injectManifest", true) && getSetting("overrideDisplay", true)) {
    overrideObserver = interceptForeignManifest();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("PWA: \u30A4\u30F3\u30B9\u30C8\u30FC\u30EB\u30DC\u30BF\u30F3\u8868\u793A\u5207\u66FF", () => {
      const next = !isInstallButtonEnabled();
      setSetting("showInstallButton", next);
      if (next) {
        setSetting(originHideKey(), false);
      }
      if (next && deferredPrompt) {
        showUi();
      } else if (!next) {
        hideUi();
      }
      window.alert("\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB\u30DC\u30BF\u30F3: " + (next ? "\u8868\u793A" : "\u975E\u8868\u793A"));
    });
    GM_registerMenuCommand("PWA: manifest\u6CE8\u5165\u5207\u66FF", () => {
      const next = !getSetting("injectManifest", true);
      setSetting("injectManifest", next);
      if (!next) {
        tearDown();
      } else {
        scheduleRefresh();
      }
      window.alert("manifest\u6CE8\u5165: " + (next ? "ON" : "OFF"));
    });
    GM_registerMenuCommand("PWA: \u65E2\u5B58manifest\u306Edisplay\u4E0A\u66F8\u304D\u5207\u66FF", () => {
      const next = !getSetting("overrideDisplay", true);
      setSetting("overrideDisplay", next);
      window.alert(
        "\u65E2\u5B58manifest\u306Edisplay\u4E0A\u66F8\u304D: " + (next ? "ON" : "OFF") + "\n\u30DA\u30FC\u30B8\u3092\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
      );
    });
    GM_registerMenuCommand("PWA: start_url\u306E\u30AF\u30A8\u30EA\u4FDD\u6301\u5207\u66FF", () => {
      const next = !getSetting("keepQuery", false);
      setSetting("keepQuery", next);
      window.alert(
        "start_url\u306E\u30AF\u30A8\u30EA: " + (next ? "\u4FDD\u6301" : "\u524A\u9664") + "\n\u30DA\u30FC\u30B8\u3092\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
      );
    });
    GM_registerMenuCommand("PWA: \u30C7\u30D0\u30C3\u30B0\u30ED\u30B0\u5207\u66FF", () => {
      debug = !getSetting("debug", false);
      setSetting("debug", debug);
      window.alert("\u30C7\u30D0\u30C3\u30B0\u30ED\u30B0: " + (debug ? "ON" : "OFF"));
    });
    GM_registerMenuCommand("PWA: \u624B\u52D5\u8FFD\u52A0\u624B\u9806\u3092\u8868\u793A", () => {
      window.alert(
        "\u30D6\u30E9\u30A6\u30B6\u306E\u30E1\u30CB\u30E5\u30FC\u304B\u3089\u300C\u30DB\u30FC\u30E0\u753B\u9762\u306B\u8FFD\u52A0\u300D\u307E\u305F\u306F\u300C\u30A2\u30D7\u30EA\u3092\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB\u300D\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002\n\u81EA\u52D5\u30DC\u30BF\u30F3\u306F beforeinstallprompt \u5BFE\u5FDC\u30D6\u30E9\u30A6\u30B6\u3067\u306E\u307F\u8868\u793A\u3055\u308C\u307E\u3059\u3002"
      );
    });
    GM_registerMenuCommand("PWA: \u8A2D\u5B9A\u3092\u30EA\u30BB\u30C3\u30C8", () => {
      setSetting("showInstallButton", true);
      setSetting(originHideKey(), false);
      setSetting("injectManifest", true);
      setSetting("overrideDisplay", true);
      setSetting("keepQuery", false);
      setSetting("debug", false);
      debug = false;
      window.alert("\u8A2D\u5B9A\u3092\u30EA\u30BB\u30C3\u30C8\u3057\u307E\u3057\u305F\u3002\u30DA\u30FC\u30B8\u3092\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u3066\u304F\u3060\u3055\u3044\u3002");
    });
  }
})();
