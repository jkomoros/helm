// helm as a Mac app: the page in windows of their own, so it has a Dock icon,
// takes part in Cmd-Tab, Mission Control and Stage Manager, and keeps its
// windows where they were left. It is only a window onto the helm that runs
// already; it starts nothing, and quitting it stops nothing.
//
// It finds helm as `deno task open` does, by asking that script for the
// address (`--print`): the tailnet one when `tailscale serve` has helm, else
// loopback with the local key in the fragment. scripts/mac-app.sh builds it.

import AppKit
import UserNotifications
import WebKit

let info = Bundle.main.infoDictionary ?? [:]
/** The helm checkout whose `deno task open` names the address. */
let projectDir = info["HelmProjectDir"] as? String ?? ""
let denoPath = info["HelmDeno"] as? String ?? "deno"

struct Failure: Error { let message: String }

/**
 * Asks `deno task open --print` where helm is; with `--local`, its loopback
 * address and local key, which the quit guard (quit-guard.swift) asks on.
 */
func findAddress(local: Bool = false) -> Result<URL, Failure> {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: denoPath)
  process.arguments = ["task", "-q", "open", "--print"] + (local ? ["--local"] : [])
  process.currentDirectoryURL = URL(fileURLWithPath: projectDir)
  let out = Pipe()
  let err = Pipe()
  process.standardOutput = out
  process.standardError = err
  do {
    try process.run()
  } catch {
    return .failure(Failure(message: "Could not run \(denoPath): \(error.localizedDescription)"))
  }
  let output = out.fileHandleForReading.readDataToEndOfFile()
  let errors = err.fileHandleForReading.readDataToEndOfFile()
  process.waitUntilExit()
  let text = String(decoding: output, as: UTF8.self)
    .trimmingCharacters(in: .whitespacesAndNewlines)
  guard process.terminationStatus == 0, let url = URL(string: text),
    url.scheme != nil
  else {
    let why = String(decoding: errors, as: UTF8.self)
    return .failure(
      Failure(message: "deno task open --print in \(projectDir) failed. \(why)"))
  }
  return .success(url)
}

/** The address with no fragment: what is safe to show or hand on. */
func withoutKey(_ url: URL) -> URL {
  guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
    parts.fragment?.hasPrefix("key=") == true
  else { return url }
  parts.fragment = nil
  return parts.url ?? url
}

func sameOrigin(_ a: URL, _ b: URL) -> Bool {
  a.scheme == b.scheme && a.host == b.host && a.port == b.port
}

enum Route {
  /** helm's page itself, at any route of its own: shown in the window. */
  case page
  /** Something else helm serves, or a frame's own blank or inline document. */
  case here
  /** Anywhere else, which the user asked for: the default browser. */
  case browser
  /** Anywhere else that the user did not ask for: nowhere. */
  case drop
}

/**
 * Where a navigation goes. helm's own pages stay in the app; anything off
 * helm that the user started (a click, a form, a new window, or the main
 * frame leaving helm by any means) goes to the default browser, `mailto:`
 * and the like to their own apps. A frame wandering off helm on its own is
 * stopped. Before helm is found the window shows only helm's own notices.
 */
func route(_ url: URL, home: URL?, mainFrame: Bool, clicked: Bool) -> Route {
  let scheme = url.scheme?.lowercased() ?? ""
  if ["about", "data", "blob"].contains(scheme) { return .here }
  guard let home else { return .drop }
  if sameOrigin(url, home) {
    let path = url.path.isEmpty ? "/" : url.path
    let homePath = home.path.isEmpty ? "/" : home.path
    return path == homePath ? .page : .here
  }
  return mainFrame || clicked ? .browser : .drop
}

func escape(_ text: String) -> String {
  text.replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
}

/**
 * A page of the app's own, in helm's colours, for while there is no helm to
 * show: never a blank white window.
 */
