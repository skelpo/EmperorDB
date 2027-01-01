package dev.emperordb;
import static java.lang.foreign.ValueLayout.*;
import static java.nio.charset.StandardCharsets.UTF_8;

import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;
import java.nio.file.Path;
import java.util.ArrayList;

record Binding(MethodHandle handle) {
  private static final SymbolLookup library = SymbolLookup.libraryLookup(
      Path.of(System.getenv("EMPERORDB")), Arena.global());

  static Binding bind(String name, MemoryLayout result, MemoryLayout... args) {
    var fd = result == null ? FunctionDescriptor.ofVoid(args)
                            : FunctionDescriptor.of(result, args);
    return new Binding(Linker.nativeLinker().downcallHandle(
        library.find("emperor_" + name).orElseThrow(), fd));
  }

  // Every input slice is copied by EmperorDB during the call.
  Object call(Object... args) {
    try (var memory = Arena.ofConfined()) {
      var values = new ArrayList<>();
      for (Object arg : args) {
        if (arg instanceof String text)
          arg = text.getBytes(UTF_8);
        if (arg instanceof byte[] bytes) {
          var slice = memory.allocate(bytes.length + 1L);
          slice.asSlice(0, bytes.length).copyFrom(MemorySegment.ofArray(bytes));
          values.add(slice);
          values.add(bytes.length);
        } else
          values.add(arg);
      }
      return handle.invokeWithArguments(values);
    } catch (RuntimeException | Error e) {
      throw e;
    } catch (Throwable e) {
      throw new IllegalStateException(e);
    }
  }

  MemorySegment ptr(Object... args) { return (MemorySegment)call(args); }
  int code(Object... args) { return (int)call(args); }
  void check(Object... args) { Database.check(code(args)); }
  boolean found(Object... args) {
    int status = code(args);
    if (status == 1)
      return false;
    Database.check(status);
    return true;
  }
  byte[] bytes(Object... args) {
    Object[] params = java.util.Arrays.copyOf(args, args.length + 2);
    params[args.length] = MemorySegment.NULL;
    params[args.length + 1] = 0;
    int n = code(params);
    if (n == -1)
      return null;
    if (n < 0)
      throw new Database.Failure(2);
    try (var memory = Arena.ofConfined()) {
      var slice = memory.allocate(n + 1L);
      params[args.length] = slice;
      params[args.length + 1] = n;
      if (code(params) != n)
        throw new Database.Failure(3);
      return slice.asSlice(0, n).toArray(JAVA_BYTE);
    }
  }
}
