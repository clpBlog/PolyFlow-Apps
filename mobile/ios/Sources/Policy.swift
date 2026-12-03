import Foundation

enum Policy {
    static let canvasHosts: Set<String> = ["canvas.polyu.edu.hk", "canvas-polyu.instructure.com"]
    static let mailHosts: Set<String> = ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
    private static let loginHosts: Set<String> = ["login.microsoftonline.com", "login.microsoft.com", "login.live.com"]

    static func secureHost(_ url: URL?) -> String? {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443 else { return nil }
        return url.host?.lowercased()
    }

    static func school(_ url: URL?, outlook: Bool = false) -> Bool {
        guard let host = secureHost(url) else { return false }
        if loginHosts.contains(host) { return true }
        if outlook { return mailHosts.contains(host) || ["login.windows.net", "adfs.polyu.edu.hk"].contains(host) }
        return canvasHosts.contains(host) || host.hasSuffix(".polyu.edu.hk") || host == "sso.canvaslms.com"
    }

    static func dashboard(_ url: URL?) -> Bool {
        guard let url, let host = secureHost(url), canvasHosts.contains(host) else { return false }
        return !["login", "saml", "oauth", "auth"].contains(String(url.path.split(separator: "/").first ?? ""))
    }

    static func adfs(_ url: URL?) -> Bool {
        guard secureHost(url) == "adfs.polyu.edu.hk", let url else { return false }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath == "/adfs/ls/"
    }

    static func canvasRead(_ path: String) -> Bool {
        guard path.utf8.count <= 8192 else { return false }
        let allowed = #"\A/api/v1/(?:users/self|courses(?:/[0-9]+/(?:assignments(?:/[0-9]+/submissions/self)?|modules(?:/[0-9]+/items)?|assignment_groups))?)(?:\?[^#\s]*)?\z"#
        if path.range(of: allowed, options: .regularExpression) != nil { return true }
        let id = "[1-9][0-9]{0,19}"
        let file = #"\A/api/v1/courses/\#(id)/(?:files/\#(id)|modules/\#(id)/items/\#(id)\?include(?:\[\]|%5B%5D)=content_details)\z"#
        if path.range(of: file, options: .regularExpression) != nil { return true }
        guard let prefix = path.range(of: #"\A/api/v1/courses/\#(id)/pages/"#, options: .regularExpression),
              let slug = String(path[prefix.upperBound...]).removingPercentEncoding,
              !slug.isEmpty, slug != ".", slug != "..",
              slug.rangeOfCharacter(from: .controlCharacters.union(CharacterSet(charactersIn: "/\\%?#"))) == nil
        else { return false }
        return true
    }

    static func exchangeURL(_ qr: String) -> URL? {
        // Accept canonical IPv4 literals only. Never resolve a supplied host name.
        let pattern = #"\Apolyflow-pair://(?:[0-9]{1,3}\.){3}[0-9]{1,3}:[1-9][0-9]{0,4}/#[A-Za-z0-9_-]{64}\z"#
        guard qr.range(of: pattern, options: .regularExpression) != nil,
              let url = URL(string: qr), let host = url.host, let port = url.port, port >= 1024, port <= 65535 else { return nil }
        let ip = host.split(separator: ".").compactMap { UInt8($0) }
        guard ip.count == 4, ip.map(String.init).joined(separator: ".") == host,
              ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 172 && (16...31).contains(ip[1])) else { return nil }
        return URL(string: "http://\(host):\(port)/exchange")
    }

    static func asset(_ url: URL?) -> String? {
        guard let url, let u = URLComponents(url: url, resolvingAgainstBaseURL: false),
              u.scheme == "polyflow", u.host == "workspace", u.port == nil,
              u.user == nil, u.password == nil else { return nil }
        if u.path.isEmpty || u.path == "/" { return "index.html" }
        guard u.percentEncodedPath.range(of: #"\A/[a-zA-Z0-9_@./-]+\z"#, options: .regularExpression) != nil,
              !u.path.split(separator: "/").contains(where: { $0.hasPrefix(".") }) else { return nil }
        return String(u.path.dropFirst())
    }
}
