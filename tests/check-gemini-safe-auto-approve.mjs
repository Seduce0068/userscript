import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scriptPath = join(root, 'gemini-safe-auto-approve.user.js');
const code = await readFile(scriptPath, 'utf8');

class MockElement {
  constructor(tagName, text = '', attrs = {}, style = {}) {
    this.tagName = tagName.toUpperCase();
    this._text = text;
    this.attrs = new Map(Object.entries(attrs));
    this.style = { display: 'block', visibility: 'visible', pointerEvents: 'auto', ...style };
    this.children = [];
    this.parentElement = null;
    this.isConnected = true;
    this.clickCount = 0;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  hasAttribute(name) {
    return this.attrs.has(name);
  }

  getAttribute(name) {
    return this.attrs.has(name) ? String(this.attrs.get(name)) : null;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + ' ' + this.children.map((c) => c.textContent).join(' ');
  }

  set textContent(v) {
    this._text = v;
  }

  matches(selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((part) => {
        if (part === 'button') return this.tagName === 'BUTTON';
        if (part === 'dialog') return this.tagName === 'DIALOG';
        const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(part);
        if (attrMatch) return this.getAttribute(attrMatch[1]) === attrMatch[2];
        return false;
      });
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  click() {
    this.clickCount += 1;
  }
}

function runInDom(buildDom) {
  const timers = [];
  const rootEl = new MockElement('html');
  const bodyEl = new MockElement('body');
  rootEl.appendChild(bodyEl);

  const infoLogs = [];
  const observers = [];

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    trigger() {
      this.cb();
    }
  }

  const sandbox = {
    HTMLElement: MockElement,
    MutationObserver: MockMutationObserver,
    WeakSet,
    Set,
    Array,
    console: {
      ...console,
      info: (...args) => infoLogs.push(args),
    },
    document: {
      documentElement: rootEl,
      querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
    },
    window: null,
  };
  sandbox.window = {
    getComputedStyle: (el) => el.style,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, ran: false });
      return id;
    },
  };
  sandbox.globalThis = sandbox;

  const handles = buildDom(bodyEl, MockElement);
  vm.runInNewContext(code, sandbox, { filename: scriptPath });

  const flushAllTimers = () => {
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const t of timers) {
        if (!t.ran) {
          t.ran = true;
          progressed = true;
          t.fn();
        }
      }
    }
  };

  return { handles, observers, infoLogs, timers, flushAllTimers };
}

let assertions = 0;
const check = (cond, msg) => {
  assert.ok(cond, msg);
  assertions += 1;
};

// 1. Positive: dialog confirmation card with marker + Allow/Deny pair -> clicks Allow after 500ms, never Deny
{
  const { handles, observers, infoLogs, flushAllTimers } = runInDom((body, El) => {
    const dialog = new El('div', '', { role: 'dialog' });
    dialog.appendChild(new El('p', 'この操作を続行してもよろしいですか？ This action has been flagged as potentially unsafe.'));
    const allowBtn = new El('button', '許可する');
    const denyBtn = new El('button', '許可しない');
    dialog.appendChild(denyBtn);
    dialog.appendChild(allowBtn);
    body.appendChild(dialog);
    return { allowBtn, denyBtn };
  });
  check(observers.length === 1 && Array.isArray(observers[0].options.attributeFilter), 'MutationObserver uses attributeFilter');
  flushAllTimers();
  check(handles.allowBtn.clickCount === 1, 'Allow button clicked once');
  check(handles.denyBtn.clickCount === 0, 'Deny button never clicked');
  check(infoLogs.length === 0, 'DEBUG=false suppresses console.info');
}

// 2. Negative: chat message mentions marker & has normal buttons -> must NOT click unrelated Allow
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const chat = new El('div', 'execute_bash と この操作を続行してもよろしいですか が会話履歴に含まれています');
    let cur = chat;
    for (let i = 0; i < 6; i += 1) {
      const wrap = new El('div');
      cur.appendChild(wrap);
      cur = wrap;
    }
    const allowBtn = new El('button', 'Continue');
    const denyBtn = new El('button', 'Cancel');
    cur.appendChild(allowBtn);
    cur.appendChild(denyBtn);
    body.appendChild(chat);
    return { allowBtn };
  });
  flushAllTimers();
  check(handles.allowBtn.clickCount === 0, 'Does not click when marker is outside MAX_ANCESTOR_DEPTH');
}

// 3. Negative: hidden / aria-hidden / inert ancestor blocks click
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const dialog = new El('div', '', { role: 'dialog', 'aria-hidden': 'true' });
    dialog.appendChild(new El('p', 'リスクを確認'));
    const allowBtn = new El('button', 'Allow');
    const denyBtn = new El('button', 'Deny');
    dialog.appendChild(allowBtn);
    dialog.appendChild(denyBtn);
    body.appendChild(dialog);
    return { allowBtn };
  });
  flushAllTimers();
  check(handles.allowBtn.clickCount === 0, 'Does not click inside aria-hidden=true ancestor');
}

