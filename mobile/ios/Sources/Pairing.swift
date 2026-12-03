import Foundation
import Security
import CryptoKit

enum Failure: String, Error {
    case cancelled = "CANCELLED", login = "LOGIN_REQUIRED", network = "NETWORK"
    case closed = "LINK_CLOSED", unsupported = "UNSUPPORTED", permission = "PERMISSION"
    case denied = "DENIED", missing = "NOT_FOUND"
    case limit = "LIMIT"
    case fileRoute = "FILE_ROUTE", fileRedirect = "FILE_REDIRECT", fileResponse = "FILE_RESPONSE", fileExpired = "FILE_LINK_EXPIRED"
    case aiKey = "AI_KEY", aiDenied = "AI_DENIED", aiLimit = "AI_LIMIT", aiBalance = "AI_BALANCE"
}

struct LoginFields: Decodable {
    let netid: String
    let password: String
}

// A fresh key per opt-in, kept only in memory until used or expired.
@MainActor final class Pairing {
    private var endpoint: URL?
    private struct EnvelopeKey {
        let id = UUID()
        let key: SecKey
        let expiry: ContinuousClock.Instant
        var pending = false
    }
    private enum Purpose { case login, deepSeek }
    private var keys = [Purpose: EnvelopeKey]()
    private var generation = UUID()
    private let transport = Exchange()
    private let now: () -> ContinuousClock.Instant

    init(now: @escaping () -> ContinuousClock.Instant = { ContinuousClock.now }) { self.now = now }

    func pin(_ qr: String) throws {
        guard let destination = Policy.exchangeURL(qr) else { throw Failure.unsupported }
        clear()
        endpoint = destination
    }

    func clear() {
        endpoint = nil
        generation = UUID()
        forgetPairKeys()
    }

    func forgetPairKeys() { keys.removeAll() }
    func forgetAI() { keys[.deepSeek] = nil }
    func loginKey() throws -> String { try issue(.login) }
    func aiImportKey() throws -> String { try issue(.deepSeek) }

    private func issue(_ purpose: Purpose) throws -> String {
        guard endpoint != nil else { throw Failure.closed }
        keys[purpose] = nil
        let options: [String: Any] = [kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits as String: 2048]
        guard let privateKey = SecKeyCreateRandomKey(options as CFDictionary, nil),
              let publicKey = SecKeyCopyPublicKey(privateKey),
              let bytes = SecKeyCopyExternalRepresentation(publicKey, nil) else { throw Failure.unsupported }
        let recipient = EnvelopeKey(key: privateKey, expiry: now().advanced(by: .seconds(180)))
        keys[purpose] = recipient
        let id = recipient.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 180) { [weak self] in
            if self?.keys[purpose]?.id == id { self?.keys[purpose] = nil }
        }
        return (bytes as Data).base64EncodedString()
    }

    private func unwrap(_ purpose: Purpose, sealed: String) throws -> Data {
        guard let recipient = keys.removeValue(forKey: purpose), now() < recipient.expiry, sealed.utf8.count <= 20000,
              let envelope = Data(base64Encoded: sealed), envelope.count > 284,
              let raw = SecKeyCreateDecryptedData(recipient.key, .rsaEncryptionOAEPSHA256, envelope.prefix(256) as CFData, nil),
              (raw as Data).count == 32 else { throw Failure.unsupported }
        let box = try AES.GCM.SealedBox(combined: envelope.dropFirst(256))
        let aad = purpose == .deepSeek ? Data("polyflow.deepseek.v1".utf8) : Data()
        return try AES.GCM.open(box, using: SymmetricKey(data: raw as Data), authenticating: aad)
    }

    func consume(_ sealed: String) throws -> LoginFields? {
        if sealed.isEmpty { keys[.login] = nil; return nil }
        let fields = try JSONDecoder().decode(LoginFields.self, from: unwrap(.login, sealed: sealed))
        guard (1...160).contains(fields.netid.utf16.count), (1...1024).contains(fields.password.utf16.count)
        else { throw Failure.unsupported }
        return fields
    }

    // Await consent with ciphertext only. A disconnected/replaced/expired
    // recipient cannot authorize a later save. No plaintext crosses the bridge.
    func importAI(_ sealed: String, confirm: () async -> Bool, save: (String) throws -> Void) async throws {
        guard let id = keys[.deepSeek]?.id, keys[.deepSeek]?.pending == false else { throw Failure.closed }
        keys[.deepSeek]?.pending = true
        defer { if keys[.deepSeek]?.id == id { forgetAI() } }
        guard !sealed.isEmpty, sealed.utf8.count <= 2048 else { throw Failure.aiKey }
        guard await confirm() else { throw Failure.cancelled }
        guard keys[.deepSeek]?.id == id else { throw Failure.closed }
        do {
            let data = try unwrap(.deepSeek, sealed: sealed)
            let fields = try JSONDecoder().decode([String: String].self, from: data)
            guard fields.count == 1, let value = fields["apiKey"], DeepSeek.validKey(value) else { throw Failure.aiKey }
            try save(value)
        } catch { throw Failure.aiKey }
    }

    func exchange(_ message: String) async throws -> String {
        guard let endpoint else { throw Failure.closed }
        let current = generation
        let result = try await transport.post(message, to: endpoint)
        guard current == generation else { throw Failure.closed }
        return result
    }
}

private final class Exchange: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func post(_ message: String, to url: URL) async throws -> String {
        let limit = 2 * 1024 * 1024
        guard !message.isEmpty, message.utf8.count <= limit,
              message.range(of: #"\A[A-Za-z0-9+/=_-]+\z"#, options: .regularExpression) != nil else { throw Failure.unsupported }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.allowsCellularAccess = false
        config.timeoutIntervalForResource = 60
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-PolyFlow")
        request.httpBody = Data(message.utf8)
        let (stream, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url,
              http.expectedContentLength <= limit else { throw Failure.closed }
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { throw Failure.unsupported }
            data.append(byte)
        }
        guard let result = String(data: data, encoding: .utf8) else { throw Failure.unsupported }
        return result
    }
}
