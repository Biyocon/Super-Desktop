use super::*;
use serde_json::json;
use tempfile::tempdir;

const CREATED: &str = "2026-10-27T00:00:00Z";
const GOLDEN: &str =
    include_str!("../../../../packages/host-runtime/src/fixtures/binary-storage.json");
const NESTED: &str =
    include_str!("../../../../packages/host-runtime/src/fixtures/binary-storage-nested.json");

fn goldens(fixture: &str) -> (Value, Value) {
    let mut values: Value = serde_json::from_str(fixture).unwrap();
    (values["original"].take(), values["encoded"].take())
}

fn wrap(mut root: Value, mut encoded: Value, location: &[Value]) -> Value {
    let mut storage = encoded["binaryStorage"].take();
    encoded.as_object_mut().unwrap().remove("binaryStorage");
    for key in ["refs", "texts"] {
        for entry in storage[key].as_array_mut().unwrap() {
            entry["path"]
                .as_array_mut()
                .unwrap()
                .splice(..0, location.iter().cloned());
        }
    }
    let mut slot = &mut root;
    for key in location {
        slot = match key {
            Value::String(key) => &mut slot[key],
            Value::Number(index) => &mut slot[index.as_u64().unwrap() as usize],
            _ => panic!("unexpected fixture path"),
        };
    }
    *slot = encoded;
    root["binaryStorage"] = storage;
    root
}

fn tool_row() -> (Value, Value) {
    let (mut original, mut encoded) = goldens(GOLDEN);
    for block in [&mut original, &mut encoded] {
        block["type"] = json!("tool_call");
        block["callId"] = json!("image-call");
    }
    let row = json!({
        "type": "message",
        "id": "tool-image",
        "createdAt": CREATED,
        "role": "tool",
        "blocks": [null],
    });
    let encoded = wrap(row.clone(), encoded, &[json!("blocks"), json!(0)]);
    let mut original_row = row;
    original_row["blocks"][0] = original;
    (original_row, encoded)
}

#[test]
fn javascript_storage_fixtures_restore_exact_json_mirrors() {
    for fixture in [GOLDEN, NESTED] {
        let (original, encoded) = goldens(fixture);
        let text = encoded.to_string();
        let recovered = binary_storage::read::<Value>(&text).unwrap();
        assert_eq!(recovered, original);
        let escaped_key = text.replace("\"binaryStorage\"", "\"binary\\u0053torage\"");
        assert_eq!(
            binary_storage::read::<Value>(&escaped_key).unwrap(),
            original
        );
    }
}

#[test]
fn transcript_readers_restore_images_from_plain_and_encoded_files() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "mixed";
    fs::create_dir(base_dir(data)).unwrap();
    let path = transcript_path(data, id).unwrap();
    let (original, encoded) = tool_row();
    let (checkpoint_expected, checkpoint_image) = goldens(NESTED);
    let checkpoint = wrap(
        json!({
            "type": "compaction",
            "id": "checkpoint",
            "summary": "past context",
            "throughMessageId": "tool-image",
            "tokensBefore": 12,
            "createdAt": CREATED,
            "details": null,
        }),
        checkpoint_image,
        &[json!("details")],
    );
    let plain = json!({
        "type": "message", "id": "u1", "role": "user", "createdAt": CREATED,
        "blocks": [{"type": "text", "text": "before"}],
    });
    let header = json!({"type": "session", "schema": 2, "sessionId": id, "createdAt": CREATED});
    let torn = r#"{"type":"message","binaryStorage":{"version":1,"data":["truncated"#;
    let bytes = format!("{header}\n{plain}\n{torn}\n{encoded}\n{checkpoint}\n");
    fs::write(&path, &bytes).unwrap();

    let layout = refresh_history_layout(data, id, TranscriptLayout::default()).unwrap();
    let recent = read_transcript_window_with_layout(data, id, &layout, 1, None).unwrap();
    assert_eq!(recent.messages.len(), 1);
    assert_eq!(recent.messages[0].blocks, original["blocks"]);
    assert_eq!(
        recent.compactions[0].details.as_ref(),
        Some(&checkpoint_expected)
    );

    let full = read_transcript(data, id).unwrap();
    assert_eq!(
        full.iter()
            .map(|message| message.id.as_str())
            .collect::<Vec<_>>(),
        ["u1", "tool-image"]
    );
    assert_eq!(full[1].blocks, original["blocks"]);

    let (history, more) = read_history_page(data, id, &layout, None, 1).unwrap();
    assert!(more);
    assert_eq!(history[0].blocks, original["blocks"]);
    let page = read_restore_page(data, id, &layout, None, &RestoreScope::Model)
        .unwrap()
        .unwrap();
    assert_eq!(page.messages[1].blocks, original["blocks"]);
    assert_eq!(page.compaction.unwrap().details, Some(checkpoint_expected));
    assert_eq!(
        read_tool_call(data, id, &layout, "image-call")
            .unwrap()
            .unwrap()
            .blocks,
        original["blocks"]
    );
    assert_eq!(fs::read_to_string(path).unwrap(), bytes);
}

