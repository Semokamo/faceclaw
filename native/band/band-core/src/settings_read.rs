//! A read-only look at the band's own settings, for power diagnostics: the settings that bear
//! on power (`stream_in_standby`, `keep-alive`, the standby and radio ones) found by name, since
//! their ids differ between firmwares, and their values read.
//!
//! It never writes. Every request is a count, a describe or a read (`SettingReq` field 2 = 0),
//! on the settings service Rokid Lumen's `model_capture.rs` uses (channel 0x8001, arm 14); one
//! of the band's settings, `settings-reset`, wipes them all, so nothing here may ever send a
//! write. [crate::session::BandSession] sends the requests and hands it the answers.

use std::collections::VecDeque;

use crate::proto::{ProtoFields, field_bytes, field_int};

/// The settings service.
pub const SETTINGS_CHANNEL: u16 = 0x8001;
/// The settings request's oneof arm, and its three requests inside it.
const SETTINGS_ARM: u32 = 14;
const COUNT_REQUEST: u32 = 1;
const DESCRIBE_REQUEST: u32 = 2;
const VALUE_REQUEST: u32 = 3;
/// `SettingReq` field 2: 0 reads, 1 would write. Only reads are ever sent.
const READ: u64 = 0;
/// The request's own field 1 (always 2 in the band's client).
const REQUEST_VERSION: u64 = 2;
/// In a describe answer: the name (3) and the id (4).
const DESCRIBE_NAME: u32 = 3;
const DESCRIBE_ID: u32 = 4;
/// In a value answer: id (1), write flag (2), status (3); the value is in a later field.
const VALUE_STATUS: u32 = 3;
const VALUE_FIRST_FIELD: u32 = 4;
/// RPC answer status 1 = done.
const RPC_OK: u64 = 1;
/// How long one answer may take; one that doesn't come is skipped.
const ANSWER_TIMEOUT: f64 = 2.0;
/// A count above this isn't believed.
const MAX_SETTINGS: u64 = 512;
/// Request ids far from the session's own and Lumen-style capture ids.
const FIRST_ID: u64 = 0x2000_0000;

