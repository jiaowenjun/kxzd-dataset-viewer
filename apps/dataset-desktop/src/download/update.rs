//! 检查只读元数据。更新先写同卷暂存目录，下载记录的原子替换是提交点。
use super::{manifest::NAMES, reader, release, transfer, *};
use std::collections::{HashMap, HashSet};
use std::io::Read;

// 旧客户端不会为当时的内嵌版本保存清单。只在本地文件缺失时，按完整提交号
// 取回原版清单，避免用当前版本的校验值判断旧文件或触发联网下载。
#[derive(rust_embed::RustEmbed)]
#[folder = "src/download/legacy/"]
struct LegacyManifests;

fn read_manifest(dir: &Path, revision: &str) -> Result<Manifest> {
    let path = cache_path(dir, revision)?;
    ensure!(!path.is_symlink(), "清单路径不可用");
    let json = match fs::read_to_string(path) {
        Ok(json) => json,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let file = LegacyManifests::get(&format!("{revision}.json.gz"))
                .with_context(|| format!("找不到已安装数据的版本清单（{revision}）"))?;
            let mut json = String::new();
            flate2::read::GzDecoder::new(file.data.as_ref()).read_to_string(&mut json)?;
            json
        }
        Err(err) => return Err(err).context("读取已安装数据的版本清单失败"),
    };
    Manifest::parse(&json)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub version: String,
    pub revision: String,
    pub names: Vec<String>,
    pub files: usize,
    pub bytes: u64,
    pub reused: usize,
    pub fresh: bool,
}

pub(super) struct Candidate {
    pub dir: PathBuf,
    pub previous: Option<Record>,
    pub completed: Vec<String>,
    pub target: Arc<Manifest>,
    pub offer: Offer,
}

fn cache_path(dir: &Path, revision: &str) -> Result<PathBuf> {
    ensure!(release::valid_revision(revision), "下载记录提交号无效");
    Ok(dir.join(format!(".kxzd-manifest-{revision}.json")))
}

impl Downloader {
    // 旧安装使用内嵌索引，新安装从本地固定索引恢复。即使断网也能读书和判断版本。
    pub(super) fn installed(&self, dir: &Path) -> Result<Arc<Manifest>> {
        let Some(record) = Record::load(dir)? else {
            return Ok(self.manifest.clone());
        };
        if record.revision == self.manifest.revision {
            return Ok(self.manifest.clone());
        }
        let mut cache = self.cached.lock().unwrap();
        if let Some(m) = cache.as_ref().filter(|m| m.revision == record.revision) {
            return Ok(m.clone());
        }
        let m = read_manifest(dir, &record.revision)?;
        ensure!(
            m.revision == record.revision
                && (m.base == release::base(&m.revision)
                    || (self.manifest.base.starts_with("http://127.0.0.1:")
                        && m.base.starts_with("http://127.0.0.1:"))),
            "下载记录与版本清单不匹配"
        );
        release::number(&m.version)?;
        let m = Arc::new(m);
        *cache = Some(m.clone());
        Ok(m)
    }

    pub(super) fn save_manifest(&self, dir: &Path, m: &Manifest) -> Result<()> {
        // 应用升级可能替换内嵌清单，提交下载记录前必须固定对应版本。
        let path = cache_path(dir, &m.revision)?;
        ensure!(!path.is_symlink(), "清单路径不可用");
        replace(&path, m)
    }

    pub(super) fn idle(&self) -> Result<()> {
        ensure!(
            !self
                .job()
                .is_some_and(|j| j.progress.lock().unwrap().record.state == State::Running),
            "已有下载正在进行"
        );
        Ok(())
    }

    pub(super) fn local_newer(
        &self,
        dir: &Path,
        current: &Manifest,
        version: &str,
    ) -> Result<bool> {
        let newer = (!current.version.is_empty()
            && release::number(&current.version)? > release::number(version)?)
            || local::newer(dir, version)?;
        *self.newer_than.lock().unwrap() = newer.then(|| version.to_owned());
        Ok(newer)
    }

