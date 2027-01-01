require_relative "emperordb/native"

module EmperorDB
  class Error < StandardError
    attr_reader :code
    def initialize(code)
      @code = code
      super("EmperorDB status #{code}")
    end
  end

  module Helpers
    private
    def check(code)
      raise Error, code unless code.zero?
    end

    def found(code)
      return false if code == 1
      check(code)
      true
    end

    def read
      n = yield(nil, 0)
      return nil if n == -1
      raise Error, 2 if n < 0
      bytes = "\0".b * n
      raise Error, 3 unless yield(bytes, n) == n
      bytes
    end
  end

  def self.open(path, **options)
    db = Database.new(path, **options)
    return db unless block_given?
    begin
      yield db
    ensure
      db.close
    end
  end

  class Database
    include Helpers
    def initialize(path, read_only: false, memory_mb: 0)
      @thread = Thread.current
      @tables = []
      @handle = Native.emperor_open(path, path.bytesize, memory_mb, read_only ? 2 : 1)
      status = Native.emperor_status(@handle)
      unless status.zero?
        Native.emperor_close(@handle)
        @handle = nil
        raise Error, status
      end
    end

    def initialize_copy(other)
      raise TypeError, "cannot copy a database"
    end

    def close
      return unless @handle
      raise Error, 2 if @active
      handle = live
      @tables.each { |t| Native.emperor_table_close(t) }
      @handle = nil
      check Native.emperor_close(handle)
    end

    def commit
      check Native.emperor_commit(live)
    end

    def save_start
      status = Native.emperor_save_start(live)
      return false if status == 11
      check(status)
      true
    end

    def save_done
      status = Native.emperor_save_done(live)
      return false if status == 11
      check(status)
      true
    end

    def checkpoint
      check Native.emperor_checkpoint(live)
    end

    def backup(path)
      check Native.emperor_backup(live, path, path.bytesize)
    end

    def transaction
      check Native.emperor_begin(live)
      @active = true
      begin
        result = yield self
        success = true
        result
      ensure
        @active = false
        check(success ? Native.emperor_end(live) : Native.emperor_undo(live))
      end
    end

    def bucket(name)
      id = Native.emperor_bucket(live, name, name.bytesize)
      raise Error, 2 if id.zero?
      Bucket.new(id) { live }
    end

    def table(name, schema)
      t = Native.emperor_table_open(live, name, name.bytesize, schema, schema.bytesize)
      status = Native.emperor_table_status(t)
      unless status.zero?
        Native.emperor_table_close(t)
        raise Error, status
      end
      @tables << t
      Table.new(schema) { live; t }
    end

    private
    def live
      raise Error, 2 unless @handle && @thread == Thread.current
      @handle
    end
  end

  class Bucket
    include Helpers
    def initialize(id, &db)
      @id, @db = id, db
    end

    def []=(key, value)
      check Native.emperor_put(@db.call, @id, key, key.bytesize, value, value.bytesize)
    end

    def [](key)
      read { |p, n| Native.emperor_get(@db.call, @id, key, key.bytesize, p, n) }
    end

    def delete(key)
      found Native.emperor_delete(@db.call, @id, key, key.bytesize)
    end
  end

  class Table
    include Helpers
    def initialize(schema, &table)
      @table = table
      @fields = {}
      schema.gsub(/'(?:''|[^'])*'/, "").split(";").first.split(",").each_with_index do |defn, i|
        name, kind = defn.tr("=", " ").split
        @fields[name.to_sym] = [i, kind]
      end
    end

    def insert(values)
      row do |r|
        set(r, values)
        check Native.emperor_insert(r)
        Native.emperor_row_id(r)
      end
    end

    def update(id, values)
      row do |r|
        check Native.emperor_set_i64(r, 0, integer(id))
        set(r, values, true)
        check Native.emperor_update(r)
      end
    end

    def get(id)
      row { |r| snapshot(r) if found(Native.emperor_read(r, integer(id))) }
    end

    def delete(id)
      found Native.emperor_delete_row(@table.call, integer(id))
    end

    def find(index = "", *equals)
      query(index) do |q|
        equals.each_with_index do |value, i|
          key = index.empty? ? @fields.keys.first : index.split(",").fetch(i).split.first.to_sym
          apply("where", [q], @fields.fetch(key).last, value)
        end
        row do |r|
          rows = []
          rows << snapshot(r) while found(Native.emperor_query_next(q, r))
          rows
        end
      end
    end

    def build_indexes
      loop do
        code = Native.emperor_table_tidy(@table.call, 1000)
        return check(code) unless code == 11
      end
    end

    def sum(field)
      query("") do |q|
        check Native.emperor_group_by(q, "", 0, 1)
        n = Native.emperor_group_total(q, @fields.fetch(field.to_sym).first)
        raise Error, 2 if n < 0
        row { |r| found(Native.emperor_query_next(q, r)) ? Native.emperor_group_value(q, n, 0) : 0 }
      end
    end

    private
    def query(index)
      q = Native.emperor_query_new(@table.call, index, index.bytesize)
      yield q
    ensure
      Native.emperor_query_free(q) if q
    end

    def row
      r = Native.emperor_row_new(@table.call)
      yield r
    ensure
      Native.emperor_row_free(r) if r
    end

    def integer(value, bits = 64)
      raise TypeError unless value.is_a?(Integer)
      bound = 1 << (bits - 1)
      raise RangeError unless (-bound...bound).cover?(value)
      value
    end

    def apply(op, args, kind, value)
      if value.nil?
        kind = "null"
      elsif kind == "text" || kind == "bytes"
        kind = "text"
        args.push(value, value.bytesize)
      elsif kind == "bool"
        raise TypeError unless [true, false].include?(value)
        args << (value ? 1 : 0)
      else
        args << integer(value, kind == "i32" ? 32 : 64)
      end
      check Native.public_send("emperor_#{op}_#{kind}", *args)
    end

    def set(r, values, updating = false)
      values.each do |name, v|
        i, kind = @fields.fetch(name.to_sym)
        raise Error, 2 if updating && i.zero?
        apply("set", [r, i], kind, v)
      end
    end

    def snapshot(r)
      @fields.transform_values do |i, kind|
        next if Native.emperor_is_null(r, i) != 0
        case kind
        when "bool" then Native.emperor_get_bool(r, i) != 0
        when "i32", "i64" then Native.public_send("emperor_get_#{kind}", r, i)
        else
          bytes = read { |p, n| Native.emperor_get_text(r, i, p, n) }
          kind == "text" ? bytes.force_encoding("UTF-8") : bytes
        end
      end
    end
  end
end
