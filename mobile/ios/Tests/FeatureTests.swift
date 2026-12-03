import Foundation

@MainActor func featureTests() throws {
    func expect(_ expected: Failure, _ action: () throws -> Void) {
        do { try action(); preconditionFailure("Expected refusal") }
        catch { precondition(error as? Failure == expected) }
    }
    let course = "/api/v1/courses/12/"
    for path in ["files/4", "modules/5/items/6?include[]=content_details", "pages/%E5%85%A5%E9%97%A8"] {
        precondition(Policy.canvasRead(course + path))
    }
    for path in ["files/4?other", "files/1/../3", "pages/..", "pages/%2e%2e", "pages/a%2fb", "pages/a%255Cb",
                 "pages/b%23", "pages/?x", "modules/5/items/7?include[]=secret"] {
        precondition(!Policy.canvasRead(course + path))
    }
    let route = try FileRoute(#"{"fileId":"5","courseId":"12","url":"/courses/12/files/5/download?v=test"}"#)
    let initialCDN = try route.check(route.initial, leftCanvas: false)
    precondition(!initialCDN)
    for host in ["files.instructure.com", "a.inscloudgate.net", "x.canvas-user-content.com",
                 "instructure-uploads-apse1.s3.ap-southeast-1.amazonaws.com"] {
        let cdn = try route.check(URL(string:"https://"+host+"/fixture")!, leftCanvas: false)
        precondition(cdn)
    }
    for url in ["https://canvas.polyu.edu.hk/files/8/download", "https://canvas.polyu.edu.hk/courses/13/files/5/download",
                "https://files.instructure.com.example.org/", "https://foo.s3.amazonaws.com/",
                "https://user@files.instructure.com/", "http://files.instructure.com/"] {
        expect(.fileRoute) { _ = try route.check(URL(string:url)!, leftCanvas:false) }
        expect(.fileRedirect) { try route.checkRedirect(URL(string:url)!, leftCanvas:false) }
    }
    expect(.fileRedirect) { try route.checkRedirect(route.initial, leftCanvas: true) }
    expect(.login) { try route.checkRedirect(URL(string:"https://adfs.polyu.edu.hk/adfs/ls/")!, leftCanvas: false) }
    precondition(FileRoute.failure(403, cdn: false) == .denied)
    precondition(FileRoute.failure(403, cdn: true) == .fileExpired)

    let store = Materials()
    expect(.fileResponse) { _ = try store.stage(Data("<html>not a file</html>".utf8)) }
    let bytes = Data(repeating: 17, count: Materials.chunkSize + 3)
    func part(_ response: String, _ offset: Int) throws -> String {
        var row = try JSONSerialization.jsonObject(with: Data(response.utf8)) as! [String: Any]
        row["name"] = "Sample.pdf"
        row["mime"] = "application/pdf"
        row["offset"] = offset
        return String(decoding: try JSONSerialization.data(withJSONObject: row), as: UTF8.self)
    }
    let first = try part(store.stage(bytes), 0)
    expect(.cancelled) { _ = try store.more("1") }
    let last = try part(store.more(String(Materials.chunkSize)), Materials.chunkSize)
    expect(.cancelled) { _ = try store.more(String(Materials.chunkSize)) }
    for name in ["../sample.pdf", "sample.html", "sample.js", "sample.txt"] {
        expect(.denied) { _ = try store.appendForExport(first.replacingOccurrences(of:"Sample.pdf", with:name)) }
    }
    expect(.cancelled) { _ = try store.appendForExport(last) }
    let waiting = try store.appendForExport(first)
    precondition(waiting == nil)
    let saved = try store.appendForExport(last)
    precondition(saved?.name == "Sample.pdf" && saved?.data == bytes)
    expect(.cancelled) { _ = try store.appendForExport(last) }

    let request = #"{"messages":[{"role":"user","content":"test"}],"json":true,"maxTokens":8192,"url":"ignored","model":"ignored"}"#
    let body = try JSONSerialization.jsonObject(with: DeepSeek.body(request)) as! [String: Any]
    precondition(body["url"] == nil && body["model"] as? String == "deepseek-flash")
    precondition((body["thinking"] as? [String: String])?["type"] == "disabled")
    expect(.aiLimit) { _ = try DeepSeek.body(request.replacingOccurrences(of: "8192", with: "9000")) }
    expect(.aiLimit) { _ = try DeepSeek.body(request.replacingOccurrences(of: "user", with: "tool")) }
    let result = Data(#"{"choices":[{"message":{"content":"reply"}}]}"#.utf8)
    let answer = try DeepSeek.content(status: 200, data: result)
    precondition(answer == "reply")
    for (code, reason) in [(302, Failure.aiDenied), (401, .aiKey), (402, .aiBalance), (403, .aiDenied), (429, .aiLimit), (502, .network)] {
        expect(reason) { _ = try DeepSeek.content(status: code, data: result) }
    }
    print("PolyFlow iOS file and AI policy tests passed.")
}
