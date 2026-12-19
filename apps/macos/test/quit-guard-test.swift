// Checks quit-guard.swift's words and parsing; test/mac_app_test.ts builds and
// runs it beside that file. Exits non-zero on the first failure.

import Foundation

func expect<T: Equatable>(_ got: T, _ want: T, _ what: String, line: Int = #line) {
  if got != want {
    FileHandle.standardError.write("line \(line): \(what): got \(got), want \(want)\n".data(using: .utf8)!)
    exit(1)
  }
}

@main
enum QuitGuardTest {
  static func main() {
    expect(quitAlert(Working(count: 0, titles: []), .restart) == nil, true, "nothing working")

    let two = quitAlert(Working(count: 2, titles: ["fix login", "write docs"]), .restart)!
    expect(two.message, "2 agents are working in helm. Restart anyway?", "message")
    expect(two.button, "Restart anyway", "button")
    expect(two.detail.hasPrefix("• fix login\n• write docs\n\n"), true, "names them")
    expect(two.detail.hasSuffix("Restarting cuts them off mid-turn."), true, "says why")

    let many = quitAlert(Working(count: 5, titles: ["a", "b", "c"]), .shutDown)!
    expect(many.button, "Shut Down anyway", "shutdown button")
    expect(many.detail.contains("…and 2 more"), true, "counts the rest")

    let one = quitAlert(Working(count: 1, titles: []), .quit)!
    expect(one.message, "1 agent is working in helm. Quit anyway?", "one agent")

    expect(QuitReason(event: nil), .quit, "no event")
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEQuitApplication),
      targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
      transactionID: AETransactionID(kAnyTransactionID))
    expect(QuitReason(event: event), .quit, "ordinary quit")
    event.setAttribute(
      NSAppleEventDescriptor(enumCode: OSType(kAERestart)), forKeyword: AEKeyword(kAEQuitReason))
    expect(QuitReason(event: event), .restart, "restart")
    event.setAttribute(
      NSAppleEventDescriptor(enumCode: OSType(kAEReallyLogOut)), forKeyword: AEKeyword(kAEQuitReason))
    expect(QuitReason(event: event), .logOut, "log out")

    let local = localServer(URL(string: "http://127.0.0.1:4780/#key=abc123")!)!
    expect(local.base.absoluteString, "http://127.0.0.1:4780/", "base")
    expect(local.key, "abc123", "key")
    expect(localServer(URL(string: "https://helm.example.ts.net/")!) == nil, true, "tailnet")
    expect(localServer(URL(string: "http://127.0.0.1:4780/")!) == nil, true, "no key")

    let decoded = try! JSONDecoder().decode(
      Working.self, from: #"{"count":2,"titles":["x","y"]}"#.data(using: .utf8)!)
    expect(decoded, Working(count: 2, titles: ["x", "y"]), "decodes /working")

    // A helm that does not answer lets the quit go on, within the timeout.
    let gone = DispatchSemaphore(value: 0)
    var answer: Working? = Working(count: 9, titles: [])
    askWorking(base: URL(string: "http://127.0.0.1:1/")!, key: "k") { working in
      answer = working
      gone.signal()
    }
    expect(gone.wait(timeout: .now() + 5) == .success, true, "answers in time")
    expect(answer == nil, true, "unreachable helm says nothing")
    print("quit guard: ok")
  }
}
