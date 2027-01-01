import CEmperorDB
import Foundation

public struct DatabaseError: Error {
  public let code: Int32
}
private func check(_ code: Int32) throws {
  if code != 0 { throw DatabaseError(code: code) }
}
private func found(_ code: Int32) throws -> Bool {
  if code == 1 { return false }
  try check(code)
  return true
}
private func len(_ s: String) throws -> UInt32 {
  guard let n = UInt32(exactly: s.utf8.count) else { throw DatabaseError(code: 8) }
  return n
}
private func read(_ body: (UnsafeMutableRawPointer?, UInt32) -> Int32) throws -> Data? {
  let n = body(nil, 0)
  if n == -1 { return nil }
  guard n >= 0 else { throw DatabaseError(code: 2) }
  var bytes = Data(count: Int(n))
  let result = bytes.withUnsafeMutableBytes { body($0.baseAddress, UInt32(n)) }
  guard result == n else { throw DatabaseError(code: 3) }
  return bytes
}

public final class Database {
  private var handle: OpaquePointer?
  private var tables: [OpaquePointer] = []
  private var active = false
  fileprivate func live() throws -> OpaquePointer {
    guard let handle else { throw DatabaseError(code: 2) }
    return handle
  }
  public init(_ path: String, readOnly: Bool = false, memoryMB: UInt32 = 0) throws {
    let h = emperor_open(path, try len(path), memoryMB, readOnly ? 2 : 1)!
    let status = emperor_status(h)
    if status != 0 {
      _ = emperor_close(h)
      throw DatabaseError(code: status)
    }
    handle = h
  }
  deinit { try? close() }
  public func close() throws {
    guard let handle else { return }
    guard !active else { throw DatabaseError(code: 2) }
    for t in tables { emperor_table_close(t) }
    tables.removeAll()
    self.handle = nil
    try check(emperor_close(handle))
  }
  public func commit() throws { try check(emperor_commit(live())) }
  private func saved(_ code: Int32) throws -> Bool {
    if code == 11 { return false }
    try check(code)
    return true
  }
  public func saveStart() throws -> Bool { try saved(emperor_save_start(live())) }
  public func saveDone() throws -> Bool { try saved(emperor_save_done(live())) }
  public func checkpoint() throws { try check(emperor_checkpoint(live())) }
  public func backup(_ folder: String) throws {
    try check(emperor_backup(live(), folder, len(folder)))
  }
  public func transaction<T>(_ work: () throws -> T) throws -> T {
    let db = try live()
    try check(emperor_begin(db))
    active = true
    defer { active = false }
    let result: T
    do { result = try work() } catch {
      try check(emperor_undo(db))
      throw error
    }
    try check(emperor_end(db))
    return result
  }
  public func bucket(_ name: String) throws -> Bucket {
    let id = try emperor_bucket(live(), name, len(name))
    guard id != 0 else { throw DatabaseError(code: 2) }
    return Bucket(db: self, id: id)
  }
  public func table(_ name: String, _ schema: String) throws -> Table {
    let t = try emperor_table_open(live(), name, len(name), schema, len(schema))!
    let status = emperor_table_status(t)
    if status != 0 {
      emperor_table_close(t)
      throw DatabaseError(code: status)
    }
    tables.append(t)
    return Table(self, t, schema)
  }
}

public struct Bucket {
  fileprivate let db: Database
  fileprivate let id: UInt32
  public func get(_ key: String) throws -> Data? {
    let h = try db.live()
    let n = try len(key)
    return try read { emperor_get(h, id, key, n, $0, $1) }
  }
  public func put(_ key: String, _ value: String) throws { try put(key, Data(value.utf8)) }
  public func put(_ key: String, _ value: Data) throws {
    guard let n = UInt32(exactly: value.count) else { throw DatabaseError(code: 8) }
    try value.withUnsafeBytes {
      try check(emperor_put(db.live(), id, key, len(key), $0.baseAddress, n))
    }
  }
  @discardableResult public func delete(_ key: String) throws -> Bool {
    try found(emperor_delete(db.live(), id, key, len(key)))
  }
}

public enum Value: Equatable {
  case null
  case bool(Bool)
  case i32(Int32)
  case i64(Int64)
  case text(String)
  case bytes(Data)
}
public typealias Fields = [String: Value]