func notice(_ message: String, detail: String = "") -> String {
  """
  <!doctype html><meta name="color-scheme" content="light dark">
  <style>
  :root { --bg: #fbfaf8; --text: #1d1c1a; --muted: #6d6a64; --accent: #2f5fd0; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #17181a; --text: #e8e6e1; --muted: #9a968f; --accent: #6f95f0; }
  }
  html, body { height: 100%; margin: 0; background: var(--bg); }
  body { display: grid; place-content: center; text-align: center;
    font: 14px -apple-system, system-ui, sans-serif; color: var(--text); }
  p { margin: 0.4em 2em; }
  .detail { color: var(--muted); font-size: 12px; max-width: 36em; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%;
    background: var(--accent); margin-right: 0.6em; vertical-align: middle;
    animation: pulse 1.2s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: 0.25; } }
  </style>
  <p><span class="dot"></span>\(escape(message))</p>
  <p class="detail">\(escape(detail))</p>
  """
}

/** One window onto helm. */
final class HelmWindow: NSObject, WKNavigationDelegate, WKUIDelegate,
  WKScriptMessageHandler, NSWindowDelegate
{
  static let configuration: WKWebViewConfiguration = {
    let configuration = WKWebViewConfiguration()
    // One store for every window, kept between launches: the page keeps the
    // local key and its drafts there.
    configuration.websiteDataStore = .default()
    configuration.applicationNameForUserAgent = "helm-mac"
    return configuration
  }()

  let window: NSWindow
  let webView: WKWebView
  let app: AppDelegate
  private var titleObservation: NSKeyValueObservation?
  private var retry: Timer?
  /** How many times in a row helm has not answered: the wait grows with it. */
  private var misses = 0
  /** Where this window was sent, to go back to when helm answers again. */
  private var target: URL?

  init(app: AppDelegate, first: Bool) {
    self.app = app
    let configuration = HelmWindow.configuration.copy() as! WKWebViewConfiguration
    configuration.userContentController = WKUserContentController()
    webView = WKWebView(frame: .zero, configuration: configuration)
    webView.allowsBackForwardNavigationGestures = false
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1200, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    super.init()
    // The page's bridge (src/client/app-window.ts). The handler is held
    // weakly, so the window can go.
    configuration.userContentController.add(WeakHandler(self), name: "helm")
    webView.navigationDelegate = self
    webView.uiDelegate = self
    window.contentView = webView
    window.title = "helm"
    window.tabbingMode = .disallowed
    window.delegate = self
    window.isReleasedWhenClosed = false
    if first {
      window.setFrameAutosaveName("helm")
      if !window.setFrameUsingName("helm") { window.center() }
    } else if let key = NSApp.keyWindow {
      window.setFrame(key.frame.offsetBy(dx: 24, dy: -24), display: false)
    } else {
      window.center()
    }
    titleObservation = webView.observe(\.title) { [weak self] view, _ in
      let title = view.title ?? ""
      self?.window.title = title.isEmpty ? "helm" : title
    }
  }

  func load(_ url: URL) {
    target = url
    retry?.invalidate()
    webView.load(URLRequest(url: url))
  }

  func show(_ message: String, detail: String = "") {
    webView.loadHTMLString(notice(message, detail: detail), baseURL: nil)
  }

  /** Loads again what this window shows, or showed before helm went away. */
  func reload() {
    if webView.url?.scheme?.hasPrefix("http") == true {
      webView.reload()
    } else if let place = target ?? app.address {
      load(place)
    }
  }

  /** The address of what is open, as the page itself would copy it. */
  var link: URL? {
    guard let url = webView.url, url.scheme?.hasPrefix("http") == true
    else { return app.address.map(withoutKey) }
    return withoutKey(url)
  }

  // Navigation: see `route`.

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    let clicked = [.linkActivated, .formSubmitted, .formResubmitted]
      .contains(action.navigationType)
    switch route(
      url, home: app.address, mainFrame: action.targetFrame?.isMainFrame ?? true,
      clicked: clicked)
    {
    case .here, .page: decisionHandler(.allow)
    case .browser:
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
    case .drop: decisionHandler(.cancel)
    }
  }

  /**
   * `window.open`, links to a new tab and ⌘-click. helm keeps to one window
   * (File › New Window alone makes another): one of helm's own pages loads in
   * this one, and the rest goes to the browser.
   */
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    guard let url = action.request.url else { return nil }
    switch route(url, home: app.address, mainFrame: true, clicked: true) {
    case .page: load(url)
    // An attached image and the like: open, but not in helm's place.
    case .here where url.scheme?.hasPrefix("http") == true,
      .browser:
      NSWorkspace.shared.open(url)
    case .here, .drop: break
    }
    return nil
  }

  /**
   * helm's page answered 502 to 504, a proxy's word that helm is not there
   * (a 500 is helm's own, and is shown): while helm restarts, `tailscale serve`
   * answers 502 with an empty body, which would otherwise be a blank white
   * window that nothing ever reloads.
   */
  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    guard response.isForMainFrame,
      let http = response.response as? HTTPURLResponse,
      (502...504).contains(http.statusCode)
    else { return decisionHandler(.allow) }
    decisionHandler(.cancel)
    if let url = http.url { target = url }
    waitForHelm("it answered \(http.statusCode)")
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if webView.url?.scheme?.hasPrefix("http") == true { misses = 0 }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    failed(error)
  }

  func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error
  ) {
    failed(error)
  }

  private func failed(_ error: Error) {
    let error = error as NSError
    if error.code == NSURLErrorCancelled { return }
    // The load cancelled above, for its 502, is already handled.
    if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
    if let url = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL,
      url.scheme?.hasPrefix("http") == true
    {
      target = url
    }
    waitForHelm(error.localizedDescription)
  }

  /**
   * helm is restarting, or not running: say so, ask quietly with a growing
   * wait until it answers, then load again what was open.
   */
  private func waitForHelm(_ why: String) {
    let place = target.map { withoutKey($0).absoluteString } ?? "helm"
    show(
      "helm is restarting…",
      detail: "\(place) is not answering yet (\(why)). This window reloads once it does.")
    schedule()
  }

  private func schedule() {
    retry?.invalidate()
    let waits: [TimeInterval] = [0.5, 1, 1, 2, 2, 3, 5]
    let wait = waits[min(misses, waits.count - 1)]
    misses += 1
    retry = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) {
      [weak self] _ in self?.probe()
    }
  }

  /** Asks helm without touching the window, so the notice does not flicker. */
  private func probe() {
    guard let target else { return }
    var request = URLRequest(url: withoutKey(target), timeoutInterval: 5)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    URLSession.shared.dataTask(with: request) { [weak self] _, response, _ in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      DispatchQueue.main.async {
        guard let self, self.target == target else { return }
        if status > 0 && !(502...504).contains(status) {
          self.load(target)
        } else {
          self.schedule()
        }
      }
    }.resume()
  }

  // What a browser would otherwise do for the page.

  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { response in
      completionHandler(response == .alertFirstButtonReturn)
    }
  }

  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { response in
      completionHandler(response == .OK ? panel.urls : nil)
    }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    // WebKit gives the bridge to every frame: a panel's, and an agent's HTML
    // page beside a session (/local-files/), which may come from anywhere.
    // Only helm's own page speaks through it.
    guard message.frameInfo.isMainFrame,
      message.frameInfo.request.url?.path.hasPrefix("/local-files/") != true,
      let body = message.body as? [String: Any]
    else { return }
    if body["type"] as? String == "quiet-alerts" {
      app.quiet.schedule(body["alerts"] as? [[String: Any]] ?? [])
      app.quiet.deliver(to: self)
      return
    }
    if body["type"] as? String == "badge" {
      app.badge.show(
        label: body["label"] as? String ?? "", color: body["color"] as? String ?? "",
        mark: body["mark"] as? String ?? "", accent: body["accent"] as? String ?? "")
      return
    }
    guard body["type"] as? String == "open-in-browser",
      let text = body["url"] as? String, let url = URL(string: text),
      url.scheme?.hasPrefix("http") == true
    else { return }
    NSWorkspace.shared.open(withoutKey(url))
  }

  func windowWillClose(_ notification: Notification) {
    retry?.invalidate()
    app.closed(self)
  }
}

