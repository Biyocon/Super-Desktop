//! Read the upstream lossless tool-image representation from Host files.
use anyhow::{anyhow, Result};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io;

#[derive(Debug, thiserror::Error)]
#[error("invalid binary storage: {0}")]
struct InvalidStorage(String);
fn invalid(reason: impl Into<String>) -> anyhow::Error {
    InvalidStorage(reason.into()).into()
}

pub(super) fn is_corruption(error: &anyhow::Error) -> bool {
    error.downcast_ref::<InvalidStorage>().is_some()
}

/// Common legacy records can go straight through the typed JSON reader.
fn may_be_encoded(text: &str) -> bool {
    text.contains(r#""binaryStorage""#) || text.contains(r"\u")
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Deserialize)]
#[serde(untagged)]
enum Key {
    Field(String),
    Index(usize),
}
type Path = Vec<Key>;
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ref {
    path: Path,
    image: usize,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Escape {
    at: usize,
    raw: String,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct ImagePart {
    image: usize,
    #[serde(default)]
    escapes: Vec<Escape>,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct MirrorPart {
    text: usize,
}
#[derive(Clone, Deserialize)]
#[serde(untagged)]
enum Part {
    Literal(String),
    Image(ImagePart),
    Mirror(MirrorPart),
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Text {
    path: Path,
    parts: Vec<Part>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: u32,
    data: Vec<String>,
    refs: Vec<Ref>,
    texts: Vec<Text>,
}
struct Token {
    path: Path,
    start: usize,
    end: usize,
    value: String,
}

fn base64(value: &str) -> bool {
    let body = value.trim_end_matches('=');
    !body.is_empty()
        && value.len() - body.len() <= 2
        && body
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
}
fn child<'a>(value: &'a Value, key: &Key) -> Result<&'a Value> {
    match key {
        Key::Field(k) => value.as_object().and_then(|o| o.get(k)),
        Key::Index(i) => value.as_array().and_then(|a| a.get(*i)),
    }
    .ok_or_else(|| invalid("missing or mistyped path"))
}
fn at<'a>(root: &'a Value, path: &[Key]) -> Result<&'a Value> {
    path.iter().try_fold(root, child)
}
fn put(root: &mut Value, path: &[Key], value: Value) -> Result<()> {
    let (last, parents) = path.split_last().ok_or_else(|| invalid("empty path"))?;
    let mut parent = root;
    for key in parents {
        parent = match key {
            Key::Field(k) => parent.as_object_mut().and_then(|o| o.get_mut(k)),
            Key::Index(i) => parent.as_array_mut().and_then(|a| a.get_mut(*i)),
        }
        .ok_or_else(|| invalid("missing path"))?;
    }
    let slot = match last {
        Key::Field(k) => parent.as_object_mut().and_then(|o| o.get_mut(k)),
        Key::Index(i) => parent.as_array_mut().and_then(|a| a.get_mut(*i)),
    }
    .ok_or_else(|| invalid("missing path"))?;
    *slot = value;
    Ok(())
}
fn field(path: &[Key], name: &str) -> Path {
    let mut out = path.to_vec();
    out.push(Key::Field(name.into()));
    out
}
fn walk(value: &Value, path: &mut Path, visit: &mut impl FnMut(&Value, &Path)) {
    match value {
        Value::Object(map) => {
            visit(value, path);
            for (k, v) in map {
                path.push(Key::Field(k.clone()));
                walk(v, path, visit);
                path.pop();
            }
        }
        Value::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                path.push(Key::Index(i));
                walk(v, path, visit);
                path.pop();
            }
        }
        _ => {}
    }
}
fn image_positions(root: &Value) -> Vec<Path> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |path: Path| {
        if seen.insert(path.clone()) {
            out.push(path);
        }
    };
    walk(root, &mut Vec::new(), &mut |v, p| {
        if v["type"] == "image" && v.get("data").is_some() {
            add(field(p, "data"));
        }
        if v["type"] == "resource"
            && v.get("resource")
                .is_some_and(|r| r.is_object() && r.get("blob").is_some())
        {
            add(field(&field(p, "resource"), "blob"));
        }
        if let Some(items) = v.get("images").and_then(Value::as_array) {
            for (i, image) in items.iter().enumerate() {
                if image.get("mimeType").is_some_and(Value::is_string)
                    && image.get("data").is_some()
                {
                    let mut path = field(p, "images");
                    path.push(Key::Index(i));
                    add(field(&path, "data"));
                }
            }
        }
    });
    out
}
fn json_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| json_equal(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(k, v)| b.get(k).is_some_and(|other| json_equal(v, other)))
        }
        _ => left == right,
    }
}
fn sibling_matches(parent: &Value, parsed: &Value) -> bool {
    ["result", "toolResult"]
        .iter()
        .any(|k| parent.get(k).is_some_and(|r| json_equal(r, parsed)))
}

