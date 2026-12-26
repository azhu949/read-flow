import Foundation

struct ReadFlowHTTPDecoded {
  let status: Int
  let headers: [(String, String)]
  let body: Data
}

// NWConnection 可在任意字节处分包。只消费新数据，正文限额不包含响应头、分块行和尾部字段。
struct ReadFlowHTTPDecoder {
  private enum Phase {
    case status, headers, untilClose, fixed(Int), chunkSize, chunk(Int), chunkEnd, trailers
  }

  private let method: String
  private let maximumBytes: Int
  private var phase = Phase.status
  private var pending = Data()
  private var scanned = 0
  private var headerBudget = 64 * 1024
  private var status = 0
  private var headers: [(String, String)] = []
  private var body = Data()

  init(method: String, maximumBytes: Int) {
    self.method = method
    self.maximumBytes = maximumBytes
  }

  mutating func receive(_ data: Data?, complete: Bool) throws -> ReadFlowHTTPDecoded? {
    if let data { pending.append(data) }
    if let response = try consume(complete: complete) { return response }
    if complete { throw ReadFlowNetworkError.malformedResponse }
    return nil
  }

  private var response: ReadFlowHTTPDecoded {
    ReadFlowHTTPDecoded(status: status, headers: headers, body: body)
  }

  private mutating func consume(complete: Bool) throws -> ReadFlowHTTPDecoded? {
    while true {
      switch phase {
      case .status:
        guard let line = try readLine() else { return nil }
        let fields = line.split(separator: " ", maxSplits: 2)
        guard fields.count >= 2, fields[0] == "HTTP/1.1" || fields[0] == "HTTP/1.0",
              fields[1].count == 3, let code = Int(fields[1]), (100...599).contains(code),
              code != 101 else { throw ReadFlowNetworkError.malformedResponse }
        status = code
        phase = .headers

      case .headers, .trailers:
        guard let line = try readLine() else { return nil }
        if !line.isEmpty {
          guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else {
            throw ReadFlowNetworkError.malformedResponse
          }
          if case .headers = phase {
            let name = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers.append((name, value))
          }
          continue
        }
        if case .trailers = phase { return response }
        if status < 200 {
          // 100 Continue 和 103 Early Hints 等中间响应后还有最终响应。
          headers.removeAll()
          phase = .status
        } else if method == "HEAD" || status == 204 || status == 304 {
          return response
        } else {
          phase = try bodyPhase()
        }

      case .untilClose:
        guard pending.count <= maximumBytes - body.count else { throw ReadFlowNetworkError.responseTooLarge }
        body.append(pending)
        pending = Data()
        return complete ? response : nil

      case .fixed(let remaining), .chunk(let remaining):
        let count = min(remaining, pending.count)
        body.append(pending.prefix(count))
        pending.removeFirst(count)
        if count < remaining {
          if case .fixed = phase { phase = .fixed(remaining - count) }
          else { phase = .chunk(remaining - count) }
          return nil
        }
        if case .fixed = phase { return response }
        phase = .chunkEnd

      case .chunkSize:
        guard let line = try readLine(chunkFraming: true) else { return nil }
        let hex = line.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces)
        guard !hex.isEmpty, hex.allSatisfy(\.isHexDigit), let size = Int(hex, radix: 16) else {
          throw ReadFlowNetworkError.malformedResponse
        }
        guard size <= maximumBytes - body.count else { throw ReadFlowNetworkError.responseTooLarge }
        phase = size == 0 ? .trailers : .chunk(size)

      case .chunkEnd:
        guard let line = try readLine(chunkFraming: true) else { return nil }
        guard line.isEmpty else { throw ReadFlowNetworkError.malformedResponse }
        phase = .chunkSize
      }
    }
  }

  private func bodyPhase() throws -> Phase {
    let contentEncodings = headers
      .filter { $0.0 == "content-encoding" }
      .flatMap { $0.1.split(separator: ",") }
      .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
      .filter { !$0.isEmpty && $0 != "identity" }
    if !contentEncodings.isEmpty {
      throw ReadFlowNetworkError.unsupportedContentEncoding(contentEncodings.joined(separator: ", "))
    }
    let encodings = headers.filter { $0.0 == "transfer-encoding" }.map { $0.1.lowercased() }
    let lengths = headers.filter { $0.0 == "content-length" }.map { $0.1 }
    if !encodings.isEmpty {
      guard encodings == ["chunked"], lengths.isEmpty else { throw ReadFlowNetworkError.malformedResponse }
      return .chunkSize
    }
    guard let raw = lengths.first else { return .untilClose }
    guard lengths.allSatisfy({ $0 == raw }), raw.utf8.allSatisfy({ (48...57).contains($0) }),
          let length = Int(raw) else { throw ReadFlowNetworkError.malformedResponse }
    guard length <= maximumBytes else { throw ReadFlowNetworkError.responseTooLarge }
    return .fixed(length)
  }

  private mutating func readLine(chunkFraming: Bool = false) throws -> String? {
    let limit = chunkFraming ? 8192 : headerBudget
    guard let end = pending.dropFirst(scanned).firstIndex(of: 10) else {
      guard pending.count < limit else { throw ReadFlowNetworkError.malformedResponse }
      scanned = pending.count
      return nil
    }
    let count = end - pending.startIndex + 1
    guard count >= 2, count <= limit, pending[end - 1] == 13 else {
      throw ReadFlowNetworkError.malformedResponse
    }
    if !chunkFraming { headerBudget -= count }
    let line = String(decoding: pending.prefix(count - 2), as: UTF8.self)
    pending.removeFirst(count)
    scanned = 0
    return line
  }
}