    pub async fn check_update(self: &Arc<Self>) -> Result<Option<Offer>> {
        let _guard = self.changing().await?;
        let dir = self.last_dir();
        check_volume(&dir)?;
        ensure!(
            dir.is_dir() || (dir == self.default_dir && !dir.exists()),
            "请先接入数据集所在的磁盘"
        );
        recover_if_needed(&dir)?;
        ensure!(
            self.manifest.base == release::base(&self.manifest.revision),
            "自定义下载源不检查官方更新"
        );
        let current = self.installed(&dir)?;
        *self.candidate.lock().unwrap() = None;
        *self.newer_than.lock().unwrap() = None;
        let Some(target) = self
            .latest(&current)
            .await
            .context("无法检查 ModelScope 数据版本")?
        else {
            return Ok(None);
        };
        let worker = self.clone();
        Ok(Some(
            tokio::task::spawn_blocking(move || worker.offer(target)).await??,
        ))
    }

    pub(super) fn offer(&self, target: Manifest) -> Result<Offer> {
        *self.candidate.lock().unwrap() = None;
        let dir = self.last_dir();
        let current = self.installed(&dir)?;
        ensure!(
            !self.local_newer(&dir, &current, &target.version)?,
            "本地版本更新，已保留本地数据。"
        );
        let previous = Record::load(&dir)?;
        if let Some(record) = &previous {
            ensure!(record.state == State::Done, "请先完成或重新校验当前批次");
        }
        let found = local::inspect(&dir, &current);
        let mut names = found.present;
        if let Some(record) = &previous {
            for name in &record.completed {
                if name != FONT && !names.contains(name) {
                    names.push(name.clone());
                }
            }
        }
        let fresh = previous.is_none() && names.is_empty() && found.completed.is_empty();
        let mut offer = Offer {
            version: target.version.clone(),
            revision: target.revision.clone(),
            names,
            files: 0,
            bytes: 0,
            reused: 0,
            fresh,
        };
        if !fresh {
            for i in target.plan(&offer.names)? {
                let f = &target.files[i];
                if transfer::matches_file(&dir.join(&f.path), f)? {
                    offer.reused += 1;
                } else {
                    offer.files += 1;
                    offer.bytes += f.size;
                }
            }
        }
        *self.candidate.lock().unwrap() = Some(Candidate {
            dir,
            previous,
            completed: found.completed,
            target: Arc::new(target),
            offer: offer.clone(),
        });
        Ok(offer)
    }

    pub async fn apply_update(self: &Arc<Self>, revision: &str) -> Result<Status> {
        let _guard = self.control.lock().await;
        self.idle()?;
        let dir = self.last_dir();
        let (target, offer, previous, completed) = {
            let pending = self.candidate.lock().unwrap();
            let c = pending
                .as_ref()
                .filter(|c| c.dir == dir && c.target.revision == revision)
                .context("请重新检查数据集更新")?;
            (
                c.target.clone(),
                c.offer.clone(),
                c.previous.clone(),
                c.completed.clone(),
            )
        };
        check_volume(&dir)?;
        ensure!(dir.is_dir() && !dir.is_symlink(), "下载目录不可用");
        ensure!(!offer.fresh && offer.files > 0, "没有需要更新的数据");
        ensure!(
            !self.local_newer(&dir, self.installed(&dir)?.as_ref(), &target.version)?,
            "本地版本更新，已保留本地数据。"
        );
        let lock = lock_dir(&dir)?;
        recover(&dir)?;
        let record = Record::load(&dir)?;
        ensure!(
            match (&record, &previous) {
                (Some(r), Some(p)) =>
                    r.revision == p.revision && r.completed == p.completed && r.state == State::Done,
                (None, None) => true,
                _ => false,
            },
            "已安装分集有变化，请重新检查"
        );
        let stage = staging(&dir, &target.revision)?;
        ensure!(!stage.is_symlink(), "更新暂存目录不可用");
        fs::create_dir_all(&stage)?;
        let output = stage.join("files");
        ensure!(!output.is_symlink(), "更新暂存路径不可用");
        fs::create_dir_all(&output)?;
        let record = Record {
            revision: previous
                .as_ref()
                .map(|p| p.revision.clone())
                .unwrap_or_default(),
            names: offer.names,
            state: State::Running,
            completed,
            files: offer.files + offer.reused,
            total: offer.bytes,
            ..Default::default()
        };
        let job = Arc::new(Job::new(output, target, record, Some(dir)));
        *self.running.lock().unwrap() = Some(job.clone());
        tokio::spawn(self.clone().run(job, lock));
        Ok(self.status())
    }

