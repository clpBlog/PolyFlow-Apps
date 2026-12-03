import Foundation

enum CanvasFile {
    case bytes(Data), redirect(URL)
}

struct FileRoute {
    let course: String
    let file: String
    let initial: URL

    init(_ raw: String) throws {
        guard raw.utf8.count <= 16384, let input = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
              let courseID = input["courseId"], let fileID = input["fileId"], let rawURL = input["url"] as? String,
              let url = URL(string: rawURL, relativeTo: URL(string: "https://canvas.polyu.edu.hk/")) else { throw Failure.fileRoute }
        course = String(describing: courseID)
        file = String(describing: fileID)
        guard [course, file].allSatisfy({ $0.range(of: #"\A[1-9][0-9]{0,19}\z"#, options: .regularExpression) != nil })
        else { throw Failure.fileRoute }
        initial = url.absoluteURL
    }

    // A CDN may redirect to another supported CDN, never back to Canvas.
    func check(_ url: URL, leftCanvas: Bool) throws -> Bool {
        guard let host = Policy.secureHost(url), url.fragment == nil, url.absoluteString.utf8.count <= 16384,
              host.range(of: #"\A[a-z0-9.-]+\z"#, options: .regularExpression) != nil else { throw Failure.fileRoute }
        if Policy.canvasHosts.contains(host) {
            let path = "/files/" + file + "/download"
            guard !leftCanvas, let actual = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath,
                  actual == path || actual == "/courses/" + course + path else { throw Failure.fileRoute }
            return false
        }
        let uploads = #"\Ainstructure-uploads(?:-(?:2|eu|apse1|apse2|fra|pdx|yul))?\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com\z"#
        guard host == "files.instructure.com" || host.hasSuffix(".files.instructure.com") ||
              host.hasSuffix(".inscloudgate.net") || host.hasSuffix(".canvas-user-content.com") ||
              host.range(of: uploads, options: .regularExpression) != nil else { throw Failure.fileRoute }
        return true
    }

    func checkRedirect(_ next: URL, leftCanvas: Bool) throws {
        if !leftCanvas, let host = Policy.secureHost(next),
           ["adfs.polyu.edu.hk", "sso.canvaslms.com", "login.microsoftonline.com"].contains(host) ||
           (Policy.canvasHosts.contains(host) && !Policy.dashboard(next)) { throw Failure.login }
        guard (try? check(next, leftCanvas: leftCanvas)) != nil else { throw Failure.fileRedirect }
    }

    static func failure(_ status: Int, cdn: Bool) -> Failure {
        if cdn && [401, 403, 404, 410, 423].contains(status) { return .fileExpired }
        switch status {
        case 401: return .login
        case 403, 423: return .denied
        case 404, 410: return .missing
        case 413: return .limit
        case 300..<400: return .fileRedirect
        default: return .fileResponse
        }
    }
}

@MainActor final class Materials {
    static let limit = 20 * 1024 * 1024
    static let chunkSize = 256 * 1024
    private var binary: Data?
    private var offset = 0
    private var downloadID = UUID()
    private var saveID = UUID()
    private var exporting: (name: String, total: Int, data: Data)?

    func clear() {
        binary = nil
        exporting = nil
        downloadID = UUID()
        saveID = UUID()
    }

    // Every first-party read stays inside WebKit. A file-host hop uses a
    // fresh credential-free request, with no way back to Canvas.
    func download(_ raw: String, readCanvas: (URL, Date) async throws -> CanvasFile) async throws -> String {
        let route = try FileRoute(raw)
        let id = UUID()
        downloadID = id
        binary = nil
        var url = route.initial, left = false
        let deadline = Date().addingTimeInterval(60)
        for _ in 0...5 {
            left = try route.check(url, leftCanvas: left)
            guard deadline.timeIntervalSinceNow > 0 else { throw Failure.network }
            if !left {
                let result = try await readCanvas(url, deadline)
                guard id == downloadID else { throw Failure.cancelled }
                switch result {
                case .bytes(let data): return try stage(data)
                case .redirect(let next):
                    try route.checkRedirect(next, leftCanvas: false)
                    url = next
                    continue
                }
            }
            var request = URLRequest(url: url, timeoutInterval: deadline.timeIntervalSinceNow)
            request.httpShouldHandleCookies = false
            let (response, data) = try await OneHop.send(request, limit: Self.limit)
            guard id == downloadID else { throw Failure.cancelled }
            if [301, 302, 303, 307, 308].contains(response.statusCode),
               let location = response.value(forHTTPHeaderField: "Location"),
               let next = URL(string: location, relativeTo: url) {
                try route.checkRedirect(next.absoluteURL, leftCanvas: true)
                url = next.absoluteURL
                continue
            }
            guard response.statusCode == 200, response.mimeType?.lowercased() != "text/html"
            else { throw FileRoute.failure(response.statusCode, cdn: true) }
            return try stage(data)
        }
        throw Failure.fileRedirect
    }

    func stage(_ data: Data) throws -> String {
        guard data.count <= Self.limit else { throw Failure.limit }
        guard !data.isEmpty, String(decoding: data.prefix(8192), as: UTF8.self)
            .range(of: #"(?i)\A\s*<(?:!doctype html|html|form)\b"#, options: .regularExpression) == nil
        else { throw Failure.fileResponse }
        binary = data
        offset = 0
        let id = downloadID
        DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self] in
            if self?.downloadID == id { self?.binary = nil }
        }
        return try more("0")
    }

    func more(_ rawOffset: String) throws -> String {
        guard String(offset) == rawOffset, let data = binary else { throw Failure.cancelled }
        let end = min(offset + Self.chunkSize, data.count)
        let chunk = data[offset..<end].base64EncodedString()
        offset = end
        if end == data.count { binary = nil }
        return "{\"total\":\(data.count),\"bytes\":\"\(chunk)\"}"
    }

    private struct Save: Decodable {
        let name: String, mime: String, bytes: String
        let offset: Int, total: Int
    }
    private static let formats = [
        "pdf": "application/pdf", "txt": "text/plain",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    ]

    func appendForExport(_ raw: String) throws -> (name: String, data: Data)? {
        guard raw.utf8.count <= 360 * 1024, let item = try? JSONDecoder().decode(Save.self, from: Data(raw.utf8)),
              (1...Self.limit).contains(item.total), (0..<item.total).contains(item.offset),
              item.name.utf8.count <= 255, !item.name.hasPrefix("."),
              item.name.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)) == nil,
              Self.formats[(item.name as NSString).pathExtension.lowercased()] == item.mime.lowercased(),
              let bytes = Data(base64Encoded: item.bytes), bytes.count == min(Self.chunkSize, item.total - item.offset)
        else { throw Failure.denied }
        if item.offset == 0 {
            let id = UUID()
            saveID = id
            exporting = (item.name, item.total, Data())
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self] in
                if self?.saveID == id { self?.exporting = nil }
            }
        }
        guard exporting?.name == item.name, exporting?.total == item.total, exporting?.data.count == item.offset
        else { throw Failure.cancelled }
        exporting?.data.append(bytes)
        guard let result = exporting, result.data.count == item.total else { return nil }
        exporting = nil
        return (result.name, result.data)
    }
}
