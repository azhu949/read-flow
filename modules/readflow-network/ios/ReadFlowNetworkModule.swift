import ExpoModulesCore
import Foundation
import Network
import Security

enum ReadFlowNetworkError: LocalizedError {
  case invalidRequest(String)
  case invalidProxy
  case responseTooLarge
  case malformedResponse
  case tooManyRedirects
  case unsupportedContentEncoding(String)

  var errorDescription: String? {
    switch self {
    case .invalidRequest(let message): return message
    case .invalidProxy: return "代理格式应为 http://主机:端口、https://主机:端口或 socks5://主机:端口，不含账号和密码。"
    case .responseTooLarge: return "返回内容超过字节上限"
    case .malformedResponse: return "服务器响应格式无效"
    case .tooManyRedirects: return "重定向次数过多"
    case .unsupportedContentEncoding(let encoding):
      return "服务器返回了未请求的压缩编码：\(encoding)"
    }
  }
}

private struct ReadFlowNetworkRequestRecord: Record {
  @Field var requestId: String = UUID().uuidString
  @Field var url: String = ""
  @Field var method: String = "GET"
  @Field var headers: [String: String] = [:]
  @Field var body: String? = nil
  @Field var timeoutMs: Int? = nil
  @Field var callTimeoutMs: Int? = nil
  @Field var maxBytes: Int? = nil
  @Field var followRedirects: Bool = true
  @Field var dnsIp: String? = nil
  @Field var proxy: String? = nil
}

private struct ReadFlowNetworkResponseRecord: Record {
  @Field var url: String = ""
  @Field var status: Int = 0
  @Field var headers: [String: String] = [:]
  @Field var headerEntries: [[String]] = []
  @Field var setCookie: [String] = []
  @Field var contentType: String? = nil
  @Field var bodyBase64: String = ""

  init() {}

  init(response: ReadFlowNativeResponse) {
    self.url = response.url.absoluteString
    self.status = response.status
    self.headers = response.headers
    self.headerEntries = response.headerEntries
    self.setCookie = response.setCookie
    self.contentType = response.contentType
    self.bodyBase64 = response.body.base64EncodedString()
  }
}

private struct ReadFlowNetworkInput {
  var url: URL
  var method: String
  var headers: [String: String]
  var body: Data?
  let timeout: TimeInterval
  let callTimeout: TimeInterval
  let maxBytes: Int
  let followRedirects: Bool
  let dnsAddresses: [String]
  let proxy: String?

  init(_ raw: ReadFlowNetworkRequestRecord) throws {
    guard let url = URL(string: raw.url),
          let scheme = url.scheme?.lowercased(),
          ["http", "https"].contains(scheme),
          let host = url.host, !host.isEmpty else {
      throw ReadFlowNetworkError.invalidRequest("请求地址无效")
    }
    self.url = url

    let rawMethod = raw.method.uppercased()
    guard ["GET", "POST", "HEAD"].contains(rawMethod),
          !rawMethod.contains(where: { $0.isWhitespace }) else {
      throw ReadFlowNetworkError.invalidRequest("请求方法无效")
    }
    self.method = rawMethod

    var parsedHeaders: [String: String] = [:]
    for (name, text) in raw.headers {
      guard !name.contains(where: { $0.isNewline }),
            !text.contains(where: { $0.isNewline }) else {
        throw ReadFlowNetworkError.invalidRequest("请求头无效")
      }
      if name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() != "proxy" {
        parsedHeaders[name] = text
      }
    }
    self.headers = parsedHeaders

    if let rawBody = raw.body {
      self.body = Data(rawBody.utf8)
    } else {
      self.body = nil
    }

    let timeoutMilliseconds = raw.timeoutMs ?? 30_000
    let callMilliseconds = raw.callTimeoutMs ?? timeoutMilliseconds
    self.timeout = max(Double(timeoutMilliseconds) / 1_000, 0.001)
    self.callTimeout = max(Double(callMilliseconds) / 1_000, 0.001)
    self.maxBytes = max(raw.maxBytes ?? (64 * 1024 * 1024), 1)
    self.followRedirects = raw.followRedirects

    let rawDNS = (raw.dnsIp ?? "")
      .split(separator: ",")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    guard rawDNS.allSatisfy({ IPv4Address($0) != nil || IPv6Address($0) != nil }) else {
      throw ReadFlowNetworkError.invalidRequest("dnsIp 只能包含 IPv4 或 IPv6 地址")
    }
    self.dnsAddresses = rawDNS
    let rawProxy = raw.proxy?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.proxy = rawProxy?.isEmpty == true ? nil : rawProxy
    if !dnsAddresses.isEmpty && proxy != nil {
      throw ReadFlowNetworkError.invalidRequest("dnsIp 与 proxy 不能同时使用")
    }
  }
}