#[test]
fn images_restore_from_revisions_and_inflight_checkpoints() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "archives";
    fs::create_dir(base_dir(data)).unwrap();
    let (original, mut encoded) = tool_row();
    encoded.as_object_mut().unwrap().remove("type");
    let storage = encoded["binaryStorage"].take();
    encoded.as_object_mut().unwrap().remove("binaryStorage");
    let wrap_message = |root, path: &[Value]| {
        let mut message = encoded.clone();
        message["binaryStorage"] = storage.clone();
        wrap(root, message, path)
    };
    let revision = wrap_message(
        json!({
            "type": "revision",
            "rootUserId": "u1",
            "revisionIndex": 1,
            "createdAt": CREATED,
            "messages": [null],
        }),
        &[json!("messages"), json!(0)],
    );
    fs::write(revisions_path(data, id).unwrap(), format!("{revision}\n")).unwrap();
    let Some(RevisionPayload::Stored(restored)) = read_revision(data, id, "u1", 1).unwrap() else {
        panic!("archived revision not restored");
    };
    assert_eq!(restored.messages[0].blocks, original["blocks"]);

    let inflight = wrap_message(
        json!({"schema": INFLIGHT_SCHEMA, "sessionId": id, "savedAt": CREATED, "message": null}),
        &[json!("message")],
    );
    fs::write(inflight_path(data, id).unwrap(), format!("{inflight}\n")).unwrap();
    let restored = read_inflight(data, id).unwrap().unwrap();
    assert_eq!(restored.message.blocks, original["blocks"]);
}

#[test]
fn complete_storage_corruption_is_reported_without_replacing_the_row() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "corrupt";
    fs::create_dir(base_dir(data)).unwrap();
    let path = transcript_path(data, id).unwrap();
    let (original, encoded) = tool_row();
    let replacement: MessageRecord = serde_json::from_value(original).unwrap();
    let mut unknown = encoded.clone();
    unknown["binaryStorage"]["version"] = json!(999);
    let mut bad_index = encoded;
    bad_index["binaryStorage"]["refs"][0]["image"] = json!(999);
    for damaged in [unknown, bad_index] {
        let bytes = format!("{damaged}\n");
        fs::write(&path, &bytes).unwrap();
        let error = read_transcript(data, id).unwrap_err();
        assert!(binary_storage::is_corruption(&error), "{error:#}");
        let layout = refresh_history_layout(data, id, TranscriptLayout::default()).unwrap();
        let error = read_history_page(data, id, &layout, None, 1).unwrap_err();
        assert!(binary_storage::is_corruption(&error), "{error:#}");
        let error = update_message(data, id, &replacement).unwrap_err();
        assert!(binary_storage::is_corruption(&error), "{error:#}");
        assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
    }
}

