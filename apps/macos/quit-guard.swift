// Holds a quit while agents are working, as the Claude desktop app does: when
// macOS asks helm.app to quit for a restart, logout or shutdown (or the user
// presses ⌘Q), it asks helm's server how many sessions a quit would cut off
// mid-turn, and if any, asks the user before it lets the quit go on.
//
// helm.app is only a window onto helm, so quitting it stops no agent. A
// restart of the Mac does, and macOS asks every app first: that ask is the one
// place helm can say so. A ⌘Q gets the same question, so the two never differ.
//
// What lives here takes no AppKit, so test/mac_app_test.ts can build it with a
// test of its own.

import Foundation

/** Why macOS asked the app to quit, from the quit Apple event's reason. */
enum QuitReason: Equatable {
  case quit, restart, shutDown, logOut

  /** Reads `kAEQuitReason` from the quit event; an ordinary quit has none. */
  init(event: NSAppleEventDescriptor?) {
    let reason = event?.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason))?
      .enumCodeValue
    switch reason {
    case OSType(kAERestart), OSType(kAEShowRestartDialog): self = .restart
    case OSType(kAEShutDown), OSType(kAEShowShutdownDialog): self = .shutDown
    case OSType(kAELogOut), OSType(kAEReallyLogOut):
      self = .logOut
    default: self = .quit
    }
  }

  /** The verb the alert offers, as in "Restart anyway". */
  var verb: String {
    switch self {
    case .quit: return "Quit"
    case .restart: return "Restart"
    case .shutDown: return "Shut Down"
    case .logOut: return "Log Out"
    }
  }

  /** The act, as in "Restarting cuts them off". */
  var doing: String {
    switch self {
    case .quit: return "Quitting"
    case .restart: return "Restarting"
    case .shutDown: return "Shutting down"
    case .logOut: return "Logging out"
    }
  }
}

/** What helm's `/working` answers (src/web/working.ts). */
struct Working: Decodable, Equatable {
  let count: Int
  let titles: [String]
}

/** The alert's words, or nil when nothing is working and the quit goes on. */
func quitAlert(_ working: Working, _ reason: QuitReason)
  -> (message: String, detail: String, button: String)?
{
  guard working.count > 0 else { return nil }
  let agents = working.count == 1 ? "1 agent is" : "\(working.count) agents are"
  var detail = ""
  if !working.titles.isEmpty {
    detail = working.titles.map { "• \($0)" }.joined(separator: "\n")
    let more = working.count - working.titles.count
    if more > 0 { detail += "\n…and \(more) more" }
    detail += "\n\n"
  }
  detail +=
    reason == .quit
    ? "Quitting helm.app stops none of them, but a restart of the Mac would cut them off."
    : "\(reason.doing) cuts them off mid-turn."
  return (
    "\(agents) working in helm. \(reason.verb) anyway?", detail, "\(reason.verb) anyway"
  )
}

/**
 * helm's loopback address and local key, from what `deno task open --print
 * --local` names (`http://127.0.0.1:PORT/#key=KEY`). Nil for anything else.
 */
func localServer(_ url: URL) -> (base: URL, key: String)? {
  guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
    parts.scheme == "http", parts.host == "127.0.0.1",
    let fragment = parts.fragment, fragment.hasPrefix("key=")
  else { return nil }
  let key = String(fragment.dropFirst("key=".count))
  guard !key.isEmpty else { return nil }
  parts.fragment = nil
  parts.path = "/"
  guard let base = parts.url else { return nil }
  return (base, key)
}

/**
 * Asks helm what is working, and gives nil if it cannot say within `timeout`:
 * a broken or stopped helm never holds a restart.
 */
func askWorking(
  base: URL, key: String, timeout: TimeInterval = 2,
  done: @escaping (Working?) -> Void
) {
  var request = URLRequest(
    url: base.appendingPathComponent("working"), timeoutInterval: timeout)
  request.cachePolicy = .reloadIgnoringLocalCacheData
  request.setValue(key, forHTTPHeaderField: "X-Helm-Key")
  let config = URLSessionConfiguration.ephemeral
  config.timeoutIntervalForRequest = timeout
  config.timeoutIntervalForResource = timeout
  let session = URLSession(configuration: config)
  session.dataTask(with: request) { data, response, _ in
    session.finishTasksAndInvalidate()
    guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
      let working = try? JSONDecoder().decode(Working.self, from: data)
    else { return done(nil) }
    done(working)
  }.resume()
}
