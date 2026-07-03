fn main() {
    // Tauri's build script embeds icons/icon.ico into the Windows resource (.rc/.lib),
    // but it doesn't emit a rerun-if-changed for the icon itself. Without this, editing
    // the icon won't trigger a resource recompile and the stale icon stays embedded.
    println!("cargo::rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
