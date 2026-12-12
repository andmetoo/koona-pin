import ObjectiveC
import SwiftRs
import Tauri
import UIKit
import WebKit

/// The WebView's form bar above the keyboard (the previous and next arrows and Done) goes: the
/// page's fields sit in sheets with their own Save and close, so the bar was a second, empty strip
/// between the sheet and the keys. WKWebView has no setting for it; as Capacitor's Keyboard plugin
/// does (MIT), the view that takes the keyboard becomes a subclass of its own class whose
/// `inputAccessoryView` is nil. Only public runtime calls; the class is found by its name's prefix,
/// and nothing changes if WebKit renames it.
@MainActor private func hideFormBar(_ webView: WKWebView) {
  guard let content = webView.scrollView.subviews.first(where: { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") })
  else { return }
  let base: AnyClass = type(of: content)
  let baseName = NSStringFromClass(base)
  if baseName.hasSuffix("_KoonaNoFormBar") { return }
  let name = baseName + "_KoonaNoFormBar"
  let selector = #selector(getter: UIResponder.inputAccessoryView)
  var subclass: AnyClass? = NSClassFromString(name)
  if subclass == nil, let made = objc_allocateClassPair(base, name, 0), let method = class_getInstanceMethod(UIResponder.self, selector) {
    let none: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
    class_addMethod(made, selector, imp_implementationWithBlock(none), method_getTypeEncoding(method))
    objc_registerClassPair(made)
    subclass = made
  }
  if let subclass = subclass { object_setClass(content, subclass) }
}

/// A haptic of the page, by its name in src/platform/haptics.ts.
class HapticArgs: Decodable {
  let kind: String
}

/// Native iOS share sheet request for a `.kpin` file or list URL.
class ShareArgs: Decodable {
  let title: String
  let text: String?
  let url: String?
  let fileName: String?
  let fileContent: String?
}

/// The page's messages to the plugin, held weakly: the content controller keeps its handlers.
private class WeakMessages: NSObject, WKScriptMessageHandler {
  weak var plugin: KoonaMobilePlugin?

  init(_ plugin: KoonaMobilePlugin) {
    self.plugin = plugin
  }

  @MainActor func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    plugin?.received(message)
  }
}

/// Koona Pin on iOS (NP-151): a swipe from the left edge goes back one level of the page, as
/// system Back does on Android (`window.__KOONA_MOBILE__.back()`, the plugin's bridge script). At
/// the library it does nothing. A WebContent process the system ends is reloaded by the app
/// through Tauri's own hook. The page's haptics are UIKit's feedback generators, which follow the
/// system's haptics setting (NP-072b).
///
/// The look on iOS: Low Power Mode and Reduce Transparency draw the glass flat, as Android's
/// battery saver does (the bridge's `systemChanged`, src/platform/system.ts); WebKit has no
/// `prefers-reduced-transparency`. The status bar follows the page's theme, not only the
/// system's. The page itself does not rubber-band: its screens scroll, and bounce, inside it.
class KoonaMobilePlugin: Plugin {
  /// How far the finger travels before the swipe counts, in points.
  private let distance: CGFloat = 60
  private weak var webView: WKWebView?
  /// The theme the page draws ("light" or "dark"), for the status bar; nil until it says.
  private var pageTheme: String?
  private var observersInstalled = false
  private var resettingOffset = false
  private var barWorkItems: [DispatchWorkItem] = []

  private var lastPowerSave: Bool?
  private var lastReduceTransparency: Bool?

  private var dragActive = false
  private var dragPending = false
  private var moveInFlight = false
  private var pendingMoveX: CGFloat?
  private var dragGeneration: UInt64 = 0

  private weak var hapticView: WKWebView?
  private var selectionGen: UISelectionFeedbackGenerator?
  private var lightGen: UIImpactFeedbackGenerator?
  private var mediumGen: UIImpactFeedbackGenerator?
  private var notifyGen: UINotificationFeedbackGenerator?

  private static let canvasColor = UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.078, green: 0.078, blue: 0.075, alpha: 1)
      : UIColor(red: 0.980, green: 0.976, blue: 0.965, alpha: 1)
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    pinned?.invalidate()
    barWorkItems.forEach { $0.cancel() }
  }

  @objc public override func load(webview: WKWebView) {
    let sameWebView = webView === webview
    webView = webview
    if !sameWebView {
      let swipe = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
      swipe.edges = .left
      webview.addGestureRecognizer(swipe)
    }

    MainActor.assumeIsolated { hideFormBar(webview) }

    webview.isOpaque = false
    webview.backgroundColor = Self.canvasColor
    webview.scrollView.backgroundColor = Self.canvasColor

    // The page is a fixed frame whose screens scroll by themselves: the WebView's own scroll view
    // bouncing would move the bars with it.
    webview.scrollView.bounces = false
    // The page is edge to edge (viewport-fit=cover) and keeps clear of the bars itself, through
    // env(safe-area-inset-*). The scroll view's automatic inset adjustment would take the same
    // insets off the layout viewport as well: the page, drawn from the top, then ended the
    // height of both bars short of the screen (iOS 18), a white strip below the nav pill.
    webview.scrollView.contentInsetAdjustmentBehavior = .never
    // Nor does its edge effect (iOS 26) belong there: it would shade the status bar in the
    // system's appearance, not the page's, and the page draws its own fades.
    // Built with an older SDK (CI's Xcode 16) these APIs do not exist: compiled out, as the
    // runtime checks would skip them anyway. Swift 6.2 is Xcode 26's, 6.4 Xcode 27's.
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        MainActor.assumeIsolated {
          let scroll = webview.scrollView
          for edge in [scroll.topEdgeEffect, scroll.leftEdgeEffect, scroll.bottomEdgeEffect, scroll.rightEdgeEffect] {
            edge.isHidden = true
          }
        }
      }
    #endif

    // Pin scrollView.contentOffset unconditionally: `.phone` is always fixed edge-to-edge and
    // screens scroll inside it. Gating on `self.keyboard > 0` allowed 1-frame shifts while opening
    // and dismissing.
    pinned?.invalidate()
    pinned = webview.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
      MainActor.assumeIsolated {
        guard let self = self, !self.resettingOffset, scroll.zoomScale <= 1.001 else { return }
        if scroll.contentOffset != .zero {
          self.resettingOffset = true
          scroll.contentOffset = .zero
          self.resettingOffset = false
        }
      }
    }

    // Seed initial look signals before first render, and report theme/ready on load.
    let controller = webview.configuration.userContentController
    controller.removeScriptMessageHandler(forName: "koonaMobile")
    controller.add(WeakMessages(self), name: "koonaMobile")
    if !sameWebView {
      controller.addUserScript(WKUserScript(source: Self.pageScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }

    if !observersInstalled {
      observersInstalled = true
      let center = NotificationCenter.default
      center.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
      center.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
      center.addObserver(self, selector: #selector(systemChanged), name: .NSProcessInfoPowerStateDidChange, object: nil)
      center.addObserver(
        self, selector: #selector(systemChanged), name: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil)
      center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
      #if DEBUG
        center.addObserver(self, selector: #selector(logLayout), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(logLayout), name: UIDevice.orientationDidChangeNotification, object: nil)
      #endif
      #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
          center.addObserver(self, selector: #selector(orientationChanged), name: UIDevice.orientationDidChangeNotification, object: nil)
        }
      #endif
    }
    #if compiler(>=6.4)
      if #available(iOS 27.1, *), !sameWebView {
        MainActor.assumeIsolated {
          let traits = UITraitCollection.systemTraitsAffectingVerticalBarEdge + [
            UITraitHorizontalSizeClass.self, UITraitVerticalSizeClass.self, UITraitLayoutDirection.self,
          ]
          webview.registerForTraitChanges(traits) { [weak self] (_: WKWebView, _: UITraitCollection) in self?.barSoon() }
          webview.addInteraction(UIHingeInteraction { [weak self] _, _ in self?.barSoon() })
        }
      }
    #endif
    if !sameWebView {
      lastPowerSave = nil
      lastReduceTransparency = nil
      systemChanged()
    }
  }

  /// What the page was last told of the vertical bar (JSON), so a change is sent once.
  private var sentBar: String?

  @objc private func didBecomeActive() {
    MainActor.assumeIsolated {
      followTheme()
      watchGeometry()
      sendInsets()
    }
    #if compiler(>=6.4)
      if #available(iOS 27.1, *) { barSoon() }
    #endif
  }

  @objc private func orientationChanged() {
    let orientation = UIDevice.current.orientation
    guard orientation != .faceUp, orientation != .faceDown, orientation != .unknown else { return }
    barSoon()
  }

  /// The bar now and again once the layout has settled: a fold or a rotation moves the safe area
  /// and the reserved regions after the traits change.
  @objc private func barSoon() {
    barWorkItems.forEach { $0.cancel() }
    barWorkItems.removeAll()
    for delay in [0.0, 0.35, 1.0] {
      let item = DispatchWorkItem { [weak self] in
        MainActor.assumeIsolated { self?.sendBar() }
      }
      barWorkItems.append(item)
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
  }

  @MainActor private func sendBar() {
    guard let webView = webView else { return }
    var json = "null"
    #if compiler(>=6.4)
      if #available(iOS 27.1, *) { json = Self.bar(of: webView) }
    #endif
    if json == sentBar { return }
    sentBar = json
    webView.evaluateJavaScript("window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.barChanged(\(json))", completionHandler: nil)
  }

  /// The vertical bar as src/platform/verticalBar.ts reads it, in the WebView's points (the page's
  /// CSS pixels): the edge it is on, the column (the safe area's inset on that side), the status
  /// block at its top (the occlusion regions in it) and the fold (the division region). "null"
  /// where the system places no vertical bar.
  #if compiler(>=6.4)
  @available(iOS 27.1, *)
  @MainActor private static func bar(of webView: WKWebView) -> String {
    let edge = webView.traitCollection.verticalBarEdge
    guard edge != .unspecified else { return "null" }
    let rtl = webView.effectiveUserInterfaceLayoutDirection == .rightToLeft
    let right = (edge == .trailing) != rtl
    let bounds = webView.bounds
    let inset = right ? webView.safeAreaInsets.right : webView.safeAreaInsets.left
    guard inset > 0 else { return "null" }
    let column = CGRect(x: right ? bounds.maxX - inset : bounds.minX, y: bounds.minY, width: inset, height: bounds.height)
    let status = webView.reservedRegions(kind: .occlusion).map(\.frame).filter { $0.intersects(column) }
      .reduce(CGRect.null) { $0.union($1) }
    let division = webView.reservedRegions(kind: .division, options: .includeInactive).first?.frame
    func rect(_ r: CGRect?) -> String {
      guard let r = r, !r.isNull else { return "null" }
      return String(format: "[%.1f,%.1f,%.1f,%.1f]", r.minX, r.minY, r.width, r.height)
    }
    return "{\"edge\":\"\(right ? "right" : "left")\",\"column\":\(rect(column)),\"status\":\(rect(status)),\"division\":\(rect(division))}"
  }
  #endif

  private var pinned: NSKeyValueObservation?
  /// The keyboard's height over the WebView now, in points; 0 without it.
  private var keyboard: CGFloat = 0
  /// How long the keyboard's own slide takes, in seconds (UIKit says it with each change).
  private var keyboardTime: Double = 0.25

  @objc private func keyboardChanged(_ note: Notification) {
    if Thread.isMainThread {
      MainActor.assumeIsolated { handleKeyboard(note) }
    } else {
      DispatchQueue.main.async { [weak self] in self?.handleKeyboard(note) }
    }
  }

  @MainActor private func handleKeyboard(_ note: Notification) {
    guard let webView = webView else { return }
    var height: CGFloat = 0
    if let time = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double, time >= 0 {
      keyboardTime = time
    }
    if note.name != UIResponder.keyboardWillHideNotification,
      let frame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue,
      !frame.isEmpty
    {
      let inView = webView.convert(frame, from: nil)
      let overlap = webView.bounds.intersection(inView)
      if !overlap.isNull && overlap.height > 0 && inView.maxY >= webView.bounds.maxY - 1 {
        height = overlap.height
      }
    }
    if height == keyboard { return }
    keyboard = height
    if webView.scrollView.zoomScale <= 1.001 && webView.scrollView.contentOffset != .zero {
      resettingOffset = true
      webView.scrollView.contentOffset = .zero
      resettingOffset = false
    }
    sendInsets()
  }

  /// The scene's safe area as iOS gives it to a window made for the scene now. tao attaches its
  /// window by the pre-scene route, and that window keeps the safe area it had at launch: turned
  /// sideways it still reports the upright one (the island's depth on top, nothing at the sides), so
  /// `env(safe-area-inset-*)` let the page run under the Dynamic Island. A fresh window follows the
  /// scene. iOS 16 and later, where the scene's geometry says when to measure again.
  @MainActor private func sceneSafeArea() -> UIEdgeInsets? {
    guard #available(iOS 16.0, *), let scene = webView?.window?.windowScene else { return nil }
    let window = UIWindow(windowScene: scene)
    defer { window.windowScene = nil }
    var insets = window.safeAreaInsets
    // A vertical bar (iPhone Duo) is a column on one side that only the shown window's own safe
    // area leaves free (iOS 27 keeps that one current). A cutout always takes both sides alike, so
    // an inset on one side only is that column, and the side keeps its width.
    if let own = webView?.safeAreaInsets, (own.left > 0) != (own.right > 0) {
      insets.left = max(insets.left, own.left)
      insets.right = max(insets.right, own.right)
      hasVerticalBar = true
    }
    return insets
  }

  private var geometry: NSKeyValueObservation?

  /// Measures the safe area again whenever the scene turns or resizes.
  @MainActor private func watchGeometry() {
    guard geometry == nil, #available(iOS 16.0, *), let scene = webView?.window?.windowScene else { return }
    geometry = scene.observe(\.effectiveGeometry, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async {
        self?.followOrientation()
        self?.sendInsets()
      }
    }
    followOrientation()
  }

  private var hasVerticalBar = false

  /// A sideways iPhone (a compact height) hides the status bar, as iOS does for any app that leaves
  /// it the choice: tao's view controller answers `prefersStatusBarHidden` from a stored flag
  /// (false), which kept the bar over the page's top corners with no inset left for it. A device
  /// with a vertical bar (iPhone Duo) keeps it in every posture: there the bar is a column at the
  /// side, which the safe area already leaves free.
  @MainActor private func followOrientation() {
    guard let window = webView?.window, let root = window.rootViewController,
      root.responds(to: NSSelectorFromString("setPrefersStatusBarHidden:"))
    else { return }
    #if compiler(>=6.4)
      if #available(iOS 27.1, *), window.traitCollection.verticalBarEdge != .unspecified { hasVerticalBar = true }
    #endif
    let hide =
      !hasVerticalBar && window.traitCollection.userInterfaceIdiom == .phone
      && window.traitCollection.verticalSizeClass == .compact
    if (root.value(forKey: "prefersStatusBarHidden") as? Bool) != hide {
      root.setValue(hide, forKey: "prefersStatusBarHidden")
    }
  }

  /// The scene's safe area (`data-native-safe`: app.css then takes these over `env()`) and the
  /// keyboard. With them, how long the keyboard's slide takes (`--kp-keyboard-time`): the height
  /// arrives as the slide starts, and what rises with the keyboard moves over the same time
  /// (phone.css), not in one frame. Without a measurement the sides stay `env()`'s.
  @MainActor private func sendInsets() {
    let time = Int((keyboardTime * 1000).rounded())
    let kb = Int(keyboard.rounded())
    let safe = sceneSafeArea()
    let s = safe ?? .zero
    let flag = safe == nil ? "" : "r.setAttribute('data-native-safe','');"
    webView?.evaluateJavaScript(
      "(function(r){if(!r)return;\(flag)r.style.setProperty('--kp-keyboard-time','\(time)ms');})(document.documentElement);"
        + "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.insets(\(Int(s.top.rounded())),\(Int(s.right.rounded())),\(Int(s.bottom.rounded())),\(Int(s.left.rounded())),\(kb))",
      completionHandler: nil)
  }

  /// Runs at the end of each page's document: the page asks for the signals, and the root's
  /// `data-bar-theme` (reader look) / `data-theme` (src/services/preferences.ts) is passed on whenever it changes.
  private static let pageScript = """
    (function () {
      var post = function (message) { window.webkit.messageHandlers.koonaMobile.postMessage(message); };
      post({ kind: 'ready' });
      var root = document.documentElement;
      var lastTheme = null;
      var theme = function () {
        var next = root.getAttribute('data-bar-theme') || root.getAttribute('data-theme') || '';
        if (next === lastTheme) return;
        lastTheme = next;
        post({ kind: 'theme', theme: next });
      };
      theme();
      new MutationObserver(theme).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-bar-theme'] });
    })();
    """

  @MainActor fileprivate func received(_ message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
    switch kind {
    case "ready":
      lastPowerSave = nil
      lastReduceTransparency = nil
      systemChanged()
      // A new page: its bridge knows nothing yet.
      sentBar = nil
      #if compiler(>=6.4)
        if #available(iOS 27.1, *) { barSoon() }
      #endif
      watchGeometry()
      sendInsets()
      #if DEBUG
        logLayout()
      #endif
    case "theme":
      pageTheme = body["theme"] as? String
      followTheme()
    default:
      break
    }
  }

  /// The signals now, for the bridge: `powerSave` is Low Power Mode, `reduceTransparency` the
  /// accessibility setting. iOS has no low-RAM class and no text zoom for the page (Dynamic Type
  /// does not reach a WebView's CSS pixels), so those stay as the bridge has them.
  @objc private func systemChanged() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, let webView = self.webView else { return }
      let powerSave = ProcessInfo.processInfo.isLowPowerModeEnabled
      let reduceTransparency = UIAccessibility.isReduceTransparencyEnabled
      if self.lastPowerSave == powerSave && self.lastReduceTransparency == reduceTransparency { return }
      self.lastPowerSave = powerSave
      self.lastReduceTransparency = reduceTransparency
      #if DEBUG
        NSLog("Koona Pin: system powerSave=%d reduceTransparency=%d", powerSave ? 1 : 0, reduceTransparency ? 1 : 0)
      #endif
      webView.evaluateJavaScript(
        "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.systemChanged({powerSave:\(powerSave),reduceTransparency:\(reduceTransparency)})",
        completionHandler: nil)
    }
  }

  /// The status bar takes the page's theme: its style comes from the root view controller's
  /// appearance, so that follows the page. The WebView keeps the system's own, which the page reads
  /// as `prefers-color-scheme` when its theme follows the system.
  @MainActor private func followTheme() {
    guard let webView = webView, let window = webView.window, let root = window.rootViewController else { return }
    let style: UIUserInterfaceStyle = pageTheme == "dark" ? .dark : pageTheme == "light" ? .light : .unspecified
    if root.overrideUserInterfaceStyle != style {
      root.overrideUserInterfaceStyle = style
      root.setNeedsStatusBarAppearanceUpdate()
    }
    let bg: UIColor = pageTheme == "dark"
      ? UIColor(red: 0.078, green: 0.078, blue: 0.075, alpha: 1)
      : pageTheme == "light"
        ? UIColor(red: 0.980, green: 0.976, blue: 0.965, alpha: 1)
        : Self.canvasColor
    webView.backgroundColor = bg
    webView.scrollView.backgroundColor = bg
    keepSystemStyle()
  }

  /// The WebView's appearance stays the system's under the root's override (see `followTheme`).
  @MainActor private func keepSystemStyle() {
    guard let webView = webView, let scene = webView.window?.windowScene else { return }
    let system = scene.traitCollection.userInterfaceStyle
    if webView.overrideUserInterfaceStyle != system { webView.overrideUserInterfaceStyle = system }
    if #available(iOS 17.0, *), !observingScene {
      observingScene = true
      scene.registerForTraitChanges([UITraitUserInterfaceStyle.self]) { [weak self] (_: UIWindowScene, _: UITraitCollection) in
        self?.keepSystemStyle()
      }
    }
  }
  private var observingScene = false

  /// The swipe as it moves goes to the page (`backDrag`, src/platform/back.ts), whose top screen
  /// follows the finger and decides on the lift whether it went back. A page that did not take it
  /// (a sheet open, an older page) gets Back when the swipe ends far enough, as before.
  @MainActor @objc private func edgeSwipe(_ swipe: UIScreenEdgePanGestureRecognizer) {
    guard let webView = webView else { return }
    let x = swipe.translation(in: webView).x
    let roundedX = Double((x * 2).rounded() / 2)
    switch swipe.state {
    case .began:
      dragGeneration &+= 1
      let gen = dragGeneration
      dragActive = false
      dragPending = true
      moveInFlight = false
      pendingMoveX = nil
      webView.evaluateJavaScript(
        "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag ? window.__KOONA_MOBILE__.backDrag('begin', \(roundedX), 0) : false"
      ) { [weak self, weak webView] taken, _ in
        MainActor.assumeIsolated {
          guard let self = self, self.dragGeneration == gen, self.dragPending else { return }
          self.dragPending = false
          self.dragActive = (taken as? Bool) == true
          if self.dragActive, let webView = webView, self.pendingMoveX != nil, !self.moveInFlight {
            self.flushPendingMove(webView)
          }
        }
      }
    case .changed:
      guard dragActive || dragPending else { return }
      pendingMoveX = CGFloat(roundedX)
      if dragActive && !moveInFlight {
        flushPendingMove(webView)
      }
    case .ended:
      let wasActive = dragActive || dragPending
      dragGeneration &+= 1
      dragActive = false
      dragPending = false
      moveInFlight = false
      pendingMoveX = nil
      let distance = Double(self.distance)
      let velocity = Double(swipe.velocity(in: webView).x)
      if wasActive {
        webView.evaluateJavaScript(
          "(function(){var m=window.__KOONA_MOBILE__;if(!m)return;var t=m.backDrag?m.backDrag('end',\(roundedX),\(velocity)):false;if(!t&&\(roundedX)>=\(distance))m.back();})()",
          completionHandler: nil)
      } else if x >= self.distance {
        #if DEBUG
          NSLog("Koona Pin: edge swipe, back")
        #endif
        webView.evaluateJavaScript("window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.back()", completionHandler: nil)
      }
    case .cancelled, .failed:
      let wasActive = dragActive || dragPending
      dragGeneration &+= 1
      dragActive = false
      dragPending = false
      moveInFlight = false
      pendingMoveX = nil
      if wasActive {
        webView.evaluateJavaScript(
          "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag && window.__KOONA_MOBILE__.backDrag('cancel', 0, 0)",
          completionHandler: nil)
      }
    default:
      break
    }
  }

  @MainActor private func flushPendingMove(_ webView: WKWebView) {
    guard dragActive, let x = pendingMoveX else {
      moveInFlight = false
      return
    }
    let gen = dragGeneration
    pendingMoveX = nil
    moveInFlight = true
    webView.evaluateJavaScript(
      "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag && window.__KOONA_MOBILE__.backDrag('move', \(Double(x)), 0)"
    ) { [weak self, weak webView] _, _ in
      MainActor.assumeIsolated {
        guard let self = self, self.dragGeneration == gen else { return }
        self.moveInFlight = false
        if self.dragActive, let webView = webView, self.pendingMoveX != nil {
          self.flushPendingMove(webView)
        }
      }
    }
  }

  #if DEBUG
    /// The WebView's size and safe area as the page gets them (`env(safe-area-inset-*)`), for
    /// checking a device's insets in the Simulator's log.
    @objc private func logLayout() {
      DispatchQueue.main.async {
        guard let webView = self.webView else { return }
        let insets = webView.safeAreaInsets
        let size = webView.bounds.size
        NSLog(
          "Koona Pin: layout %.0fx%.0f safe top %.0f right %.0f bottom %.0f left %.0f", size.width, size.height, insets.top,
          insets.right, insets.bottom, insets.left)
      }
    }
  #endif

  @MainActor private func ensureHapticGenerators() {
    guard hapticView !== webView else { return }
    hapticView = webView
    if #available(iOS 17.5, *), let view = webView {
      selectionGen = UISelectionFeedbackGenerator(view: view)
      lightGen = UIImpactFeedbackGenerator(style: .light, view: view)
      mediumGen = UIImpactFeedbackGenerator(style: .medium, view: view)
      notifyGen = UINotificationFeedbackGenerator(view: view)
    } else {
      selectionGen = UISelectionFeedbackGenerator()
      lightGen = UIImpactFeedbackGenerator(style: .light)
      mediumGen = UIImpactFeedbackGenerator(style: .medium)
      notifyGen = UINotificationFeedbackGenerator()
    }
  }

  /// A haptic of the page; an unknown name plays nothing. It never fails.
  @objc public func haptic(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(HapticArgs.self)
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      #if DEBUG
        NSLog("Koona Pin: haptic %@", args.kind)
      #endif
      self.ensureHapticGenerators()
      switch args.kind {
      case "selection":
        self.selectionGen?.selectionChanged()
      case "impactLight":
        self.lightGen?.impactOccurred()
      case "impactMedium":
        self.mediumGen?.impactOccurred()
      case "success":
        self.notifyGen?.notificationOccurred(.success)
      default:
        break
      }
    }
    invoke.resolve()
  }

  /// Presents UIActivityViewController for a `.kpin` file or list link (`src/platform/share.ts`).
  @objc public func share(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareArgs.self)
    if let content = args.fileContent {
      let safeName = Self.safeKpinFileName(args.fileName)
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        var createdDir: URL?
        do {
          let fm = FileManager.default
          let tmpRoot = fm.temporaryDirectory
          let cutoff = Date().addingTimeInterval(-3600)
          if let existing = try? fm.contentsOfDirectory(
            at: tmpRoot,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
          ) {
            for entry in existing where entry.lastPathComponent.hasPrefix("koona-share-") {
              let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
              if modified < cutoff {
                try? fm.removeItem(at: entry)
              }
            }
          }
          let dir = tmpRoot.appendingPathComponent("koona-share-\(UUID().uuidString)", isDirectory: true)
          try fm.createDirectory(at: dir, withIntermediateDirectories: true)
          createdDir = dir
          let fileUrl = dir.appendingPathComponent(safeName)
          try content.write(to: fileUrl, atomically: true, encoding: .utf8)
          guard self != nil else {
            try? fm.removeItem(at: dir)
            invoke.reject("Share presenter is unavailable")
            return
          }
          DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
              guard let self = self else {
                try? FileManager.default.removeItem(at: dir)
                invoke.reject("Share presenter is unavailable")
                return
              }
              self.presentShareSheet(fileUrl: fileUrl, url: nil, text: nil, tempDir: dir, invoke: invoke)
            }
          }
        } catch {
          if let dir = createdDir { try? FileManager.default.removeItem(at: dir) }
          invoke.reject(error.localizedDescription)
        }
      }
      return
    }
    let shareUrl: URL?
    let shareText: String?
    if let rawUrl = args.url?.trimmingCharacters(in: .whitespacesAndNewlines), !rawUrl.isEmpty, let url = URL(string: rawUrl) {
      shareUrl = url
      shareText = nil
    } else if let text = args.text, !text.isEmpty {
      shareUrl = nil
      shareText = text
    } else {
      invoke.reject("Nothing to share")
      return
    }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        guard let self = self else {
          invoke.reject("Share presenter is unavailable")
          return
        }
        self.presentShareSheet(fileUrl: nil, url: shareUrl, text: shareText, tempDir: nil, invoke: invoke)
      }
    }
  }

  @MainActor
  private func presentShareSheet(fileUrl: URL?, url: URL?, text: String?, tempDir: URL?, invoke: Invoke) {
    let items: [Any] = fileUrl.map { [$0] } ?? url.map { [$0] } ?? text.map { [$0] } ?? []
    guard !items.isEmpty, let webView = self.webView, let root = webView.window?.rootViewController else {
      if let dir = tempDir { try? FileManager.default.removeItem(at: dir) }
      invoke.reject("Share presenter is unavailable")
      return
    }
    var presenter = root
    while let next = presenter.presentedViewController, !next.isBeingDismissed {
      presenter = next
    }
    if presenter.isBeingDismissed || presenter.presentedViewController != nil {
      if let dir = tempDir { try? FileManager.default.removeItem(at: dir) }
      invoke.reject("Share presenter is busy")
      return
    }
    let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
    if let popover = controller.popoverPresentationController {
      let anchor: UIView = presenter.view ?? webView
      popover.sourceView = anchor
      popover.sourceRect = CGRect(x: anchor.bounds.midX, y: anchor.bounds.midY, width: 1, height: 1)
      popover.permittedArrowDirections = []
    }
    controller.completionWithItemsHandler = { _, _, _, _ in
      if let dir = tempDir {
        try? FileManager.default.removeItem(at: dir)
      }
    }
    presenter.present(controller, animated: true)
    invoke.resolve()
  }

  private static func safeKpinFileName(_ raw: String?) -> String {
    var illegal = CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters)
    illegal.insert(charactersIn: "\u{200B}\u{200C}\u{200D}\u{200E}\u{200F}\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2066}\u{2067}\u{2068}\u{2069}\u{FEFF}")
    let trimSet = CharacterSet(charactersIn: ".").union(.whitespacesAndNewlines)
    let stripped = String((raw ?? "list").unicodeScalars.filter { !illegal.contains($0) })
      .trimmingCharacters(in: trimSet)
    let base = stripped.lowercased().hasSuffix(".kpin") ? String(stripped.dropLast(5)) : stripped
    let trimmed = base.trimmingCharacters(in: trimSet)
    let finalBase = trimmed.isEmpty ? "list" : String(trimmed.prefix(64))
    return "\(finalBase).kpin"
  }
}

@_cdecl("init_plugin_koona_mobile")
func initPlugin() -> Plugin {
  return KoonaMobilePlugin()
}
