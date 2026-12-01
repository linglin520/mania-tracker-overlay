#!/bin/bash
# Extract the release artifact and launch it through macOS Launch Services.
set -euo pipefail
case "${1:-}" in
  arm64) expected_cpu=arm64 ;;
  x64) expected_cpu=x86_64 ;;
  *) echo "Usage: bash scripts/smoke-mac-package.sh arm64|x64" >&2; exit 2 ;;
esac
test "$(uname -m)" = "$expected_cpu"
temp=$(mktemp -d "${TMPDIR:-/tmp}/mania-release-test.XXXXXX")
# Electron may flush the profile for a moment after its window closes.
cleanup() {
  node -e 'require("node:fs").rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })' "$temp"
}
trap cleanup EXIT
ditto -x -k "dist/Mania-Tracker-Overlay-macOS-$1.zip" "$temp"
bundle="$temp/Mania-Tracker-Overlay/Mania Tracker Overlay.app"
info="$bundle/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw -o - "$info")" = io.github.linglin520.maniatrackeroverlay
executable=$(plutil -extract CFBundleExecutable raw -o - "$info")
test "$(lipo -archs "$bundle/Contents/MacOS/$executable")" = "$expected_cpu"
codesign --verify --deep --strict --verbose=2 "$bundle"
cmp main.cjs "$bundle/Contents/Resources/app/main.cjs"
cmp ui/index.html "$bundle/Contents/Resources/app/ui/index.html"

swift - "$bundle" "$temp/profile" <<'SWIFT'
import AppKit
import CoreGraphics
import Darwin

let bundle = URL(fileURLWithPath: CommandLine.arguments[1])
let config = NSWorkspace.OpenConfiguration()
config.createsNewApplicationInstance = true
config.arguments = ["--user-data-dir=" + CommandLine.arguments[2]]
let app: NSRunningApplication = try await withCheckedThrowingContinuation { continuation in
    NSWorkspace.shared.openApplication(at: bundle, configuration: config) { runningApp, error in
        if let runningApp {
            continuation.resume(returning: runningApp)
        } else {
            continuation.resume(throwing: error ?? NSError(domain: "MacReleaseSmoke", code: 2))
        }
    }
}
defer {
    _ = kill(app.processIdentifier, SIGTERM)
    for _ in 0..<50 {
        if kill(app.processIdentifier, 0) != 0 { break }
        usleep(100_000)
    }
}

// Window geometry and owner PID are available without Screen Recording or
// Accessibility permissions. This is the frameless player panel's initial size.
let deadline = Date().addingTimeInterval(30)
var displayed = false
while Date() < deadline && !app.isTerminated {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    displayed = windows.contains { window in
        guard window[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier,
              let bounds = window[kCGWindowBounds as String] as? [String: Double],
              let width = bounds["Width"], let height = bounds["Height"] else { return false }
        return abs(width - 460) < 2 && height >= 340 && height <= 612
    }
    if displayed { break }
    try await Task.sleep(nanoseconds: 200_000_000)
}
if !displayed {
    throw NSError(domain: "MacReleaseSmoke", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "The packaged application did not display its player statistics window."
    ])
}
print("PASS: Launch Services opened the signed application and its player panel appeared.")
SWIFT
