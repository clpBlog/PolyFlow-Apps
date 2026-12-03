import CryptoKit
import Foundation
import Security

// Keychain records can outlive an uninstalled app. Encrypt the device-only
// item using a random key that is never backed up and disappears on uninstall.
private enum AIKey {
    static let marker = URL.applicationSupportDirectory.appendingPathComponent("deepseek-install")
    static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "org.polyflow.student.deepseek",
        kSecAttrAccount as String: "api"
    ]

    static func configured() -> Bool {
        guard FileManager.default.fileExists(atPath: marker.path) else { return false }
        return SecItemCopyMatching(query as CFDictionary, nil) == errSecSuccess
    }

    private static func wrappingKey(create: Bool) throws -> SymmetricKey {
        var url = marker
        if create && !FileManager.default.fileExists(atPath: url.path) {
            let key = SymmetricKey(size: .bits256)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try key.withUnsafeBytes { try Data($0).write(to: url, options: [.atomic, .completeFileProtection]) }
        }
        if create {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        }
        let bytes = try Data(contentsOf: url)
        guard bytes.count == 32 else { throw Failure.aiKey }
        return SymmetricKey(data: bytes)
    }

    static func save(_ value: String) throws {
        guard DeepSeek.validKey(value) else { throw Failure.aiKey }
        let key = try wrappingKey(create: true)
        guard let encrypted = try AES.GCM.seal(Data(value.utf8), using: key).combined else { throw Failure.aiKey }
        let values: [String: Any] = [kSecValueData as String: encrypted, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure.aiKey }
    }

    static func read() throws -> String {
        let key = try wrappingKey(create: false)
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let encrypted = result as? Data else { throw Failure.aiKey }
        let data = try AES.GCM.open(AES.GCM.SealedBox(combined: encrypted), using: key)
        guard let value = String(data: data, encoding: .utf8) else { throw Failure.aiKey }
        return value
    }

    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.aiKey }
        if FileManager.default.fileExists(atPath: marker.path) { try FileManager.default.removeItem(at: marker) }
    }
}

enum DeepSeek {
    private struct Prompt: Decodable {
        struct Message: Decodable { let role: String; let content: String }
        let messages: [Message]
        let json: Bool
        let maxTokens: Int
    }

    static func configured() -> Bool { AIKey.configured() }
    static func validKey(_ value: String) -> Bool {
        value.range(of: #"\A[A-Za-z0-9._-]{12,512}\z"#, options: .regularExpression) != nil
    }
    static func save(_ value: String) throws {
        do { try AIKey.save(value.trimmingCharacters(in: .whitespacesAndNewlines)) }
        catch { throw Failure.aiKey }
    }
    static func clear() throws {
        do { try AIKey.clear() }
        catch { throw Failure.aiKey }
    }

    static func body(_ raw: String) throws -> Data {
        guard raw.utf8.count <= 1024 * 1024,
              let prompt = try? JSONDecoder().decode(Prompt.self, from: Data(raw.utf8)),
              (1...8192).contains(prompt.maxTokens), (1...256).contains(prompt.messages.count),
              prompt.messages.reduce(0, { $0 + $1.content.utf16.count }) <= 128 * 1024,
              prompt.messages.allSatisfy({ ["system", "user", "assistant"].contains($0.role) && !$0.content.isEmpty })
        else { throw Failure.aiLimit }
        var fields: [String: Any] = [
            "model": "deepseek-flash", "thinking": ["type": "disabled"], "stream": false,
            "messages": prompt.messages.map { ["role": $0.role, "content": $0.content] },
            "max_tokens": prompt.maxTokens
        ]
        if prompt.json { fields["response_format"] = ["type": "json_object"] }
        return try JSONSerialization.data(withJSONObject: fields)
    }

    static func content(status: Int, data: Data) throws -> String {
        switch status {
        case 200: break
        case 401: throw Failure.aiKey
        case 402: throw Failure.aiBalance
        case 413, 429: throw Failure.aiLimit
        case 300..<500: throw Failure.aiDenied
        default: throw Failure.network
        }
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let first = (json["choices"] as? [[String: Any]])?.first,
              let message = first["message"] as? [String: Any],
              let text = message["content"] as? String, !text.isEmpty else { throw Failure.network }
        if first["finish_reason"] as? String == "length" { throw Failure.aiLimit }
        return text
    }

    @MainActor static func complete(_ raw: String) async throws -> String {
        var request = URLRequest(url: URL(string: "https://api.deepseek.com/chat/completions")!, timeoutInterval: 120)
        request.httpMethod = "POST"
        request.httpBody = try body(raw)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        guard let key = try? AIKey.read() else { throw Failure.aiKey }
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        do {
            let (response, data) = try await OneHop.send(request, limit: 2 * 1024 * 1024)
            let answer = try content(status: response.statusCode, data: data)
            guard !answer.contains(key) else { throw Failure.aiDenied }
            return answer
        } catch Failure.limit { throw Failure.aiLimit }
    }
}