    pub(super) async fn update(self: &Arc<Self>, job: &Arc<Job>, dir: &Path) -> Result<()> {
        let old = self.installed(dir)?;
        let names = job.progress.lock().unwrap().record.names.clone();
        let target = &job.manifest;
        let previous: HashMap<_, _> = old.files.iter().map(|f| (&f.path, f)).collect();
        let mut changed = vec![];
        let mut refresh = HashSet::new();
        let mut needed = 0;
        // 确认安装后再次校验，以磁盘当前内容为准。
        for i in target.plan(&names)? {
            if job.stop.is_cancelled() {
                return Ok(());
            }
            let f = &target.files[i];
            let (path, _) = transfer::destination(dir, &f.path)?;
            if previous
                .get(&f.path)
                .is_none_or(|old| old.sha256 != f.sha256)
            {
                refresh.insert(f.path.clone());
            }
            if transfer::valid(&path, f).await? {
                let mut p = job.progress.lock().unwrap();
                p.record.reused += 1;
                p.record.finished += 1;
            } else {
                ensure!(
                    !path.exists() || previous.contains_key(&f.path),
                    "新增文件与本地文件冲突 {}",
                    f.path
                );
                let (staged, partial) = transfer::destination(&job.dir, &f.path)?;
                if !transfer::valid(&staged, f).await? {
                    needed += f.size - fs::metadata(partial).map_or(0, |m| m.len().min(f.size));
                }
                changed.push(i);
            }
        }
        if let Some(reason) = space_problem(free_space(dir), needed, dir) {
            anyhow::bail!(reason)
        }
        {
            let mut p = job.progress.lock().unwrap();
            p.record.total = changed.iter().map(|&i| target.files[i].size).sum();
        }
        self.several(job, &changed).await?;
        if job.stop.is_cancelled() {
            return Ok(());
        }
        let mut paths: Vec<_> = changed
            .into_iter()
            .map(|i| target.files[i].path.clone())
            .collect();
        let staged = Arc::new(paths.iter().cloned().collect::<HashSet<_>>());
        let refresh = Arc::new(refresh);
        for group in &target.groups[1..] {
            if !names.contains(&group.name) {
                continue;
            }
            let (root, stage, m, g) = (
                dir.to_owned(),
                job.dir.clone(),
                target.clone(),
                group.clone(),
            );
            if job.stop.is_cancelled() {
                return Ok(());
            }
            let index = reader::Inputs {
                staged: staged.clone(),
                refresh: refresh.clone(),
            };
            tokio::task::spawn_blocking(move || reader::build(&root, &stage, &m, &g, &index))
                .await??;
            paths.push(reader::cache(&group.name));
            paths.push(reader::registers(&group.name));
        }
        let replacements = paths.len();
        let retained: HashSet<_> = target.files.iter().map(|f| &f.path).collect();
        // 只清理旧下载记录管理且内容未改动的文件，手动目录的额外文件保持原样。
        let managed = dir.join(RECORD).is_file();
        for i in old.plan(&names)?.into_iter().filter(|_| managed) {
            let f = &old.files[i];
            if !retained.contains(&f.path) {
                let (path, _) = transfer::destination(dir, &f.path)?;
                if transfer::valid(&path, f).await? {
                    paths.push(f.path.clone());
                }
            }
        }
        if job.stop.is_cancelled() {
            return Ok(());
        }
        let mut done = job.progress.lock().unwrap().record.clone();
        done.revision = target.revision.clone();
        ensure!(
            !local::newer(dir, &target.version)?,
            "本地版本更新，已保留本地数据。"
        );
        done.completed = std::iter::once(FONT.to_owned()).chain(names).collect();
        done.transaction = Some(format!("{:032x}", fastrand::u128(..)));
        done.state = State::Done;
        self.save_manifest(dir, target)?;
        switch(dir, &done, paths, replacements)?;
        *self.cached.lock().unwrap() = Some(target.clone());
        done.state = State::Running;
        job.progress.lock().unwrap().record = done;
        *self.candidate.lock().unwrap() = None;
        Ok(())
    }
}

