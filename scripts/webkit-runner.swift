// A window holding the system's WebKit (WKWebView, the engine Safari runs
// on), for scripts/panel-webkit-check.ts: it loads one address at one size,
// and writes a picture of the page when asked. It keeps nothing: its
// website data is not persistent. Built on demand with swiftc.
//
//   webkit-runner <url> <width> <height>
//
// On its standard input, a line "snap <path>" writes a PNG of the page and
// answers "snapped <path>"; "quit", or the end of the input, ends it.

import AppKit
import WebKit

final class Runner: NSObject, NSApplicationDelegate, WKNavigationDelegate {
  var window: NSWindow!
  var view: WKWebView!

  func applicationDidFinishLaunching(_ notification: Notification) {
    let args = CommandLine.arguments
    guard args.count == 4, let url = URL(string: args[1]),
      let width = Double(args[2]), let height = Double(args[3])
    else {
      FileHandle.standardError.write("usage: webkit-runner <url> <width> <height>\n".data(using: .utf8)!)
      exit(2)
    }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let frame = NSRect(x: 0, y: 0, width: width, height: height)
    view = WKWebView(frame: frame, configuration: config)
    view.navigationDelegate = self
    // In front, so the page counts as seen, at the screen's corner, and
    // never the key window: the user's typing stays where it was.
    window = NSWindow(
      contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "helm WebKit check"
    window.contentView = view
    if let screen = NSScreen.main {
      window.setFrameOrigin(
        NSPoint(x: screen.visibleFrame.maxX - width, y: screen.visibleFrame.minY))
    }
    window.orderFrontRegardless()
    view.load(URLRequest(url: url))
    Thread.detachNewThread { [weak self] in
      while let line = readLine() {
        if line == "quit" { break }
        if line.hasPrefix("snap ") {
          let path = String(line.dropFirst(5))
          DispatchQueue.main.async { self?.snap(path) }
        }
      }
      DispatchQueue.main.async { NSApp.terminate(nil) }
    }
  }

  func snap(_ path: String) {
    view.takeSnapshot(with: nil) { image, _ in
      if let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
        let png = bitmap.representation(using: .png, properties: [:])
      {
        try? png.write(to: URL(fileURLWithPath: path))
      }
      print("snapped \(path)")
      fflush(stdout)
    }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    print("failed \(error.localizedDescription)")
    fflush(stdout)
  }
}

let app = NSApplication.shared
let runner = Runner()
app.delegate = runner
app.setActivationPolicy(.accessory)
app.run()