fn mirrors(root: &Value) -> Vec<(Path, String, Value)> {
    let mut out = Vec::new();
    walk(root, &mut Vec::new(), &mut |parent, path| {
        for key in ["content", "text"] {
            if let Some(text) = parent.get(key).and_then(Value::as_str) {
                if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                    if sibling_matches(parent, &parsed) {
                        out.push((field(path, key), text.to_owned(), parsed));
                    }
                }
            }
        }
    });
    out
}

fn mirrors_in(root: &Value) -> HashMap<Path, String> {
    mirrors(root)
        .into_iter()
        .map(|(path, text, _)| (path, text))
        .collect()
}

// The caller parsed the JSON already. Scan its string tokens to retain exact
// offsets/spelling; serde's map ordering must not rewrite the original mirror.
fn tokens(text: &str) -> Result<Vec<Token>> {
    struct Scanner<'a> {
        text: &'a str,
        pos: usize,
        out: Vec<Token>,
    }
    impl Scanner<'_> {
        fn white(&mut self) {
            while self.pos < self.text.len() && self.text.as_bytes()[self.pos].is_ascii_whitespace()
            {
                self.pos += 1;
            }
        }
        fn string(&mut self) -> Result<(usize, usize, String)> {
            let start = self.pos;
            self.pos += 1;
            while self.pos < self.text.len() {
                let c = self.text.as_bytes()[self.pos];
                self.pos += 1;
                if c == b'\\' {
                    self.pos += 1;
                } else if c == b'"' {
                    return Ok((
                        start,
                        self.pos,
                        serde_json::from_str(&self.text[start..self.pos])?,
                    ));
                }
            }
            Err(invalid("unterminated JSON string"))
        }
        fn value(&mut self, path: Path) -> Result<()> {
            self.white();
            let c = *self
                .text
                .as_bytes()
                .get(self.pos)
                .ok_or_else(|| invalid("missing JSON value"))?;
            if c == b'"' {
                let (start, end, value) = self.string()?;
                self.out.push(Token {
                    path,
                    start,
                    end,
                    value,
                });
            } else if c == b'{' || c == b'[' {
                let object = c == b'{';
                let end = if object { b'}' } else { b']' };
                self.pos += 1;
                self.white();
                let mut index = 0;
                while self.text.as_bytes().get(self.pos) != Some(&end) {
                    self.white();
                    let key = if object {
                        let (_, _, key) = self.string()?;
                        self.white();
                        self.pos += 1;
                        Key::Field(key)
                    } else {
                        let k = Key::Index(index);
                        index += 1;
                        k
                    };
                    let mut next = path.clone();
                    next.push(key);
                    self.value(next)?;
                    self.white();
                    if self.text.as_bytes().get(self.pos) != Some(&b',') {
                        break;
                    }
                    self.pos += 1;
                }
                self.pos += 1;
            } else {
                while self.pos < self.text.len()
                    && !matches!(
                        self.text.as_bytes()[self.pos],
                        b' ' | b'\t' | b'\r' | b'\n' | b',' | b']' | b'}'
                    )
                {
                    self.pos += 1;
                }
            }
            Ok(())
        }
    }
    let mut scanner = Scanner {
        text,
        pos: 0,
        out: Vec::new(),
    };
    scanner.value(Vec::new())?;
    Ok(scanner.out)
}
fn render(part: &ImagePart, data: &str) -> Result<String> {
    let mut out = String::from("\"");
    let mut start = 0;
    for escape in &part.escapes {
        if escape.at < start || escape.at >= data.len() {
            return Err(invalid("invalid escape offset"));
        }
        let raw = escape.raw.as_bytes();
        let valid = raw == b"\\/"
            || (raw.len() == 6
                && raw.starts_with(b"\\u")
                && raw[2..].iter().all(u8::is_ascii_hexdigit));
        if !valid {
            return Err(invalid("invalid escape spelling"));
        }
        let decoded: String = serde_json::from_str(&format!("\"{}\"", escape.raw))
            .map_err(|_| invalid("invalid escape"))?;
        if decoded.as_bytes() != &data.as_bytes()[escape.at..escape.at + 1] {
            return Err(invalid("escape changes data"));
        }
        out.push_str(&data[start..escape.at]);
        out.push_str(&escape.raw);
        start = escape.at + 1;
    }
    out.push_str(&data[start..]);
    out.push('"');
    Ok(out)
}
fn validate_paths(root: &Value, paths: &[Path]) -> Result<()> {
    let mut sorted = paths.to_vec();
    sorted.sort();
    let mut previous: Option<&Path> = None;
    for path in &sorted {
        if path.is_empty()
            || matches!(path.first(),Some(Key::Field(k)) if k=="binaryStorage")
            || !at(root, path)?.is_null()
        {
            return Err(invalid("invalid placeholder"));
        }
        if previous.is_some_and(|p| path.starts_with(p)) {
            return Err(invalid("duplicate or overlapping placeholders"));
        }
        previous = Some(path);
    }
    Ok(())
}