/** "#rrggbb" as a colour, or nil. */
func color(hex: String) -> NSColor? {
  var text = hex.trimmingCharacters(in: .whitespaces)
  guard text.hasPrefix("#") else { return nil }
  text.removeFirst()
  if text.count == 3 { text = text.map { "\($0)\($0)" }.joined() }
  guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
  return NSColor(
    srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
    blue: CGFloat(value & 0xff) / 255, alpha: 1)
}

/** Dark text on a light fill, white on a deep one. */
func ink(on fill: NSColor) -> NSColor {
  let rgb = fill.usingColorSpace(.sRGB) ?? fill
  let light = 0.2126 * rgb.redComponent + 0.7152 * rgb.greenComponent
    + 0.0722 * rgb.blueComponent > 0.5
  return light ? NSColor(srgbRed: 0.24, green: 0.1, blue: 0.03, alpha: 1) : .white
}

/**
 * The Dock icon, with a pill in its corner saying how many things wait on the
 * user, in the page's own amber (`--waiting`) rather than the system's red,
 * which `badgeLabel` would draw; and, when this helm has a name, mark or
 * colour (src/shared/instance.ts), its mark on a disc of its colour in the
 * opposite corner, so two helms' icons differ in the Dock. The page says what
 * (src/client/tab.ts).
 */
