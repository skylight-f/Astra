//! 项目源码搜索与目录扫描原生助手。
//!
//! 主进程与本地服务通过 stdin/stdout 的单次 JSON 协议调用本程序，
//! 把目录遍历、忽略规则、文本匹配和资源索引扫描收敛到同一个 Rust 实现。

use globset::Glob;
use ignore::{gitignore::Gitignore, WalkBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::UNIX_EPOCH;

const MAXIMUM_SEARCH_RESULTS: usize = 200;
const MAXIMUM_SEARCH_VISITS: usize = 50_000;
const MAXIMUM_CONTENT_SEARCH_RESULTS: usize = 60;
const MAXIMUM_PROJECT_CONTENT_SEARCH_RESULTS: usize = 500;
const MAXIMUM_CONTENT_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const MAXIMUM_CONTENT_SEARCH_BYTES: u64 = 32 * 1024 * 1024;
const MAXIMUM_WORKSPACE_SEARCH_BYTES: usize = 64 * 1024;
const MAXIMUM_WORKSPACE_SEARCH_COLUMNS: usize = 300;
const UTF8_BOM: [u8; 3] = [0xef, 0xbb, 0xbf];
/** 源码内容搜索跳过的生成目录，与原有 TypeScript 规则保持一致。 */
const IGNORED_WATCH_DIRECTORY_NAMES: [&str; 5] =
    [".git", ".tmp", "node_modules", "dist", "coverage"];

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Request {
    ListDirectory {
        root: String,
        relative_path: String,
    },
    SearchEntries {
        root: String,
        query: String,
    },
    SearchContent {
        root: String,
        query: String,
        #[serde(default)]
        content_only: bool,
        #[serde(default)]
        case_sensitive: bool,
        #[serde(default)]
        whole_word: bool,
    },
    ScanFiles {
        root: String,
        #[serde(default)]
        ignored_directories: Vec<String>,
        max_entries: usize,
    },
    ScanAgentRules {
        root: String,
        file_name: String,
        max_depth: usize,
        max_entries: usize,
        #[serde(default)]
        ignored_directories: Vec<String>,
    },
    SearchWorkspace {
        cwd: String,
        path: String,
        tool: String,
        pattern: String,
        glob: Option<String>,
        output_mode: Option<String>,
        limit: Option<usize>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceEntry {
    name: String,
    relative_path: String,
    kind: &'static str,
    byte_length: u64,
    modified_at_ms: f64,
    accessible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    ignored: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    symlink_target_inside_project: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ContentMatch {
    relative_path: String,
    line: usize,
    column: usize,
    preview: String,
    match_kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_match_start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_match_length: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScannedFile {
    name: String,
    relative_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentRuleFile {
    relative_path: String,
    byte_length: u64,
    modified_at_ms: f64,
}

struct HelperError {
    code: &'static str,
    message: String,
}

impl HelperError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub fn main() {
    if std::env::args()
        .skip(1)
        .any(|argument| argument == "--serve")
    {
        serve_requests();
        return;
    }
    let mut input = String::new();
    if let Err(error) = io::stdin().read_to_string(&mut input) {
        write_error("ASTRA_SOURCE_HELPER_IO", &format!("无法读取请求：{error}"));
        std::process::exit(1);
    }
    let request: Request = match serde_json::from_str(&input) {
        Ok(request) => request,
        Err(error) => {
            write_error(
                "ASTRA_SOURCE_HELPER_REQUEST",
                &format!("请求格式无效：{error}"),
            );
            std::process::exit(1);
        }
    };
    match execute(request) {
        Ok(result) => {
            let response = json!({ "ok": true, "result": result });
            write_json(&response);
        }
        Err(error) => {
            write_error(error.code, &error.message);
            std::process::exit(1);
        }
    }
}

/** 常驻模式按行接收请求并并发处理，主进程目录浏览与搜索不再重复支付进程启动成本。 */
fn serve_requests() {
    let stdout = Arc::new(Mutex::new(io::stdout()));
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        let value: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(error) => {
                write_serve_response(
                    &stdout,
                    json!({
                        "id": Value::Null,
                        "ok": false,
                        "error": { "code": "ASTRA_SOURCE_HELPER_REQUEST", "message": format!("请求格式无效：{error}") }
                    }),
                );
                continue;
            }
        };
        let id = value.get("id").cloned().unwrap_or(Value::Null);
        let request: Request = match serde_json::from_value(value) {
            Ok(request) => request,
            Err(error) => {
                write_serve_response(
                    &stdout,
                    json!({
                        "id": id,
                        "ok": false,
                        "error": { "code": "ASTRA_SOURCE_HELPER_REQUEST", "message": format!("请求格式无效：{error}") }
                    }),
                );
                continue;
            }
        };
        let output = Arc::clone(&stdout);
        thread::spawn(move || {
            let response = match execute(request) {
                Ok(result) => json!({ "id": id, "ok": true, "result": result }),
                Err(error) => json!({
                    "id": id,
                    "ok": false,
                    "error": { "code": error.code, "message": error.message }
                }),
            };
            write_serve_response(&output, response);
        });
    }
}

fn write_serve_response(stdout: &Arc<Mutex<io::Stdout>>, value: Value) {
    if let Ok(mut guard) = stdout.lock() {
        if serde_json::to_writer(&mut *guard, &value).is_ok() {
            let _ = guard.write_all(b"\n");
            let _ = guard.flush();
        }
    }
}

fn execute(request: Request) -> Result<Value, HelperError> {
    match request {
        Request::ListDirectory {
            root,
            relative_path,
        } => {
            let root = canonical_root(&root)?;
            let relative_path = normalize_relative(&relative_path, true)?;
            let directory = resolve_directory(&root, &relative_path)?;
            let entries = list_directory_entries(&root, &directory, &relative_path)?;
            Ok(json!({ "entries": entries }))
        }
        Request::SearchEntries { root, query } => {
            let query = query.trim().to_lowercase();
            if query.is_empty() {
                return Ok(json!({ "entries": [], "truncated": false }));
            }
            let root = canonical_root(&root)?;
            search_entries(&root, &query)
        }
        Request::SearchContent {
            root,
            query,
            content_only,
            case_sensitive,
            whole_word,
        } => {
            if query.is_empty() {
                return Ok(json!({ "matches": [], "truncated": false }));
            }
            let root = canonical_root(&root)?;
            search_content(&root, &query, content_only, case_sensitive, whole_word)
        }
        Request::ScanFiles {
            root,
            ignored_directories,
            max_entries,
        } => {
            let root = canonical_root(&root)?;
            scan_files(&root, &ignored_directories, max_entries)
        }
        Request::ScanAgentRules {
            root,
            file_name,
            max_depth,
            max_entries,
            ignored_directories,
        } => {
            let root = canonical_root(&root)?;
            let ignored: HashSet<&str> = ignored_directories.iter().map(String::as_str).collect();
            let mut files = Vec::new();
            scan_agent_rules(
                &root,
                &root,
                0,
                max_depth,
                max_entries,
                &file_name,
                &ignored,
                &mut files,
            )?;
            Ok(json!({ "files": files }))
        }
        Request::SearchWorkspace {
            cwd,
            path,
            tool,
            pattern,
            glob,
            output_mode,
            limit,
        } => search_workspace(
            &cwd,
            &path,
            &tool,
            &pattern,
            glob.as_deref(),
            output_mode.as_deref(),
            limit,
        ),
    }
}

fn write_json(value: &Value) {
    let mut stdout = io::stdout().lock();
    if serde_json::to_writer(&mut stdout, value).is_ok() {
        let _ = stdout.write_all(b"\n");
        let _ = stdout.flush();
    }
}

fn write_error(code: &str, message: &str) {
    let response = json!({
        "ok": false,
        "error": { "code": code, "message": message }
    });
    write_json(&response);
}

fn canonical_root(root: &str) -> Result<PathBuf, HelperError> {
    fs::canonicalize(root).map_err(|error| {
        HelperError::new(
            "ASTRA_PROJECT_SOURCE_ROOT_INVALID",
            format!("项目目录不可用：{error}"),
        )
    })
}

fn normalize_relative(value: &str, allow_root: bool) -> Result<String, HelperError> {
    if value.contains('\0') || Path::new(value).is_absolute() || value.contains('\\') {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_PATH_INVALID",
            "项目文件路径无效。",
        ));
    }
    let segments: Vec<&str> = value
        .split('/')
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments
        .iter()
        .any(|segment| *segment == "." || *segment == "..")
    {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN",
            "项目外路径不允许访问。",
        ));
    }
    if segments
        .iter()
        .any(|segment| segment.eq_ignore_ascii_case(".git"))
    {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN",
            ".git 路径不允许访问。",
        ));
    }
    if !allow_root && segments.is_empty() {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_PATH_INVALID",
            "项目文件路径无效。",
        ));
    }
    Ok(segments.join("/"))
}

