use std::{env, fs, process::Command};

fn main() {
    for source in ["../runtime/agent.ts", "../pnpm-lock.yaml", "build.rs"] {
        println!("cargo:rerun-if-changed={source}");
    }
    let target = env::var("TARGET").unwrap();
    assert_eq!(target, env::var("HOST").unwrap(), "Build on the target Mac");
    fs::create_dir_all("binaries").unwrap();
    // Keep Bun's intermediate executables out of the source tree.
    let staging = tempfile::tempdir_in(fs::canonicalize("binaries").unwrap()).unwrap();
    let binary = format!("pudding-agent-{target}");
    let status = Command::new("bun")
        .current_dir(staging.path())
        .args([
            "build",
            "--compile",
            "--minify",
            "--no-compile-autoload-dotenv",
            "--no-compile-autoload-bunfig",
        ])
        .arg(fs::canonicalize("../runtime/agent.ts").unwrap())
        .arg("--outfile")
        .arg(&binary)
        .status()
        .expect("Install Bun to compile the Pi runtime");
    assert!(status.success(), "Pi runtime compilation failed");
    fs::rename(
        staging.path().join(&binary),
        std::path::Path::new("binaries").join(&binary),
    )
    .unwrap();
    tauri_build::build()
}
