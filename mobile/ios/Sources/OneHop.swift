import Foundation

// A fresh ephemeral session for one request. No default credentials, cookie
// jar, URL cache or automatic redirects. Callers validate destinations.
final class OneHop: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int
    private var result: CheckedContinuation<(HTTPURLResponse, Data), Error>?
    private var data = Data()

    private init(limit: Int) { self.limit = limit }

    static func send(_ request: URLRequest, limit: Int) async throws -> (HTTPURLResponse, Data) {
        let reader = OneHop(limit: limit)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = request.timeoutInterval
        let session = URLSession(configuration: config, delegate: reader, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await withCheckedThrowingContinuation { continuation in
            reader.result = continuation
            session.dataTask(with: request).resume()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    // The default URLSession delegate queue is serial. Finish at most once.
    private func finish(_ value: Result<(HTTPURLResponse, Data), Error>) {
        result?.resume(with: value)
        result = nil
        data = Data()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let response = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            finish(.failure(Failure.network))
            return
        }
        if response.statusCode != 200 {
            completionHandler(.cancel)
            finish(.success((response, Data())))
        } else if response.expectedContentLength > limit {
            completionHandler(.cancel)
            finish(.failure(Failure.limit))
        } else {
            completionHandler(.allow)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
        guard result != nil else { return }
        guard chunk.count <= limit - data.count else {
            dataTask.cancel()
            finish(.failure(Failure.limit))
            return
        }
        data.append(chunk)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard error == nil, let http = task.response as? HTTPURLResponse else {
            finish(.failure(Failure.network))
            return
        }
        finish(.success((http, data)))
    }
}
