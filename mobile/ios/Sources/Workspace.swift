import AVFoundation
import CryptoKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import VisionKit
import WebKit

@main struct PolyFlowApp: App {
    var body: some Scene { WindowGroup { WorkspaceView() } }
}

struct WorkspaceView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Workspace { Workspace() }
    func updateUIViewController(_ controller: Workspace, context: Context) {}
}

@MainActor final class Workspace: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, DataScannerViewControllerDelegate, UIDocumentPickerDelegate {
    private var web: WKWebView!
    private let pairing = Pairing()
    private let school = School()
    private let materials = Materials()
    private let exportRoot = FileManager.default.temporaryDirectory.appendingPathComponent("PolyFlow-Export")
    private var exported: CheckedContinuation<Void, Error>?
    private var scanned: CheckedContinuation<String, Error>?
    private var scanner: DataScannerViewController?
    private var documentID = UUID()

    override func loadView() {
        try? FileManager.default.removeItem(at: exportRoot)
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(Assets(), forURLScheme: "polyflow")
        config.userContentController.add(self, name: "polyflow")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        view = web
        // The bundled index also has a restrictive CSP. Block network loads
        // at the WebKit layer before loading any app code.
        let rules = #"[{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "offline", encodedContentRuleList: rules) { [weak self] list, _ in
            guard let self else { return }
            guard let list else {
                let label = UILabel()
                label.text = "无法加载本机工作台，请重启应用。"
                label.textAlignment = .center
                self.view = label
                return
            }
            config.userContentController.add(list)
            self.web.load(URLRequest(url: URL(string: "polyflow://workspace/")!))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let asset = Policy.asset(action.request.url)
        let local = asset == "index.html" && action.targetFrame?.isMainFrame == true
        let game = asset == "campus-game/index.html" && action.targetFrame?.isMainFrame == false
        decisionHandler(local || game ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        documentID = UUID()
        pairing.clear()
        school.forgetLoginFields()
        materials.clear()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard presentedViewController == nil, frame.isMainFrame else { completionHandler(false); return }
        let alert = UIAlertController(title: "PolyFlow", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    private struct Message: Decodable {
        let id: Int
        let op: String
        let data: String?
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === web, message.frameInfo.isMainFrame, Policy.asset(message.frameInfo.request.url) == "index.html",
              let json = message.body as? String, json.utf8.count < 3 * 1024 * 1024,
              let incoming = try? JSONDecoder().decode(Message.self, from: Data(json.utf8)) else { return }
        let current = documentID
        Task {
            var response = "", failure = ""
            do { response = try await handle(incoming.op, data: incoming.data ?? "") }
            catch { failure = ((error as? Failure) ?? .network).rawValue }
            guard current == documentID else { return }
            web.callAsyncJavaScript("window.polyflowReply(id, result, failure)",
                arguments: ["id": incoming.id, "result": response, "failure": failure],
                in: nil, in: .page, completionHandler: nil)
        }
    }

    private func handle(_ op: String, data: String) async throws -> String {
        switch op {
        case "scan":
            let result = try await scan()
            try pairing.pin(result)
            return result
        case "exchange": return try await pairing.exchange(data)
        case "loginKey": return try pairing.loginKey()
        case "aiImportKey": return try pairing.aiImportKey()
        case "aiImport": try await pairing.importAI(data, confirm: confirmAIImport, save: DeepSeek.save)
        case "forgetPairKeys":
            pairing.forgetPairKeys()
            school.forgetLoginFields()
        case "digest": return SHA256.hash(data: Data(data.utf8)).map { String(format: "%02x", $0) }.joined()
        case "login":
            materials.clear()
            try await school.login(on: self, pairing: pairing, sealed: data)
        case "canvas": return try await school.read(data)
        case "material": return try await materials.download(data, readCanvas: school.file)
        case "materialMore": return try materials.more(data)
        case "materialSave":
            if let file = try materials.appendForExport(data) { try await exportFile(file) }
        case "aiStatus": return DeepSeek.configured() ? "true" : "false"
        case "aiSetup":
            pairing.forgetAI()
            try await configureAI()
        case "aiClear":
            pairing.forgetAI()
            try DeepSeek.clear()
        case "ai": return try await DeepSeek.complete(data)
        case "open": try school.open(data, on: self)
        case "logout":
            pairing.clear()
            materials.clear()
            await school.logout()
        default: throw Failure.unsupported
        }
        return ""
    }

    private func confirmAIImport() async -> Bool {
        guard presentedViewController == nil else { return false }
        let replace = DeepSeek.configured()
        let alert = UIAlertController(title: replace ? "替换此 iPhone 上的 DeepSeek 密钥？" : "保存电脑上的 DeepSeek 密钥？",
            message: "请仅从自己的电脑导入。导入会覆盖手机上原有的密钥。此后手机使用 AI 时，所选内容将发送给 DeepSeek，费用由电脑上该密钥所属的 DeepSeek 账号承担。取消将保留原设置。",
            preferredStyle: .alert)
        return await withCheckedContinuation { reply in
            // UIKit dismisses a UIAlertAction automatically. Either answer may
            // immediately be followed by a Canvas presentation, so wait for
            // UIKit to release this alert without dismissing it a second time.
            let finish: (Bool) -> Void = { [weak alert, weak self] approved in
                Task { @MainActor in
                    while let alert, alert.isBeingDismissed || alert.presentingViewController != nil ||
                            self?.presentedViewController === alert {
                        try? await Task.sleep(for: .milliseconds(20))
                    }
                    reply.resume(returning: approved)
                }
            }
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in finish(false) })
            alert.addAction(UIAlertAction(title: replace ? "确认替换" : "保存到钥匙串", style: replace ? .destructive : .default) { _ in
                finish(true)
            })
            present(alert, animated: true)
        }
    }

    private func configureAI() async throws {
        guard presentedViewController == nil else { throw Failure.cancelled }
        let alert = UIAlertController(title: "设置 DeepSeek 密钥",
            message: "密钥保存在此 iPhone 的钥匙串。使用 AI 时，所选内容将发送至 DeepSeek，并按你的账号计费。",
            preferredStyle: .alert)
        alert.addTextField { field in
            field.placeholder = "DeepSeek API Key"
            field.isSecureTextEntry = true
            field.autocorrectionType = .no
            field.autocapitalizationType = .none
        }
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in reply.resume(throwing: Failure.cancelled) })
            alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak alert] _ in
                defer { alert?.textFields?.first?.text = nil }
                do {
                    try DeepSeek.save(alert?.textFields?.first?.text ?? "")
                    reply.resume()
                } catch { reply.resume(throwing: Failure.aiKey) }
            })
            present(alert, animated: true)
        }
    }

    private func exportFile(_ file: (name: String, data: Data)) async throws {
        guard presentedViewController == nil, exported == nil else { throw Failure.cancelled }
        let folder = exportRoot.appendingPathComponent(UUID().uuidString)
        let url = folder.appendingPathComponent(file.name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try file.data.write(to: url, options: [.atomic, .completeFileProtection])
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        picker.delegate = self
        picker.isModalInPresentation = true
        try await withCheckedThrowingContinuation { continuation in
            exported = continuation
            present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        exported?.resume()
        exported = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        exported?.resume(throwing: Failure.cancelled)
        exported = nil
    }

    private func scan() async throws -> String {
        guard await AVCaptureDevice.requestAccess(for: .video) else { throw Failure.permission }
        guard presentedViewController == nil, scanned == nil else { throw Failure.cancelled }
        guard DataScannerViewController.isSupported && DataScannerViewController.isAvailable else { throw Failure.unsupported }
        let camera = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        scanner = camera
        camera.delegate = self
        camera.title = "扫描电脑上的 PolyFlow 二维码"
        camera.navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancelScan))
        let nav = UINavigationController(rootViewController: camera)
        nav.modalPresentationStyle = .fullScreen
        return try await withCheckedThrowingContinuation { continuation in
            scanned = continuation
            present(nav, animated: true) {
                do { try camera.startScanning() }
                catch { self.finishScan(.failure(Failure.permission)) }
            }
        }
    }

    @objc private func cancelScan() { finishScan(.failure(Failure.cancelled)) }

    private func finishScan(_ result: Result<String, Error>) {
        guard let continuation = scanned, let scanner else { return }
        scanned = nil
        self.scanner = nil
        scanner.stopScanning()
        dismiss(animated: true) { continuation.resume(with: result) }
    }

    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
        guard dataScanner === scanner else { return }
        for case .barcode(let code) in addedItems {
            if let qr = code.payloadStringValue, Policy.exchangeURL(qr) != nil {
                finishScan(.success(qr))
                return
            }
        }
    }

    func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
        if dataScanner === scanner { finishScan(.failure(Failure.permission)) }
    }
}

@MainActor private final class Assets: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let name = Policy.asset(url),
              let folder = Bundle.main.resourceURL?.appendingPathComponent("mobile-web"),
              let body = try? Data(contentsOf: folder.appendingPathComponent(name), options: .mappedIfSafe) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let ext = (name as NSString).pathExtension
        let mime = ["html": "text/html", "css": "text/css", "js": "text/javascript", "mjs": "text/javascript",
                    "woff2": "font/woff2", "glb": "model/gltf-binary",
                    "json": "application/json", "webmanifest": "application/manifest+json", "svg": "image/svg+xml",
                    "bcmap": "application/octet-stream", "wasm": "application/wasm", "pfb": "application/octet-stream"][ext]
            ?? UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        let headers = ["Content-Type": mime, "Content-Length": String(body.count), "Access-Control-Allow-Origin": "*"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)!)
        task.didReceive(body)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