private extension URL {
  // Foundation 在不同平台上可能为 IPv6 host 保留方括号。连接和代理都需要裸地址。
  var networkHost: String {
    (host ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
  }

  var effectiveHTTPPort: Int {
    port ?? (scheme?.lowercased() == "https" ? 443 : 80)
  }

  func hasSameHTTPOrigin(as other: URL) -> Bool {
    guard let scheme = scheme?.lowercased(), scheme == "http" || scheme == "https" else {
      return false
    }
    return scheme == other.scheme?.lowercased() && !networkHost.isEmpty
      && networkHost.lowercased() == other.networkHost.lowercased()
      && effectiveHTTPPort == other.effectiveHTTPPort
  }
}

private struct ReadFlowNativeResponse {
  let url: URL
  let status: Int
  let headers: [String: String]
  let headerEntries: [[String]]
  let setCookie: [String]
  let contentType: String?
  let body: Data

  func record() -> ReadFlowNetworkResponseRecord {
    ReadFlowNetworkResponseRecord(response: self)
  }
}

private enum ReadFlowHeaders {
  static func collect(_ response: HTTPURLResponse, body: Data) -> ReadFlowNativeResponse {
    var headers: [String: String] = [:]
    var entries: [[String]] = []
    var cookies: [String] = []

    for (rawKey, rawValue) in response.allHeaderFields {
      let key = String(describing: rawKey).lowercased()
      let values: [String]
      if let list = rawValue as? [String] {
        values = list
      } else {
        values = [String(describing: rawValue)]
      }
      for value in values {
        if key == "set-cookie" {
          for cookie in splitSetCookie(value) {
            cookies.append(cookie)
            entries.append([key, cookie])
            headers[key] = cookie
          }
        } else {
          entries.append([key, value])
          headers[key] = value
        }
      }
    }

    return ReadFlowNativeResponse(
      url: response.url ?? URL(string: "about:blank")!,
      status: response.statusCode,
      headers: headers,
      headerEntries: entries,
      setCookie: cookies,
      contentType: headers["content-type"],
      body: body
    )
  }

  static func collect(
    url: URL,
    status: Int,
    headers rawHeaders: [(String, String)],
    body: Data
  ) -> ReadFlowNativeResponse {
    var headers: [String: String] = [:]
    var entries: [[String]] = []
    var cookies: [String] = []
    for (rawKey, value) in rawHeaders {
      let key = rawKey.lowercased()
      if key == "set-cookie" {
        for cookie in splitSetCookie(value) {
          cookies.append(cookie)
          entries.append([key, cookie])
          headers[key] = cookie
        }
      } else {
        entries.append([key, value])
        headers[key] = value
      }
    }
    return ReadFlowNativeResponse(
      url: url,
      status: status,
      headers: headers,
      headerEntries: entries,
      setCookie: cookies,
      contentType: headers["content-type"],
      body: body
    )
  }

  private static func splitSetCookie(_ value: String) -> [String] {
    var result: [String] = []
    var start = value.startIndex
    var quote = false
    var index = value.startIndex
    while index < value.endIndex {
      let character = value[index]
      if character == "\"" {
        quote.toggle()
      } else if character == "," && !quote {
        let next = value.index(after: index)
        let suffix = value[next...].trimmingCharacters(in: .whitespaces)
        if suffix.range(of: #"^[!#$%&'*+.^_`|~\w-]+\s*="#, options: .regularExpression) != nil {
          let part = String(value[start..<index]).trimmingCharacters(in: .whitespacesAndNewlines)
          if !part.isEmpty { result.append(part) }
          start = next
        }
      }
      index = value.index(after: index)
    }
    let tail = String(value[start...]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !tail.isEmpty { result.append(tail) }
    return result
  }
}

private final class ReadFlowURLSessionDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate, @unchecked Sendable {
  private let maxBytes: Int
  private let lock = NSLock()
  private var session: URLSession?
  private var response: HTTPURLResponse?
  private var data = Data()
  private var continuation: CheckedContinuation<ReadFlowNativeResponse, Error>?
  private var finished = false

  init(maxBytes: Int) {
    self.maxBytes = maxBytes
  }

