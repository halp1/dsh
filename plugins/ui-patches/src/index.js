/** Shared page patches, independent of browser origin, posture, and client storage. */
import { readFile } from 'node:fs/promises';

export const name = 'ui-patches';
export const inject = ['webServer'];

// Target only billing's own capsules. Never hide the shared composer dock,
// whose other occupants can include useful controls from unrelated plugins.
const COMPOSER_PRICING_CSS = `
[data-testid="billing-live-cost-bar"],
[data-testid="billing-live-cost-chip"] {
  display: none !important;
}
`;

// The Cursor integration plugin mounts two dock rows with no setting to turn
// them off: checkpoint, compaction, routing and quota pills, plus its local
// context estimate. Hide only those plugin-owned roots.
const CURSOR_STATS_CSS = `
.cu-dock,
.dcp-cursor-context {
  display: none !important;
}
`;

// On the macOS app the wordmark has its own row below the traffic lights. Lift
// that row into the title strip, between the lights (which end at x 68) and the
// sidebar toggle (whose box starts 36px from the edge), and shrink the 185px
// wordmark to the room the sidebar width leaves. The row must not overlap the
// toggle, because a later window-drag region would swallow its clicks.
// In fullscreen the lights are gone and the toggle takes their place.
const DESKTOP_HEADER_CSS = `
html[data-platform="darwin"] [class*="_topStrip"] + [class*="_logoRow"] {
  container-type: inline-size;
  height: 50px;
  margin: -52px 36px 0 72px;
  padding: 0;
}
html[data-platform="darwin"][data-fullscreen] [class*="_topStrip"] + [class*="_logoRow"] {
  margin-inline: 40px 4px;
}
html[data-platform="darwin"] [class*="_topStrip"] + [class*="_logoRow"] [class*="_brandIdentity"] {
  flex: none;
  transform: scale(min(1, 100cqw / 186px));
  transform-origin: left center;
}
html[data-platform="darwin"] [class*="_newSessionRow"] {
  display: none;
}
`;

// Served by this host so remote and mobile browsers get the same face
// without having Fira Code installed. The version keeps the URL immutable.
export const FIRA_CODE_PATH = '/ui-patches/fonts/fira-code-6.2.woff2';
const FIRA_CODE_FILE = new URL('../assets/FiraCode-VF.woff2', import.meta.url);

// Replace the built-in default stack rather than the effective variable, so a
// font chosen under Settings > Code font still wins. `:root:root` outranks the
// theme's own `:root` rule regardless of stylesheet order.
const FIRA_CODE_CSS = `
@font-face {
  font-family: "Fira Code";
  src: url("${FIRA_CODE_PATH}") format("woff2-variations"), url("${FIRA_CODE_PATH}") format("woff2");
  font-weight: 300 700;
  font-style: normal;
  font-display: swap;
}
:root:root {
  --dsh-font-family-code-default: "Fira Code", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace, "PingFang SC", "Microsoft YaHei";
}
`;

// The composer keymap submits on plain Enter everywhere, so a phone's return
// key sends instead of breaking the line. On mobile, hide plain Enter from the
// editor's keydown handlers but keep its default action: the browser then
// fires `insertParagraph`, which the plain-text editor turns into a line
// break, as it already does for Shift+Enter on iOS. The mobile test mirrors
// the shell's own `isMobileDevice`. A highlighted trigger-menu candidate still
// takes Enter, and IME composition and modified chords are left alone.
export const MOBILE_ENTER_NEWLINE_SCRIPT = `(() => {
  const { userAgent, platform, maxTouchPoints } = navigator;
  if (!(/Android|iPhone|iPad|iPod/i.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1))) return;
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    const input = target instanceof Element ? target.closest("[data-composer-input][contenteditable=true]") : null;
    if (input === null || input.hasAttribute("data-composer-composing")) return;
    if (document.querySelector("[data-trigger-menu] [role=listbox][aria-activedescendant]") !== null) return;
    event.stopImmediatePropagation();
  }, true);
})();`;

