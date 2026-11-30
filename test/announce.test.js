import { expect } from '@open-wc/testing';
import { canAriaNotify, ariaNotifyPolite, viewOf } from '../src/core/announce.js';

const target = (connected = true) => {
  const calls = [];
  return { isConnected: connected, calls, ariaNotify(message, options) { calls.push([message, options]); } };
};
const desktop = { navigator: { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/158' }, document: {} };
const policy = (features, allowed) => ({
  navigator: desktop.navigator,
  document: { featurePolicy: { features: () => features, allowsFeature: name => allowed.includes(name) } },
});

describe('core/announce', () => {
  it('uses ariaNotify with normal priority when the browser can deliver it', () => {
    const el = target();
    expect(ariaNotifyPolite(el, 'Page 2', desktop)).to.equal(true);
    expect(el.calls).to.deep.equal([['Page 2', { priority: 'normal' }]]);
  });

  it('falls back when the method is missing, the target is detached, or the message is empty', () => {
    expect(canAriaNotify({ isConnected: true }, desktop)).to.equal(false);
    expect(canAriaNotify(target(false), desktop)).to.equal(false);
    expect(canAriaNotify(null, desktop)).to.equal(false);
    const el = target();
    expect(ariaNotifyPolite(el, '', desktop)).to.equal(false);
    expect(el.calls).to.deep.equal([]);
  });

  it('falls back on ChromeOS, where the method exists but is never spoken', () => {
    const el = target();
    expect(canAriaNotify(el, { navigator: { userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 16002.0.0) Chrome/158' }, document: {} })).to.equal(false);
    expect(canAriaNotify(el, { navigator: { userAgent: 'Mozilla/5.0', userAgentData: { platform: 'Chrome OS' } }, document: {} })).to.equal(false);
    expect(ariaNotifyPolite(el, 'Hi', { navigator: { userAgentData: { platform: 'Chrome OS' } }, document: {} })).to.equal(false);
    expect(el.calls).to.deep.equal([]);
  });

  it('falls back when a Permissions Policy blocks aria-notify', () => {
    expect(canAriaNotify(target(), policy(['aria-notify'], []))).to.equal(false);
    expect(canAriaNotify(target(), policy(['aria-notify'], ['aria-notify']))).to.equal(true);
    // A browser that does not list the feature answers allowsFeature() with
    // false for it; that must not be read as "blocked".
    expect(canAriaNotify(target(), policy(['camera'], []))).to.equal(true);
    const throwing = { navigator: desktop.navigator, document: { featurePolicy: { features() { throw new Error('x'); }, allowsFeature: () => false } } };
    expect(canAriaNotify(target(), throwing)).to.equal(true);
  });

  it('reports a throwing ariaNotify as not delivered', () => {
    const el = { isConnected: true, ariaNotify() { throw new Error('nope'); } };
    expect(ariaNotifyPolite(el, 'Hi', desktop)).to.equal(false);
  });

  it('checks the policy of the document the element is in now', async function () {
    if (!canAriaNotify(document.documentElement) || !document.featurePolicy?.features().includes('aria-notify')) this.skip();
    const frameEl = document.createElement('iframe');
    frameEl.setAttribute('allow', "aria-notify 'none'");
    document.body.append(frameEl);
    await new Promise(r => setTimeout(r));
    const el = document.createElement('div');
    try {
      document.body.append(el);
      expect(canAriaNotify(el)).to.equal(true);
      frameEl.contentDocument.body.append(el);
      expect(frameEl.contentDocument.featurePolicy.allowsFeature('aria-notify')).to.equal(false);
      expect(canAriaNotify(el)).to.equal(false);
      expect(ariaNotifyPolite(el, 'Hi')).to.equal(false);
    } finally { el.remove(); frameEl.remove(); }
  });

  it('schedules on the window that shows the element', async () => {
    const frameEl = document.createElement('iframe');
    document.body.append(frameEl);
    await new Promise(r => setTimeout(r));
    const el = document.createElement('div');
    try {
      expect(viewOf(el)).to.equal(window);
      frameEl.contentDocument.body.append(el);
      expect(viewOf(el)).to.equal(frameEl.contentWindow);
      el.remove();
      expect(viewOf(null)).to.equal(globalThis);
      const orphan = document.implementation.createHTMLDocument('x').createElement('div');
      expect(viewOf(orphan)).to.equal(globalThis);
    } finally { el.remove(); frameEl.remove(); }
  });
});
