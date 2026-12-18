use std::{env, fs, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let target = env::var("TARGET").unwrap();
    assert_eq!(target, env::var("HOST").unwrap(), "Build on the target Mac");
    fs::create_dir_all("binaries").unwrap();
    println!("cargo:rerun-if-changed=extract.swift");
    let output = format!("binaries/pudding-extract-{target}");
    assert!(Command::new("xcrun")
        .args(["swiftc", "extract.swift", "-o", &output])
        .status()
        .expect("Install Xcode command line tools")
        .success());
    tauri_build::build()
}
