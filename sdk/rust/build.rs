use std::{env, path::PathBuf};
fn main() {
    // Hosted rustdoc builds inspect signatures without linking the engine.
    println!("cargo:rerun-if-env-changed=DOCS_RS");
    if env::var_os("DOCS_RS").is_some() {
        return;
    }
    println!("cargo:rerun-if-env-changed=EMPERORDB_LIB_DIR");
    let dir = env::var_os("EMPERORDB_LIB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../out/lib"));
    let archive = if env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        "emperordb.lib"
    } else {
        "libemperordb.a"
    };
    if !dir.join(archive).is_file() {
        panic!("Set EMPERORDB_LIB_DIR to the extracted EmperorDB C library directory containing {archive}, or build out/lib with lib/build.sh");
    }
    let dir = dir
        .canonicalize()
        .expect("resolve EmperorDB library directory");
    println!("cargo:rerun-if-changed={}", dir.join(archive).display());
    // The macOS linker can prefer a sibling dylib even for -lstatic.
    // Give only the archive a private name in Cargo's build directory.
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let name = archive.replace("emperordb", "emperordb_sdk_native");
    std::fs::copy(dir.join(archive), out.join(name)).expect("stage native archive");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=emperordb_sdk_native");
}
