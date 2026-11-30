/*! Accesserty UI Kit v3.0.4 */
(function () {
  'use strict';

  // Random ids for elements inside a component's shadow root (label targets,
  // aria references). Each root is its own id scope, so collisions only matter
  // within one component; 32 random bits are plenty.
  function uid(prefix = '') {
    return prefix + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  }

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
  function canAriaNotify(target, env) {
    if (!target || typeof target.ariaNotify !== 'function' || !target.isConnected) return false;
    env = env || envFor(target);
    if (isChromeOS(env.navigator)) return false;
    if (policyBlocks(env.document)) return false;
    return true;
  }

  // Sends `message` with normal (polite) priority. Returns true when it went
  // through ariaNotify, false when the caller must use its live region.
  function ariaNotifyPolite(target, message, env) {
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
  function viewOf(target) {
    const view = target && target.ownerDocument && target.ownerDocument.defaultView;
    return view && typeof view.requestAnimationFrame === 'function' ? view : globalThis;
  }

  class AuCarousel extends HTMLElement {
    static get observedAttributes() {
      return [
        'data-live-template',
        'data-item-fallback',
        'data-dot-template',
        'data-text-prev',
        'data-text-next',
        'data-text-pagination',
        'data-text-instructions',
        'data-icon-prev',
        'data-icon-next',
        'aria-label',
        'aria-labelledby',
        'data-text-roledescription',
      ];
    }

    constructor() {
      super();
      this.attachShadow({ mode: 'open' });

      // Interactive state that must survive re-renders lives on the instance, so
      // the shell is built ONCE here and only the dots are rebuilt on slotchange
      // (per the UI Kit "build once, then patch" rule for stateful components).
      this._current = -1;
      this._slides = [];
      this._names = [];
      this._dots = [];
      this._settle = null;

      // A slide is "reachable" if it holds something focusable. Exclude disabled
      // controls and tabindex=-1 so interception lands on a real tab stop.
      this._FOCUSABLE =
        'a[href], button:not([disabled]), input:not([disabled]), ' +
        'select:not([disabled]), textarea:not([disabled]), ' +
        '[tabindex]:not([tabindex="-1"])';

      const style = document.createElement('style');
      style.textContent = `
      :host([hidden]:not([hidden="until-found" i])) { display: none; }
      :host {
        display: block;
        /* The carousel is its OWN container, so "slides per view" responds to
           the carousel's width, not the viewport. @container rules below target
           descendants, because a container can't style itself. Author-facing
           custom properties live here so slotted (light-DOM) slides inherit
           them — shadow-DOM variables would NOT reach slotted content. */
        container: au-carousel / inline-size;

        --au-carousel-gap: 1rem;
        --au-carousel-visible: 1;                 /* overridden by @container */

        --au-carousel-dot-target: 1.75rem;        /* >=24px focus/click target */
        --au-carousel-dot-size: 0.7rem;           /* visible dot diameter */
        --au-carousel-dot-color: oklch(0.62 0 0); /* >=3:1 on white (WCAG 1.4.11) */
        --au-carousel-dot-current-color: oklch(0.2 0 0);
        --au-carousel-dot-gap: 0.25rem;
        --au-carousel-dot-focus-shadow-width: 3px;
        --au-carousel-dot-focus-shadow-color: oklch(0.55 0.2 256); /* >=3:1 on white */

        --au-carousel-button-size: 2.75rem;       /* >=24px target */
        --au-carousel-button-bg: oklch(0.2 0 0);
        --au-carousel-button-text-color: oklch(0.99 0 0);
        --au-carousel-button-radius: 999px;
        --au-carousel-button-disabled-opacity: 0.6;
        --au-carousel-button-focus-shadow-width: 3px;
        --au-carousel-button-focus-shadow-color: oklch(0.55 0.2 256); /* >=3:1 on white */

        --au-carousel-controls-gap: 0.75rem;
      }


      /* ---- pagination: one real button per slide, named by its title ---- */
      .au-carousel-pagination {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        align-items: center;
        gap: var(--au-carousel-dot-gap);
        margin-block-end: 0.5rem;
      }
      .au-carousel-dot {
        display: inline-flex;
        inline-size: var(--au-carousel-dot-target);
        block-size: var(--au-carousel-dot-target);
        min-inline-size: 24px;
        min-block-size: 24px;
        flex-shrink: 0;
        padding: 0;
        border: none;
        background: transparent;
        cursor: pointer;
        /* draw the visible dot inside the larger hit area */
        background-image: radial-gradient(
          circle,
          var(--au-carousel-dot-color) 0 calc(var(--au-carousel-dot-size) / 2),
          transparent calc(var(--au-carousel-dot-size) / 2)
        );
      }
      .au-carousel-dot[aria-current="true"] {
        border: 2px solid var(--au-carousel-dot-current-color);
        border-radius: 999px;
        background-image: radial-gradient(
          circle,
          var(--au-carousel-dot-current-color) 0 calc(var(--au-carousel-dot-size) / 2),
          transparent calc(var(--au-carousel-dot-size) / 2)
        );
      }
      .au-carousel-dot:focus-visible {
        outline: none;
        border-radius: 999px;
        box-shadow: 0 0 0 var(--au-carousel-dot-focus-shadow-width) var(--au-carousel-dot-focus-shadow-color);
      }

      /* ---- the track: scroll-snap, DOM order = reading order ---- */
      .au-carousel-track {
        /* One slide's width, derived from slides-per-view; reused by the
           trailing spacer so the LAST slide can still scroll to the left edge.
           (Slides get their own flex-basis via ::slotted below, because slotted
           light-DOM content does not inherit this shadow-DOM variable.) */
        --au-carousel-slide-basis: calc(
          (100% - (var(--au-carousel-visible) - 1) * var(--au-carousel-gap))
          / var(--au-carousel-visible)
        );
        display: flex;
        gap: var(--au-carousel-gap);
        margin: 0;
        padding: 0;
        overflow-x: auto;
        scroll-snap-type: x mandatory;
        scroll-behavior: smooth;
        /* The host's container-type applies size/layout/style containment but
           NOT paint, so a slotted slide's off-screen width would otherwise leak
           into the document and give the PAGE a horizontal scrollbar. Paint
           containment clips the track's overflow to its own box (the intended
           scroll viewport) while keeping the internal scroll working. It sits on
           the track, not the host, so the dots' and buttons' focus rings — which
           live outside the track — are never clipped. */
        contain: paint;
      }
      @container au-carousel (min-width: 34rem) { .au-carousel-track { --au-carousel-visible: 2; } }
      @container au-carousel (min-width: 52rem) { .au-carousel-track { --au-carousel-visible: 3; } }
      @media (prefers-reduced-motion: reduce) {
        .au-carousel-track { scroll-behavior: auto; }
      }
      /* Trailing space so the last slide can snap to the left edge; without it
         you can't scroll past the end and the last few slides never become
         current. max(0px, …) guards the 1-per-view case (basis == 100%). */
      .au-carousel-track::after {
        content: "";
        flex: 0 0 max(0px, calc(100% - var(--au-carousel-slide-basis) - var(--au-carousel-gap)));
      }

      /* Slides are author-defined light-DOM content: the component only sizes
         and snaps them. Their visual design (cards, images, text) is the
         author's, styled from the light DOM. */
      ::slotted(*) {
        flex: 0 0 100%;
        min-inline-size: 0;
        scroll-snap-align: start;
      }
      @container au-carousel (min-width: 34rem) {
        ::slotted(*) { flex-basis: calc((100% - 1 * var(--au-carousel-gap)) / 2); }
      }
      @container au-carousel (min-width: 52rem) {
        ::slotted(*) { flex-basis: calc((100% - 2 * var(--au-carousel-gap)) / 3); }
      }

      /* ---- prev / next: real buttons after the content ---- */
      .au-carousel-controls {
        display: flex;
        justify-content: center;
        gap: var(--au-carousel-controls-gap);
        margin-block-start: 0.75rem;
      }
      .au-carousel-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        inline-size: var(--au-carousel-button-size);
        block-size: var(--au-carousel-button-size);
        min-inline-size: 24px;
        min-block-size: 24px;
        flex-shrink: 0;
        border: none;
        border-radius: var(--au-carousel-button-radius);
        background: var(--au-carousel-button-bg);
        color: var(--au-carousel-button-text-color);
        font-size: 1.25rem;
        line-height: 1;
        cursor: pointer;
      }
      .au-carousel-button[aria-disabled="true"] {
        opacity: var(--au-carousel-button-disabled-opacity);
        cursor: not-allowed;
      }
      .au-carousel-button:focus-visible {
        outline: none;
        box-shadow: 0 0 0 var(--au-carousel-button-focus-shadow-width) var(--au-carousel-button-focus-shadow-color);
      }
      @media (forced-colors: active) {
        .au-carousel-dot { background-image:none; border:1px solid ButtonText; border-radius:999px; }
        .au-carousel-dot[aria-current="true"] { background:Highlight; border:3px double ButtonText; }
        .au-carousel-button { border:1px solid ButtonText; }
        .au-carousel-button[aria-disabled="true"] { color:GrayText; opacity:1; }
        .au-carousel-dot:focus-visible,.au-carousel-button:focus-visible { outline:2px solid Highlight;outline-offset:2px;box-shadow:none; }
      }

      .au-carousel-live,
      .au-carousel-sr-hint {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        border: 0;
        overflow: hidden;
        clip: rect(0 0 0 0);
        clip-path: inset(50%);
        white-space: nowrap;
      }
    `;

      // ---- shell (built once) ----
      this._wrapper = document.createElement('div');
      this._wrapper.className = 'au-carousel';
      this._wrapper.tabIndex = -1;
      this._wrapper.setAttribute('role','group');

      // Pagination first: users learn how many slides exist before the content.
      this._pagination = document.createElement('div');
      this._pagination.className = 'au-carousel-pagination';
      this._pagination.setAttribute('role', 'group');

      // Visually-hidden usage hint, associated with the pagination group via
      // aria-describedby so a screen reader hears HOW to operate the dots. Kept
      // outside the pagination element so _rebuild()'s replaceChildren() can't
      // wipe it; the idref still resolves anywhere in this shadow root.
      this._hintId = uid('au-carousel-');
      this._hint = document.createElement('div');
      this._hint.className = 'au-carousel-sr-hint';
      this._hint.id = this._hintId;
      this._pagination.setAttribute('aria-describedby', this._hintId);

      // Track holds the single default <slot>; author blocks project in here.
      this._track = document.createElement('div');
      this._track.className = 'au-carousel-track';
      this._slot = document.createElement('slot');
      this._track.appendChild(this._slot);

      // Prev/next after the content, so tab order is dots -> content -> prev/next.
      this._controls = document.createElement('div');
      this._controls.className = 'au-carousel-controls';
      this._prevBtn = document.createElement('button');
      this._prevBtn.type = 'button';
      this._prevBtn.className = 'au-carousel-button';
      this._prevBtn.dataset.carouselPrev = '';
      // Visible glyph only (decorative) — the accessible name comes from the
      // aria-label, so a screen reader never reads this. Overridable via
      // data-icon-prev; applied in _applyText(). Default: single left angle quote.
      this._prevBtn.textContent = '‹';
      this._nextBtn = document.createElement('button');
      this._nextBtn.type = 'button';
      this._nextBtn.className = 'au-carousel-button';
      this._nextBtn.dataset.carouselNext = '';
      this._nextBtn.textContent = '›';
      this._controls.append(this._prevBtn, this._nextBtn);

      // Polite live region announces the current slide on change.
      this._live = document.createElement('div');
      this._live.className = 'au-carousel-live';
      this._live.setAttribute('aria-live', 'polite');
      this._live.setAttribute('aria-atomic', 'true');

      this._wrapper.append(this._pagination, this._track, this._controls, this._live, this._hint);
      this.shadowRoot.append(style, this._wrapper);

      // Bind handlers once so add/removeEventListener share the same references.
      this._onSlotChange = this._onSlotChange.bind(this);
      this._onPaginationKeydown = this._onPaginationKeydown.bind(this);
      this._onPrevKeydown = this._onPrevKeydown.bind(this);
      this._onPrevClick = () => { if (this._current > 0) this.slideTo(this._current - 1); };
      this._onNextClick = () => { if (this._current < this._maxIndex()) this.slideTo(this._current + 1); };
      this._onFocusIn = this._onFocusIn.bind(this);
      this._onScroll = this._onScroll.bind(this);
      this._onSettled = this._onSettled.bind(this);
      this._onUserScroll = () => { this._scrollTarget = null; };
      this._resizeObserver = new ResizeObserver(() => {
        if (this._current > this._maxIndex()) this.setCurrent(this._maxIndex());
        else this._apply();
      });
      // Watch the author's light-DOM slides for runtime title changes — a
      // framework locale switch that rewrites a slide's data-title or heading text
      // (with no host-attribute change) would otherwise leave the dot names stale.
      // Debounced so a burst of edits rebuilds once; the debounce also coalesces
      // the overlap with slotchange when slides are added or removed.
      this._contentObserver = new MutationObserver(() => {
        clearTimeout(this._contentTimer);
        this._contentTimer = setTimeout(() => {
          if (this.isConnected) this._rebuild();
        }, 100);
      });
    }

    connectedCallback() {
      let initial;
      if (Object.hasOwn(this,'current')) { initial=this.current;delete this.current; }
      this._applyText();
      this._slot.addEventListener('slotchange', this._onSlotChange);
      this._pagination.addEventListener('keydown', this._onPaginationKeydown);
      this._prevBtn.addEventListener('click', this._onPrevClick);
      this._nextBtn.addEventListener('click', this._onNextClick);
      this._prevBtn.addEventListener('keydown', this._onPrevKeydown);
      // Focus events on slotted (light-DOM) slides bubble to the host, so listen
      // here rather than on the shadow track.
      this.addEventListener('focusin', this._onFocusIn);
      this._track.addEventListener('scroll', this._onScroll, { passive: true });
      for (const type of ['pointerdown', 'wheel', 'touchstart']) this._track.addEventListener(type, this._onUserScroll, { passive: true });
      this._resizeObserver.observe(this);
      this._contentObserver.observe(this, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['data-title'],
      });
      this._rebuild();
      // A current set before the upgrade is the starting position, not a move:
      // jump there. Safari can drop a smooth scroll started during page load,
      // which left the dots on the new slide and the track on the first.
      if (initial !== undefined) {
        this._scrollToIndex(this._normalizeIndex(initial),'instant');
        this.setCurrent(initial);
      }
      this._observeLabelRoot();
    }

    disconnectedCallback() {
      this._cancelAnnouncement();
      this._slot.removeEventListener('slotchange', this._onSlotChange);
      this._pagination.removeEventListener('keydown', this._onPaginationKeydown);
      this._prevBtn.removeEventListener('click', this._onPrevClick);
      this._nextBtn.removeEventListener('click', this._onNextClick);
      this._prevBtn.removeEventListener('keydown', this._onPrevKeydown);
      this.removeEventListener('focusin', this._onFocusIn);
      this._track.removeEventListener('scroll', this._onScroll);
      for (const type of ['pointerdown', 'wheel', 'touchstart']) this._track.removeEventListener(type, this._onUserScroll);
      this._resizeObserver.disconnect();
      this._contentObserver.disconnect();
      this._labelObserver?.disconnect();
      clearTimeout(this._settle);
      clearTimeout(this._contentTimer);
    }

    attributeChangedCallback(name) {
      if (!this.isConnected) return;
      this._applyText();
      // Names/announcements depend on templates; rebuild dots so labels refresh.
      this._rebuild();
      if(name==='aria-labelledby') this._observeLabelRoot();
    }

    _observeLabelRoot() {
      this._labelObserver?.disconnect();
      if(!this.getAttribute('aria-labelledby')?.trim()) return;
      this._labelObserver ??= new MutationObserver(()=>this._applyName());
      this._labelObserver.observe(this.getRootNode(),{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['id','aria-label']});
      this._applyName();
    }

    _applyName() {
      const root=this.getRootNode();
      const labels=(this.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean).map(id=>root.getElementById?.(id)).filter(el=>el&&el!==this);
      const fallback=this.getAttribute('aria-label') || 'Carousel';
      if('ariaLabelledByElements' in this._wrapper){this._wrapper.ariaLabelledByElements=labels;this._wrapper.setAttribute('aria-label',fallback);}
      else this._wrapper.setAttribute('aria-label',labels.map(el=>el.getAttribute('aria-label') || el.textContent).join(' ').trim() || fallback);
      this._wrapper.setAttribute('aria-roledescription',this.getAttribute('data-text-roledescription') || 'carousel');
    }

    // ---- i18n text (aria-labels + templates) ----
    _applyText() {
      this._applyName();
      this._prevBtn.setAttribute('aria-label', this.getAttribute('data-text-prev') || 'Previous slide');
      this._nextBtn.setAttribute('aria-label', this.getAttribute('data-text-next') || 'Next slide');
      // Decorative glyphs (screen readers use the aria-labels above). Authors can
      // swap them — a different character, an icon-font glyph, or the flipped
      // chevrons for a right-to-left layout. Set as text, never markup.
      this._prevBtn.textContent = this.getAttribute('data-icon-prev') || '‹';
      this._nextBtn.textContent = this.getAttribute('data-icon-next') || '›';
      this._pagination.setAttribute('aria-label', this.getAttribute('data-text-pagination') || 'Choose a slide');
      this._hint.textContent =
        this.getAttribute('data-text-instructions') ||
        'Use the arrow keys to move between slides.';
    }

    _fill(tpl, name, i) {
      return tpl
        .replaceAll('{title}', name)
        .replaceAll('{current}', String(i + 1))
        .replaceAll('{total}', String(this._slides.length));
    }

    // Resolve a slide's human title: explicit data-title -> its heading ->
    // positional fallback. `real` marks whether a genuine title/heading was found
    // (vs the positional fallback), so the dot label can add "{current} of
    // {total}" to real titles without doubling it onto an already-positional
    // fallback. The plain title is what the live region and au-slide-change event
    // use for {title}.
    _resolveName(el, i) {
      if (el.dataset && el.dataset.title) return { name: el.dataset.title, real: true };
      const h = el.querySelector && el.querySelector('h1, h2, h3, h4, h5, h6');
      if (h && h.textContent.trim()) return { name: h.textContent.trim(), real: true };
      const fallback = this.getAttribute('data-item-fallback') || 'Item {current} of {total}';
      // Only warn once the element is really unnamed — helps authors add a title
      // without hard-requiring one.
      console.warn(
        `[au-carousel] slide ${i + 1} has no data-title or heading; using a ` +
          `positional label. Add one for a clearer screen-reader name.`
      );
      return { name: this._fill(fallback, '', i), real: false };
    }

    // ---- (re)build the dots from the slotted slides ----
    _rebuild() {
      const oldSlides = this._slides;
      const selected = oldSlides[this._current];
      const focusedDot = this._dots.indexOf(this.shadowRoot.activeElement);
      const focusedSlide = oldSlides[focusedDot];
      const oldDots = new Map(oldSlides.map((slide,i)=>[slide,this._dots[i]]));
      this._slides = this._slot.assignedElements();
      const total = this._slides.length;
      const resolved = this._slides.map((el, i) => this._resolveName(el, i));
      // Plain titles for the live region / event; position-bearing labels for the
      // dots so each dot announces "{title}, {current} of {total}".
      this._names = resolved.map((r) => r.name);
      this._realNames = resolved.map((r) => r.real);
      const dotTemplate = this.getAttribute('data-dot-template') || '{title}, {current} of {total}';
      this._dotLabels = resolved.map((r, i) => (r.real ? this._fill(dotTemplate, r.name, i) : r.name));

      // Identity belongs to the consumer's actual slide node, not its old index.
      // Translation patches existing dots; moves retain their listeners/focus.
      this._dots = this._dotLabels.map((label, i) => {
        const slide = this._slides[i];
        let b = oldDots.get(slide);
        if (!b) {
          b = document.createElement('button');
          b.type = 'button';b.className = 'au-carousel-dot';b.tabIndex=-1;
          b.addEventListener('click', () => {
            const index=this._slides.indexOf(slide);
            if (index < 0) return;
            this._setRoving(index);this.slideTo(index);
          });
        }
        b.setAttribute('aria-label', label);
        if (this._pagination.children[i] !== b) this._pagination.insertBefore(b,this._pagination.children[i] || null);
        return b;
      });
      for (const dot of oldDots.values()) if (!this._dots.includes(dot)) dot.remove();

      if (!total) {
        this._current = -1;
        this._cancelAnnouncement();this._apply();
        if (focusedDot >= 0) this._wrapper.focus({preventScroll:true});
        return;
      }
      // Re-anchor current within the new range (0 on first build). Update the
      // shell directly rather than via setCurrent() so a rebuild never fires the
      // live region or a au-slide-change event — those belong to user navigation.
      const retained = this._slides.indexOf(selected);
      this._current = retained >= 0 ? retained : this._normalizeIndex(this._current);
      this._apply();
      if (focusedDot >= 0) {
        const retainedFocus = this._slides.indexOf(focusedSlide);
        const index = retainedFocus >= 0 ? retainedFocus : this._current;
        this._setRoving(index);this._dots[index].focus({preventScroll:true});
      }
      if (oldSlides.length !== total || oldSlides.some((slide,i)=>slide!==this._slides[i])) this._scrollToIndex(this._current,'instant');
    }

    /**
     * Re-read the slotted slides and rebuild the dots. Call this after changing a
     * slide's data-title or heading text when an immediate refresh is needed.
     * The content observer also refreshes those edits after its debounce.
     */
    refresh() {
      this._rebuild();
    }

    // How many slides show at once (from the @container rules).
    visibleCount() {
      const raw = parseInt(getComputedStyle(this._track).getPropertyValue('--au-carousel-visible'), 10);
      return Math.max(1, raw || 1);
    }

    // The trailing spacer lets ANY slide scroll to the left edge, so prev/next and
    // the current dot can reach the very last slide.
    _maxIndex() {
      return Math.max(0, this._slides.length - 1);
    }

    // Roving tabindex: exactly ONE dot is ever a tab stop.
    _setRoving(i) {
      const idx = Math.max(0, Math.min(this._slides.length - 1, i));
      this._dots.forEach((d, j) => {
        d.tabIndex = j === idx ? 0 : -1;
      });
    }

    _firstFocusable(i) {
      const el = this._slides[i];
      if (!el) return null;
      return [el,...el.querySelectorAll(this._FOCUSABLE)].find(node=>{
        if(node.tabIndex < 0 || node.matches(':disabled') || !node.getClientRects().length) return false;
        for(let parent=node;parent;parent=parent.assignedSlot || parent.parentNode || parent.host){
          if(parent instanceof Element && (parent.hasAttribute('inert') || getComputedStyle(parent).visibility==='hidden')) return false;
        }
        return true;
      }) || null;
    }

    _apply() {
      // Every slide stays a normal tab stop AND readable (no inert / no tabindex
      // removal), so a keyboard or screen-reader user can move through ALL slides
      // both ways — the carousel scrolls to follow focus. Landing on the CURRENT
      // slide when entering from a control is done by interception, not by taking
      // other slides out of the tab order.
      this._dots.forEach((d, j) => {
        d.setAttribute('aria-current', j === this._current ? 'true' : 'false');
      });
      // Keep boundary controls focusable so reaching the end does not discard focus.
      this._prevBtn.disabled = this._slides.length === 0;
      this._nextBtn.disabled = this._slides.length === 0;
      this._prevBtn.setAttribute('aria-disabled',String(this._current <= 0));
      this._nextBtn.setAttribute('aria-disabled',String(!this._slides.length || this._current >= this._maxIndex()));
      // Keep the tab stop on the current dot only when focus is OUTSIDE the dot
      // group; while the user is arrowing inside it, leave their focus alone.
      if (!this._pagination.contains(this.shadowRoot.activeElement)) {
        this._setRoving(this._current);
      }
    }

    setCurrent(i) {
      if (!this._slides.length) { this._current=-1;this._apply();return; }
      const idx = this._normalizeIndex(i);
      const changed = idx !== this._current;
      this._current = idx;
      this._apply();
      if (changed && this._slides.length) {
        // A focused dot already announces its own "{title}, {current} of {total}"
        // name, so skip the live region then to avoid a double announcement. It
        // still fires for prev/next, swipe/scroll and programmatic changes.
        if (!this._pagination.contains(this.shadowRoot.activeElement)) {
          this._queueAnnouncement();
        } else {
          this._cancelAnnouncement();
        }
        this.dispatchEvent(
          new CustomEvent('au-slide-change', {
            bubbles: true,
            composed: true,
            detail: { index: idx, total: this._slides.length, title: this._names[idx] },
          })
        );
      }
    }

    // ariaNotify first, the polite live region as fallback (core/announce.js).
    // Changes within one frame speak once, for the slide current at that frame.
    // The frame re-checks the state, so a slide that was emptied, a dot that
    // took focus (it names itself) or a disconnect in between stays silent.
    _queueAnnouncement() {
      this._live.textContent = '';
      if (this._announceFrame) return;
      this._announceView = viewOf(this);
      this._announceFrame = this._announceView.requestAnimationFrame(() => {
        this._announceFrame = 0;
        const idx = this._current;
        if (!this.isConnected || idx < 0 || !this._slides[idx]) return;
        if (this._pagination.contains(this.shadowRoot.activeElement)) return;
        const tpl = this.getAttribute('data-live-template') || '{title}, item {current} of {total}';
        // A positional fallback name already says where the slide is.
        const text = this._realNames[idx] ? this._fill(tpl, this._names[idx], idx) : this._names[idx];
        if (text && !ariaNotifyPolite(this._wrapper, text)) this._live.textContent = text;
      });
    }

    _cancelAnnouncement() {
      if (this._announceFrame) this._announceView.cancelAnimationFrame(this._announceFrame);
      this._announceFrame = 0;
      this._live.textContent = '';
    }

    slideTo(i) {
      if (!this._slides.length) return;
      const idx = this._normalizeIndex(i);
      const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
      this._scrollToIndex(idx,behavior);
      this.setCurrent(idx);
    }

    _normalizeIndex(value) {
      const number = typeof value==='number' || typeof value==='string' ? Number(value) : NaN;
      return Math.max(0,Math.min(this._maxIndex(),Number.isFinite(number) ? Math.trunc(number) : 0));
    }

    _startDistance(slide) {
      const rect=this._track.getBoundingClientRect(),item=slide.getBoundingClientRect();
      return getComputedStyle(this._track).direction==='rtl'
        ? item.right-(rect.left+this._track.clientLeft+this._track.clientWidth)
        : item.left-(rect.left+this._track.clientLeft);
    }

    _scrollToIndex(index,behavior) {
      if(!this._slides[index]) return;
      // Remember where a smooth scroll is heading; see _onSettled.
      this._scrollTarget = behavior==='smooth' ? this._slides[index] : null;
      this._scrollTargetSince = performance.now();
      this._track.scrollTo({left:this._track.scrollLeft+this._startDistance(this._slides[index]),behavior});
    }

    // ---- event handlers ----
    _onSlotChange() {
      this._rebuild();
    }

    _onPaginationKeydown(e) {
      // Safari's full keyboard traversal uses Option+Tab when plain Tab skips
      // controls. Allow that native traversal chord, but leave other shortcuts alone.
      if(e.ctrlKey || (e.altKey && e.key!=='Tab') || e.metaKey || e.isComposing) return;
      const idx = this._dots.indexOf(this.shadowRoot.activeElement);
      if (idx < 0) return;
      // Tab forward out of the dots enters the content at the CURRENT slide.
      if (e.key === 'Tab' && !e.shiftKey) {
        const target = this._firstFocusable(this._current);
        if (target) {
          e.preventDefault();
          target.focus();
        }
        return;
      }
      const last = this._slides.length - 1;
      let to = null;
      const rtl=getComputedStyle(this._track).direction==='rtl';
      if (e.key === (rtl?'ArrowLeft':'ArrowRight') || e.key === 'ArrowDown') to = Math.min(last, idx + 1);
      else if (e.key === (rtl?'ArrowRight':'ArrowLeft') || e.key === 'ArrowUp') to = Math.max(0, idx - 1);
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = last;
      if (to === null) return;
      e.preventDefault();
      this._setRoving(to);
      this._dots[to].focus();
      this.slideTo(to);
    }

    _onPrevKeydown(e) {
      if(e.ctrlKey || (e.altKey && e.key!=='Tab') || e.metaKey || e.isComposing) return;
      // Shift+Tab back from the prev button (buttons sit after the content) should
      // enter the content at the CURRENT slide, not the last visible one.
      if (e.key !== 'Tab' || !e.shiftKey) return;
      const target = this._firstFocusable(this._current);
      if (target) {
        e.preventDefault();
        target.focus();
      }
    }

    _onFocusIn(e) {
      // Tab / Shift+Tab through slide content: if focus lands on a slide that is
      // off-screen, scroll it into view (a visible slide is left where it is).
      const li = this._slides.find(s=>e.composedPath().includes(s));
      if (!li) return;
      const i = this._slides.indexOf(li);
      if (i < this._current || i >= this._current + this.visibleCount()) this.slideTo(i);
    }

    _onScroll() {
      clearTimeout(this._settle);
      this._settle = setTimeout(this._onSettled, 120);
    }

    // Current = the left-most slide in view, read from the scroll position when
    // scrolling settles (deterministic for N-per-view; no mid-scroll chatter).
    _onSettled() {
      if (this._slides.length < 1) return;
      // A smooth scroll can pause for more than the settle delay on a busy
      // machine. Until it reaches its slide (or a second has passed), it is still
      // on its way: report nothing rather than a slide it only passed.
      const target = this._scrollTarget;
      if (target) {
        const arrived = !this._slides.includes(target) || Math.abs(this._startDistance(target)) < 2;
        if (!arrived && performance.now() - this._scrollTargetSince < 1000) {
          clearTimeout(this._settle);
          this._settle = setTimeout(this._onSettled, 120);
          return;
        }
        this._scrollTarget = null;
      }
      let nearest=0,distance=Infinity;
      this._slides.forEach((slide,i)=>{
        const delta=Math.abs(this._startDistance(slide));
        if(delta<distance){distance=delta;nearest=i;}
      });
      this.setCurrent(nearest);
    }

    // ---- public properties ----
    get current() {
      return this._current;
    }
    set current(val) {
      this.slideTo(val);
    }

  }

  if (typeof customElements !== 'undefined' && !customElements.get('au-carousel')) {
    customElements.define('au-carousel', AuCarousel);
  }

})();
