//! File Explorer core.
//!
//! The native rewrite's filesystem layer: listing, metadata, and every file
//! operation, with the semantics of the Electron version (`src/main/*.js`).
//! The Slint front end (`crates/app`) calls these modules directly.

pub mod errors;
pub mod list;
pub mod ops;
pub mod store;