fn staging(dir: &Path, rev: &str) -> Result<PathBuf> {
    ensure!(release::valid_revision(rev), "无效更新版本");
    Ok(dir.join(format!(".kxzd-update-{rev}")))
}

pub(super) fn recover_if_needed(dir: &Path) -> Result<()> {
    if dir.join(JOURNAL).try_exists()? {
        let _lock = lock_dir(dir)?;
        recover(dir)?;
    }
    Ok(())
}

pub(crate) const JOURNAL: &str = ".kxzd-switch.json";
#[derive(Deserialize, Serialize)]
struct Journal {
    #[serde(default)]
    transaction: Option<String>,
    revision: String,
    files: Vec<(String, bool)>,
}

fn switch(dir: &Path, done: &Record, paths: Vec<String>, replacements: usize) -> Result<()> {
    let stage = staging(dir, &done.revision)?;
    let files = stage.join("files");
    let backup = stage.join("backup");
    ensure!(!backup.exists() && !backup.is_symlink(), "上次更新未恢复");
    let files_to_move = paths
        .into_iter()
        .map(|path| {
            let exists = transfer::destination(dir, &path)?.0.try_exists()?;
            Ok((path, exists))
        })
        .collect::<Result<Vec<_>>>()?;
    let journal = Journal {
        transaction: done.transaction.clone(),
        revision: done.revision.clone(),
        files: files_to_move,
    };
    replace(&dir.join(JOURNAL), &journal)?;
    let apply = || -> Result<()> {
        fs::create_dir(&backup)?;
        for (i, (name, existed)) in journal.files.iter().enumerate() {
            let path = dir.join(name);
            let src = files.join(name);
            if *existed {
                fs::rename(&path, transfer::destination(&backup, name)?.0)?;
            }
            if i < replacements {
                fs::rename(src, path)?;
            }
        }
        done.save(dir)
    };
    let result = apply();
    if let Err(e) = recover(dir) {
        if result.is_err() {
            return Err(e.context("还原旧版未完成，请重新载入"));
        }
        tracing::warn!("更新成功，稍后清理暂存文件 {e}");
    }
    result
}