  func run(_ request: URLRequest, input: ReadFlowNetworkInput, deadline: DispatchTime) async throws -> ReadFlowNativeResponse {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<ReadFlowNativeResponse, Error>) in
        lock.lock()
        // 取消处理器可能在注册 continuation 之前就已运行。
        guard !finished else {
          lock.unlock()
          continuation.resume(throwing: CancellationError())
          return
        }
        self.continuation = continuation
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpShouldUsePipelining = false
        configuration.timeoutIntervalForRequest = input.timeout
        configuration.timeoutIntervalForResource = input.callTimeout
        if let proxy = input.proxy {
          do {
            configuration.connectionProxyDictionary = try ReadFlowProxy.dictionary(proxy)
          } catch {
            lock.unlock()
            finish(.failure(error))
            return
          }
        }
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        self.session = session
        let task = session.dataTask(with: request)
        task.resume()
        lock.unlock()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: deadline) { [weak self] in
          self?.finish(.failure(URLError(.timedOut)))
        }
      }
    } onCancel: {
      self.finish(.failure(CancellationError()))
    }
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // 只接收这一跳。后续请求与指定 IP 路径共用方法、正文、登录头和总超时规则。
    lock.lock()
    self.response = response
    lock.unlock()
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    lock.lock()
    self.response = response as? HTTPURLResponse
    lock.unlock()
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    guard !finished else {
      lock.unlock()
      return
    }
    if data.count > maxBytes - self.data.count {
      lock.unlock()
      finish(.failure(ReadFlowNetworkError.responseTooLarge))
      return
    }
    self.data.append(data)
    lock.unlock()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let response = self.response
    let data = self.data
    lock.unlock()

    if let response, error == nil {
      finish(.success(ReadFlowHeaders.collect(response, body: data)))
    } else {
      finish(.failure(error ?? URLError(.unknown)))
    }
  }

  private func finish(_ result: Result<ReadFlowNativeResponse, Error>) {
    lock.lock()
    guard !finished else {
      lock.unlock()
      return
    }
    finished = true
    let continuation = self.continuation
    self.continuation = nil
    let session = self.session
    self.session = nil
    lock.unlock()
    session?.invalidateAndCancel()
    continuation?.resume(with: result)
  }
}

private enum ReadFlowProxy {
  static func dictionary(_ address: String) throws -> [AnyHashable: Any] {
    guard let url = URL(string: address), !url.networkHost.isEmpty,
          let scheme = url.scheme?.lowercased(),
          ["http", "https", "socks", "socks4", "socks5"].contains(scheme),
          url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
          url.path.isEmpty || url.path == "/" else {
      throw ReadFlowNetworkError.invalidProxy
    }
    let host = url.networkHost
    let port = url.port ?? (scheme.hasPrefix("socks") ? 1080 : scheme == "https" ? 443 : 8080)
    guard (1...65535).contains(port) else { throw ReadFlowNetworkError.invalidProxy }
    if scheme.hasPrefix("socks") {
      return ["SOCKSEnable": 1, "SOCKSProxy": host, "SOCKSPort": port]
    }
    return [
      "HTTPEnable": 1, "HTTPProxy": host, "HTTPPort": port,
      "HTTPSEnable": 1, "HTTPSProxy": host, "HTTPSPort": port
    ]
  }
}

private final class ReadFlowDirectIPOperation: @unchecked Sendable {
  private let queue = DispatchQueue(label: "readflow.network.\(UUID().uuidString)")
  private let connection: NWConnection
  private let input: ReadFlowNetworkInput
  private let deadline: DispatchTime
  private var continuation: CheckedContinuation<ReadFlowNativeResponse, Error>?
  private var decoder: ReadFlowHTTPDecoder
  private var finished = false
  private(set) var didStartSending = false
  private var timer: DispatchSourceTimer?

