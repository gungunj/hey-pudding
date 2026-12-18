//! Explicit desktop action. Neither paths nor executable names are supplied
//! by the caller. Keep TOML comments, reject collisions and concurrent edits.
use serde_json::{json, Value as V};
use std::{
    fs,
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt},
};

fn merge(client: &str, old: Option<&str>, name: &str, exe: &str, token: &str) -> Option<String> {
    if client == "Codex" {
        let previous = old.unwrap_or("");
        let values = toml::from_str::<toml::Table>(previous).ok()?;
        if values
            .get("mcp_servers")
            .and_then(|v| v.get(name))
            .is_some()
        {
            return None;
        }
        let next=format!("{previous}\n[mcp_servers.{name}]\ncommand = {}\n[mcp_servers.{name}.env]\nPUDDING_MCP_TOKEN = {}\n",json!(exe),json!(token));
        toml::from_str::<toml::Table>(&next).ok()?;
        return Some(next);
    }
    let mut values: V = serde_json::from_str(old.unwrap_or("{}")).ok()?;
    let servers = values
        .as_object_mut()?
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()?;
    if servers.contains_key(name) {
        return None;
    }
    servers.insert(
        name.into(),
        json!({"type":"stdio","command":exe,"args":[],"env":{"PUDDING_MCP_TOKEN":token}}),
    );
    Some(serde_json::to_string_pretty(&values).ok()? + "\n")
}

pub(super) fn install(client: &str, id: &str, token: &str) -> Option<()> {
    let home = std::env::home_dir()?;
    let path = home.join(match client {
        "Codex" => ".codex/config.toml",
        "Cursor" => ".cursor/mcp.json",
        "Claude Code" => ".claude.json",
        _ => return None,
    });
    let dir = path.parent()?;
    if !dir.try_exists().ok()? {
        fs::DirBuilder::new().mode(0o700).create(dir).ok()?;
    }
    if !dir.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let lock = fs::File::open(dir).ok()?;
    lock.try_lock().ok()?;
    let read = || -> Option<Option<String>> {
        match path.symlink_metadata() {
            Ok(m) if m.is_file() && m.nlink() == 1 && m.len() < 16 * 1024 * 1024 => {
                Some(Some(fs::read_to_string(&path).ok()?))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Some(None),
            _ => None,
        }
    };
    let old = read()?;
    let exe = std::env::current_exe().ok()?.with_file_name("pudding-mcp");
    if !exe.is_file() {
        return None;
    }
    let next = merge(
        client,
        old.as_deref(),
        &format!("pudding-{}", id.get(..8)?),
        exe.to_str()?,
        token,
    )?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).ok()?;
    tmp.write_all(next.as_bytes()).ok()?;
    tmp.as_file().sync_all().ok()?;
    if read()? != old {
        return None;
    }
    if old.is_some() {
        tmp.persist(path).ok()?;
    } else {
        tmp.persist_noclobber(path).ok()?;
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mcp_config_preserves_existing_entries_and_rejects_collisions() {
        for client in ["Codex", "Claude Code", "Cursor"] {
            let prior = if client == "Codex" {
                "# preserved\n[mcp_servers.other]\ncommand = 'other'"
            } else {
                r#"{"mcpServers":{"other":{"command":"other"}},"flag":true}"#
            };
            let new = merge(
                client,
                Some(prior),
                "pudding-12345678",
                "/Example Folder/pudding-mcp",
                "sample",
            )
            .unwrap();
            assert!(new.contains("other") && new.contains("PUDDING_MCP_TOKEN"));
            assert!(merge(
                client,
                Some(&new),
                "pudding-12345678",
                "/different",
                "other"
            )
            .is_none());
            assert!(merge(client, Some("["), "pudding-12345678", "/example", "sample").is_none());
        }
    }
}
