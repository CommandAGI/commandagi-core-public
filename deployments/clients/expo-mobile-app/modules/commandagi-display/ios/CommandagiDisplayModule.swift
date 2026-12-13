import ExpoModulesCore
import UIKit
import WebKit

/**
 * CommandagiDisplayModule (iOS) — external displays for CommandAGI presence.
 *
 * Enumeration is real: `UIScreen.screens` beyond index 0 are external screens — USB-C DisplayPort
 * (iPhone 15+/iPads) and AirPlay screens the user has connected via Control Center both surface here.
 * Presenting a scene binds a `UIWindow` to the external `UIScreen` and hosts a `WKWebView` loading the
 * same `@commandagi/core` renderer HTML the in-app WebView uses; `evalExternalJs` drives it live.
 *
 * When no external screen is attached, `listExternalDisplays()` returns `[]` and present/eval/clear are
 * no-ops — the phone's own-screen presence is entirely unaffected.
 */
public final class CommandagiDisplayModule: Module {
  private var externalWindow: UIWindow?
  private var webView: WKWebView?
  private var connectObserver: NSObjectProtocol?
  private var disconnectObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("CommandagiDisplay")

    Events("onDisplaysChanged")

    OnStartObserving {
      self.registerScreenObservers()
    }

    OnStopObserving {
      self.unregisterScreenObservers()
    }

    AsyncFunction("listExternalDisplays") { () -> [[String: Any]] in
      return Self.onMainSync { self.enumerate() }
    }

    AsyncFunction("presentHtml") { (displayId: String, html: String) -> Bool in
      return Self.onMainSync { self.present(displayId: displayId, html: html) }
    }

    AsyncFunction("evalExternalJs") { (js: String) -> Void in
      Self.onMainSync {
        self.webView?.evaluateJavaScript(js, completionHandler: nil)
      }
    }

    AsyncFunction("clearExternal") { () -> Void in
      Self.onMainSync { self.clear() }
    }

    OnDestroy {
      self.unregisterScreenObservers()
      Self.onMainSync { self.clear() }
    }
  }

  // MARK: - Enumeration

  private func externalScreens() -> [(index: Int, screen: UIScreen)] {
    let screens = UIScreen.screens
    guard screens.count > 1 else { return [] }
    var out: [(Int, UIScreen)] = []
    for (i, s) in screens.enumerated() where s != UIScreen.main {
      out.append((i, s))
    }
    return out
  }

  private func enumerate() -> [[String: Any]] {
    return externalScreens().map { pair in
      let native = pair.screen.nativeBounds.size
      return [
        "id": String(pair.index),
        "name": "External display",
        "width": Int(native.width),
        "height": Int(native.height),
        "scale": Double(pair.screen.scale),
      ]
    }
  }

  private func pickScreen(_ displayId: String) -> UIScreen? {
    let externals = externalScreens()
    if externals.isEmpty { return nil }
    if !displayId.isEmpty, let match = externals.first(where: { String($0.index) == displayId }) {
      return match.screen
    }
    return externals.first?.screen
  }

  // MARK: - Present lifecycle (main thread)

  private func present(displayId: String, html: String) -> Bool {
    guard let screen = pickScreen(displayId) else { return false }

    // Reuse the window if it's already bound to this screen — just reload.
    if let win = externalWindow, win.screen == screen, let wv = webView {
      wv.loadHTMLString(html, baseURL: nil)
      return true
    }
    clear()

    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    let wv = WKWebView(frame: screen.bounds, configuration: config)
    wv.isOpaque = true
    wv.backgroundColor = .black
    wv.scrollView.isScrollEnabled = false

    let root = UIViewController()
    root.view = wv

    let window = UIWindow(frame: screen.bounds)
    window.screen = screen
    window.rootViewController = root
    window.isHidden = false

    externalWindow = window
    webView = wv
    wv.loadHTMLString(html, baseURL: nil)
    return true
  }

  private func clear() {
    externalWindow?.isHidden = true
    externalWindow?.rootViewController = nil
    externalWindow = nil
    webView = nil
  }

  // MARK: - Hotplug

  private func registerScreenObservers() {
    if connectObserver != nil { return }
    let nc = NotificationCenter.default
    connectObserver = nc.addObserver(
      forName: UIScreen.didConnectNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.sendEvent("onDisplaysChanged", [:])
    }
    disconnectObserver = nc.addObserver(
      forName: UIScreen.didDisconnectNotification, object: nil, queue: .main
    ) { [weak self] _ in
      // If the presented screen went away, drop the dead window.
      if let self = self, let win = self.externalWindow, !UIScreen.screens.contains(win.screen) {
        self.clear()
      }
      self?.sendEvent("onDisplaysChanged", [:])
    }
  }

  private func unregisterScreenObservers() {
    let nc = NotificationCenter.default
    if let o = connectObserver { nc.removeObserver(o); connectObserver = nil }
    if let o = disconnectObserver { nc.removeObserver(o); disconnectObserver = nil }
  }

  // MARK: - Util

  /** Run `block` on the main thread and return its result, avoiding a same-thread deadlock. */
  private static func onMainSync<T>(_ block: () -> T) -> T {
    if Thread.isMainThread { return block() }
    return DispatchQueue.main.sync(execute: block)
  }
}
