//! File Explorer core.
//!
//! The native rewrite's filesystem layer: listing, metadata, and every file
//! operation, with the semantics of the Electron version (`src/main/*.js`).
//! The C# front end reaches it through the C ABI in [`ffi`], declared in
//! `include/fe_core.h`; Rust callers can use the modules directly.

pub mod errors;
pub mod ffi;
pub mod list;
pub mod ops;
pub mod store;