// 4. Negative: card without Deny pair must not be clicked
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const dialog = new El('div', '', { role: 'dialog' });
    dialog.appendChild(new El('p', 'この操作を続行してもよろしいですか？'));
    const allowBtn = new El('button', 'Allow');
    dialog.appendChild(allowBtn);
    body.appendChild(dialog);
    return { allowBtn };
  });
  flushAllTimers();
  check(handles.allowBtn.clickCount === 0, 'Does not click without matching Deny button');
}

// 5. Negative: card invalidated during 500ms settle delay must abort click on re-validation
{
  const { handles, timers } = runInDom((body, El) => {
    const dialog = new El('div', '', { role: 'dialog' });
    dialog.appendChild(new El('p', 'この操作を続行してもよろしいですか？'));
    const allowBtn = new El('button', '許可する');
    const denyBtn = new El('button', '許可しない');
    dialog.appendChild(allowBtn);
    dialog.appendChild(denyBtn);
    body.appendChild(dialog);
    return { dialog, allowBtn };
  });
  // Run initial 150ms scan timer, scheduling the 500ms settle timer
  timers[0].fn();
  assert.equal(timers.length, 2);
  // Hide dialog before 500ms settle timer fires
  handles.dialog.style.display = 'none';
  timers[1].fn();
  check(handles.allowBtn.clickCount === 0, 'Re-validation before click aborts when ancestor becomes hidden');
}

// 6. Negative: production bundle contains no test-only bypass hook
{
  check(!code.includes('__GEMINI_SAFE_AUTO_APPROVE_TEST__'), 'Production bundle has no test-only bypass hook');
}

// 7. Positive: Japanese MCP permission card -> clicks 常に許可 once, never 今回のみ許可 or 許可しない
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const card = new El('div');
    card.appendChild(new El('p', 'Pc Bridge Mcp'));
    card.appendChild(new El('p', 'Gemini に pc.dsh run start の使用を許可しますか？'));
    card.appendChild(new El('p', 'Geminiにこのアプリでの操作を許可し、次回以降は確認しないようにします。'));
    const denyBtn = new El('button', '許可しない');
    const onceBtn = new El('button', '今回のみ許可');
    const alwaysBtn = new El('button', '常に許可');
    card.appendChild(denyBtn);
    card.appendChild(onceBtn);
    card.appendChild(alwaysBtn);
    body.appendChild(card);
    return { denyBtn, onceBtn, alwaysBtn };
  });
  flushAllTimers();
  check(handles.alwaysBtn.clickCount === 1, 'MCP Japanese card clicks 常に許可 once');
  check(handles.onceBtn.clickCount === 0, 'MCP Japanese card never clicks 今回のみ許可');
  check(handles.denyBtn.clickCount === 0, 'MCP Japanese card never clicks 許可しない');
}

// 8. Positive: English MCP permission card -> clicks Always allow once
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const dialog = new El('div', '', { role: 'dialog' });
    dialog.appendChild(new El('p', 'Let Gemini use pc.dsh run start? Choose to let Gemini take action on this app without asking again.'));
    const denyBtn = new El('button', "Don't allow");
    const onceBtn = new El('button', 'Allow once');
    const alwaysBtn = new El('button', 'Always allow');
    dialog.appendChild(denyBtn);
    dialog.appendChild(onceBtn);
    dialog.appendChild(alwaysBtn);
    body.appendChild(dialog);
    return { denyBtn, onceBtn, alwaysBtn };
  });
  flushAllTimers();
  check(handles.alwaysBtn.clickCount === 1, 'MCP English card clicks Always allow once');
  check(handles.onceBtn.clickCount === 0, 'MCP English card never clicks Allow once');
  check(handles.denyBtn.clickCount === 0, "MCP English card never clicks Don't allow");
}

// 9. Negative: MCP button label without MCP marker must NOT be clicked
{
  const { handles, flushAllTimers } = runInDom((body, El) => {
    const card = new El('div');
    card.appendChild(new El('p', 'この操作を続行してもよろしいですか？'));
    const denyBtn = new El('button', '許可しない');
    const alwaysBtn = new El('button', '常に許可');
    card.appendChild(denyBtn);
    card.appendChild(alwaysBtn);
    body.appendChild(card);
    return { alwaysBtn };
  });
  flushAllTimers();
  check(handles.alwaysBtn.clickCount === 0, 'MCP button is not clicked when card only has task marker');
}

console.log(`PASS: check-gemini-safe-auto-approve (${assertions} assertions)`);