public final class Table {
  private let db: Database
  private let handle: OpaquePointer
  private var columns: [String: (UInt32, String)] = [:]
  fileprivate init(_ db: Database, _ handle: OpaquePointer, _ schema: String) {
    self.db = db
    self.handle = handle
    let decl = schema.replacingOccurrences(
      of: "'(?:''|[^'])*'", with: "", options: .regularExpression
    ).prefix { $0 != ";" }
    for (i, col) in decl.split(separator: ",").enumerated() {
      let words = col.split { $0.isWhitespace || $0 == "=" }
      columns[String(words[0])] = (UInt32(i), String(words[1]))
    }
  }
  private func field(_ key: String) throws -> UInt32 {
    guard let (i, _) = columns[key] else { throw DatabaseError(code: 2) }
    return i
  }
  private func table() throws -> OpaquePointer {
    _ = try db.live()
    return handle
  }
  private func row<T>(_ body: (OpaquePointer) throws -> T) throws -> T {
    let r = try emperor_row_new(table())!
    defer { emperor_row_free(r) }
    return try body(r)
  }
  private func set(_ r: OpaquePointer, _ values: Fields, updating: Bool = false) throws {
    for (key, v) in values {
      let i = try field(key)
      if updating && i == 0 { throw DatabaseError(code: 2) }
      switch v {
      case .null: try check(emperor_set_null(r, i))
      case .i32(let x): try check(emperor_set_i32(r, i, x))
      case .i64(let x): try check(emperor_set_i64(r, i, x))
      case .bool(let x): try check(emperor_set_bool(r, i, x))
      case .text(let x): try check(emperor_set_text(r, i, x, len(x)))
      case .bytes(let x):
        guard let n = UInt32(exactly: x.count) else { throw DatabaseError(code: 8) }
        try x.withUnsafeBytes { try check(emperor_set_text(r, i, $0.baseAddress, n)) }
      }
    }
  }
  private func snapshot(_ r: OpaquePointer) throws -> Fields {
    var result = Fields()
    for (key, (i, kind)) in columns {
      if emperor_is_null(r, i) {
        result[key] = .null
        continue
      }
      switch kind {
      case "bool": result[key] = .bool(emperor_get_bool(r, i))
      case "i64": result[key] = .i64(emperor_get_i64(r, i))
      case "i32": result[key] = .i32(emperor_get_i32(r, i))
      default:
        guard let bytes = try read({ emperor_get_text(r, i, $0, $1) }) else {
          throw DatabaseError(code: 2)
        }
        if kind == "text" {
          guard let s = String(data: bytes, encoding: .utf8) else { throw DatabaseError(code: 2) }
          result[key] = .text(s)
        } else {
          result[key] = .bytes(bytes)
        }
      }
    }
    return result
  }
  @discardableResult public func insert(_ values: Fields) throws -> Int64 {
    try row { r in
      try set(r, values)
      try check(emperor_insert(r))
      return emperor_row_id(r)
    }
  }
  public func update(_ id: Int64, _ values: Fields) throws {
    try row { r in
      try check(emperor_set_i64(r, 0, id))
      try set(r, values, updating: true)
      try check(emperor_update(r))
    }
  }
  public func get(_ id: Int64) throws -> Fields? {
    try row { try found(emperor_read($0, id)) ? snapshot($0) : nil }
  }
  @discardableResult public func delete(_ id: Int64) throws -> Bool {
    try found(emperor_delete_row(table(), id))
  }
  public func find(_ index: String = "", equals: [Value] = []) throws -> [Fields] {
    let q = try emperor_query_new(table(), index, len(index))!
    defer { emperor_query_free(q) }
    for v in equals {
      switch v {
      case .null: try check(emperor_where_null(q))
      case .i32(let x): try check(emperor_where_i32(q, x))
      case .i64(let x): try check(emperor_where_i64(q, x))
      case .bool(let x): try check(emperor_where_bool(q, x))
      case .text(let x): try check(emperor_where_text(q, x, len(x)))
      case .bytes(let x):
        guard let n = UInt32(exactly: x.count) else { throw DatabaseError(code: 8) }
        try x.withUnsafeBytes { try check(emperor_where_text(q, $0.baseAddress, n)) }
      }
    }
    return try row { r in
      var results = [Fields]()
      while try found(emperor_query_next(q, r)) { results.append(try snapshot(r)) }
      return results
    }
  }
  public func buildIndexes() throws {
    var code: Int32
    repeat {
      code = emperor_table_tidy(try table(), 1000)
    } while code == 11
    try check(code)
  }

  public func sum(_ key: String) throws -> Int64 {
    let q = try emperor_query_new(table(), nil, 0)!
    defer { emperor_query_free(q) }
    try check(emperor_group_by(q, nil, 0, 1))
    let n = try emperor_group_total(q, field(key))
    guard n >= 0 else { throw DatabaseError(code: 2) }
    return try row {
      try found(emperor_query_next(q, $0)) ? emperor_group_value(q, UInt32(n), 0) : 0
    }
  }
}