struct RestoredMirror {
    value: String,
    spans: Vec<(usize, usize, Part)>,
}

fn restore_texts(envelope: &Envelope) -> Result<Vec<RestoredMirror>> {
    fn resolve(
        index: usize,
        envelope: &Envelope,
        restored: &mut [Option<RestoredMirror>],
        visiting: &mut HashSet<usize>,
    ) -> Result<()> {
        let text = envelope
            .texts
            .get(index)
            .ok_or_else(|| invalid("invalid text index"))?;
        if restored[index].is_some() {
            return Ok(());
        }
        if !visiting.insert(index) {
            return Err(invalid("text dependency cycle"));
        }
        let mut out = String::new();
        let mut spans = Vec::new();
        for part in &text.parts {
            let start = out.len();
            match part {
                Part::Literal(s) => out.push_str(s),
                Part::Image(p) => {
                    let data = envelope
                        .data
                        .get(p.image)
                        .ok_or_else(|| invalid("invalid image index"))?;
                    out.push_str(&render(p, data)?);
                }
                Part::Mirror(p) => {
                    resolve(p.text, envelope, restored, visiting)?;
                    out.push_str(&serde_json::to_string(
                        &restored[p.text].as_ref().expect("resolved mirror").value,
                    )?);
                }
            }
            if !matches!(part, Part::Literal(_)) {
                spans.push((start, out.len(), part.clone()));
            }
        }
        if spans.is_empty() {
            return Err(invalid("text has no binary references"));
        }
        visiting.remove(&index);
        restored[index] = Some(RestoredMirror { value: out, spans });
        Ok(())
    }
    let mut restored: Vec<_> = envelope.texts.iter().map(|_| None).collect();
    let mut visiting = HashSet::new();
    for index in 0..envelope.texts.len() {
        resolve(index, envelope, &mut restored, &mut visiting)?;
    }
    Ok(restored
        .into_iter()
        .map(|value| value.expect("all mirrors resolved"))
        .collect())
}

