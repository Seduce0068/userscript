declare function GM_getValue(name?: string, defaultValue?: any): any;
declare function GM_setValue(name?: string, value?: any): void;
declare function GM_deleteValue(name?: string): void;
declare function GM_listValues(): string[];
declare function GM_addValueChangeListener(name?: string, callback?: (name: string, oldValue: any, newValue: any, remote: boolean) => void): string;
declare function GM_removeValueChangeListener(listenerId?: string): void;
declare function GM_addStyle(css?: string): HTMLElement;
declare function GM_registerMenuCommand(name?: string, callback?: () => void, accessKey?: string): string;
declare function GM_xmlhttpRequest(details?: Record<string, any>): { abort: () => void };
declare function GM_download(details?: Record<string, any>): { abort: () => void };
declare const GM_info: any;
declare const unsafeWindow: Window & typeof globalThis;
declare const eruda: any;

interface Navigator {
  standalone?: boolean;
}

interface Element {
  relList?: DOMTokenList;
  href?: string;
  crossOrigin?: string | null;
}

interface EventTarget {
  tagName?: string;
  isContentEditable?: boolean;
}

interface Node {
  tagName?: string;
  classList?: DOMTokenList;
  dataset?: DOMStringMap;
  style?: CSSStyleDeclaration;
  matches?(selectors: string): boolean;
  querySelector?(selectors: string): Element | null;
  querySelectorAll?(selectors: string): NodeListOf<Element>;
}

interface PerformanceEntry {
  domContentLoadedEventEnd?: number;
  loadEventEnd?: number;
  responseStatus?: number;
  redirectCount?: number;
  type?: string;
  nextHopProtocol?: string;
  transferSize?: number;
  initiatorType?: string;
}

interface Object {
  [key: string]: any;
}