// Endless CSS animations (spinners, shimmer text, pulses) repaint at the display's
// full refresh rate for as long as they are on screen. Freeze them while the window
// is unfocused or hidden, and step them slowly once a focused window has had no input
// for a while. Only endless animations are touched, because an entrance animation
// paused on its first frame would leave its element invisible.
export const IDLE_AFTER_MS = 30_000;
export const IDLE_STEP_MS = 125;
export const IDLE_ANIMATIONS_SCRIPT = `(() => {
  const held = new Set();
  let mode = "live", lastInput = Date.now(), idleTimer, stepTimer;
  const hold = () => {
    for (const animation of document.getAnimations()) {
      if (animation.playState !== "running" || animation.effect?.getComputedTiming().iterations !== Infinity) continue;
      animation.pause();
      held.add(animation);
    }
  };
  // An animation whose element is gone is no longer paused, and playing it would restart it.
  const release = () => {
    for (const animation of held) if (animation.playState === "paused") animation.play();
    held.clear();
  };
  const step = () => {
    for (const animation of held) {
      if (animation.playState === "paused") animation.currentTime += ${IDLE_STEP_MS};
      else held.delete(animation);
    }
  };
  const sync = () => {
    const quiet = Date.now() - lastInput;
    const next = document.hidden || !document.hasFocus() ? "frozen" : quiet >= ${IDLE_AFTER_MS} ? "slow" : "live";
    clearTimeout(idleTimer);
    if (next === "live") idleTimer = setTimeout(sync, ${IDLE_AFTER_MS} - quiet);
    if (next === mode) return;
    mode = next;
    clearInterval(stepTimer);
    if (mode === "live") return release();
    hold();
    if (mode === "slow") stepTimer = setInterval(step, ${IDLE_STEP_MS});
  };
  const onInput = () => {
    lastInput = Date.now();
    if (mode === "slow") sync();
  };
  for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) window.addEventListener(type, onInput, { capture: true, passive: true });
  window.addEventListener("focus", () => { lastInput = Date.now(); sync(); });
  window.addEventListener("blur", sync);
  document.addEventListener("visibilitychange", sync);
  document.addEventListener("animationstart", () => { if (mode !== "live") hold(); }, true);
  sync();
})();`;

// The browser half reads this flag, because client modules receive no Host config.
export const SORT_SETTINGS_SCRIPT = 'window.__dshUiPatches = Object.assign(window.__dshUiPatches ?? {}, { sortSettingsSections: true });';

function booleanOption(config, key) {
  const value = config[key] ?? true;
  if (typeof value !== 'boolean') {
    throw new TypeError(`ui-patches: ${key} must be a boolean`);
  }
  return value;
}

function serveFiraCode(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.end();
    return;
  }
  return readFile(FIRA_CODE_FILE).then((font) => {
    res.statusCode = 200;
    res.setHeader('content-type', 'font/woff2');
    res.setHeader('content-length', font.length);
    res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    res.end(req.method === 'HEAD' ? undefined : font);
  }, () => {
    res.statusCode = 404;
    res.end();
  });
}

/** Apply the same stylesheet to every shell served by this profile. */
export function apply(ctx, config = {}) {
  const hideComposerPricing = booleanOption(config, 'hideComposerPricing');
  const hideCursorStats = booleanOption(config, 'hideCursorStats');
  const firaCode = booleanOption(config, 'firaCode');
  const mobileEnterNewline = booleanOption(config, 'mobileEnterNewline');
  const pauseIdleAnimations = booleanOption(config, 'pauseIdleAnimations');
  const sortSettingsSections = booleanOption(config, 'sortSettingsSections');
  const compactDesktopHeader = booleanOption(config, 'compactDesktopHeader');

  if (firaCode) {
    ctx.effect(
      () => ctx.webServer.register({ kind: 'exact', path: FIRA_CODE_PATH, auth: 'anonymous', handler: serveFiraCode }),
      `ui-patches: GET ${FIRA_CODE_PATH}`,
    );
  }

  const css = [
    hideComposerPricing && COMPOSER_PRICING_CSS,
    hideCursorStats && CURSOR_STATS_CSS,
    firaCode && FIRA_CODE_CSS,
    compactDesktopHeader && DESKTOP_HEADER_CSS,
  ].filter(Boolean).join('');
  const rows = [
    css !== '' && { kind: 'style', text: css },
    mobileEnterNewline && { kind: 'script', placement: 'head', text: MOBILE_ENTER_NEWLINE_SCRIPT },
    pauseIdleAnimations && { kind: 'script', placement: 'head', text: IDLE_ANIMATIONS_SCRIPT },
    sortSettingsSections && { kind: 'script', placement: 'head', text: SORT_SETTINGS_SCRIPT },
  ].filter(Boolean);
  if (rows.length === 0) return;

  ctx.on('webserver/index-inject', (table) => {
    table.push(...rows);
  });
}
