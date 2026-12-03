import UIKit
import WebKit

@MainActor final class School {
    private let school = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "BF140392-E91D-46DA-95BA-E34CBB668B2B")!)
    private let outlook = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "994EFA2D-1953-4FC4-8447-6DD439C820F1")!)
    private var verified: SchoolPage?
    private var connecting: Task<SchoolPage, Error>?
    private var pending: SchoolPage?
    private var generation = 0
    private var clearing = false
    private var activeHop: CanvasHop?

    func forgetLoginFields() { pending?.fields = nil }

    func login(on controller: UIViewController, pairing: Pairing, sealed: String) async throws {
        guard controller.presentedViewController == nil, !clearing else { throw Failure.cancelled }
        invalidate()
        let page = SchoolPage(store: school)
        page.fields = try pairing.consume(sealed)
        _ = try await connect(page, on: controller)
    }

    private func connect(_ page: SchoolPage, on controller: UIViewController?) async throws -> SchoolPage {
        let current = generation
        pending = page
        let task = Task { () throws -> SchoolPage in
            defer {
                if current == generation { connecting = nil; pending = nil }
            }
            try Task.checkCancellation()
            try await page.verify(on: controller)
            guard current == generation else { throw Failure.login }
            verified = page
            return page
        }
        connecting = task
        return try await task.value
    }

    func read(_ path: String) async throws -> String {
        guard Policy.canvasRead(path) else { throw Failure.unsupported }
        guard !clearing else { throw Failure.login }
        let page: SchoolPage
        if let connecting { page = try await connecting.value }
        else if let verified, !verified.terminated { page = verified }
        else { page = try await connect(SchoolPage(store: school), on: nil) }
        do {
            let result = try await page.read(path)
            guard verified === page else { throw Failure.login }
            return result
        } catch {
            if verified === page, error as? Failure == .login { invalidate() }
            throw error
        }
    }

    // Read a non-redirecting file in the verified Canvas document. No
    // credential or redirect destination is returned to the app.
    func file(_ url: URL, deadline: Date) async throws -> CanvasFile {
        guard let page = verified, !page.terminated, Policy.dashboard(page.web.url),
              let host = Policy.secureHost(page.web.url) else { throw Failure.login }
        guard let source = Policy.secureHost(url), Policy.canvasHosts.contains(source),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw Failure.fileRoute }
        let path = parts.percentEncodedPath + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
        let token = UUID().uuidString
        var data = Data()
        while true {
            guard deadline.timeIntervalSinceNow > 0 else { throw Failure.network }
            let result = try await page.web.callAsyncJavaScript(Self.fileScript,
                arguments: ["origin": "https://" + host, "token": token, "path": data.isEmpty ? path : "",
                            "timeout": deadline.timeIntervalSinceNow * 1000],
                in: nil, contentWorld: .defaultClient)
            guard verified === page, !page.terminated, Policy.secureHost(page.web.url) == host else { throw Failure.login }
            guard let part = result as? String else { throw Failure.network }
            if part == "!redirect" && data.isEmpty {
                guard let original = URL(string: "https://" + host + path) else { throw Failure.fileRoute }
                activeHop?.cancel()
                let hop = CanvasHop(store: school)
                activeHop = hop
                defer { if activeHop === hop { activeHop = nil } }
                let next = try await hop.next(original, deadline: deadline)
                guard verified === page, !page.terminated, Policy.secureHost(page.web.url) == host
                else { throw Failure.login }
                return .redirect(next)
            }
            if part == "!end" { return .bytes(data) }
            if part == "!limit" { throw Failure.limit }
            if part == "!login" { throw Failure.login }
            if part == "!denied" { throw Failure.denied }
            if part == "!missing" { throw Failure.missing }
            if part == "!route" { throw Failure.fileRoute }
            guard let bytes = Data(base64Encoded: part), !bytes.isEmpty, bytes.count <= Materials.chunkSize,
                  bytes.count <= Materials.limit - data.count else { throw Failure.fileResponse }
            data.append(bytes)
        }
    }

    private static let fileScript = #"""
    if (window !== window.top || location.origin !== origin) return "!route";
    if (path) {
      if (!/^\/(?:courses\/[1-9]\d{0,19}\/)?files\/[1-9]\d{0,19}\/download(?:\?|$)/.test(path)) return "!route";
      globalThis[token] = (async function* () {
        const abort = new AbortController();
        const timer = setTimeout(() => { abort.abort(); delete globalThis[token]; }, timeout);
        try {
          const r = await fetch(origin + path, {mode:"same-origin", credentials:"same-origin",
            redirect:"manual", cache:"no-store", referrerPolicy:"no-referrer", signal:abort.signal});
          if (r.type === "opaqueredirect") return "!redirect";
          if (r.status === 401) return "!login";
          if ([403,423].includes(r.status)) return "!denied";
          if ([404,410].includes(r.status)) return "!missing";
          if (r.status === 413) return "!limit";
          if (r.status !== 200 || /text\/html/i.test(r.headers.get("content-type"))) return "!response";
          const limit = 20 * 1024 * 1024, size = 256 * 1024;
          if (Number(r.headers.get("content-length")) > limit) return "!limit";
          const reader = r.body.getReader();
          let total = 0, chunk = "";
          for (;;) {
            const {value,done} = await reader.read();
            if (done) break;
            total += value.length;
            if (total > limit) return "!limit";
            for (let i=0; i<value.length; i+=8192) {
              chunk += String.fromCharCode(...value.subarray(i,i+8192));
              if (chunk.length >= size) {
                yield btoa(chunk.slice(0,size));
                chunk = chunk.slice(size);
              }
            }
          }
          if (chunk) yield btoa(chunk);
          return "!end";
        } finally {
          clearTimeout(timer);
          abort.abort();
          delete globalThis[token];
        }
      })();
    }
    return (await globalThis[token].next()).value;
    """#

    func open(_ raw: String, on controller: UIViewController) throws {
        guard !clearing, controller.presentedViewController == nil, let url = URL(string: raw),
              let host = Policy.secureHost(url) else { throw Failure.unsupported }
        let mail = Policy.mailHosts.contains(host)
        guard mail ? (url.path == "/mail" || url.path.hasPrefix("/mail/")) : Policy.canvasHosts.contains(host)
        else { throw Failure.unsupported }
        let page = SchoolPage(store: mail ? outlook : school, outlook: mail)
        page.show(on: controller)
        page.web.load(URLRequest(url: url))
    }

    private func invalidate() {
        generation += 1
        activeHop?.cancel()
        connecting?.cancel()
        pending?.close()
        verified?.web.stopLoading()
        connecting = nil
        pending = nil
        verified = nil
    }

    func logout() async {
        clearing = true
        invalidate()
        for store in [school, outlook] {
            await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        }
        clearing = false
    }
}

// These pages never install the workspace message handler or URL scheme.
@MainActor private final class SchoolPage: UIViewController, WKNavigationDelegate {
    let web: WKWebView
    let outlook: Bool
    var fields: LoginFields?
    private var check: CheckedContinuation<Void, Error>?
    private var visibleLogin = false
    private var offered = false
    private var navigation = 0
    private(set) var terminated = false

    init(store: WKWebsiteDataStore, outlook: Bool = false) {
        self.outlook = outlook
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        web = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
    }
    required init?(coder: NSCoder) { fatalError() }
    override func loadView() { view = web }

    func show(on controller: UIViewController) {
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: self, action: #selector(close))
        let nav = UINavigationController(rootViewController: self)
        nav.modalPresentationStyle = .fullScreen
        controller.present(nav, animated: false)
    }

    @objc func close() { finish(Failure.cancelled) }

    private func finish(_ error: Error? = nil) {
        let continuation = check
        check = nil
        fields = nil
        if error != nil { web.stopLoading() }
        let complete: () -> Void = {
            if let error { continuation?.resume(throwing: error) }
            else { continuation?.resume() }
        }
        // Dismiss from the presenter so a school confirmation still on
        // screen at timeout is removed along with the navigation controller.
        if let presenter = navigationController?.presentingViewController {
            presenter.dismiss(animated: false, completion: complete)
        } else { complete() }
    }

    func verify(on controller: UIViewController?) async throws {
        try await withCheckedThrowingContinuation { continuation in
            check = continuation
            visibleLogin = controller != nil
            if let controller { show(on: controller) }
            web.load(URLRequest(url: URL(string: "https://canvas.polyu.edu.hk/")!))
            DispatchQueue.main.asyncAfter(deadline: .now() + (visibleLogin ? 300 : 25)) { [weak self] in
                guard let self, self.check != nil else { return }
                self.finish(Failure.login)
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let main = action.targetFrame?.isMainFrame ?? true
        guard Policy.school(action.request.url, outlook: outlook) else {
            decisionHandler(.cancel)
            if main && check != nil { finish(Failure.unsupported) }
            else if main { notice("此链接不在学校或邮箱的支持范围内。") }
            return
        }
        guard action.targetFrame != nil else {
            decisionHandler(.cancel)
            if check == nil, action.navigationType == .linkActivated { web.load(action.request) }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let allowed = Policy.school(response.response.url, outlook: outlook)
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed && response.isForMainFrame && check != nil { finish(Failure.unsupported) }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation nav: WKNavigation!) {
        navigation += 1
        if offered { fields = nil }
    }
    func webView(_ webView: WKWebView, didCommit nav: WKNavigation!) {
        title = Policy.secureHost(webView.url)
    }

    func webView(_ webView: WKWebView, didFinish nav: WKNavigation!) {
        guard check != nil else { return }
        if Policy.dashboard(web.url) {
            let current = navigation
            Task {
                do {
                    let text = try await read("/api/v1/users/self")
                    let data = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
                    guard let user = data?["json"] as? [String: Any], let id = user["id"],
                          String(describing: id).range(of: #"\A[1-9][0-9]*\z"#, options: .regularExpression) != nil
                    else { throw Failure.login }
                    if current == navigation && check != nil { finish() }
                } catch {
                    if current == navigation && check != nil && (!visibleLogin || error as? Failure != .login) {
                        finish(error)
                    }
                }
            }
        } else if !visibleLogin {
            // Some SSO pages finish loading before submitting the return form.
            let current = navigation
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                guard let self, self.check != nil, current == self.navigation else { return }
                self.finish(Failure.login)
            }
        } else if Policy.adfs(web.url) && fields != nil {
            offerFill()
        }
    }

    private func notice(_ message: String) {
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "PolyFlow", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }

    private func failed(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        if check != nil { finish(Failure.network) }
        else { notice("无法打开页面，请检查网络后重试。") }
    }
    func webView(_ webView: WKWebView, didFail nav: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError error: Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        terminated = true
        finish(Failure.network)
    }

    func read(_ path: String) async throws -> String {
        guard Policy.canvasRead(path), Policy.dashboard(web.url), let host = Policy.secureHost(web.url) else { throw Failure.login }
        let script = #"""
        if (location.origin !== 'https://' + host || window !== window.top) return 'LOGIN_REQUIRED';
        const r = await fetch(location.origin + path, {credentials: 'same-origin',
          cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(25000),
          headers: {Accept:'application/json+canvas-string-ids'}});
        if (r.status === 0 || r.status === 401) return 'LOGIN_REQUIRED';
        if (r.status === 403) return "DENIED";
        if (r.status === 404) return "NOT_FOUND";
        if (!r.ok) return 'NETWORK';
        const text = (await r.text()).trimStart().replace(/^while\(1\);/, '');
        if (text.startsWith('<')) return 'LOGIN_REQUIRED';
        return JSON.stringify({json:JSON.parse(text), link:r.headers.get('link') || ''});
        """#
        let value = try await web.callAsyncJavaScript(script, arguments: ["host": host, "path": path], in: nil, contentWorld: .defaultClient)
        guard let result = value as? String else { throw Failure.network }
        if let error = Failure(rawValue: result) { throw error }
        return result
    }

    private func offerFill() {
        guard !offered, presentedViewController == nil else { return }
        offered = true
        let current = navigation
        let token = UUID().uuidString
        web.callAsyncJavaScript(Self.fillScript, arguments: ["token": token, "probe": true],
                                in: nil, in: .defaultClient) { [weak self] result in
            guard let self, self.check != nil, self.fields != nil, self.navigation == current else { return }
            guard (try? result.get() as? Bool) == true else {
                self.fields = nil
                self.notice("无法核对理大登录表单，请手动登录。")
                return
            }
            self.confirmLogin(current: current, token: token)
        }
    }

    private func confirmLogin(current: Int, token: String) {
        let alert = UIAlertController(title: "用自己电脑上的账号登录理大？",
          message: "确认后会在 https://adfs.polyu.edu.hk/adfs/ls/ 填入账号密码并提交一次。手机不会保存密码或自动重试。二次验证请按学校提示完成。",
          preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "手动输入", style: .cancel) { [weak self] _ in self?.fields = nil })
        alert.addAction(UIAlertAction(title: "确认并登录", style: .default) { [weak self] _ in
            guard let self, let fields = self.fields else { return }
            self.fields = nil
            guard self.check != nil, self.navigation == current, Policy.adfs(self.web.url) else { return }
            self.web.callAsyncJavaScript(Self.fillScript,
                                         arguments: ["token": token, "probe": false, "name": fields.netid, "secret": fields.password],
                                         in: nil, in: .defaultClient) { [weak self] result in
                if self?.navigation == current && (try? result.get() as? Bool) != true {
                    self?.notice("登录表单有变化，请手动登录。")
                }
            }
        })
        present(alert, animated: true)
    }

    private static let fillScript = #"""
    const previous = globalThis[token];
    delete globalThis[token];
    const valid = url => url.origin === 'https://adfs.polyu.edu.hk' && url.pathname === '/adfs/ls/' &&
        !url.username && !url.password;
    if (window !== window.top || !valid(new URL(location.href))) return false;
    const form = document.getElementById('loginForm');
    if (!(form instanceof HTMLFormElement) || form.method !== 'post' ||
        !['','_self'].includes(form.target) || !valid(new URL(form.action)) ||
        document.querySelector('base[target]')) return false;
    const user = document.getElementById('userNameInput'), pass = document.getElementById('passwordInput');
    const button = document.getElementById('submitButton');
    if (![user,pass,button].every(e => e && form.contains(e) && e.getClientRects().length && !e.disabled) ||
        ![user,pass].every(e => e instanceof HTMLInputElement && e.form === form && !e.readOnly && !e.value) ||
        user.name !== 'UserName' || !['text','email'].includes(user.type) ||
        pass.name !== 'Password' || pass.type !== 'password' ||
        !button.matches('span[role="button"],button[type="submit"]') ||
        button.matches('[formaction],[formmethod],[formtarget],[form]')) return false;
    const snapshot = [location.href, form, form.action, form.target, user, user.type, pass, button,
        button.getAttribute('onclick'), form.getAttribute('onsubmit')];
    if (probe) {
        globalThis[token] = snapshot;
        window.addEventListener('pagehide', () => { delete globalThis[token]; }, {once:true});
        return true;
    }
    if (!previous || !snapshot.every((v, i) => previous[i] === v)) return false;
    user.value = name;
    pass.value = secret;
    button.click();
    return true;
    """#
}
