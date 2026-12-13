// The screen overlay on macOS: one borderless, click-through window per screen at the screen-saver level, each a
// transparent WKWebView showing page.html. The local host (../overlay.mjs) runs it as `swift macos.swift page.html`,
// writes one JSON object a line on stdin ({ seq, svg, x, y, w, h } or { seq, clear }) and reads one answer a line
// ({ seq, ok }) once every window shows it. Coordinates are global points, top-left origin (CoreGraphics), the units
// the input tools take. Not run on this repository's machines: unverified (docs/computer-use.md).
import AppKit
import WebKit
import Foundation

let pagePath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let mainHeight = NSScreen.screens.first?.frame.height ?? 0

final class Overlay: NSObject, WKNavigationDelegate {
    let window: NSWindow
    let web: WKWebView
    let ox: CGFloat
    let oy: CGFloat
    var ready = false
    var pending: [String: Any]?
    init(screen: NSScreen) {
        let f = screen.frame
        ox = f.origin.x
        oy = mainHeight - f.origin.y - f.height
        window = NSWindow(contentRect: f, styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.ignoresMouseEvents = true
        window.level = .screenSaver
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        web = WKWebView(frame: NSRect(origin: .zero, size: f.size), configuration: WKWebViewConfiguration())
        web.setValue(false, forKey: "drawsBackground")
        web.autoresizingMask = [.width, .height]
        super.init()
        web.navigationDelegate = self
        window.contentView?.addSubview(web)
        let url = URL(fileURLWithPath: pagePath)
        web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        window.orderFrontRegardless()
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        ready = true
        if let p = pending { pending = nil; show(p) { _ in } }
    }
    func show(_ payload: [String: Any], done: @escaping (Bool) -> Void) {
        if !ready { pending = payload; done(true); return }
        var p = payload
        p["ox"] = ox
        p["oy"] = oy
        guard let data = try? JSONSerialization.data(withJSONObject: p), let json = String(data: data, encoding: .utf8) else { done(false); return }
        web.evaluateJavaScript("window.__show(\(json))") { result, error in done(error == nil && (result as? Bool ?? false)) }
    }
}

func answer(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
}

let overlays = NSScreen.screens.map { Overlay(screen: $0) }
answer(["ready": true, "monitors": overlays.count])

DispatchQueue.global().async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8), let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
        DispatchQueue.main.async {
            var left = overlays.count, ok = true
            for ov in overlays {
                ov.show(payload) { shown in
                    ok = ok && shown
                    left -= 1
                    if left == 0 { answer(["seq": payload["seq"] ?? NSNull(), "ok": ok]) }
                }
            }
        }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}

app.run()