  init(input: ReadFlowNetworkInput, address: String, deadline: DispatchTime) throws {
    let url = input.url
    let host = url.networkHost
    guard !host.isEmpty, let scheme = url.scheme?.lowercased(),
          let portValue = UInt16(exactly: url.effectiveHTTPPort),
          let port = NWEndpoint.Port(rawValue: portValue),
          port.rawValue > 0 else {
      throw ReadFlowNetworkError.invalidRequest("请求地址无效")
    }
    self.input = input
    self.deadline = deadline
    self.decoder = ReadFlowHTTPDecoder(method: input.method, maximumBytes: input.maxBytes)
    if scheme == "https" {
      let tls = NWProtocolTLS.Options()
      sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, host)
      sec_protocol_options_add_tls_application_protocol(tls.securityProtocolOptions, "http/1.1")
      self.connection = NWConnection(
        host: NWEndpoint.Host(address),
        port: port,
        using: NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
      )
    } else {
      self.connection = NWConnection(host: NWEndpoint.Host(address), port: port, using: .tcp)
    }
  }

  func run() async throws -> ReadFlowNativeResponse {
    try await withTaskCancellationHandler {
      try Task.checkCancellation()
      return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<ReadFlowNativeResponse, Error>) in
        queue.async {
          guard !self.finished else {
            continuation.resume(throwing: CancellationError())
            return
          }
          self.continuation = continuation
          guard DispatchTime.now() < self.deadline else {
            self.finish(.failure(URLError(.timedOut)))
            return
          }
          self.connection.stateUpdateHandler = { [weak self] state in
            guard let self, !self.finished else { return }
            switch state {
            case .ready: self.send()
            case .failed(let error): self.finish(.failure(error))
            case .cancelled: self.finish(.failure(CancellationError()))
            default: break
            }
          }
          let timer = DispatchSource.makeTimerSource(queue: self.queue)
          timer.setEventHandler { [weak self] in self?.finish(.failure(URLError(.timedOut))) }
          self.timer = timer
          self.resetTimeout()
          timer.resume()
          self.connection.start(queue: self.queue)
        }
      }
    } onCancel: {
      self.queue.async { self.finish(.failure(CancellationError())) }
    }
  }

  private func resetTimeout() {
    timer?.schedule(deadline: min(deadline, .now() + input.timeout))
  }

  private func send() {
    guard !didStartSending else { return }
    let url = input.url
    let host = url.networkHost
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      finish(.failure(ReadFlowNetworkError.invalidRequest("请求地址无效")))
      return
    }
    let path = (parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath)
      + (parts.percentEncodedQuery.map { "?\($0)" } ?? "")
    var headers = input.headers
    for name in headers.keys where ["host", "connection", "accept-encoding", "content-length", "transfer-encoding"].contains(name.lowercased()) {
      headers.removeValue(forKey: name)
    }
    let hostField = host.contains(":") ? "[\(host)]" : host
    headers["Host"] = hostField + (url.port.map { ":\($0)" } ?? "")
    headers["Connection"] = "close"
    headers["Accept-Encoding"] = "identity"
    let body = input.body ?? Data()
    if !body.isEmpty || input.method == "POST" {
      headers["Content-Length"] = String(body.count)
    }
    guard !input.method.contains(where: { $0.isWhitespace }),
          !path.contains(where: { $0.isNewline }),
          headers.allSatisfy({ !$0.key.contains(where: { $0.isNewline }) && !$0.value.contains(where: { $0.isNewline }) }) else {
      finish(.failure(ReadFlowNetworkError.invalidRequest("请求头无效")))
      return
    }
    var payload = Data(("\(input.method) \(path) HTTP/1.1\r\n" + headers.map { "\($0.key): \($0.value)\r\n" }.joined() + "\r\n").utf8)
    payload.append(body)
    // 一旦交给连接就无法确定服务端是否处理过。标记在串行队列上写入，run 结束后只读。
    didStartSending = true
    connection.send(content: payload, completion: .contentProcessed { [weak self] error in
      guard let self, !self.finished else { return }
      if let error { self.finish(.failure(error)) } else { self.receive() }
    })
  }

  private func receive() {
    resetTimeout()
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, complete, error in
      guard let self, !self.finished else { return }
      if let error {
        self.finish(.failure(error))
        return
      }
      do {
        if let decoded = try self.decoder.receive(data, complete: complete) {
          let response = ReadFlowHeaders.collect(url: self.input.url, status: decoded.status, headers: decoded.headers, body: decoded.body)
          self.finish(.success(response))
        } else {
          self.receive()
        }
      } catch {
        self.finish(.failure(error))
      }
    }
  }

  private func finish(_ result: Result<ReadFlowNativeResponse, Error>) {
    // 状态、收发、计时和取消回调都在 connection 的串行队列上。
    guard !finished else { return }
    finished = true
    timer?.cancel()
    timer = nil
    connection.stateUpdateHandler = nil
    connection.cancel()
    continuation?.resume(with: result)
    continuation = nil
  }
}

private enum ReadFlowNativeTransport {
  private static func session(_ input: ReadFlowNetworkInput, deadline: DispatchTime) async throws -> ReadFlowNativeResponse {
    var request = URLRequest(url: input.url)
    request.httpMethod = input.method
    request.httpBody = input.body
    request.httpShouldHandleCookies = false
    request.timeoutInterval = input.timeout
    for (name, value) in input.headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let delegate = ReadFlowURLSessionDelegate(maxBytes: input.maxBytes)
    return try await delegate.run(request, input: input, deadline: deadline)
  }

