//! Lightweight Tokio-native Agent Runtime with linear middleware and mandatory SecurityGate.
pub mod compaction;
pub mod error;
pub mod middleware;
pub mod provider;
pub mod retrieval;
pub mod runner;
pub mod security;

use std::future::Future;
use std::pin::Pin;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
