//! Backend services: HTTP checking, crawling, rate limiting.
//!
//! Shared HTTP helpers live in `http_shared` (CLAUDE.md §DRY: the retry
//! ladder, status classification, and error-details copy are defined once
//! here and used by both `link_checker` and `site_crawler`).

pub mod export;
pub mod http_shared;
pub mod link_checker;
pub mod preferences;
pub mod rate_limit;
pub mod site_crawler;
pub mod sitemap;
