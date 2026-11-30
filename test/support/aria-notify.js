import { canAriaNotify } from '../../src/core/announce.js';

// Replace Element.prototype.ariaNotify for one test. The test browser ships
// the real method, which speaks nothing headless and records nothing, so
// tests either record calls or remove the method to exercise the fallback.
function replace(value) {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'ariaNotify');
  Object.defineProperty(Element.prototype, 'ariaNotify', { configurable: true, writable: true, value });
  return () => {
    if (original) Object.defineProperty(Element.prototype, 'ariaNotify', original);
    else delete Element.prototype.ariaNotify;
  };
}

// Pass the Mocha context (`this`) from a test that expects the ariaNotify
// channel: where the component would correctly fall back instead (ChromeOS,
// a blocking policy), that test is skipped rather than failed. Tests that
// expect no call pass nothing and run everywhere.
export function recordAriaNotify(ctx) {
  const calls = [];
  calls.restore = replace(function ariaNotify(message, options) {
    calls.push({ target: this, message, options });
  });
  if (ctx && !canAriaNotify(document.documentElement)) {
    calls.restore();
    ctx.skip();
  }
  return calls;
}

// Records every non-empty text a live region shows, so a test can prove the
// fallback channel stayed silent rather than only checking the final text.
export function recordLiveText(region) {
  const seen = [];
  // Read each record, not the region's current text: a write that is cleared
  // again in the same task must still count.
  const take = records => {
    for (const r of records) {
      if (r.type === 'characterData' && r.target.data) seen.push(r.target.data);
      for (const node of r.addedNodes) if (node.textContent) seen.push(node.textContent);
    }
  };
  const observer = new MutationObserver(take);
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  seen.stop = () => { take(observer.takeRecords()); observer.disconnect(); };
  return seen;
}

export function withoutAriaNotify() {
  return replace(undefined);
}

export function throwingAriaNotify() {
  return replace(function ariaNotify() { throw new Error('blocked'); });
}

// Records requestAnimationFrame/cancelAnimationFrame calls made on `win`.
export function spyFrames(win) {
  const used = [];
  const raf = win.requestAnimationFrame, caf = win.cancelAnimationFrame;
  win.requestAnimationFrame = cb => { used.push('request'); return raf.call(win, cb); };
  win.cancelAnimationFrame = id => { used.push('cancel'); return caf.call(win, id); };
  used.restore = () => { win.requestAnimationFrame = raf; win.cancelAnimationFrame = caf; };
  return used;
}
