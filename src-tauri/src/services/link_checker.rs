//! Check callbacks shared by the link-checking engines.
//!
//! The actual checking logic lives in `site_crawler.rs`: `crawl_site` (Check
//! Website) and `check_links_on_pages` (Check URLs). Both discover links on
//! pages, fetch each, classify the response, and emit results through these
//! callbacks — with `found_on_page` set so the screenshot layer can annotate
//! the broken link on the page that contains it.
//!
//! (The old single-URL "check each pasted URL directly" path lived here too;
//! it was removed when Check URLs was unified with Check Website's
//! discover-then-check model — a "broken link" only exists in the context of a
//! page that links to it.)

use std::sync::Arc;

use futures::future::BoxFuture;

use crate::types::{LinkCheckResult, ProgressUpdate, StepUpdate};

/// Callbacks the checker invokes as it works. Each is `Arc` so it can be
/// cheaply cloned into spawned tasks.
#[derive(Clone)]
pub struct CheckCallbacks {
    pub on_progress: Arc<dyn Fn(ProgressUpdate) + Send + Sync>,
    pub on_result: Arc<dyn Fn(LinkCheckResult) + Send + Sync>,
    pub on_step_update: Arc<dyn Fn(StepUpdate) + Send + Sync>,
    pub wait_for_resume: Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>,
}
