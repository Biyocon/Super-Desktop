//! Upgrade one self-contained legacy file before appending to it. Conversion is
//! streaming and independently atomic per file; readers never mutate history.
use super::*;

fn current_header(value: &Value) -> Result<bool> {
    if !matches!(
        value.get("type").and_then(Value::as_str),
        Some("session" | "storage")
    ) {
        return Ok(false);
    }
    match value.get("schema").and_then(Value::as_i64) {
        Some(1) => Ok(false),
        None if value["type"] == "session" => Ok(false),
        Some(TRANSCRIPT_SCHEMA) => Ok(true),
        _ => Err(anyhow!("unsupported transcript storage schema")),
    }
}

pub(super) fn check_header(raw: &[u8]) -> Result<bool> {
    let text = std::str::from_utf8(raw).unwrap_or_default();
    if !matches!(sniff_line_kind(text), Some("session" | "storage")) {
        return Ok(false);
    }
    match serde_json::from_slice::<Value>(raw) {
        Ok(value) => current_header(&value),
        Err(_) => Ok(false),
    }
}

pub(super) fn prepare(path: &Path, header: Option<&str>) -> Result<bool> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error).context("open legacy transcript for conversion"),
    };
    // Conversion replaces regular files atomically. Preserve device/pipe
    // identity so the append still exposes its original write/flush error.
    if !metadata.is_file() {
        return Ok(false);
    }
    let mut reader = BufReader::new(File::open(path)?);
    let mut raw = Vec::new();
    reader.read_until(b'\n', &mut raw)?;
    if check_header(&raw)? {
        return Ok(false);
    }
    let has_header = std::str::from_utf8(&raw)
        .ok()
        .and_then(sniff_line_kind)
        .is_some_and(|kind| matches!(kind, "session" | "storage"))
        && serde_json::from_slice::<Value>(&raw).is_ok();
    let generation = binary_integrity::verify(path, &mut reader)?;
    reader.seek(SeekFrom::Start(0))?;
    let tmp = path.with_extension("binary.tmp");
    let mut writer = BufWriter::new(File::create(&tmp)?);
    if !has_header {
        writer.write_all(header.unwrap_or(STORAGE_HEADER).as_bytes())?;
        writer.write_all(b"\n")?;
    }
    loop {
        raw.clear();
        if reader.read_until(b'\n', &mut raw)? == 0 {
            break;
        }
        let mut replacement = None;
        // Preserve historical torn/invalid lines verbatim, including invalid
        // UTF-8. A valid envelope with invalid references must fail explicitly.
        if let Ok(mut value) = serde_json::from_slice::<Value>(&raw) {
            let kind = value.get("type").and_then(Value::as_str).map(str::to_owned);
            match kind.as_deref() {
                Some("session" | "storage") => {
                    current_header(&value)?;
                    value["schema"] = Value::from(TRANSCRIPT_SCHEMA);
                    replacement = Some(value);
                }
                // Keep malformed historical plain records skippable. Existing
                // encoded rows were validated before opening the temporary.
                Some("message" | "compaction" | "revision")
                    if value.get("binaryStorage").is_some()
                        || binary_storage::validate_record(value.clone()).is_ok() =>
                {
                    let decoded = binary_storage::decode(value.clone())?;
                    let encoded = binary_storage::encode(decoded.clone())?;
                    anyhow::ensure!(
                        binary_storage::decode(encoded.clone())? == decoded,
                        "lossless transcript conversion verification failed"
                    );
                    if encoded != value {
                        replacement = Some(encoded);
                    }
                }
                _ => {}
            }
        }
        if let Some(value) = replacement {
            let mut fields = value.as_object().expect("decoded record object").clone();
            let tag = fields.remove("type").expect("known record type");
            let tag = tag.as_str().expect("known record type string");
            writeln!(writer, "{}", tagged_value(tag, Value::Object(fields))?)?;
        } else {
            writer.write_all(&raw)?;
            if !raw.ends_with(b"\n") {
                writer.write_all(b"\n")?;
            }
        }
    }
    writer.flush()?;
    writer.get_ref().sync_data()?;
    drop(writer);
    generation.ensure_current(reader.get_ref(), path)?;
    drop(reader);
    swap_into_place(&tmp, path)?;
    binary_integrity::invalidate(path);
    Ok(true)
}
