//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! Supporter's archives in an S3 bucket (NP-155): the library packed into one zip with its
//! manifest (`pack`) and sealed to the owner's key before it leaves the computer (`seal`).

pub mod pack;
pub mod seal;