  private static func direct(
    _ input: ReadFlowNetworkInput,
    originalHost: String,
    deadline: DispatchTime
  ) async throws -> ReadFlowNativeResponse {
    // 与 Legado 的 buildScopedDns 一致，指定地址只覆盖最初的域名。
    let host = input.url.networkHost
    let addresses = host.lowercased() == originalHost.lowercased() ? input.dnsAddresses : [host]
    var lastError: Error?
    for address in addresses {
      try Task.checkCancellation()
      guard DispatchTime.now() < deadline else { throw URLError(.timedOut) }
      let operation = try ReadFlowDirectIPOperation(input: input, address: address, deadline: deadline)
      do {
        return try await operation.run()
      } catch {
        try Task.checkCancellation()
        if error is CancellationError || error is ReadFlowNetworkError { throw error }
        if input.method == "POST" && operation.didStartSending { throw error }
        lastError = error
      }
    }
    throw lastError ?? URLError(.cannotConnectToHost)
  }

  static func run(_ input: ReadFlowNetworkInput) async throws -> ReadFlowNativeResponse {
    let deadline = DispatchTime.now() + input.callTimeout
    var current = input
    var redirects = 0
    while true {
      try Task.checkCancellation()
      guard DispatchTime.now() < deadline else { throw URLError(.timedOut) }
      let response: ReadFlowNativeResponse
      if input.dnsAddresses.isEmpty {
        response = try await session(current, deadline: deadline)
      } else {
        response = try await direct(current, originalHost: input.url.networkHost, deadline: deadline)
      }
      guard input.followRedirects,
            [301, 302, 303, 307, 308].contains(response.status),
            let location = response.headers["location"], !location.isEmpty else {
        return response
      }
      guard let target = URL(string: location, relativeTo: current.url)?.absoluteURL,
            let scheme = target.scheme?.lowercased(), ["http", "https"].contains(scheme),
            !target.networkHost.isEmpty else {
        throw ReadFlowNetworkError.invalidRequest("重定向地址无效")
      }
      redirects += 1
      guard redirects <= 10 else { throw ReadFlowNetworkError.tooManyRedirects }
      if current.method == "POST" && [301, 302, 303].contains(response.status) {
        current.method = "GET"
        current.body = nil
        current.headers = current.headers.filter {
          !["content-length", "content-type", "content-encoding", "transfer-encoding"].contains($0.key.lowercased())
        }
      }
      if !current.url.hasSameHTTPOrigin(as: target) {
        current.headers = current.headers.filter {
          !["authorization", "proxy-authorization", "cookie", "host"].contains($0.key.lowercased())
        }
      }
      current.url = target
    }
  }
}

// request 与 cancel 在同一串行队列登记，避免先收到取消、后创建任务。
// 只有任务表在队列内读写，实际传输仍然并发。
private final class ReadFlowNetworkRequests: @unchecked Sendable {
  let queue = DispatchQueue(label: "readflow.network.requests")
  private var tasks: [String: Task<Void, Never>] = [:]
  private var closed = false

  func start(_ raw: ReadFlowNetworkRequestRecord, promise: Promise) throws {
    guard !closed else { throw CancellationError() }
    let id = raw.requestId
    guard !id.isEmpty, tasks[id] == nil else {
      throw ReadFlowNetworkError.invalidRequest("请求编号无效或重复")
    }
    let input = try ReadFlowNetworkInput(raw)
    tasks[id] = Task {
      defer { self.queue.async { self.tasks[id] = nil } }
      do {
        try Task.checkCancellation()
        let response = try await ReadFlowNativeTransport.run(input)
        try Task.checkCancellation()
        promise.resolve(response.record())
      } catch {
        promise.reject(error)
      }
    }
  }

  func cancel(_ id: String) {
    tasks[id]?.cancel()
  }

  func close() {
    queue.async {
      self.closed = true
      for task in self.tasks.values { task.cancel() }
    }
  }
}

public class ReadFlowNetworkModule: Module {
  private let requests = ReadFlowNetworkRequests()

  public func definition() -> ModuleDefinition {
    Name("ReadFlowNetwork")

    AsyncFunction("request") { [requests] (raw: ReadFlowNetworkRequestRecord, promise: Promise) in
      try requests.start(raw, promise: promise)
    }.runOnQueue(requests.queue)

    AsyncFunction("cancel") { [requests] (requestId: String) in
      requests.cancel(requestId)
    }.runOnQueue(requests.queue)

    OnDestroy { [requests] in
      requests.close()
    }
  }
}