#[test]
fn legacy_nested_storage_key_does_not_change_invalid_row_recovery() {
    let malformed = r#"{"type":"message","blocks":[{"binaryStorage":null}], "id":"old",}"#;
    let error = binary_storage::read::<MessageRecord>(malformed).unwrap_err();
    assert!(!binary_storage::is_corruption(&error));
}

#[test]
fn restore_pages_account_for_repeated_decoded_payloads() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "page-bytes";
    fs::create_dir(base_dir(data)).unwrap();
    let image = "a".repeat(1024 * 1024);
    let paths = ["data", "data", "data", "data", "data"];
    let mut lines = String::new();
    for message_index in 0..2 {
        let blocks = paths
            .iter()
            .map(|_| json!({"type": "image", "data": null}))
            .collect::<Vec<_>>();
        let refs = paths
            .iter()
            .enumerate()
            .map(|(index, key)| json!({"image": 0, "path": ["blocks", index, key]}))
            .collect::<Vec<_>>();
        let row = json!({
            "type": "message", "id": format!("m{message_index}"), "role": "tool",
            "createdAt": CREATED, "blocks": blocks,
            "binaryStorage": {"version": 1, "data": [&image], "refs": refs, "texts": []},
        });
        lines.push_str(&row.to_string());
        lines.push('\n');
    }
    fs::write(transcript_path(data, id).unwrap(), lines).unwrap();
    let layout = refresh_history_layout(data, id, TranscriptLayout::default()).unwrap();
    let scope = RestoreScope::default();
    let first = read_restore_page(data, id, &layout, None, &scope)
        .unwrap()
        .unwrap();
    assert_eq!(first.messages.len(), 1);
    assert_eq!(first.messages[0].blocks[4]["data"], image);
    let second = read_restore_page(data, id, &layout, first.next_cursor.as_ref(), &scope)
        .unwrap()
        .unwrap();
    assert_eq!(second.messages.len(), 1);
    assert_eq!(second.messages[0].id, "m1");
    assert!(second.next_cursor.is_none());
}

#[test]
fn rust_encoder_round_trips_the_javascript_fixtures() {
    for fixture in [GOLDEN, NESTED] {
        let (original, _) = goldens(fixture);
        let encoded = binary_storage::encode(original.clone()).unwrap();
        assert_eq!(encoded["binaryStorage"]["data"], json!(["A/B="]));
        assert_eq!(encoded.to_string().matches("A/B=").count(), 1);
        assert_eq!(binary_storage::decode(encoded).unwrap(), original);
    }
}

#[test]
fn first_mutation_converts_legacy_transcripts_and_keeps_interrupted_bytes() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "convert";
    fs::create_dir(base_dir(data)).unwrap();
    let path = transcript_path(data, id).unwrap();
    let (original, _) = tool_row();
    let header = json!({"type": "session", "schema": 1, "sessionId": id, "createdAt": CREATED});
    let following = br#"{"type":"message","id":"interrupted","blocks":[{"type":"text","text":""#;
    let interrupted = [following.as_slice(), &[0xe2, 0x82]].concat();
    let untouched = format!("{header}\n{original}\n").into_bytes();
    fs::write(&path, [untouched, interrupted.clone()].concat()).unwrap();
    let starting = read_transcript(data, id).unwrap();
    assert_eq!(starting[0].blocks, original["blocks"]);
    assert!(fs::read(&path).unwrap().ends_with(&interrupted));

    let mut next = starting[0].clone();
    next.id = "next".into();
    append_message(data, id, CREATED, &next).unwrap();
    let bytes = fs::read(&path).unwrap();
    let lines: Vec<_> = bytes.split(|byte| *byte == b'\n').collect();
    let new_header: Value = serde_json::from_slice(lines[0]).unwrap();
    assert_eq!(new_header["schema"], 2);
    assert_eq!(new_header["createdAt"], CREATED);
    for line in [lines[1], lines[3]] {
        assert_eq!(String::from_utf8_lossy(line).matches("A/B=").count(), 1);
    }
    assert_eq!(lines[2], &interrupted);
    let restored = read_transcript(data, id).unwrap();
    assert_eq!(restored[0].blocks, original["blocks"]);
    assert_eq!(restored[1].blocks, original["blocks"]);

    next.id = "tool-image".into();
    next.meta = Some(json!({"status": "complete"}));
    assert!(update_message(data, id, &next).unwrap());
    let updated = fs::read(&path).unwrap();
    assert_eq!(
        updated.split(|byte| *byte == b'\n').nth(2),
        Some(interrupted.as_slice())
    );
    assert_eq!(read_transcript(data, id).unwrap()[0].meta, next.meta);
}