fn join_relative(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

fn path_within(candidate: &Path, root: &Path, allow_equal: bool) -> bool {
    if candidate == root {
        return allow_equal;
    }
    candidate.starts_with(root)
}

fn resolve_directory(root: &Path, relative: &str) -> Result<PathBuf, HelperError> {
    let lexical = if relative.is_empty() {
        root.to_path_buf()
    } else {
        root.join(relative)
    };
    let canonical = fs::canonicalize(&lexical).map_err(|error| {
        HelperError::new(
            "ASTRA_PROJECT_SOURCE_NOT_DIRECTORY",
            format!("目录不可用：{error}"),
        )
    })?;
    if !path_within(&canonical, root, true) {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN",
            "路径解析到了项目目录之外。",
        ));
    }
    if !canonical.is_dir() {
        return Err(HelperError::new(
            "ASTRA_PROJECT_SOURCE_NOT_DIRECTORY",
            "目标不是目录。",
        ));
    }
    Ok(canonical)
}

fn describe_entry(
    root: &Path,
    relative_path: &str,
    absolute_path: &Path,
    name: &str,
) -> Result<SourceEntry, HelperError> {
    let lstat = fs::symlink_metadata(absolute_path).map_err(|error| {
        HelperError::new(
            "ASTRA_PROJECT_SOURCE_STAT_FAILED",
            format!("无法读取文件信息：{error}"),
        )
    })?;
    let file_type = lstat.file_type();
    let kind = if file_type.is_symlink() {
        "symlink"
    } else if file_type.is_dir() {
        "directory"
    } else {
        "file"
    };
    let mut accessible = true;
    let mut symlink_target_inside_project = None;
    if file_type.is_symlink() {
        match fs::canonicalize(absolute_path) {
            Ok(target) => {
                let inside = path_within(&target, root, true);
                symlink_target_inside_project = Some(inside);
                accessible = inside;
            }
            Err(_) => {
                symlink_target_inside_project = Some(false);
                accessible = false;
            }
        }
    } else if fs::metadata(absolute_path).is_err() {
        accessible = false;
    }
    let modified_at_ms = lstat
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| {
            duration.as_secs() as f64 * 1000.0 + f64::from(duration.subsec_nanos()) / 1_000_000.0
        })
        .unwrap_or(0.0);
    // 目录不展示字节大小；与桌面端目录条目约定保持一致。
    let byte_length = if file_type.is_dir() { 0 } else { lstat.len() };
    Ok(SourceEntry {
        name: name.to_string(),
        relative_path: relative_path.to_string(),
        kind,
        byte_length,
        modified_at_ms,
        accessible,
        symlink_target_inside_project,
        ignored: None,
    })
}

