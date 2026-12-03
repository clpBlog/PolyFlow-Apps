import Foundation

@main struct PolicyTests {
    @MainActor static func main() async throws {
        try featureTests()
        func qr(_ authority: String) -> String {
            "polyflow-pair://" + authority + "/#" + String(repeating: "_", count: 64)
        }
        for host in ["10.1.2.3", "192.168.255.2", "172.16.0.1", "172.31.0.1"] {
            precondition(Policy.exchangeURL(qr(host + ":8080"))?.absoluteString == "http://" + host + ":8080/exchange")
        }
        for authority in ["example.org:80", "172.32.0.1:90", "10.01.0.1:80", "10.1.2.3:65536",
                          "10.1.2.3:0", "192.168.1.256:443", "10.1.2.3:80@other.test", "127.0.0.1:80"] {
            precondition(Policy.exchangeURL(qr(authority)) == nil)
        }
        precondition(Policy.exchangeURL(qr("10.0.0.1:80") + "a") == nil)
        precondition(Policy.asset(URL(string: "polyflow://workspace/#calendar")) == "index.html")
        precondition(Policy.asset(URL(string: "polyflow://workspace/src/main.js")) == "src/main.js")
        for path in ["../x", "%2e%2e/x", "src/../x"] {
            precondition(Policy.asset(URL(string: "polyflow://workspace/" + path)) == nil)
        }
        precondition(Policy.school(URL(string: "https://sso.canvaslms.com/")))
        precondition(!Policy.dashboard(URL(string: "https://sso.canvaslms.com/")))
        precondition(Policy.dashboard(URL(string: "https://canvas-polyu.instructure.com/")))
        precondition(Policy.adfs(URL(string: "https://adfs.polyu.edu.hk/adfs/ls/?x=y")))
        for address in ["https://adfs.polyu.edu.hk.example.org/adfs/ls/", "http://adfs.polyu.edu.hk/adfs/ls/",
                        "https://example@adfs.polyu.edu.hk/adfs/ls/", "https://adfs.polyu.edu.hk:8443/adfs/ls/"] {
            precondition(!Policy.adfs(URL(string: address)))
            precondition(!Policy.school(URL(string: address)))
        }
        precondition(Policy.canvasRead("/api/v1/courses/1/modules/10/items?page=2"))
        precondition(Policy.canvasRead("/api/v1/courses?include[]=term"))
        for path in ["//example.org/", "/api/v1/courses/../users/self", "/api/v1/courses/1/files",
                     "/api/v1/users/1", "/api/v1/courses#x"] {
            precondition(!Policy.canvasRead(path))
        }

        var clock = ContinuousClock.now
        let pairing = Pairing(now: { clock })
        precondition((try? pairing.loginKey()) == nil)
        precondition((try? pairing.aiImportKey()) == nil)
        try pairing.pin(qr("192.168.1.1:8000"))
        let school = try pairing.loginKey()
        let ai = try pairing.aiImportKey()
        precondition(school != ai)
        let message = try envelope(school, login: true)
        let first = try envelope(ai)
        var stored = "old-test-value"
        func save(_ value: String) { stored = value }
        try await pairing.importAI(first, confirm: { true }, save: save)
        precondition(stored == "fixture-only-value")
        let decoded = try pairing.consume(message)
        precondition(decoded?.netid == "example")
        precondition(decoded?.password == "dummy-test-only")
        precondition((try? pairing.consume(message)) == nil)

        stored = "keep-old-value"
        func reject(_ sealed: String, confirm: () async -> Bool = { true }) async {
            do {
                try await pairing.importAI(sealed, confirm: confirm, save: save)
                preconditionFailure("Unexpected import")
            } catch { precondition(stored == "keep-old-value") }
        }
        await reject(first)
        let cancel = try envelope(pairing.aiImportKey())
        await reject(cancel) { false }
        await reject(cancel)
        let unsigned = try envelope(pairing.aiImportKey(), login: true)
        await reject(unsigned)
        let old = try envelope(pairing.aiImportKey())
        await reject(old) { clock = clock.advanced(by: .seconds(180)); return true }
        let disconnected = try envelope(pairing.aiImportKey())
        let login = try envelope(pairing.loginKey(), login: true)
        await reject(disconnected) { pairing.forgetPairKeys(); return true }
        precondition((try? pairing.consume(login)) == nil)
        let replacement = try envelope(pairing.aiImportKey()) // The pairing channel is still pinned.
        do {
            try await pairing.importAI(replacement, confirm: { true }, save: { _ in throw Failure.aiKey })
            preconditionFailure("Unexpected write")
        } catch { precondition(stored == "keep-old-value") }
        await reject(replacement)
        print("PolyFlow iOS policy and one-time pairing tests passed.")
    }

    private static func envelope(_ publicKey: String, login: Bool = false) throws -> String {
        // Exercise the desktop implementation with synthetic values only.
        let node = Process()
        node.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        node.arguments = ["node", "--input-type=module", "--eval", """
            import { sealLogin, sealAi } from "../../desktop/phone-approval.mjs";
            process.stdout.write(process.argv[2] === "login"
              ? sealLogin(process.argv[1], {netid:"example",password:"dummy-test-only"})
              : sealAi(process.argv[1], "fixture-only-value"));
            """, publicKey, login ? "login" : "ai"]
        let output = Pipe()
        node.standardOutput = output
        try node.run()
        let message = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        node.waitUntilExit()
        precondition(node.terminationStatus == 0)
        return message
    }
}
