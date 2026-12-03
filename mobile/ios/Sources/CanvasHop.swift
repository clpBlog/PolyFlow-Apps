import Foundation
import WebKit

// fetch(redirect: "manual") hides Location. Repeat only the validated GET
// inside the school's own data store. Cancel BEFORE every HTTP redirect and
// return only the destination internally. Never render a remote document.
@MainActor final class CanvasHop: NSObject, WKDownloadDelegate, WKNavigationDelegate {
    private let web: WKWebView
    private var current: WKDownload?
    private var queued: URLRequest?
    private var reply: CheckedContinuation<URL, Error>?

    init(store: WKWebsiteDataStore) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.navigationDelegate = self
    }

    func next(_ source: URL, deadline: Date) async throws -> URL {
        guard let host = Policy.secureHost(source), Policy.canvasHosts.contains(host),
              source.path.range(of: #"\A/(?:courses/[1-9][0-9]{0,19}/)?files/[1-9][0-9]{0,19}/download\z"#,
                                options: .regularExpression) != nil else { throw Failure.fileRoute }
        let timeout = deadline.timeIntervalSinceNow
        guard timeout > 0 else { throw Failure.network }
        var request = URLRequest(url: source, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.mainDocumentURL = source
        return try await withCheckedThrowingContinuation { continuation in
            reply = continuation
            // WebKit needs a same-site main document for its cookie policy.
            // Supply inert local HTML and only the origin, never a signed URL.
            queued = request
            web.loadHTMLString("<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\">",
                               baseURL: URL(string: "/", relativeTo: source)?.absoluteURL)
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
                self?.cancel(.network)
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let request = queued else { return }
        queued = nil
        web.startDownload(using: request) { download in
            download.delegate = self
            guard self.reply != nil else { download.cancel { _ in }; return }
            self.current = download
        }
    }

    private func finish(_ result: Result<URL, Error>) {
        let pending = reply
        reply = nil
        queued = nil
        current = nil
        pending?.resume(with: result)
    }

    func cancel(_ error: Failure = .cancelled) {
        current?.cancel { _ in }
        finish(.failure(error))
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
        guard let url = request.url, [301,302,303,307,308].contains(response.statusCode) else {
            finish(.failure(Failure.fileRedirect))
            return
        }
        finish(.success(url))
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        completionHandler(nil)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        finish(.failure(FileRoute.failure(code, cdn: false)))
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        finish(.failure(Failure.network))
    }
}