fn list_directory_entries(
    root: &Path,
    directory: &Path,
    relative_path: &str,
) -> Result<Vec<SourceEntry>, HelperError> {
    let read_dir = fs::read_dir(directory).map_err(|error| {
        HelperError::new(
            "ASTRA_PROJECT_SOURCE_LIST_FAILED",
            format!("无法读取目录：{error}"),
        )
    })?;
    // 只读取项目范围内的普通规则文件，子目录规则优先，保留显式取消忽略的结果。
    let mut rules = Vec::new();
    for parent in directory.ancestors() {
        if !parent.starts_with(root) {
            break;
        }
        let path = parent.join(".gitignore");
        if path.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            rules.push(Gitignore::new(path).0);
        }
    }
    let mut entries = Vec::new();
    for item in read_dir {
        let item = item.map_err(|error| {
            HelperError::new(
                "ASTRA_PROJECT_SOURCE_LIST_FAILED",
                format!("无法读取目录条目：{error}"),
            )
        })?;
        let name = item.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let entry_relative = join_relative(relative_path, &name);
        let mut entry = describe_entry(root, &entry_relative, &item.path(), &name)?;
        let path = item.path();
        for rule in &rules {
            let matched = rule.matched(&path, entry.kind == "directory");
            if !matched.is_none() {
                entry.ignored = Some(matched.is_ignore());
                break;
            }
        }
        entries.push(entry);
    }
    Ok(entries)
}