/// The settings that bear on power, by the names the firmware reports (kinesis issue 11).
pub const POWER_SETTINGS: [&str; 18] = [
    "stream_in_standby",
    "keep-alive",
    "auto-standby-timeout-secs",
    "standby-gesture",
    "wake-gesture",
    "middle-wake-enabled",
    "auto-off-btd",
    "le-power-control",
    "le-tx-max-power-level",
    "le-tx-init-power-level",
    "battery_update",
    "battery_is_multicast",
    "quat_stream_mode",
    "quat_stream_frequency",
    "positron-telemetry",
    "inf_downsample",
    "led_on_gestures",
    "haptics",
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Op {
    Count,
    Describe(u64),
    Value(u64, String),
}

#[derive(Debug, Clone)]
struct Pending {
    id: u64,
    op: Op,
    deadline: f64,
}

/// One pass over the band's settings: count, describe each, read the power ones.
#[derive(Debug, Default)]
pub struct SettingsReader {
    queue: VecDeque<Op>,
    pending: Option<Pending>,
    next_id: u64,
    lines: Vec<String>,
    running: bool,
}

impl SettingsReader {
    /// Start a pass (nothing if one runs).
    pub fn start(&mut self) {
        if self.running {
            return;
        }
        self.running = true;
        self.next_id = self.next_id.max(FIRST_ID);
        self.queue.clear();
        self.queue.push_back(Op::Count);
    }

    pub fn running(&self) -> bool {
        self.running
    }

    /// The next request's body (without the channel), if one is due now.
    pub fn next(&mut self, time: f64) -> Option<Vec<u8>> {
        if let Some(pending) = &self.pending {
            if time < pending.deadline {
                return None;
            }
            let op = pending.op.clone();
            self.pending = None;
            if let Op::Value(_, name) = op {
                self.lines.push(format!("band setting {name}: no answer"));
            } else if op == Op::Count {
                self.finish("band settings: the band didn't answer the count");
                return None;
            }
        }
        let Some(op) = self.queue.pop_front() else {
            if self.running {
                self.finish("band settings: read");
            }
            return None;
        };
        self.next_id += 1;
        let id = self.next_id;
        let body = match &op {
            Op::Count => field_bytes(COUNT_REQUEST, &field_int(1, REQUEST_VERSION)),
            Op::Describe(setting) => field_bytes(
                DESCRIBE_REQUEST,
                &[field_int(1, REQUEST_VERSION), field_int(2, *setting)].concat(),
            ),
            Op::Value(setting, _) => {
                field_bytes(VALUE_REQUEST, &[field_int(1, *setting), field_int(2, READ)].concat())
            }
        };
        self.pending = Some(Pending { id, op, deadline: time + ANSWER_TIMEOUT });
        Some([field_int(1, id), field_bytes(SETTINGS_ARM, &body)].concat())
    }

    /// An answer on `channel`: true when it was this reader's (it is used up then).
    pub fn receive(&mut self, channel: u16, payload: &[u8]) -> bool {
        let Some(pending) = self.pending.clone() else {
            return false;
        };
        // Newer firmware answers on 0x9c01 (extra bits 0x1c00) and the direction bit varies:
        // the low byte names the service.
        if channel & 0xff != SETTINGS_CHANNEL & 0xff {
            return false;
        }
        let Ok(fields) = ProtoFields::parse(payload) else {
            return false;
        };
        if fields.integer(1).ok() != Some(pending.id) {
            return false;
        }
        self.pending = None;
        let answer = (fields.integer(2).ok() == Some(RPC_OK))
            .then(|| fields.bytes(SETTINGS_ARM).ok().and_then(|arm| ProtoFields::parse(arm).ok()))
            .flatten();
        match pending.op {
            Op::Count => {
                let count = answer
                    .and_then(|arm| ProtoFields::parse(arm.bytes(COUNT_REQUEST).ok()?).ok())
                    .and_then(|count| count.integer(1).ok())
                    .filter(|count| (1..=MAX_SETTINGS).contains(count));
                match count {
                    Some(count) => {
                        self.lines.push(format!("band settings: {count}"));
                        self.queue.extend((1..=count).map(Op::Describe));
                    }
                    None => self.finish("band settings: the band refused the count"),
                }
            }
            Op::Describe(setting) => {
                let info = answer.and_then(|arm| ProtoFields::parse(arm.bytes(DESCRIBE_REQUEST).ok()?).ok());
                if let Some(info) = info
                    && info.integer(DESCRIBE_ID).ok() == Some(setting)
                    && let Some(name) = info.text(DESCRIBE_NAME)
                    && POWER_SETTINGS.contains(&name.as_str())
                {
                    // Values after the names, so a short pass still names them all.
                    self.queue.push_back(Op::Value(setting, name));
                }
            }
            Op::Value(setting, name) => {
                let value = answer
                    .and_then(|arm| ProtoFields::parse(arm.bytes(VALUE_REQUEST).ok()?).ok())
                    .filter(|value| value.integer(VALUE_STATUS).unwrap_or(0) == 0);
                self.lines.push(match value {
                    Some(value) => format!("band setting {name} (#{setting}) = {}", shown_value(&value)),
                    None => format!("band setting {name} (#{setting}): refused"),
                });
            }
        }
        true
    }

    /// The band turned the settings service down.
    pub fn reject(&mut self) {
        if self.running {
            self.finish("band settings: the band refused the settings service");
        }
    }

    /// The lines found since the last call.
    pub fn take_lines(&mut self) -> Vec<String> {
        std::mem::take(&mut self.lines)
    }

    fn finish(&mut self, line: &str) {
        self.lines.push(line.to_owned());
        self.running = false;
        self.pending = None;
        self.queue.clear();
    }
}

/// A setting's value: the first typed field's own field 1 (`{1=0}` → `0`), else what it holds.
fn shown_value(answer: &ProtoFields) -> String {
    for (field, bytes) in answer.byte_fields() {
        if field < VALUE_FIRST_FIELD {
            continue;
        }
        return match ProtoFields::parse(bytes) {
            Ok(inner) if inner.contains(1) && let Ok(value) = inner.integer(1) => value.to_string(),
            Ok(inner) if let Some(text) = inner.text(1) => text,
            Ok(inner) => format!("{{{}}}", inner.describe_nested(1)),
            Err(_) => format!("{} bytes", bytes.len()),
        };
    }
    // A value of 0 may be sent as an empty message (no byte field at all).
    answer.describe_nested(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(id: u64, arm: Vec<u8>) -> Vec<u8> {
        [field_int(1, id), field_int(2, RPC_OK), field_bytes(SETTINGS_ARM, &arm)].concat()
    }

    #[test]
    fn reads_the_power_settings_by_name_and_never_writes() {
        let mut reader = SettingsReader::default();
        reader.start();
        let count = reader.next(0.0).unwrap();
        let id = ProtoFields::parse(&count).unwrap().integer(1).unwrap();
        assert!(reader.receive(0x9c01, &reply(id, field_bytes(1, &field_int(1, 2)))));
        // Setting 1 is something else, setting 2 is stream_in_standby.
        for (setting, name) in [(1u64, "settings-reset"), (2, "stream_in_standby")] {
            let body = reader.next(0.1).unwrap();
            let id = ProtoFields::parse(&body).unwrap().integer(1).unwrap();
            let info = [field_bytes(DESCRIBE_NAME, name.as_bytes()), field_int(DESCRIBE_ID, setting)].concat();
            assert!(reader.receive(0x8001, &reply(id, field_bytes(2, &info))));
        }
        let read = reader.next(0.2).unwrap();
        let fields = ProtoFields::parse(&read).unwrap();
        let request = ProtoFields::parse(ProtoFields::parse(fields.bytes(SETTINGS_ARM).unwrap()).unwrap().bytes(3).unwrap()).unwrap();
        assert_eq!(request.integer(1).unwrap(), 2);
        assert_eq!(request.integer(2).unwrap(), READ, "a read, never a write");
        let id = fields.integer(1).unwrap();
        let value = [field_int(1, 2), field_int(2, 0), field_int(3, 0), field_bytes(8, &field_int(1, 0))].concat();
        assert!(reader.receive(0x8001, &reply(id, field_bytes(3, &value))));
        assert!(reader.next(0.3).is_none());
        assert!(!reader.running());
        assert_eq!(
            reader.take_lines(),
            vec!["band settings: 2", "band setting stream_in_standby (#2) = 0", "band settings: read"]
        );
    }

    #[test]
    fn a_missing_answer_is_skipped() {
        let mut reader = SettingsReader::default();
        reader.start();
        assert!(reader.next(0.0).is_some());
        assert!(reader.next(1.0).is_none(), "waits for the answer");
        assert!(reader.next(5.0).is_none());
        assert!(!reader.running());
        assert!(!reader.receive(0x8001, &reply(FIRST_ID + 1, Vec::new())), "a late answer is ignored");
    }
}