final class BadgeTile: NSView {
  var label = ""
  var fill = NSColor(srgbRed: 0.94, green: 0.65, blue: 0.23, alpha: 1)
  var mark = ""
  var accent: NSColor? = nil

  override func draw(_ dirty: NSRect) {
    NSApp.applicationIconImage?.draw(in: bounds)
    drawMark()
    drawPill()
  }

  private func drawMark() {
    guard !mark.isEmpty || accent != nil else { return }
    let side = bounds.width
    let diameter = side * 0.44
    let disc = NSRect(
      x: bounds.minX + side * 0.02, y: bounds.minY + side * 0.02,
      width: diameter, height: diameter)
    let path = NSBezierPath(ovalIn: disc)
    let back = accent ?? NSColor(srgbRed: 0.15, green: 0.15, blue: 0.17, alpha: 1)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
    shadow.shadowBlurRadius = side * 0.03
    shadow.shadowOffset = NSSize(width: 0, height: -side * 0.01)
    shadow.set()
    back.setFill()
    path.fill()
    NSGraphicsContext.restoreGraphicsState()
    NSColor.white.withAlphaComponent(0.9).setStroke()
    path.lineWidth = max(1, side * 0.014)
    path.stroke()
    guard !mark.isEmpty else { return }
    let font = NSFont.systemFont(ofSize: diameter * 0.56, weight: .bold)
    let text = NSAttributedString(
      string: mark, attributes: [.font: font, .foregroundColor: ink(on: back)])
    let size = text.size()
    text.draw(
      at: NSPoint(x: disc.midX - size.width / 2, y: disc.midY - size.height / 2))
  }

  private func drawPill() {
    guard !label.isEmpty else { return }
    let side = bounds.width
    let font = NSFont.systemFont(ofSize: side * 0.24, weight: .bold)
    let text = NSAttributedString(
      string: label, attributes: [.font: font, .foregroundColor: ink(on: fill)])
    let size = text.size()
    let height = side * 0.36
    let width = max(height, size.width + height * 0.6)
    let pill = NSRect(
      x: bounds.maxX - width - side * 0.02, y: bounds.maxY - height - side * 0.02,
      width: width, height: height)
    let path = NSBezierPath(roundedRect: pill, xRadius: height / 2, yRadius: height / 2)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
    shadow.shadowBlurRadius = side * 0.03
    shadow.shadowOffset = NSSize(width: 0, height: -side * 0.01)
    shadow.set()
    fill.setFill()
    path.fill()
    NSGraphicsContext.restoreGraphicsState()
    // The favicon's brown rim, so the pill reads as part of the face.
    NSColor(srgbRed: 0.48, green: 0.2, blue: 0.08, alpha: 1).setStroke()
    path.lineWidth = max(1, side * 0.012)
    path.stroke()
    text.draw(
      at: NSPoint(x: pill.midX - size.width / 2, y: pill.midY - size.height / 2))
  }
}

