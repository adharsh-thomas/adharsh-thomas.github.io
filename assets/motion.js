import {
  AnimationClip,
  AnimationMixer,
  InterpolateLinear,
  LoopOnce,
  MathUtils,
  NumberKeyframeTrack,
  Object3D,
  Timer
} from '../vendor/three-0.180.0/three.core.min.js';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const DESKTOP_BREAKPOINT = 700;
const MAX_DELTA_SECONDS = 0.05;
const EPSILON = 0.0008;

const easeOutCubic = (t) => 1 - Math.pow(1 - MathUtils.clamp(t, 0, 1), 3);

function buildEaseTrack(name, start, duration, from, to, samples = 17) {
  const times = [];
  const values = [];
  if (start > 0) {
    times.push(0);
    values.push(from);
  }
  for (let i = 0; i < samples; i++) {
    const u = i / (samples - 1);
    times.push(start + u * duration);
    values.push(MathUtils.lerp(from, to, easeOutCubic(u)));
  }
  return new NumberKeyframeTrack(name, times, values, InterpolateLinear);
}

function splitTextToChars(el, wordClass, charClass) {
  const originalText = el.textContent.trim();
  const visual = document.createElement('span');
  visual.className = 'greeting-visual';
  visual.setAttribute('aria-hidden', 'true');
  const chars = [];
  const words = originalText.split(/\s+/);

  words.forEach((word, wordIdx) => {
    const wordSpan = document.createElement('span');
    wordSpan.className = wordClass;
    for (const ch of word) {
      const charSpan = document.createElement('span');
      charSpan.className = charClass;
      charSpan.textContent = ch;
      wordSpan.append(charSpan);
      chars.push(charSpan);
    }
    visual.append(wordSpan);
    if (wordIdx < words.length - 1) {
      visual.append(' ');
    }
  });

  el.setAttribute('aria-label', originalText);
  el.replaceChildren(visual);
  return { originalText, chars };
}

function splitAboutLetters(el) {
  const originalText = el.textContent.trim();
  const visual = document.createElement('span');
  visual.setAttribute('aria-hidden', 'true');
  const letters = [];

  const words = originalText.split(' ');
  words.forEach((word, wordIdx) => {
    const token = document.createElement('span');
    token.style.whiteSpace = 'nowrap';
    for (const ch of word) {
      const letter = document.createElement('span');
      letter.textContent = ch;
      token.append(letter);
      letters.push(letter);
    }
    visual.append(token);
    if (wordIdx < words.length - 1) {
      visual.append(' ');
    }
  });

  el.setAttribute('aria-label', originalText);
  el.replaceChildren(visual);
  return { originalText, letters, opacities: new Float32Array(letters.length).fill(-1) };
}

function setToggleButtonUI(button, paused) {
  button.setAttribute('aria-pressed', paused ? 'true' : 'false');
  const label = button.querySelector('span');
  if (label) {
    label.textContent = paused ? 'Resume motion' : 'Pause motion';
  }
  const svg = button.querySelector('svg');
  if (svg) {
    svg.innerHTML = paused
      ? '<polygon points="2,1.5 8.5,5 2,8.5" fill="currentColor"/>'
      : '<rect x="1.5" y="1.5" width="2.5" height="7" fill="currentColor"/><rect x="6" y="1.5" width="2.5" height="7" fill="currentColor"/>';
  }
}

