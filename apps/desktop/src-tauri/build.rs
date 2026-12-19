use sha2::Digest;
use std::path::PathBuf;

fn main() {
    // Bake the bridge script's SHA-256 into release builds so the sidecar
    // spawn verifies the resource before running it (SEC-02). The file may be
    // absent for plain `cargo test` (no bridge built yet) — debug builds never
    // consult the digest, and release packaging always builds the bridge via
    // `beforeBuildCommand` first.
    // Cargo can reuse a compiled build script from another checkout.
    let manifest_dir =
        std::env::var_os("CARGO_MANIFEST_DIR").expect("Cargo sets CARGO_MANIFEST_DIR");
    let script =
        PathBuf::from(manifest_dir).join("../../../packages/glitter-harness/dist/index.js");
    println!("cargo:rerun-if-changed={}", script.display());
    let chromium_revision = script.with_file_name("chromium-revision");
    println!("cargo:rerun-if-changed={}", chromium_revision.display());
    if let Ok(revision) = std::fs::read_to_string(&chromium_revision) {
        if let Ok(revision) = revision.trim().parse::<u32>() {
            println!("cargo:rustc-env=GLITTER_CHROMIUM_REVISION={revision}");
        }
    }
    match std::fs::read(&script) {
        Ok(bytes) => {
            // Hex by hand: sha2 0.11's digest type has no `LowerHex`.
            let digest: String = sha2::Sha256::digest(&bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            println!("cargo:rustc-env=BRIDGE_SCRIPT_SHA256={digest}");
        }
        Err(err) if std::env::var("PROFILE").as_deref() == Ok("release") => {
            panic!("Could not read bridge script at {}: {err}. Run npm run build:bridge before building the release.", script.display());
        }
        Err(_) => {
            println!("cargo:rustc-env=BRIDGE_SCRIPT_SHA256=none");
        }
    }
    let browser = script.with_file_name("browser.js");
    println!("cargo:rerun-if-changed={}", browser.display());
    match std::fs::read(&browser) {
        Ok(bytes) => {
            let digest: String = sha2::Sha256::digest(&bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            println!("cargo:rustc-env=BRIDGE_BROWSER_SHA256={digest}");
        }
        Err(err) if std::env::var("PROFILE").as_deref() == Ok("release") => {
            panic!("Could not read browser module at {}: {err}. Run npm run build:bridge before building the release.", browser.display());
        }
        Err(_) => {
            println!("cargo:rustc-env=BRIDGE_BROWSER_SHA256=none");
        }
    }
    tauri_build::build()
}