/** The Dock tile, drawn by `BadgeTile` once anything waits. */
final class Badge {
  private let tile = BadgeTile()

  func show(label: String, color hex: String, mark: String = "", accent: String = "") {
    let dock = NSApp.dockTile
    if label.isEmpty && mark.isEmpty && accent.isEmpty {
      guard dock.contentView != nil else { return }
      dock.contentView = nil
    } else {
      tile.label = label
      tile.mark = mark
      tile.accent = color(hex: accent)
      if let fill = color(hex: hex) { tile.fill = fill }
      tile.frame = NSRect(origin: .zero, size: dock.size)
      dock.contentView = tile
    }
    dock.display()
  }
}

/**
 * Quiet's end, told by the system even when helm is not in front
 * (docs/quiet.md): five minutes before, and at "Demo over?". The page says
 * when (src/client/quiet-alerts.ts); a tap on Snooze or End quiet goes back
 * to the page, which sends the user's `set-quiet`. These are the only
 * notifications helm posts.
 */
final class QuietNotifications: NSObject, UNUserNotificationCenterDelegate {
  static let ids = ["quiet-soon", "quiet-over"]
  static let category = "quiet"
  weak var app: AppDelegate?
  /** A tap that came with no page to take it: given to the next that loads. */
  private var pending: String?
  private var asked = false

  func start(app: AppDelegate) {
    self.app = app
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    let actions = [
      UNNotificationAction(identifier: "snooze-15", title: "Snooze 15m", options: []),
      UNNotificationAction(identifier: "snooze-60", title: "Snooze 1h", options: []),
      UNNotificationAction(identifier: "end", title: "End quiet", options: [.destructive]),
    ]
    center.setNotificationCategories([
      UNNotificationCategory(
        identifier: QuietNotifications.category, actions: actions, intentIdentifiers: [],
        options: [])
    ])
  }

  /** Replaces what is scheduled with these: `{id, at (ms), title, body}`. */
  func schedule(_ alerts: [[String: Any]]) {
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: QuietNotifications.ids)
    let now = Date().timeIntervalSince1970
    let due = alerts.compactMap { alert -> UNNotificationRequest? in
      guard let id = alert["id"] as? String, QuietNotifications.ids.contains(id),
        let at = alert["at"] as? Double
      else { return nil }
      let wait = at / 1000 - now
      // A moment already past is not told late.
      guard wait > 0 else { return nil }
      let content = UNMutableNotificationContent()
      content.title = alert["title"] as? String ?? "Quiet ends soon"
      content.body = alert["body"] as? String ?? ""
      content.sound = .default
      content.categoryIdentifier = QuietNotifications.category
      content.interruptionLevel = .active
      return UNNotificationRequest(
        identifier: id, content: content,
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false))
    }
    guard !due.isEmpty else { return }
    let add = { for request in due { center.add(request) } }
    if asked { return add() }
    center.requestAuthorization(options: [.alert, .sound]) { [weak self] _, _ in
      DispatchQueue.main.async {
        self?.asked = true
        add()
      }
    }
  }

  /** Nothing is told after helm's app is gone: no page could act on it. */
  func clear() {
    UNUserNotificationCenter.current()
      .removePendingNotificationRequests(withIdentifiers: QuietNotifications.ids)
  }

  /** Gives a page the tap that waited for one. */
  func deliver(to window: HelmWindow) {
    guard let action = pending else { return }
    pending = nil
    send(action, to: window)
  }

  private func send(_ action: String, to window: HelmWindow) {
    let detail: String
    switch action {
    case "snooze-15": detail = #"{"action":"snooze","minutes":15}"#
    case "snooze-60": detail = #"{"action":"snooze","minutes":60}"#
    case "end": detail = #"{"action":"end"}"#
    default: return
    }
    window.webView.evaluateJavaScript(
      "dispatchEvent(new CustomEvent('helm-quiet', {detail: \(detail)}))",
      completionHandler: nil)
  }

  /** Shown even with helm in front: it must not be missed. */
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler:
      @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    defer { completionHandler() }
    guard let app else { return }
    let action = response.actionIdentifier
    if action == UNNotificationDefaultActionIdentifier {
      // The notification itself: bring helm forward, where the banner is.
      NSApp.activate(ignoringOtherApps: true)
      if app.windows.isEmpty { app.openWindow(at: nil) }
      app.current?.window.makeKeyAndOrderFront(nil)
      return
    }
    // A page showing helm takes it now; else one is opened and takes it as
    // it says it is there.
    if let window = app.windows.first(where: {
      $0.webView.url?.scheme?.hasPrefix("http") == true
    }) {
      send(action, to: window)
    } else {
      pending = action
      if app.windows.isEmpty { app.openWindow(at: nil) }
    }
  }
}