class PortfolioMotionController {
  constructor() {
    this.motionQuery = matchMedia(REDUCED_MOTION_QUERY);
    this.timer = new Timer();
    this.timer.connect(document);

    this.marquee = document.querySelector('.marquee');
    this.tracks = [...document.querySelectorAll('.marquee .track')];
    this.toggleButton = document.getElementById('motion-toggle');
    this.about = document.querySelector('.intro');
    this.aboutSection = document.querySelector('.about');
    this.aboutMarks = [...document.querySelectorAll('.about-mark')];
    this.cardSlots = [...document.querySelectorAll('.stack-slot')];
    this.greeting = document.getElementById('greeting');
    this.heroNavLinks = [...document.querySelectorAll('.hero .nav a')];
    this.heroEyebrow = document.querySelector('.hero-title .eyebrow');
    this.heroBottomItems = [...document.querySelectorAll('.hero-bottom > *')];

    this.originalGreetingText = this.greeting ? this.greeting.textContent.trim() : '';
    this.originalAboutText = this.about ? this.about.textContent.trim() : '';
    this.originalTrackNodes = this.tracks.map((track) =>
      [...track.children].map((node) => node.cloneNode(true))
    );

    this.rafId = 0;
    this.active = false;
    this.userPaused = false;
    this.hasPlayedHero = false;
    this.heroActive = false;
    this.heroMixer = null;
    this.heroBindings = [];
    this.heroDuration = 0;
    this.heroElapsed = 0;

    this.marqueeVisible = true;
    this.marqueeStates = [];
    this.lastScrollY = window.scrollY;
    this.scrollVelocity = 0;
    this.scrollBoost = 0;
    const shouldCheckPendingReveals =
      this.scrollDirty && this.revealStates.some((s) => !s.triggered && !s.done);
    const pendingRevealRects = shouldCheckPendingReveals
      ? this.revealStates.map((s) =>
          !s.triggered && !s.done ? s.el.getBoundingClientRect() : null
        )
      : null;

    this.scrollDirty = false;
    this.lastScrollEventTime = 0;

    this.aboutData = null;
    this.aboutVisible = false;
    this.aboutProgress = 0;
    this.aboutDamping = false;
    this.markOffsets = this.aboutMarks.map((_, i) => (i % 2 === 0 ? -12 : 12));

    this.cardStates = this.cardSlots.map((slot) => ({
      slot,
      card: slot.firstElementChild,
      p: 0,
      damping: false
    }));
    this.workSection = document.querySelector('.work');
    this.workVisible = false;

    this.revealStates = [];
    this.activeReveals = new Set();
    this.revealObserver = null;
    this.sectionObserver = null;
    this.resizeObserver = null;
    this.resizeTimer = 0;

    this.boundLoop = this.loop.bind(this);
    this.boundScroll = this.onScroll.bind(this);
    this.boundResize = this.onResize.bind(this);
    this.boundVisibility = this.onVisibilityChange.bind(this);
    this.boundMotionChange = this.onMotionPreferenceChange.bind(this);
    this.boundToggle = this.onToggleClick.bind(this);

    this.motionQuery.addEventListener('change', this.boundMotionChange);
    if (this.toggleButton) {
      this.toggleButton.addEventListener('click', this.boundToggle);
    }

    if (!this.motionQuery.matches) {
      this.enable();
    } else {
      this.disable();
    }
  }

  enable() {
    if (this.active) return;
    this.active = true;
    this.lastScrollY = window.scrollY;
    this.scrollVelocity = 0;
    this.scrollBoost = 0;

    if (this.toggleButton) {
      this.toggleButton.hidden = false;
      setToggleButtonUI(this.toggleButton, this.userPaused);
    }

    this.setupAbout();
    this.setupMarquee();
    this.setupReveals();
    this.setupObservers();

    if (!this.hasPlayedHero) {
      this.setupHeroAnimation();
    }

    addEventListener('scroll', this.boundScroll, { passive: true });
    addEventListener('resize', this.boundResize, { passive: true });
    addEventListener('orientationchange', this.boundResize, { passive: true });
    document.addEventListener('visibilitychange', this.boundVisibility);

    this.timer.reset();
    this.scrollDirty = true;
    this.wake();
  }

  disable() {
    this.stopLoop();
    this.active = false;
    this.heroActive = false;

    removeEventListener('scroll', this.boundScroll);
    removeEventListener('resize', this.boundResize);
    removeEventListener('orientationchange', this.boundResize);
    document.removeEventListener('visibilitychange', this.boundVisibility);

    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = 0;
    }

    if (this.revealObserver) {
      this.revealObserver.disconnect();
      this.revealObserver = null;
    }
    if (this.sectionObserver) {
      this.sectionObserver.disconnect();
      this.sectionObserver = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.toggleButton) {
      this.toggleButton.hidden = true;
    }

