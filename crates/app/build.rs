fn main() {
    // Fluent: the std widgets (text boxes, buttons) match Windows 11.
    let config = slint_build::CompilerConfiguration::new().with_style("fluent".into());
    slint_build::compile_with_config("ui/app.slint", config).expect("Slint UI");
}
