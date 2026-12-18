//! Active workspace directory resolution shared by the desktop app and MCP server.
use std::{
    fs, io,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};

pub const ACTIVE: &str = "active-workspace";
const ERROR: &str = "backupError";
const INVALID: &str = "backupInvalid";

pub type Result<T> = std::result::Result<T, &'static str>;

pub fn directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_dir())
}

pub fn file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_file())
}

pub struct Paths {
    pub root: PathBuf,
    pub active: Result<PathBuf>,
}

impl Paths {
    pub fn new(root: PathBuf) -> Self {
        let active = Self::resolve(&root);
        Self { root, active }
    }

    // Pin both storage locations for the lifetime of this process.
    pub fn resolve(root: &Path) -> Result<PathBuf> {
        let marker = root.join(ACTIVE);
        match marker.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(root.to_owned()),
            Ok(m) if m.is_file() => (),
            _ => return Err(INVALID),
        }
        let id = fs::read_to_string(marker).map_err(|_| INVALID)?;
        if !crate::storage::is_hex_id(&id, 64) {
            return Err(INVALID);
        }
        let path = root.join(format!("restored-{id}"));
        if !directory(&path)
            || !directory(&path.join("notes"))
            || !directory(&path.join("workspace-m1"))
            || !file(&path.join("workspace-m1/pudding.sqlite3"))
        {
            return Err(INVALID);
        }
        Ok(path)
    }

    pub fn active(&self) -> Result<&Path> {
        self.active.as_deref().map_err(|e| *e)
    }

    pub fn backups(&self) -> Result<PathBuf> {
        let path = self.root.join("backups");
        if !directory(&path) {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(&path)
                .map_err(|_| ERROR)?;
        }
        Ok(path)
    }
}