// 持锁恢复。只有记录中的事务编号相同才算提交成功，也适用于修复同一版本及首次接管。
pub(super) fn recover(dir: &Path) -> Result<()> {
    let log = dir.join(JOURNAL);
    if !log.try_exists()? {
        return Ok(());
    }
    ensure!(!log.is_symlink(), "更新记录路径异常");
    let journal: Journal = serde_json::from_slice(&fs::read(&log)?)?;
    let stage = staging(dir, &journal.revision)?;
    let backup = stage.join("backup");
    let files = stage.join("files");
    ensure!(
        !stage.is_symlink() && !backup.is_symlink() && !files.is_symlink(),
        "更新目录路径异常"
    );
    let record = Record::load(dir)?;
    if record
        .is_some_and(|r| r.revision == journal.revision && r.transaction == journal.transaction)
    {
        if stage.try_exists()? {
            if let Err(e) = fs::remove_dir_all(&stage) {
                tracing::warn!("清理更新备份失败 {e}");
            }
        }
    } else if backup.is_dir() {
        for (name, existed) in journal.files.iter().rev() {
            ensure!(
                crate::site::resolve(dir, name).is_some()
                    && (name.starts_with("fonts/")
                        || name.starts_with("data/")
                        || NAMES
                            .iter()
                            .any(|n| reader::cache(n) == *name || reader::registers(n) == *name)),
                "更新记录路径无效"
            );
            let (old, _) = transfer::destination(&backup, name)?;
            if old.try_exists()? || !existed {
                let (path, _) = transfer::destination(dir, name)?;
                let (temp, _) = transfer::destination(&files, name)?;
                if path.try_exists()? && !temp.try_exists()? {
                    fs::rename(&path, temp)?;
                }
                if *existed {
                    fs::rename(old, path)?;
                }
            }
        }
        fs::remove_dir_all(backup)?;
    }
    fs::remove_file(log)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairing_the_same_version_or_a_manual_book_rolls_back_until_committed() -> Result<()> {
        for manual in [false, true] {
            let home = tempfile::tempdir()?;
            let dir = home.path();
            let rev = "a".repeat(40);
            let stage = staging(dir, &rev)?;
            fs::create_dir_all(stage.join("backup/fonts"))?;
            fs::create_dir_all(stage.join("files"))?;
            fs::create_dir_all(dir.join("fonts"))?;
            fs::write(stage.join("backup/fonts/a"), "old")?;
            fs::write(dir.join("fonts/a"), "new")?;
            if !manual {
                Record {
                    revision: rev.clone(),
                    state: State::Done,
                    ..Default::default()
                }
                .save(dir)?;
            }
            replace(
                &dir.join(JOURNAL),
                &Journal {
                    transaction: Some("pending".into()),
                    revision: rev,
                    files: vec![("fonts/a".into(), true)],
                },
            )?;
            recover_if_needed(dir)?;
            assert_eq!(fs::read(dir.join("fonts/a"))?, b"old");
            assert_eq!(fs::read(stage.join("files/fonts/a"))?, b"new");
        }
        Ok(())
    }

    #[test]
    fn interrupted_switch_restores_replaced_and_removed_files_and_keeps_new_bytes_for_retry(
    ) -> Result<()> {
        let home = tempfile::tempdir()?;
        let dir = home.path();
        let rev = "b".repeat(40);
        let stage = staging(dir, &rev)?;
        let backup = stage.join("backup");
        fs::create_dir_all(backup.join("fonts"))?;
        fs::create_dir_all(stage.join("files"))?;
        fs::create_dir_all(dir.join("fonts"))?;
        fs::write(backup.join("fonts/a"), "old")?;
        fs::write(backup.join("fonts/b"), "removed")?;
        fs::write(dir.join("fonts/a"), "new")?;
        fs::write(dir.join("fonts/c"), "added")?;
        Record {
            revision: "a".repeat(40),
            state: State::Done,
            ..Default::default()
        }
        .save(dir)?;
        replace(
            &dir.join(JOURNAL),
            &Journal {
                transaction: None,
                revision: rev,
                files: vec![
                    ("fonts/a".into(), true),
                    ("fonts/b".into(), true),
                    ("fonts/c".into(), false),
                ],
            },
        )?;
        assert!(available(dir).is_err());
        recover_if_needed(dir)?;
        assert_eq!(fs::read(dir.join("fonts/a"))?, b"old");
        assert_eq!(fs::read(dir.join("fonts/b"))?, b"removed");
        assert!(!dir.join("fonts/c").exists());
        assert_eq!(fs::read(stage.join("files/fonts/c"))?, b"added");
        assert_eq!(fs::read(stage.join("files/fonts/a"))?, b"new");
        assert!(!dir.join(JOURNAL).exists());
        Ok(())
    }
}
