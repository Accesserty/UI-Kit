// Polite status announcements: Element.ariaNotify() where the browser can
// actually deliver it, otherwise the component's own live region.
//
// ariaNotify sends the message straight to the screen reader without any
// node in the accessibility tree, so nothing is left behind for browse mode
// to re-read and a repeated message does not need the clear-and-reinsert
// trick. Support (MDN browser-compat-data 8.1.11, 2026-11-26): Chrome/Edge
// 141, Firefox 150, Safari 27. Two cases expose the method but stay silent,
// and both must keep using the live region:
// - ChromeOS: "the method is exposed but announcements are never spoken".
// - A Permissions Policy that blocks `aria-notify` (for example a frame whose
//   embedder did not allow it): announcements "silently fail".
// The live region stays in the shadow root at all times, so older browsers
// and both cases above announce exactly as before. Neither channel reports
// whether speech happened: on macOS, VoiceOver can drop an announcement when
// another accessibility event fires at the same moment, and a policy the page
// cannot query is treated as allowing the call.

function isChromeOS(nav) {
  if (!nav) return false;
  if (nav.userAgentData && nav.userAgentData.platform === 'Chrome OS') return true;
  return /\bCrOS\b/.test(nav.userAgent || '');
}

function policyBlocks(doc) {
  const policy = doc && (doc.permissionsPolicy || doc.featurePolicy);
  if (!policy || typeof policy.allowsFeature !== 'function') return false;
  // allowsFeature() answers false for a feature the browser does not know, so
  // only trust it when the feature is listed as supported.
  if (typeof policy.features === 'function') {
    let known;
    try { known = policy.features(); } catch { return false; }
    if (!Array.isArray(known) || !known.includes('aria-notify')) return false;
  }
  try { return !policy.allowsFeature('aria-notify'); } catch { return false; }
}

// The policy that governs a call is the one of the document the element is
// in now. An element created in one frame and moved into another keeps its
// original realm's globals, so read the target's own document and window.
function envFor(target) {
  const doc = target.ownerDocument;
  return { document: doc, navigator: doc && doc.defaultView ? doc.defaultView.navigator : globalThis.navigator };
}

// True when the browser accepts `target.ariaNotify()` as far as can be
// checked. It cannot tell whether a screen reader will actually speak it.
// `env` exists for tests; components pass nothing.
export function canAriaNotify(target, env) {
  if (!target || typeof target.ariaNotify !== 'function' || !target.isConnected) return false;
  env = env || envFor(target);
  if (isChromeOS(env.navigator)) return false;
  if (policyBlocks(env.document)) return false;
  return true;
}

// Sends `message` with normal (polite) priority. Returns true when it went
// through ariaNotify, false when the caller must use its live region.
export function ariaNotifyPolite(target, message, env) {
  if (!message || !canAriaNotify(target, env)) return false;
  try {
    target.ariaNotify(message, { priority: 'normal' });
    return true;
  } catch {
    return false;
  }
}

// requestAnimationFrame of the window the element is shown in now. A frame
// callback queued on another window (the one that created the element) can be
// paused while that window is hidden, which would silence both channels.
export function viewOf(target) {
  const view = target && target.ownerDocument && target.ownerDocument.defaultView;
  return view && typeof view.requestAnimationFrame === 'function' ? view : globalThis;
}