    this.cleanupHero();
    this.cleanupMarquee();
    this.cleanupAbout();
    this.cleanupCards();
    this.cleanupReveals();
  }

  setupHeroAnimation() {
    this.hasPlayedHero = true;
    const root = new Object3D();
    const tracks = [];
    this.heroBindings = [];
    let maxEnd = 0;

    const register = (element, start, duration, fromY, key) => {
      if (!element) return;
      const node = new Object3D();
      node.name = key;
      root.add(node);
      tracks.push(buildEaseTrack(`${key}.position[y]`, start, duration, fromY, 0));
      tracks.push(buildEaseTrack(`${key}.scale[x]`, start, duration, 0, 1));
      this.heroBindings.push({ element, node, start, duration, settled: false });
      maxEnd = Math.max(maxEnd, start + duration);
      element.style.transform = `translate3d(0,${fromY}px,0)`;
      element.style.opacity = '0';
    };

    this.heroNavLinks.forEach((link, idx) => {
      register(link, idx * 0.045, 0.56, 12, `heroNav${idx}`);
    });

    register(this.heroEyebrow, 0.05, 0.58, 14, 'heroEyebrow');

    if (this.greeting && this.originalGreetingText) {
      const split = splitTextToChars(this.greeting, 'greeting-word', 'greeting-char');
      split.chars.forEach((charEl, idx) => {
        const start = 0.09 + idx * 0.036;
        register(charEl, start, 0.62, 26, `heroChar${idx}`);
      });
    }

    this.heroBottomItems.forEach((item, idx) => {
      register(item, 0.32 + idx * 0.09, 0.62, 16, `heroBottom${idx}`);
    });

    if (tracks.length === 0) return;

    this.heroDuration = maxEnd;
    this.heroElapsed = 0;
    this.heroMixer = new AnimationMixer(root);
    const clip = new AnimationClip('portfolioHeroEntrance', maxEnd, tracks);
    const action = this.heroMixer.clipAction(clip);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    this.heroMixer.update(0);
    this.heroActive = true;
  }

  updateHero(dt) {
    if (!this.heroActive || !this.heroMixer) return;
    this.heroElapsed += dt;
    this.heroMixer.update(dt);

    for (const binding of this.heroBindings) {
      if (binding.settled) continue;
      if (this.heroElapsed >= binding.start + binding.duration) {
        binding.element.style.transform = '';
        binding.element.style.opacity = '';
        binding.element.style.willChange = 'auto';
        binding.settled = true;
      } else {
        const y = Math.max(0, binding.node.position.y);
        const op = MathUtils.clamp(binding.node.scale.x, 0, 1);
        binding.element.style.transform = `translate3d(0,${y.toFixed(2)}px,0)`;
        binding.element.style.opacity = op.toFixed(3);
      }
    }

    if (this.heroElapsed >= this.heroDuration) {
      this.finalizeHero();
    }
  }

  finalizeHero() {
    this.heroActive = false;
    if (this.heroMixer) {
      this.heroMixer.stopAllAction();
      this.heroMixer = null;
    }
    for (const binding of this.heroBindings) {
      binding.element.style.transform = '';
      binding.element.style.opacity = '';
      binding.element.style.willChange = 'auto';
    }
    this.heroBindings = [];
    if (this.greeting) {
      for (const ch of this.greeting.querySelectorAll('.greeting-char')) {
        ch.classList.add('is-settled');
      }
    }
  }

  cleanupHero() {
    if (this.heroMixer) {
      this.heroMixer.stopAllAction();
      this.heroMixer = null;
    }
    for (const link of this.heroNavLinks) {
      link.style.transform = '';
      link.style.opacity = '';
      link.style.willChange = '';
    }
    if (this.heroEyebrow) {
      this.heroEyebrow.style.transform = '';
      this.heroEyebrow.style.opacity = '';
      this.heroEyebrow.style.willChange = '';
    }
    for (const item of this.heroBottomItems) {
      item.style.transform = '';
      item.style.opacity = '';
      item.style.willChange = '';
    }
    if (this.greeting && this.originalGreetingText) {
      this.greeting.textContent = this.originalGreetingText;
      this.greeting.removeAttribute('aria-label');
    }
    this.heroBindings = [];
    this.heroActive = false;
  }

  setupMarquee() {
    if (!this.marquee || this.tracks.length === 0) return;
    this.marquee.classList.add('motion-active');
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;

    this.marqueeStates = this.tracks.map((track, idx) => {
      const originals = this.originalTrackNodes[idx];
      const baseCount = Math.min(4, originals.length);
      const templates = originals.slice(0, baseCount);
      const direction = Number(track.dataset.direction) >= 0 ? 1 : -1;
      const initialCrop = direction > 0 ? vw * 0.18 : vw * 0.21;
      const state = {
        track,
        templates,
        direction,
        cycleWidth: 0,
        copies: 0,
        phase: 0,
        normalizedPhase: 0,
        initialized: false,
        initialCrop
      };
      this.measureAndPopulateTrack(state, vw);
      return state;
    });

    this.applyMarqueeTransforms();
  }

  measureAndPopulateTrack(state, vw) {
    const { track, templates } = state;
    const baseCount = templates.length;
    if (baseCount === 0) return;

    // Ensure at least baseCount + 1 elements exist to measure exact cycle stride (including gap)
    const minProbe = baseCount + 1;
    if (track.children.length < minProbe) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < minProbe; i++) {
        const clone = templates[i % baseCount].cloneNode(true);
        if (i >= baseCount) clone.dataset.clone = 'true';
        frag.append(clone);
      }
      track.replaceChildren(frag);
    }

    const firstRect = track.children[0].getBoundingClientRect();
    const nextCycleRect = track.children[baseCount].getBoundingClientRect();
    let cycleWidth = nextCycleRect.left - firstRect.left;

    if (!Number.isFinite(cycleWidth) || cycleWidth <= 0) {
      const gap = parseFloat(getComputedStyle(track).columnGap || getComputedStyle(track).gap) || 12;
      let sum = 0;
      for (let i = 0; i < baseCount; i++) {
        sum += track.children[i].getBoundingClientRect().width;
      }
      cycleWidth = sum + baseCount * gap;
    }

    const copies = Math.max(2, Math.ceil(vw / cycleWidth) + 2);
    const desiredCount = copies * baseCount;

    if (track.children.length !== desiredCount) {
      const frag = document.createDocumentFragment();
      for (let c = 0; c < copies; c++) {
        for (let i = 0; i < baseCount; i++) {
          const clone = templates[i].cloneNode(true);
          if (c > 0) clone.dataset.clone = 'true';
          frag.append(clone);
        }
      }
      track.replaceChildren(frag);
    }

    state.cycleWidth = cycleWidth;
    state.copies = copies;

    if (!state.initialized) {
      const crop = Math.min(state.initialCrop, cycleWidth * 0.48);
      state.phase = MathUtils.euclideanModulo(cycleWidth - crop, cycleWidth);
      state.normalizedPhase = state.phase / cycleWidth;
      state.initialized = true;
    } else {
      state.phase = MathUtils.euclideanModulo(state.normalizedPhase * cycleWidth, cycleWidth);
    }
  }

  remeasureMarquee() {
    if (!this.active || this.marqueeStates.length === 0) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    for (const state of this.marqueeStates) {
      this.measureAndPopulateTrack(state, vw);
    }
    this.applyMarqueeTransforms();
  }

  applyMarqueeTransforms() {
    for (const state of this.marqueeStates) {
      if (state.cycleWidth <= 0) continue;
      // phase is always in [0, cycleWidth), so translateX is strictly in [-cycleWidth, 0).
      const x = state.phase - state.cycleWidth;
      state.track.style.transform = `translate3d(${x.toFixed(2)}px,0,0)`;
      state.track.style.willChange = this.userPaused ? 'auto' : 'transform';
    }
  }

  cleanupMarquee() {
    if (this.marquee) {
      this.marquee.classList.remove('motion-active');
    }
    this.tracks.forEach((track, idx) => {
      const frag = document.createDocumentFragment();
      this.originalTrackNodes[idx].forEach((node) => frag.append(node.cloneNode(true)));
      track.replaceChildren(frag);
      track.style.transform = '';
      track.style.willChange = '';
    });
    this.marqueeStates = [];
  }

  setupAbout() {
    if (!this.about || !this.originalAboutText) return;
    this.aboutData = splitAboutLetters(this.about);
    this.aboutProgress = 0;
    this.updateAboutDOM(0);
  }

  updateAboutDOM(progress) {
    if (!this.aboutData) return;
    const { letters, opacities } = this.aboutData;
    const count = letters.length;
    for (let i = 0; i < count; i++) {
      const local = MathUtils.clamp((progress - (i / count) * 0.69) * 3.7, 0, 1);
      const next = 0.47 + 0.53 * local;
      if (
        Math.abs(next - opacities[i]) > 0.008 ||
        (next === 0.47 && opacities[i] !== 0.47) ||
        (next === 1 && opacities[i] !== 1)
      ) {
        letters[i].style.opacity = next.toFixed(3);
        opacities[i] = next;
      }
    }
  }

  cleanupAbout() {
    if (this.about && this.originalAboutText) {
      this.about.textContent = this.originalAboutText;
      this.about.removeAttribute('aria-label');
    }
    this.aboutMarks.forEach((mark) => {
      mark.style.translate = '';
    });
    this.aboutData = null;
    this.aboutDamping = false;
  }

  cleanupCards() {
    for (const state of this.cardStates) {
      state.p = 0;
      state.damping = false;
      if (state.card) {
        state.card.style.transform = '';
        state.card.style.willChange = '';
      }
    }
  }

  setupReveals() {
    const groups = [
      { nodes: document.querySelectorAll('#about .eyebrow, #about-title, #about .pill'), step: 0.06 },
      { nodes: document.querySelectorAll('#g3 .section-lead > *'), step: 0.06 },
      { nodes: document.querySelectorAll('#g3 .focus-list li'), step: 0.075 },
      { nodes: document.querySelectorAll('#research .section-lead > *'), step: 0.06 },
      { nodes: document.querySelectorAll('#contact > *'), step: 0.06 }
    ];

    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    this.revealStates = [];
    this.activeReveals.clear();

    for (const group of groups) {
      [...group.nodes].forEach((el, idx) => {
        const rect = el.getBoundingClientRect();
        if (rect.top <= vh * 0.96) {
          // Already visible or above viewport: never hide or delay
          return;
        }
        const delay = Math.min(idx * group.step, 0.24);
        const state = {
          el,
          delay,
          elapsed: 0,
          duration: 0.64,
          triggered: false,
          done: false
        };
        el.style.opacity = '0';
        el.style.transform = 'translate3d(0,22px,0)';
        this.revealStates.push(state);
      });
    }
  }

  cleanupReveals() {
    for (const state of this.revealStates) {
      state.el.style.opacity = '';
      state.el.style.transform = '';
      state.el.style.willChange = '';
    }
    this.revealStates = [];
    this.activeReveals.clear();
  }

  setupObservers() {
    if ('IntersectionObserver' in window) {
      this.sectionObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.target === this.marquee) {
              this.marqueeVisible = entry.isIntersecting;
            } else if (entry.target === this.aboutSection) {
              this.aboutVisible = entry.isIntersecting;
            } else if (entry.target === this.workSection) {
              this.workVisible = entry.isIntersecting;
            }
          }
          this.wake();
        },
        { rootMargin: '140px 0px' }
      );
      if (this.marquee) this.sectionObserver.observe(this.marquee);
      if (this.aboutSection) this.sectionObserver.observe(this.aboutSection);
      if (this.workSection) this.sectionObserver.observe(this.workSection);

      this.revealObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const state = this.revealStates.find((s) => s.el === entry.target);
            if (state && !state.triggered && !state.done) {
              state.triggered = true;
              state.elapsed = 0;
              this.activeReveals.add(state);
            }
            this.revealObserver.unobserve(entry.target);
          }
          this.wake();
        },
        { threshold: 0.1, rootMargin: '0px 0px -4% 0px' }
      );
      for (const state of this.revealStates) {
        this.revealObserver.observe(state.el);
      }
    } else {
      this.marqueeVisible = true;
      this.aboutVisible = true;
      this.workVisible = true;
      this.cleanupReveals();
    }

    if ('ResizeObserver' in window && this.marquee) {
      this.resizeObserver = new ResizeObserver(() => {
        this.scheduleRemeasure();
      });
      this.resizeObserver.observe(this.marquee);
    }
  }

  scheduleRemeasure() {
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = 0;
      this.remeasureMarquee();
      this.scrollDirty = true;
      this.wake();
    }, 80);
  }

  onScroll() {
    this.scrollDirty = true;
    this.lastScrollEventTime = performance.now();
    this.wake();
  }

  onResize() {
    this.scheduleRemeasure();
    if (window.innerWidth <= DESKTOP_BREAKPOINT) {
      this.cleanupCards();
    }
  }

  onVisibilityChange() {
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.timer.reset();
      this.lastScrollY = window.scrollY;
      this.scrollVelocity = 0;
      this.scrollBoost = 0;
      this.scrollDirty = true;
      this.wake();
    }
  }

  onMotionPreferenceChange(event) {
    if (event.matches) {
      this.disable();
    } else {
      this.enable();
    }
  }

  onToggleClick() {
    this.userPaused = !this.userPaused;
    if (this.toggleButton) {
      setToggleButtonUI(this.toggleButton, this.userPaused);
    }
    this.scrollBoost = 0;
    this.scrollVelocity = 0;
    this.applyMarqueeTransforms();
    if (!this.userPaused) {
      this.timer.reset();
      this.wake();
    }
  }

  needsTick() {
    if (!this.active || document.hidden) return false;
    return (
      this.heroActive ||
      (this.marqueeVisible && !this.userPaused && this.marqueeStates.length > 0) ||
      this.activeReveals.size > 0 ||
      this.scrollDirty ||
      this.aboutDamping ||
      this.cardStates.some((s) => s.damping) ||
      this.scrollBoost > 0.05
    );
  }

  wake() {
    if (this.rafId || !this.needsTick()) return;
    this.rafId = requestAnimationFrame(this.boundLoop);
  }

  stopLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  loop() {
    this.rafId = 0;
    if (!this.active || document.hidden) return;

    this.timer.update();
    const rawDt = this.timer.getDelta();
    const dt = MathUtils.clamp(rawDt > 0 ? rawDt : 0, 0, MAX_DELTA_SECONDS);
    const marqueeDt = MathUtils.clamp(rawDt > 0 ? rawDt : 0, 0, 0.1);
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;

    // 1. Batch layout reads BEFORE any DOM writes to avoid forced synchronous reflow
    const currentScrollY = window.scrollY;
    const rawScrollDelta = currentScrollY - this.lastScrollY;
    this.lastScrollY = currentScrollY;
    const instantVelocity = dt > 0 ? MathUtils.clamp(rawScrollDelta / dt, -1800, 1800) : 0;

    const shouldMeasureAbout = this.about && (this.aboutVisible || this.scrollDirty || this.aboutDamping);
    const aboutRect = shouldMeasureAbout ? this.about.getBoundingClientRect() : null;
    const aboutSectionRect =
      this.aboutSection && this.aboutMarks.length > 0 && (this.aboutVisible || this.scrollDirty)
        ? this.aboutSection.getBoundingClientRect()
        : null;

    const isDesktop = vw > DESKTOP_BREAKPOINT;
    const shouldMeasureCards =
      isDesktop && (this.workVisible || this.scrollDirty || this.cardStates.some((s) => s.damping));
    const cardNextTops = shouldMeasureCards
      ? this.cardStates.map((_, i) =>
          this.cardStates[i + 1] ? this.cardStates[i + 1].slot.getBoundingClientRect().top : null
        )
      : null;

    const shouldCheckPendingReveals =
      this.scrollDirty && this.revealStates.some((s) => !s.triggered && !s.done);
    const pendingRevealRects = shouldCheckPendingReveals
      ? this.revealStates.map((s) =>
          !s.triggered && !s.done ? s.el.getBoundingClientRect() : null
        )
      : null;

    this.scrollDirty = false;

    // 2. Update Hero Animation (Three.js AnimationMixer)
    if (this.heroActive) {
      this.updateHero(dt);
    }

    // 3. Update Continuous Bidirectional Marquee with Smooth Scroll-Velocity Acceleration
    if (this.marqueeVisible && !this.userPaused && this.marqueeStates.length > 0) {
      const scrollingRecently = performance.now() - this.lastScrollEventTime < 140;
      const boostTarget = scrollingRecently
        ? MathUtils.clamp(Math.abs(instantVelocity) * 0.14, 0, 220)
        : 0;
      const lambda = boostTarget > this.scrollBoost ? 9 : 3.4;
      this.scrollBoost = MathUtils.damp(this.scrollBoost, boostTarget, lambda, dt);
      if (boostTarget === 0 && this.scrollBoost < 0.05) {
        this.scrollBoost = 0;
      }

      const baseSpeed = MathUtils.clamp(36 + vw * 0.02, 42, 68);
      const speed = baseSpeed + this.scrollBoost;

      for (const state of this.marqueeStates) {
        if (state.cycleWidth <= 0) continue;
        state.phase = MathUtils.euclideanModulo(
          state.phase + state.direction * speed * marqueeDt,
          state.cycleWidth
        );
        state.normalizedPhase = state.phase / state.cycleWidth;
      }
      this.applyMarqueeTransforms();
    } else if (this.scrollBoost > 0) {
      this.scrollBoost = 0;
    }

    // 4. Update About Progressive Text Reveal (Three.js MathUtils.damp)
    if (aboutRect && this.aboutData) {
      const targetProgress = MathUtils.clamp((vh * 0.87 - aboutRect.top) / (vh * 0.47), 0, 1);
      this.aboutProgress = MathUtils.damp(this.aboutProgress, targetProgress, 10, dt);
      if (Math.abs(targetProgress - this.aboutProgress) < EPSILON) {
        this.aboutProgress = targetProgress;
        this.aboutDamping = false;
      } else {
        this.aboutDamping = true;
      }
      this.updateAboutDOM(this.aboutProgress);
    }

    // 5. Subtle damped parallax on existing About section typographic marks
    if (aboutSectionRect && this.aboutMarks.length > 0) {
      const centerDelta = (aboutSectionRect.top + aboutSectionRect.height * 0.5 - vh * 0.5) / vh;
      const clamped = MathUtils.clamp(centerDelta, -1, 1);
      this.aboutMarks.forEach((mark, i) => {
        const y = clamped * this.markOffsets[i];
        mark.style.translate = `0 ${y.toFixed(2)}px`;
      });
    }

    // 6. Update Stacked Project Cards (desktop only)
    if (isDesktop && cardNextTops) {
      this.cardStates.forEach((state, i) => {
        const nextTop = cardNextTops[i];
        if (nextTop === null || !state.card) return;
        const targetP = MathUtils.clamp((vh * 0.78 - nextTop) / (vh * 0.58), 0, 1);
        state.p = MathUtils.damp(state.p, targetP, 9, dt);
        if (Math.abs(targetP - state.p) < EPSILON) {
          state.p = targetP;
          state.damping = false;
        } else {
          state.damping = true;
        }
        if (state.p <= 0.0005) {
          state.card.style.transform = '';
        } else {
          const scale = 1 - state.p * 0.035;
          const y = -state.p * 10;
          state.card.style.transform = `scale(${scale.toFixed(4)}) translate3d(0,${y.toFixed(2)}px,0)`;
        }
      });
    }

    // 7. Update Viewport Reveal Elements (also catch elements jumped past by anchor links or fast scroll)
    if (pendingRevealRects) {
      this.revealStates.forEach((state, i) => {
        const rect = pendingRevealRects[i];
        if (!rect || state.triggered || state.done) return;
        if (rect.bottom <= 0) {
          state.el.style.opacity = '';
          state.el.style.transform = '';
          state.el.style.willChange = 'auto';
          state.done = true;
          if (this.revealObserver) this.revealObserver.unobserve(state.el);
        } else if (rect.top <= vh * 0.96) {
          state.triggered = true;
          state.elapsed = 0;
          this.activeReveals.add(state);
          if (this.revealObserver) this.revealObserver.unobserve(state.el);
        }
      });
    }

    if (this.activeReveals.size > 0) {
      for (const state of this.activeReveals) {
        state.elapsed += dt;
        const localTime = state.elapsed - state.delay;
        if (localTime <= 0) continue;
        const t = MathUtils.clamp(localTime / state.duration, 0, 1);
        if (t >= 1) {
          state.el.style.opacity = '';
          state.el.style.transform = '';
          state.el.style.willChange = 'auto';
          state.done = true;
          this.activeReveals.delete(state);
        } else {
          const eased = easeOutCubic(t);
          const y = (1 - eased) * 22;
          state.el.style.opacity = eased.toFixed(3);
          state.el.style.transform = `translate3d(0,${y.toFixed(2)}px,0)`;
        }
      }
    }

    if (this.needsTick()) {
      this.rafId = requestAnimationFrame(this.boundLoop);
    }
  }
}

function initPortfolioMotion() {
  try {
    new PortfolioMotionController();
  } catch (err) {
    // Graceful fallback: keep complete static page visible and functional
    console.warn('Portfolio motion failed to initialize:', err);
  }
}

initPortfolioMotion();
