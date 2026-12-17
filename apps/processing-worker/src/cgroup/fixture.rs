//! Real child processes run against ordinary controller files in these tests.
//! Kernel membership and hard limits are verified by the Linux image smoke tests.

use std::{fs, io};

use tempfile::TempDir;

use super::CGROUP_DIRECTORY_NAME;

pub(crate) fn v1_root(memory_limit: u64) -> io::Result<TempDir> {
    let root = tempfile::tempdir()?;
    let directory = root.path().join(CGROUP_DIRECTORY_NAME);
    fs::create_dir(&directory)?;
    fs::write(
        directory.join("memory.limit_in_bytes"),
        format!("{memory_limit}\n"),
    )?;
    for (name, value) in [
        ("cgroup.procs", ""),
        ("cpu.cfs_quota_us", "100000"),
        ("cpu.cfs_period_us", "100000"),
        ("memory.usage_in_bytes", "4096\n"),
        ("memory.max_usage_in_bytes", "8192\n"),
        ("memory.failcnt", "0\n"),
        (
            "memory.oom_control",
            "oom_kill_disable 0\nunder_oom 0\noom_kill 0\n",
        ),
    ] {
        fs::write(directory.join(name), value)?;
    }
    Ok(root)
}

#[cfg(unix)]
pub(crate) fn process_cgroup()
-> Result<(TempDir, super::ChildCgroup, std::path::PathBuf), super::CgroupError> {
    const LIMIT: u64 = 201_326_592;
    let root = v1_root(LIMIT)?;
    let directory = root.path().join(CGROUP_DIRECTORY_NAME);
    let cgroup =
        super::ChildCgroup::open_fixture(super::CgroupHierarchy::V1, directory.clone(), LIMIT)?;
    Ok((root, cgroup, directory))
}