fn search_entries(root: &Path, query: &str) -> Result<Value, HelperError> {
    let mut entries: Vec<SourceEntry> = Vec::new();
    let mut directories: VecDeque<String> = VecDeque::from([String::new()]);
    let mut visited = 0usize;
    let mut result_limit_reached = false;
    while !directories.is_empty()
        && entries.len() < MAXIMUM_SEARCH_RESULTS
        && visited < MAXIMUM_SEARCH_VISITS
    {
        let directory_relative = directories.pop_front().unwrap_or_default();
        let directory = resolve_directory(root, &directory_relative)?;
        let read_dir = fs::read_dir(&directory).map_err(|error| {
            HelperError::new(
                "ASTRA_PROJECT_SOURCE_LIST_FAILED",
                format!("无法读取目录：{error}"),
            )
        })?;
        for item in read_dir {
            let item = item.map_err(|error| {
                HelperError::new(
                    "ASTRA_PROJECT_SOURCE_LIST_FAILED",
                    format!("无法读取目录条目：{error}"),
                )
            })?;
            let name = item.file_name().to_string_lossy().to_string();
            if name == ".git" {
                continue;
            }
            visited += 1;
            let entry_relative = join_relative(&directory_relative, &name);
            let file_type = item.file_type().map_err(|error| {
                HelperError::new(
                    "ASTRA_PROJECT_SOURCE_STAT_FAILED",
                    format!("无法读取文件信息：{error}"),
                )
            })?;
            if name.to_lowercase().contains(query) {
                entries.push(describe_entry(root, &entry_relative, &item.path(), &name)?);
            }
            if file_type.is_dir() {
                directories.push_back(entry_relative);
            }
            if entries.len() >= MAXIMUM_SEARCH_RESULTS {
                result_limit_reached = true;
                break;
            }
            if visited >= MAXIMUM_SEARCH_VISITS {
                break;
            }
        }
    }
    let truncated =
        result_limit_reached || !directories.is_empty() || visited >= MAXIMUM_SEARCH_VISITS;
    Ok(json!({ "entries": entries, "truncated": truncated }))
}

struct LineIter<'a> {
    rest: &'a str,
}

impl<'a> LineIter<'a> {
    fn new(text: &'a str) -> Self {
        Self { rest: text }
    }
}

impl<'a> Iterator for LineIter<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<&'a str> {
        if self.rest.is_empty() {
            return None;
        }
        let current = self.rest;
        match current.find(|ch| ch == '\n' || ch == '\r') {
            Some(index) => {
                let line = &current[..index];
                let bytes = current.as_bytes();
                let mut cut = index + 1;
                if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                    cut += 1;
                }
                self.rest = &current[cut..];
                Some(line)
            }
            None => {
                self.rest = "";
                Some(current)
            }
        }
    }
}

fn boundary_regex() -> Regex {
    Regex::new(r"[\p{L}\p{N}\p{M}_$]").expect("固定 Unicode 边界表达式必须有效")
}

fn is_whole_word_boundary(text: &str, start: usize, end: usize, boundary: &Regex) -> bool {
    let before = text[..start].chars().next_back();
    let after = text[end..].chars().next();
    let before_is_word = before
        .map(|ch| boundary.is_match(&ch.to_string()))
        .unwrap_or(false);
    let after_is_word = after
        .map(|ch| boundary.is_match(&ch.to_string()))
        .unwrap_or(false);
    !before_is_word && !after_is_word
}

fn find_matches(
    text: &str,
    regex: &Regex,
    whole_word: bool,
    boundary: &Regex,
) -> Vec<(usize, usize)> {
    let mut matches = Vec::new();
    let mut cursor = 0usize;
    while cursor <= text.len() {
        let Some(found) = regex.find_at(text, cursor) else {
            break;
        };
        if !whole_word || is_whole_word_boundary(text, found.start(), found.end(), boundary) {
            matches.push((found.start(), found.end()));
            if found.end() == found.start() {
                cursor = next_char_boundary(text, found.end());
            } else {
                cursor = found.end();
            }
        } else {
            cursor = next_char_boundary(text, found.start());
        }
    }
    matches
}