#[test]
fn same_length_corruption_invalidates_the_append_proof() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "changed";
    let path = transcript_path(data, id).unwrap();
    let (original, _) = tool_row();
    let mut record: MessageRecord = serde_json::from_value(original).unwrap();
    append_message(data, id, CREATED, &record).unwrap();
    let verified = binary_integrity::scan_count(&path);
    record.id = "second".into();
    append_message(data, id, CREATED, &record).unwrap();
    assert_eq!(binary_integrity::scan_count(&path), verified);
    let raw = fs::read_to_string(&path).unwrap();
    let corrupt = raw.replacen("\"version\":1", "\"version\":9", 1);
    assert_ne!(raw, corrupt);
    assert_eq!(raw.len(), corrupt.len());
    fs::write(&path, &corrupt).unwrap();

    record.id = "third".into();
    for result in [
        append_message(data, id, CREATED, &record),
        write_transcript(data, id, CREATED, &[record.clone()]),
        update_message(data, id, &record).map(|_| ()),
    ] {
        let failure = result.unwrap_err();
        assert!(binary_storage::is_corruption(&failure), "{failure:#}");
        assert_eq!(fs::read_to_string(&path).unwrap(), corrupt);
    }
}

#[test]
fn writing_revisions_and_inflight_checkpoints_encodes_images_once() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let id = "side-files";
    let (original, _) = tool_row();
    let record: MessageRecord = serde_json::from_value(original.clone()).unwrap();
    let revision = RevisionRecord {
        root_user_id: "root".into(),
        revision_index: 1,
        created_at: CREATED.into(),
        messages: vec![record.clone()],
        turns: HashMap::new(),
    };
    fs::create_dir(base_dir(data)).unwrap();
    let archive = revisions_path(data, id).unwrap();
    fs::write(
        &archive,
        tagged_value("revision", serde_json::to_value(&revision).unwrap()).unwrap() + "\n",
    )
    .unwrap();
    let mut second = revision.clone();
    second.revision_index = 2;
    append_revision(data, id, &second).unwrap();
    let raw = fs::read_to_string(&archive).unwrap();
    assert_eq!(raw.lines().next(), Some(STORAGE_HEADER));
    assert_eq!(raw.matches("A/B=").count(), 2);
    for index in [1, 2] {
        let Some(RevisionPayload::Stored(restored)) =
            read_revision(data, id, "root", index).unwrap()
        else {
            panic!("archived revision not restored");
        };
        assert_eq!(restored.messages[0].blocks, original["blocks"]);
    }

    let inflight = InflightRecord {
        schema: INFLIGHT_SCHEMA,
        session_id: id.into(),
        turn_id: None,
        saved_at: CREATED.into(),
        message: record,
    };
    write_inflight(data, id, &inflight).unwrap();
    let text = fs::read_to_string(inflight_path(data, id).unwrap()).unwrap();
    assert_eq!(text.matches("A/B=").count(), 1);
    assert_eq!(
        read_inflight(data, id).unwrap().unwrap().message.blocks,
        original["blocks"]
    );
}
