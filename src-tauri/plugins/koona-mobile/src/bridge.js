// Koona Pin's phone bridge (NP-151), run before the page's own scripts. The page replaces `back`
// (src/platform/back.ts); the Kotlin and Swift parts of this plugin call `back` on system Back and
// the iOS edge swipe, and Android passes its insets through `insets`. The platform itself comes from
// the app's own `window.__KOONA__` (src-tauri/src/capabilities.rs, NP-072a). iOS passes the keyboard's
// height through `insets` as well (its other insets come from `env(safe-area-inset-*)`).
// Android numbers each Back: the page claims it with `claim` before it closes anything, and a Back
// Android has already answered itself (the page was too slow) is not claimed, so it closes nothing.
// The system's signals for the page's look (NP-072b, src/platform/system.ts): Android answers them
// at once as the bridge starts, so the first render knows them, and sends `systemChanged` later.
// iOS sends them through `systemChanged` as the page loads (Low Power Mode, Reduce Transparency).
// iOS 27.1 on a device with a vertical bar (iPhone Duo) describes it through `barChanged`
// (src/platform/verticalBar.ts): the edge, the column it takes, its status block, the fold. Android
// never does, so `bar()` stays null there.
(function () {
  if (window.__KOONA_MOBILE__) return;
  var insets = null;
  var appliedInsets = { top: null, right: null, bottom: null, left: null, keyboard: null };
  var system = { powerSave: false, lowRam: false, textScale: 1, reduceTransparency: false };
  function take(next) {
    if (!next || typeof next !== 'object') return false;
    var changed = false;
    for (var key in system) {
      if (typeof next[key] === typeof system[key] && system[key] !== next[key]) {
        system[key] = next[key];
        changed = true;
      }
    }
    return changed;
  }
  var bar = null;
  var pendingOpenUrl = null;
  var android = window.KoonaMobileAndroid;
  if (android && android.takeOpenedUrl) {
    try {
      var initialUrl = android.takeOpenedUrl();
      if (typeof initialUrl === 'string' && initialUrl) {
        pendingOpenUrl = initialUrl;
      }
    } catch (e) {
      // Cold-start URL pull unsupported or empty.
    }
  }
  if (android && android.system) {
    try {
      take(JSON.parse(android.system()));
    } catch (e) {
      // An older plugin, or none: the calm defaults.
    }
  }
  if (android && android.insets) {
    try {
      var initial = JSON.parse(android.insets());
      if (Array.isArray(initial) && initial.length >= 4) {
        insets = [initial[0], initial[1], initial[2], initial[3], initial[4] || 0];
      }
    } catch (e) {
      // Initial insets not ready yet; listener will deliver them.
    }
  }
  function setVar(root, name, value) {
    root.style.setProperty(name, value + 'px');
  }
  function apply() {
    var root = document.documentElement;
    if (!insets || !root) return;
    var top = insets[0];
    var right = insets[1];
    var barsBottom = insets[2];
    var left = insets[3];
    var keyboard = insets[4] || 0;
    var effectiveBottom = Math.max(barsBottom, keyboard);
    var changed = false;
    if (appliedInsets.top !== top) { appliedInsets.top = top; setVar(root, '--kp-inset-top', top); changed = true; }
    if (appliedInsets.right !== right) { appliedInsets.right = right; setVar(root, '--kp-inset-right', right); changed = true; }
    if (appliedInsets.bottom !== effectiveBottom) { appliedInsets.bottom = effectiveBottom; setVar(root, '--kp-inset-bottom', effectiveBottom); changed = true; }
    if (appliedInsets.left !== left) { appliedInsets.left = left; setVar(root, '--kp-inset-left', left); changed = true; }
    if (appliedInsets.keyboard !== keyboard) { appliedInsets.keyboard = keyboard; setVar(root, '--kp-keyboard', keyboard); changed = true; }
    return changed;
  }
  var barThemeWatched = false;
  function watchAndroidBarTheme() {
    if (barThemeWatched || !android || !android.setBarTheme) return;
    var root = document.documentElement;
    if (!root) return;
    barThemeWatched = true;
    var sent = null;
    var sync = function () {
      var tone = root.getAttribute('data-bar-theme') || root.getAttribute('data-theme') || '';
      if (!tone) return;
      var dark = tone === 'dark';
      if (dark === sent) return;
      sent = dark;
      try {
        android.setBarTheme(dark);
      } catch (e) {
        // Ignore bridge call errors during teardown.
      }
    };
    sync();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-bar-theme'] });
    }
  }
  function syncEarly() {
    if (apply()) window.dispatchEvent(new Event('koona-insets'));
    watchAndroidBarTheme();
  }
  apply();
  watchAndroidBarTheme();
  var bootObserver = null;
  if (!document.documentElement && typeof MutationObserver !== 'undefined') {
    bootObserver = new MutationObserver(function () {
      if (!document.documentElement) return;
      bootObserver.disconnect();
      bootObserver = null;
      syncEarly();
    });
    bootObserver.observe(document, { childList: true });
  }
  window.__KOONA_MOBILE__ = {
    // Until the page sets its own: nothing to close, so Android goes to the background.
    back: function () {
      return false;
    },
    // Only Android numbers its Backs (iOS has nothing to race). There a numbered Back without the
    // Kotlin interface is refused: nothing closes and Android moves the app to the background, so a
    // Back never has two outcomes.
    claim: function (id) {
      if (typeof id !== 'number') return true;
      var android = window.KoonaMobileAndroid;
      if (!android) return '__PLATFORM__' !== 'android';
      return android.claimBack(id) === true;
    },
    insets: function (top, right, bottom, left, keyboard) {
      insets = [top, right, bottom, left, keyboard || 0];
      if (apply()) window.dispatchEvent(new Event('koona-insets'));
    },
    currentInsets: function () {
      if (!insets) return null;
      return {
        top: insets[0],
        right: insets[1],
        bottom: Math.max(insets[2], insets[4] || 0),
        left: insets[3],
        keyboard: insets[4] || 0,
      };
    },
    // A copy: battery saver (iOS: Low Power Mode), a low-RAM device, the text scale, and iOS's
    // Reduce Transparency, which WebKit's CSS does not see.
    system: function () {
      return {
        powerSave: system.powerSave,
        lowRam: system.lowRam,
        textScale: system.textScale,
        reduceTransparency: system.reduceTransparency,
      };
    },
    systemChanged: function (next) {
      if (take(next)) window.dispatchEvent(new Event('koona-system'));
    },
    // The vertical bar now, or null: a device without one, or a layout that does not use it.
    bar: function () {
      return bar;
    },
    barChanged: function (next) {
      bar = next && typeof next === 'object' ? next : null;
      window.dispatchEvent(new Event('koona-bar'));
    },
    openedUrl: function (url) {
      if (typeof url !== 'string' || !url) return false;
      pendingOpenUrl = url;
      window.dispatchEvent(new Event('koona-open-url'));
      return true;
    },
    takeOpenedUrl: function () {
      var next = pendingOpenUrl;
      pendingOpenUrl = null;
      return next;
    },
  };
  document.addEventListener('DOMContentLoaded', function () {
    if (bootObserver) {
      bootObserver.disconnect();
      bootObserver = null;
    }
    syncEarly();
  });
})();