fn decode(mut value: Value) -> Result<Value> {
    let Some(object) = value.as_object_mut() else {
        return Ok(value);
    };
    let Some(raw) = object.remove("binaryStorage") else {
        return Ok(value);
    };
    let envelope: Envelope = serde_json::from_value(raw).map_err(|e| invalid(e.to_string()))?;
    if envelope.version != 1 {
        return Err(invalid("unsupported version"));
    }
    let mut unique = HashSet::new();
    if envelope.data.is_empty()
        || envelope
            .data
            .iter()
            .any(|s| !base64(s) || !unique.insert(s))
    {
        return Err(invalid("invalid data table"));
    }
    let paths: Vec<_> = envelope
        .refs
        .iter()
        .map(|r| r.path.clone())
        .chain(envelope.texts.iter().map(|t| t.path.clone()))
        .collect();
    validate_paths(&value, &paths)?;
    let positions: HashSet<_> = image_positions(&value).into_iter().collect();
    let mut used = HashSet::new();
    for r in &envelope.refs {
        if !positions.contains(&r.path) {
            return Err(invalid("reference is not a binary field"));
        }
        let data = envelope
            .data
            .get(r.image)
            .ok_or_else(|| invalid("invalid image index"))?;
        put(&mut value, &r.path, json!(data))?;
        used.insert(r.image);
    }
    let restored = restore_texts(&envelope)?;
    // Nested siblings can contain other mirrors. Restore all placeholders first.
    for (text, mirror) in envelope.texts.iter().zip(&restored) {
        put(&mut value, &text.path, json!(mirror.value))?;
    }
    for (text, mirror) in envelope.texts.iter().zip(&restored) {
        let (key, parents) = text
            .path
            .split_last()
            .ok_or_else(|| invalid("empty text path"))?;
        let parsed: Value =
            serde_json::from_str(&mirror.value).map_err(|_| invalid("invalid mirror JSON"))?;
        if !matches!(key,Key::Field(k) if k=="content"||k=="text")
            || !sibling_matches(at(&value, parents)?, &parsed)
        {
            return Err(invalid("not an exact result mirror"));
        }
        let tokens = tokens(&mirror.value).map_err(|e| invalid(e.to_string()))?;
        let images: HashSet<_> = image_positions(&parsed).into_iter().collect();
        let nested = mirrors_in(&parsed);
        for (start, end, part) in &mirror.spans {
            let token = tokens
                .iter()
                .find(|t| t.start == *start && t.end == *end)
                .ok_or_else(|| invalid("text reference is not a JSON token"))?;
            match part {
                Part::Image(p) => {
                    if !images.contains(&token.path) || token.value != envelope.data[p.image] {
                        return Err(invalid("text reference is not a binary token"));
                    }
                    used.insert(p.image);
                }
                Part::Mirror(p) => {
                    if token.value != restored[p.text].value
                        || nested.get(&token.path) != Some(&token.value)
                    {
                        return Err(invalid("text reference is not a proven mirror token"));
                    }
                }
                Part::Literal(_) => unreachable!("literal parts have no reference span"),
            }
        }
    }
    if used.len() != envelope.data.len() {
        return Err(invalid("unused data table entry"));
    }
    Ok(value)
}

/// Validate an encoded record before a partial rewrite or when its shallow
/// index entry could not be decoded. Keep the existing legacy recovery policy.
pub(super) fn check<T: DeserializeOwned>(text: &str) -> Result<()> {
    if may_be_encoded(text) {
        if let Err(error) = read::<T>(text) {
            if is_corruption(&error) {
                return Err(error);
            }
        }
    }
    Ok(())
}

pub(super) fn read<T: DeserializeOwned>(text: &str) -> Result<T> {
    read_with_size(text, false).map(|(record, _)| record)
}

/// The restore page accounts for decoded bytes before sending records over RPC.
pub(super) fn read_sized<T: DeserializeOwned>(text: &str) -> Result<(T, usize)> {
    read_with_size(text, true)
}

fn read_with_size<T: DeserializeOwned>(text: &str, measure: bool) -> Result<(T, usize)> {
    if !may_be_encoded(text) {
        return Ok((serde_json::from_str(text)?, text.len()));
    }
    let value: Value = serde_json::from_str(text).map_err(|error| {
        if !error.is_eof() && has_storage_key(text) {
            invalid(error.to_string())
        } else {
            anyhow!(error)
        }
    })?;
    if value.get("binaryStorage").is_none() {
        return Ok((serde_json::from_str(text)?, text.len()));
    }
    let decoded = decode(value)?;
    let size = if measure {
        let mut bytes = JsonSize(0);
        serde_json::to_writer(&mut bytes, &decoded)?;
        bytes.0.max(text.len())
    } else {
        text.len()
    };
    let record = serde_json::from_value(decoded).map_err(|error| invalid(error.to_string()))?;
    Ok((record, size))
}

struct JsonSize(usize);

impl io::Write for JsonSize {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Only a top-level storage key turns a non-EOF JSON error into storage
/// corruption. A tool is allowed to return fields with the same name.
fn has_storage_key(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        match byte {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                if depth <= 1 {
                    return false;
                }
                depth -= 1;
            }
            b'"' => {
                let Some((raw, end)) = super::scan_json_string(bytes, index) else {
                    return false;
                };
                if depth == 1
                    && bytes[end..].iter().find(|c| !c.is_ascii_whitespace()) == Some(&b':')
                    && (raw == b"binaryStorage"
                        || (raw.contains(&b'\\')
                            && serde_json::from_str::<String>(&text[index..end])
                                .is_ok_and(|key| key == "binaryStorage")))
                {
                    return true;
                }
                index = end;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    false
}