/** Keeps the content controller from holding its window alive. */
final class WeakHandler: NSObject, WKScriptMessageHandler {
  weak var target: WKScriptMessageHandler?
  init(_ target: WKScriptMessageHandler) { self.target = target }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    target?.userContentController(controller, didReceive: message)
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  var address: URL?
  /** helm's loopback address and key, for the quit guard. Nil: never ask. */
  var local: (base: URL, key: String)?
  /** A quit is held on the question, so another waits behind none. */
  var holding = false
  var windows: [HelmWindow] = []
  let badge = Badge()
  let quiet = QuietNotifications()

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = mainMenu()
    quiet.start(app: self)
    let first = openWindow(at: nil)
    first.show("Finding helm…")
    DispatchQueue.global().async {
      let found = findAddress()
      DispatchQueue.main.async {
        switch found {
        case .success(let url):
          self.address = url
          for window in self.windows { window.load(url) }
        case .failure(let why):
          for window in self.windows { window.show(why.message) }
        }
      }
      if case .success(let url) = findAddress(local: true), let found = localServer(url) {
        DispatchQueue.main.async { self.local = found }
      }
    }
  }

  /**
   * Holds a quit while agents are working (quit-guard.swift): a restart,
   * logout or shutdown, or ⌘Q. Asks helm for at most two seconds; when it
   * cannot say, or nothing is working, the quit goes on.
   */
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let local else { return .terminateNow }
    if holding { return .terminateCancel }
    holding = true
    let reason = QuitReason(event: NSAppleEventManager.shared().currentAppleEvent)
    askWorking(base: local.base, key: local.key) { working in
      DispatchQueue.main.async {
        guard let working, let words = quitAlert(working, reason) else {
          self.holding = false
          return NSApp.reply(toApplicationShouldTerminate: true)
        }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = words.message
        alert.informativeText = words.detail
        alert.addButton(withTitle: words.button)
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        let go = alert.runModal() == .alertFirstButtonReturn
        self.holding = false
        NSApp.reply(toApplicationShouldTerminate: go)
      }
    }
    return .terminateLater
  }

  func applicationWillTerminate(_ notification: Notification) {
    quiet.clear()
  }

  @discardableResult
  func openWindow(at url: URL?) -> HelmWindow {
    let window = HelmWindow(app: self, first: windows.isEmpty)
    windows.append(window)
    if let url = url ?? address { window.load(url) }
    window.window.makeKeyAndOrderFront(nil)
    return window
  }

  func closed(_ window: HelmWindow) {
    windows.removeAll { $0 === window }
    // No page left to keep the count true: show none rather than a stale one.
    if windows.isEmpty { badge.show(label: "", color: "") }
  }

  /** The Dock icon clicked with every window closed opens one. */
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool)
    -> Bool
  {
    if !hasVisibleWindows { openWindow(at: nil) }
    return true
  }

  var current: HelmWindow? {
    windows.first { $0.window == NSApp.keyWindow } ?? windows.first
  }

  @objc func newWindow(_ sender: Any?) { openWindow(at: nil) }

  /** Opens the page's quick router, when the page did not take ⌘N itself. */
  @objc func route(_ sender: Any?) {
    current?.webView.evaluateJavaScript(
      "dispatchEvent(new Event('helm-route'))", completionHandler: nil)
  }

  @objc func copyLink(_ sender: Any?) {
    guard let link = current?.link else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(link.absoluteString, forType: .string)
  }

  @objc func openInBrowser(_ sender: Any?) {
    guard let link = current?.link else { return }
    NSWorkspace.shared.open(link)
  }

  @objc func reload(_ sender: Any?) {
    current?.reload()
  }

  @objc func zoomIn(_ sender: Any?) { current?.webView.pageZoom += 0.1 }
  @objc func zoomOut(_ sender: Any?) {
    if let view = current?.webView { view.pageZoom = max(0.5, view.pageZoom - 0.1) }
  }
  @objc func actualSize(_ sender: Any?) { current?.webView.pageZoom = 1 }

  func mainMenu() -> NSMenu {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      let holder = NSMenuItem()
      holder.submenu = menu
      main.addItem(holder)
      return menu
    }
    func item(
      _ title: String, _ action: Selector?, _ key: String,
      _ modifiers: NSEvent.ModifierFlags = .command
    ) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      return item
    }
    let shift: NSEvent.ModifierFlags = [.command, .shift]
    _ = submenu(
      "helm",
      [
        item("About helm", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
        .separator(),
        item("Hide helm", #selector(NSApplication.hide(_:)), "h"),
        item(
          "Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h",
          [.command, .option]),
        item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
        .separator(),
        item("Quit helm", #selector(NSApplication.terminate(_:)), "q"),
      ])
    _ = submenu(
      "File",
      [
        // ⌘N is the page's: its quick router (src/client/quick-route.ts).
        item("Route…", #selector(route(_:)), "n"),
        item("New Window", #selector(newWindow(_:)), "n", shift),
        .separator(),
        item("Copy Link", #selector(copyLink(_:)), "c", shift),
        item("Open in Browser", #selector(openInBrowser(_:)), "o", shift),
        .separator(),
        item("Close Window", #selector(NSWindow.performClose(_:)), "w"),
      ])
    // Without these the page gets no copy and paste: WebKit answers the
    // standard actions, but only a menu sends them.
    _ = submenu(
      "Edit",
      [
        item("Undo", Selector(("undo:")), "z"),
        item("Redo", Selector(("redo:")), "z", shift),
        .separator(),
        item("Cut", #selector(NSText.cut(_:)), "x"),
        item("Copy", #selector(NSText.copy(_:)), "c"),
        item("Paste", #selector(NSText.paste(_:)), "v"),
        item("Select All", #selector(NSText.selectAll(_:)), "a"),
      ])
    _ = submenu(
      "View",
      [
        item("Reload", #selector(reload(_:)), "r"),
        .separator(),
        item("Actual Size", #selector(actualSize(_:)), "0"),
        item("Zoom In", #selector(zoomIn(_:)), "+"),
        item("Zoom Out", #selector(zoomOut(_:)), "-"),
        .separator(),
        item(
          "Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f",
          [.command, .control]),
      ])
    let window = submenu(
      "Window",
      [
        item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
        item("Zoom", #selector(NSWindow.performZoom(_:)), ""),
        .separator(),
        item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)), ""),
      ])
    NSApp.windowsMenu = window
    return main
  }
}

// With quit-guard.swift beside it, this file is not the program's main file,
// so the program starts here.
@main
enum Main {
  static func main() {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    // The application holds its delegate weakly.
    withExtendedLifetime(delegate) { app.run() }
  }
}
