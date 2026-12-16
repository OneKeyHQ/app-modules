use std::path::PathBuf;

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "android" {
        let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
        let version_script = manifest_dir
            .join("../../exports/android_exports.map")
            .canonicalize()
            .expect("android_exports.map must exist");
        println!("cargo:rerun-if-changed={}", version_script.display());
        println!(
            "cargo:rustc-cdylib-link-arg=-Wl,--version-script={}",
            version_script.display()
        );
    }
}