fn next_char_boundary(text: &str, index: usize) -> usize {
    if index >= text.len() {
        return text.len() + 1;
    }
    let mut next = index + 1;
    while next < text.len() && !text.is_char_boundary(next) {
        next += 1;
    }
    next
}

fn search_content(
    root: &Path,
    needle: &str,
    content_only: bool,
    case_sensitive: bool,
    whole_word: bool,
) -> Result<Value, HelperError> {
    let regex = RegexBuilder::new(&regex::escape(needle))
        .case_insensitive(!case_sensitive)
        .unicode(true)
        .build()
        .map_err(|error| {
            HelperError::new("ASTRA_PROJECT_SOURCE_SEARCH_INVALID", error.to_string())
        })?;
    let boundary = boundary_regex();
    let result_limit = if content_only {
        MAXIMUM_PROJECT_CONTENT_SEARCH_RESULTS
    } else {
        MAXIMUM_CONTENT_SEARCH_RESULTS
    };
    let mut matches: Vec<ContentMatch> = Vec::new();
    let mut directories: VecDeque<String> = VecDeque::from([String::new()]);
    let mut visited = 0usize;
    let mut searched_bytes = 0u64;
    let mut truncated = false;

    while !directories.is_empty()
        && matches.len() < result_limit
        && visited < MAXIMUM_SEARCH_VISITS
        && searched_bytes < MAXIMUM_CONTENT_SEARCH_BYTES
    {
        let directory_relative = directories.pop_front().unwrap_or_default();
        let directory = match resolve_directory(root, &directory_relative) {
            Ok(directory) => directory,
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        let read_dir = match fs::read_dir(&directory) {
            Ok(read_dir) => read_dir,
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        for item in read_dir {
            if matches.len() >= result_limit
                || visited >= MAXIMUM_SEARCH_VISITS
                || searched_bytes >= MAXIMUM_CONTENT_SEARCH_BYTES
            {
                truncated = true;
                break;
            }
            let item = match item {
                Ok(item) => item,
                Err(_) => {
                    truncated = true;
                    continue;
                }
            };
            let name = item.file_name().to_string_lossy().to_string();
            if IGNORED_WATCH_DIRECTORY_NAMES.contains(&name.as_str()) {
                continue;
            }
            visited += 1;
            let entry_relative = join_relative(&directory_relative, &name);
            let file_type = match item.file_type() {
                Ok(file_type) => file_type,
                Err(_) => {
                    truncated = true;
                    continue;
                }
            };
            if file_type.is_dir() {
                directories.push_back(entry_relative);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            if !content_only
                && !find_matches(&entry_relative, &regex, whole_word, &boundary).is_empty()
            {
                matches.push(ContentMatch {
                    relative_path: entry_relative.clone(),
                    line: 1,
                    column: 1,
                    preview: String::new(),
                    match_kind: "path",
                    preview_match_start: None,
                    preview_match_length: None,
                });
                if matches.len() >= result_limit {
                    break;
                }
            }
            let absolute = root.join(&entry_relative);
            let canonical = match fs::canonicalize(&absolute) {
                Ok(canonical) if path_within(&canonical, root, false) => canonical,
                _ => {
                    truncated = true;
                    continue;
                }
            };
            let metadata = match fs::symlink_metadata(&absolute) {
                Ok(metadata) => metadata,
                Err(_) => {
                    truncated = true;
                    continue;
                }
            };
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                truncated = true;
                continue;
            }
            let file_size = metadata.len();
            if file_size == 0 || file_size > MAXIMUM_CONTENT_SEARCH_FILE_BYTES {
                continue;
            }
            if searched_bytes + file_size > MAXIMUM_CONTENT_SEARCH_BYTES {
                truncated = true;
                continue;
            }
            let mut file = match File::open(&canonical) {
                Ok(file) => file,
                Err(_) => {
                    truncated = true;
                    continue;
                }
            };
            let mut buffer = vec![0u8; file_size as usize + 1];
            let mut length = 0usize;
            let mut read_failed = false;
            while length < buffer.len() {
                match file.read(&mut buffer[length..]) {
                    Ok(0) => break,
                    Ok(count) => length += count,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        read_failed = true;
                        break;
                    }
                }
            }
            if read_failed {
                truncated = true;
                continue;
            }
            if length as u64 > file_size {
                searched_bytes += length as u64;
                truncated = true;
                continue;
            }
            searched_bytes += length as u64;
            if length as u64 > MAXIMUM_CONTENT_SEARCH_FILE_BYTES
                || searched_bytes > MAXIMUM_CONTENT_SEARCH_BYTES
            {
                truncated = true;
                continue;
            }
            let bytes = &buffer[..length];
            if bytes.contains(&0) {
                continue;
            }
            let body = if bytes.starts_with(&UTF8_BOM) {
                &bytes[UTF8_BOM.len()..]
            } else {
                bytes
            };
            let content = match std::str::from_utf8(body) {
                Ok(content) => content,
                Err(_) => continue,
            };
            let mut file_match_count = 0usize;
            for (index, line) in LineIter::new(content).enumerate() {
                let line_matches = find_matches(line, &regex, whole_word, &boundary);
                if line_matches.is_empty() {
                    continue;
                }
                let units: Vec<u16> = line.encode_utf16().collect();
                let line_length = units.len();
                for (byte_start, byte_end) in line_matches {
                    let match_start = line[..byte_start].encode_utf16().count();
                    let match_length = line[byte_start..byte_end].encode_utf16().count();
                    let preview_start = match_start.saturating_sub(72);
                    let preview_end = (match_start + match_length + 120).min(line_length);
                    let mut preview = String::new();
                    if preview_start > 0 {
                        preview.push('…');
                    }
                    preview.push_str(&String::from_utf16_lossy(
                        &units[preview_start..preview_end],
                    ));
                    if preview_end < line_length {
                        preview.push('…');
                    }
                    matches.push(ContentMatch {
                        relative_path: entry_relative.clone(),
                        line: index + 1,
                        column: match_start + 1,
                        preview,
                        match_kind: "content",
                        preview_match_start: Some(
                            match_start - preview_start + usize::from(preview_start > 0),
                        ),
                        preview_match_length: Some(match_length),
                    });
                    file_match_count += 1;
                    if matches.len() >= result_limit || !content_only {
                        break;
                    }
                }
                if matches.len() >= result_limit || (!content_only && file_match_count >= 3) {
                    truncated = true;
                    break;
                }
            }
            if matches.len() >= result_limit
                || visited >= MAXIMUM_SEARCH_VISITS
                || searched_bytes >= MAXIMUM_CONTENT_SEARCH_BYTES
            {
                break;
            }
        }
    }
    let truncated = truncated
        || matches.len() >= result_limit
        || !directories.is_empty()
        || visited >= MAXIMUM_SEARCH_VISITS
        || searched_bytes >= MAXIMUM_CONTENT_SEARCH_BYTES;
    Ok(json!({ "matches": matches, "truncated": truncated }))
}

fn scan_files(
    root: &Path,
    ignored_directories: &[String],
    max_entries: usize,
) -> Result<Value, HelperError> {
    let ignored: HashSet<&str> = ignored_directories.iter().map(String::as_str).collect();
    let mut files: Vec<ScannedFile> = Vec::new();
    let mut directories: VecDeque<String> = VecDeque::from([String::new()]);
    let mut visited = 0usize;
    while !directories.is_empty() {
        let directory_relative = directories.pop_front().unwrap_or_default();
        let directory = match resolve_directory(root, &directory_relative) {
            Ok(directory) => directory,
            Err(_) => {
                return Err(HelperError::new(
                    "ASTRA_KNOWLEDGE_DIRECTORY_INVALID",
                    "目录结构已改变，请重新刷新。",
                ));
            }
        };
        let read_dir = fs::read_dir(&directory).map_err(|_| {
            HelperError::new(
                "ASTRA_KNOWLEDGE_DIRECTORY_INVALID",
                "目录或其中的子目录无法读取。",
            )
        })?;
        for item in read_dir {
            let item = item.map_err(|_| {
                HelperError::new(
                    "ASTRA_KNOWLEDGE_DIRECTORY_INVALID",
                    "目录或其中的子目录无法读取。",
                )
            })?;
            visited += 1;
            if visited > max_entries {
                return Err(HelperError::new(
                    "ASTRA_KNOWLEDGE_DIRECTORY_LIMIT",
                    "目录内容过多，请选择更具体的子目录。",
                ));
            }
            let name = item.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let file_type = item.file_type().map_err(|_| {
                HelperError::new(
                    "ASTRA_KNOWLEDGE_DIRECTORY_INVALID",
                    "目录或其中的子目录无法读取。",
                )
            })?;
            let entry_relative = join_relative(&directory_relative, &name);
            if file_type.is_dir() {
                if !ignored.contains(name.as_str()) {
                    directories.push_back(entry_relative);
                }
                continue;
            }
            if file_type.is_file() {
                files.push(ScannedFile {
                    name,
                    relative_path: entry_relative,
                });
            }
        }
    }
    Ok(json!({ "files": files }))
}

fn scan_agent_rules(
    root: &Path,
    directory: &Path,
    nesting: usize,
    max_depth: usize,
    max_entries: usize,
    file_name: &str,
    ignored: &HashSet<&str>,
    output: &mut Vec<AgentRuleFile>,
) -> Result<(), HelperError> {
    if output.len() >= max_entries {
        return Ok(());
    }
    let canonical = fs::canonicalize(directory).map_err(|error| {
        HelperError::new(
            "ASTRA_CONTEXT_SOURCE_ROOT_NOT_FOUND",
            format!("目录不可读取：{error}"),
        )
    })?;
    if !path_within(&canonical, root, true) {
        return Err(HelperError::new(
            "ASTRA_CONTEXT_SOURCE_PATH_INVALID",
            "目录解析到了项目目录之外。",
        ));
    }
    let mut entries: Vec<_> = fs::read_dir(&canonical)
        .map_err(|error| {
            HelperError::new(
                "ASTRA_CONTEXT_SOURCE_ROOT_NOT_FOUND",
                format!("目录不可读取：{error}"),
            )
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            HelperError::new(
                "ASTRA_CONTEXT_SOURCE_ROOT_NOT_FOUND",
                format!("目录不可读取：{error}"),
            )
        })?;
    entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_lowercase());
    for entry in entries {
        if output.len() >= max_entries {
            return Ok(());
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let file_type = entry.file_type().map_err(|error| {
            HelperError::new(
                "ASTRA_CONTEXT_SOURCE_ROOT_NOT_FOUND",
                format!("无法读取文件信息：{error}"),
            )
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let absolute = entry.path();
        if file_type.is_dir() {
            if nesting + 1 > max_depth || name.starts_with('.') || ignored.contains(name.as_str()) {
                continue;
            }
            scan_agent_rules(
                root,
                &absolute,
                nesting + 1,
                max_depth,
                max_entries,
                file_name,
                ignored,
                output,
            )?;
            continue;
        }
        if nesting == 0 || !file_type.is_file() || name != file_name {
            continue;
        }
        let metadata = fs::metadata(&absolute).map_err(|error| {
            HelperError::new(
                "ASTRA_CONTEXT_SOURCE_ROOT_NOT_FOUND",
                format!("无法读取文件信息：{error}"),
            )
        })?;
        let relative_path = absolute
            .strip_prefix(root)
            .map(|value| value.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| absolute.to_string_lossy().replace('\\', "/"));
        let modified_at_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| {
                duration.as_secs() as f64 * 1000.0
                    + f64::from(duration.subsec_nanos()) / 1_000_000.0
            })
            .unwrap_or(0.0);
        output.push(AgentRuleFile {
            relative_path,
            byte_length: metadata.len(),
            modified_at_ms,
        });
    }
    Ok(())
}

fn search_workspace(
    cwd: &str,
    path: &str,
    tool: &str,
    pattern: &str,
    glob: Option<&str>,
    output_mode: Option<&str>,
    limit: Option<usize>,
) -> Result<Value, HelperError> {
    if tool != "grep" && tool != "find" {
        return Err(HelperError::new(
            "ASTRA_WORKSPACE_SEARCH_TOOL",
            "搜索工具只能是 grep 或 find。",
        ));
    }
    let mode = output_mode.unwrap_or("files");
    if mode != "files" && mode != "content" {
        return Err(HelperError::new(
            "ASTRA_WORKSPACE_SEARCH_MODE",
            "搜索输出方式只能是 files 或 content。",
        ));
    }
    let limit = limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(HelperError::new(
            "ASTRA_WORKSPACE_SEARCH_LIMIT",
            "每文件匹配上限必须是 1 到 200 的整数。",
        ));
    }
    let cwd_path = PathBuf::from(cwd);
    let search_path = if path.trim().is_empty() {
        cwd_path.clone()
    } else {
        PathBuf::from(path)
    };
    if fs::metadata(&search_path).is_err() {
        return Err(HelperError::new(
            "ASTRA_WORKSPACE_SEARCH_PATH_MISSING",
            "搜索路径不存在。",
        ));
    }
    let glob_pattern = if tool == "find" {
        Some(pattern)
    } else {
        glob.filter(|value| !value.is_empty())
    };
    let glob_matcher = match glob_pattern {
        Some(value) => Some(
            Glob::new(value)
                .map_err(|error| {
                    HelperError::new(
                        "ASTRA_WORKSPACE_SEARCH_GLOB",
                        format!("文件筛选表达式无效：{error}"),
                    )
                })?
                .compile_matcher(),
        ),
        None => None,
    };
    let regex = if tool == "grep" {
        Some(RegexBuilder::new(pattern).build().map_err(|error| {
            HelperError::new(
                "ASTRA_WORKSPACE_SEARCH_PATTERN",
                format!("搜索表达式无效：{error}"),
            )
        })?)
    } else {
        None
    };
    let mut builder = WalkBuilder::new(&search_path);
    builder
        .hidden(tool != "grep")
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .parents(true)
        .follow_links(false);
    builder.filter_entry(|entry| entry.file_name() != ".git");
    let walker = builder.build();
    let mut output = String::new();
    let mut truncated = false;
    for entry in walker {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let entry_path = entry.path();
        let relative_path = entry_path
            .strip_prefix(&cwd_path)
            .map(|value| value.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| entry_path.to_string_lossy().replace('\\', "/"));
        if let Some(matcher) = &glob_matcher {
            let file_name = entry.file_name().to_string_lossy();
            if !matcher.is_match(&relative_path) && !matcher.is_match(file_name.as_ref()) {
                continue;
            }
        }
        if tool == "find" {
            if !append_search_line(&mut output, &relative_path) {
                truncated = true;
                break;
            }
            continue;
        }
        let Some(regex) = &regex else {
            continue;
        };
        let bytes = match fs::read(entry_path) {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        if bytes.contains(&0) {
            continue;
        }
        let content = String::from_utf8_lossy(&bytes);
        if mode == "files" {
            if content.lines().any(|line| regex.is_match(line)) {
                if !append_search_line(&mut output, &relative_path) {
                    truncated = true;
                    break;
                }
            }
            continue;
        }
        let mut file_match_count = 0usize;
        let mut file_output = String::new();
        for (index, line) in LineIter::new(&content).enumerate() {
            if !regex.is_match(line) {
                continue;
            }
            let mut preview: String = line
                .chars()
                .take(MAXIMUM_WORKSPACE_SEARCH_COLUMNS)
                .collect();
            if line.chars().count() > MAXIMUM_WORKSPACE_SEARCH_COLUMNS {
                preview.push('…');
            }
            let line_output = format!("{relative_path}:{}:{preview}\n", index + 1);
            file_output.push_str(&line_output);
            file_match_count += 1;
            if file_match_count >= limit {
                break;
            }
        }
        if !file_output.is_empty() {
            if output.len() + file_output.len() > MAXIMUM_WORKSPACE_SEARCH_BYTES {
                let remaining = MAXIMUM_WORKSPACE_SEARCH_BYTES.saturating_sub(output.len());
                if remaining > 0 {
                    output.push_str(&truncate_utf8(&file_output, remaining));
                }
                truncated = true;
                break;
            }
            output.push_str(&file_output);
        }
    }
    Ok(json!({ "output": output, "truncated": truncated }))
}

fn append_search_line(output: &mut String, line: &str) -> bool {
    let needed = line.len() + 1;
    if output.len() + needed > MAXIMUM_WORKSPACE_SEARCH_BYTES {
        return false;
    }
    output.push_str(line);
    output.push('\n');
    true
}

fn truncate_utf8(value: &str, max_bytes: usize) -> &str {
    if value.len() <= max_bytes {
        return value;
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}
