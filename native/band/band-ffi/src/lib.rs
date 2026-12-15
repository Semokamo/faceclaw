//! A small C interface to `band-core` for the iPhone app.
//!
//! The app owns the Bluetooth channel; this side owns the protocol. Every call
//! takes the time in seconds (monotonic) and returns a JSON string the caller
//! frees with `band_string_free`:
//!
//! `{"out": "<base64 bytes to write to the band>", "events": [...], "end": null | "<why the link is over>"}`
//!
//! Events: `{"t":"connected"}`, `{"t":"gesture","name":"swipe up"}`,
//! `{"t":"battery","level":80,"charging":false}`, `{"t":"written","index":3,"symbol":"d","letters":[26 floats]}`,
//! `{"t":"writing","on":true}`.
//!
//! Claiming (`band_link_new_claim`, a band in pairing mode): `{"t":"claim-stage","stage":"…"}`,
//! `{"t":"claim-http","kind":"pair_request"|"pair",…}` (the caller asks Meta's ownership service
//! and answers with `band_link_claim_reply`), `{"t":"claim-pending","key":"<base64>"}` (store it
//! before writing that step's bytes: the band may commit without confirming), then
//! `{"t":"claimed","key":"<base64>"}` and the link goes on as an owned one.
//!
//! The timing rules (battery every 5 s, a stream query after 2 s of quiet, giving up after
//! 8 s of silence once live) follow air-gesturesd's link loop.

use std::ffi::{CStr, CString, c_char};

use band_core::BandError;
use band_core::ceremony::{CeremonyHttpRequest, OwnershipCeremony};
use band_core::controls::pinch::{from_forearm, roll_or, to_forearm, up_in_band};
use band_core::events::Event;
use band_core::gestures::{GestureRouter, Recognized, Swipe, Tap};
use band_core::handwriting::symbol;
use band_core::identity::EnrollmentIdentity;
use band_core::proto::field_int;
use band_core::session::{BandSession, Traffic};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

const STARTUP_TIMEOUT: f64 = 30.0;
/// Claiming waits on Meta's service twice as well as on the band: each wait gets this long.
const CLAIM_TIMEOUT: f64 = 60.0;
/// Battery query period: each query wakes the band's radio. A minute is plenty for a level
/// that moves a percent in minutes (Rokid Lumen asks as often); in standby, five.
const BATTERY_EVERY: f64 = 60.0;
const BATTERY_EVERY_STANDBY: f64 = 300.0;
/// Quiet before a stream-state query (a keep-alive). With gyro and orientation streaming,
/// two seconds of silence is unusual; gestures alone are sparse, so it waits longer then
/// (Lumen: 30 s), and the stall limit grows to outlast two unanswered queries.
const QUIET_QUERY: f64 = 2.0;
const QUIET_QUERY_GESTURES_ONLY: f64 = 30.0;
const STALL_LIVE: f64 = 8.0;
const STALL_LIVE_GESTURES_ONLY: f64 = 75.0;
/// How often the power log reports what the band sent.
const POWER_LOG_EVERY: f64 = 60.0;
const STALL_BEFORE_INPUT: f64 = 50.0;
const STOP_WAIT: f64 = 3.0;
/// `ConfigReq.deviceState` (field 6): 1 standby, 2 active.
const DEVICE_STATE_FIELD: u32 = 6;
const DEVICE_STATE_STANDBY: u64 = 1;
const DEVICE_STATE_ACTIVE: u64 = 2;
/// Seconds of no stream data in standby after which new data counts as the band waking.
const STANDBY_QUIET: f64 = 5.0;
/// Pointer mode (the Canvas app): gyro samples this far apart (µs) or more break the integral.
const POINTER_MAX_GAP_US: u64 = 50_000;
/// Raw gyro counts to degrees per second (the dial's observed scale, band-core/src/dial.rs).
const GYRO_DEGREES_PER_COUNT: f64 = 0.07;
/// While the pen is up and the hand still (every axis within this many counts of its bias),
/// the bias follows the readings, so a resting hand doesn't drift the cursor.
const POINTER_STILL_COUNTS: f64 = 45.0;
/// Seconds over which the bias catches up with a still hand.
const POINTER_BIAS_SECONDS: f64 = 2.0;

/// Pointer mode: with no movement for this long (seconds), motion is asked for again.
const POINTER_RESEND_SECONDS: f64 = 2.0;

/// Pointer mode: hand rotation (bias-corrected, in degrees) and pen up/down (a held index
/// pinch, the dial's engagement) reported to the phone, for drawing with the hand.
#[derive(Default)]
struct Pointer {
    on: bool,
    bias: [f64; 3],
    last_us: Option<u64>,
    /// Rotation not yet reported (sent once per feed).
    pending: [f64; 3],
    pen: bool,
    /// When movement last arrived, or motion was last asked for (None: not yet waiting).
    heard_at: Option<f64>,
    /// How the forearm is twisted now (degrees, from the band's orientation), and how it was
    /// when pointing began: movement is turned back to that twist, so twisting the arm doesn't
    /// swap up/down with left/right.
    roll: Option<f64>,
    roll_start: Option<f64>,
}

impl Pointer {
    fn sample(&mut self, timestamp: u64, gyro: [f64; 3]) {
        let previous = self.last_us.replace(timestamp);
        let Some(previous) = previous.filter(|&at| timestamp > at && timestamp - at <= POINTER_MAX_GAP_US) else {
            return;
        };
        let dt = (timestamp - previous) as f64 / 1e6;
        if !self.pen && (0..3).all(|i| (gyro[i] - self.bias[i]).abs() < POINTER_STILL_COUNTS) {
            let k = 1.0 - (-dt / POINTER_BIAS_SECONDS).exp();
            for (bias, value) in self.bias.iter_mut().zip(gyro) {
                *bias += (value - *bias) * k;
            }
        }
        let step: [f64; 3] = std::array::from_fn(|i| (gyro[i] - self.bias[i]) * GYRO_DEGREES_PER_COUNT * dt);
        let step = match (self.roll, self.roll_start) {
            (Some(roll), Some(start)) => from_forearm(to_forearm(step, roll), start),
            _ => step,
        };
        for i in 0..3 {
            self.pending[i] += step[i];
        }
    }

    /// The band's orientation (w, x, y, z): the forearm's twist, the first one kept as the start.
    fn orientation(&mut self, q: [f32; 4]) {
        let roll = roll_or(up_in_band(q), self.roll.unwrap_or(0.0));
        self.roll = Some(roll);
        self.roll_start.get_or_insert(roll);
    }

    fn flush(&mut self, step: &mut Step) {
        if self.pending.iter().any(|&d| d != 0.0) {
            step.events.push(json!({"t": "move", "d": self.pending.to_vec()}));
            self.pending = [0.0; 3];
        }
    }
}

/// Pinch-and-twist (the dial): while on, motion streams and a held index pinch turned at the
/// wrist reports `dial` events (degrees). An index hold then waits for the release, and is
/// reported only when the pinch didn't turn, so twisting never also opens the hold's menu.
#[derive(Default)]
struct Twist {
    on: bool,
    /// The router saw an index hold in this pinch; reported at the release unless it turned.
    hold_pending: bool,
    /// How far (degrees, either way) this index pinch has turned the dial.
    turned: f64,
    /// Turning not yet reported: a pinch is a hold until it turns `TWIST_HOLD_TOLERANCE_DEG`
    /// one way, and only then do its turns (this one included) go out as the dial.
    held: f64,
    /// This pinch turned past the tolerance: it is the dial, not a hold.
    twisting: bool,
}

/// Turning less than this (net, one way) in a pinch is the wrist's drift while holding, not a
/// twist: the hold still counts and nothing turns. The system menu's hold wins a close call.
/// Shared with nothing; the dial's own step size is in neural-band.ios.ts.
const TWIST_HOLD_TOLERANCE_DEG: f64 = 15.0;

pub struct Link {
    session: BandSession,
    router: GestureRouter,
    start: f64,
    deadline: f64,
    live: bool,
    last_read: f64,
    last_query: f64,
    last_input: Option<f64>,
    next_battery: f64,
    /// Set once a stop was sent: (give up at, why).
    stopping: Option<(f64, String)>,
    /// Asked into standby (`set_standby`): the band goes quiet, so silence doesn't end the link.
    standby: bool,
    /// In standby: when stream data last arrived (or standby began). Data after
    /// `STANDBY_QUIET` of none means the band woke itself (its middle double tap).
    standby_last_data: f64,
    ended: Option<String>,
    /// Bytes written to and read from the band since the link opened, for the power log.
    bytes_out: usize,
    bytes_in: usize,
    /// The power log's last report: when, and the counts then (bytes in, out, traffic).
    power_logged: (f64, usize, usize, Traffic),
    /// Battery readings while not charging: the first, for a discharge rate (level, time).
    battery_start: Option<(u64, f64)>,
    battery_latest: Option<(u64, f64)>,
    settings_read: bool,
    pointer: Pointer,
    twist: Twist,
    /// With the twist on, whether an index hold waits for its release (to tell it from a
    /// twist). Only where a twist does something (`set_hold_waits`); elsewhere it goes at once.
    hold_waits: bool,
}

/// A claim reply's step, the server's signature, its receipt and the band's key (if it gave one).
type ClaimReply = (String, Vec<u8>, String, Option<Vec<u8>>);

/// An owner key as the app stores it: the 32-byte private key, then the band's 65-byte key if known.
fn owner_key_bytes(identity: &EnrollmentIdentity) -> Vec<u8> {
    let mut key = identity.private_bytes().to_vec();
    if let Some(band) = identity.band_key_x963() {
        key.extend(band);
    }
    key
}

#[derive(Default)]
struct Step {
    out: Vec<u8>,
    events: Vec<Value>,
    end: Option<String>,
}

impl Step {
    fn json(self) -> String {
        json!({
            "out": STANDARD.encode(&self.out),
            "events": self.events,
            "end": self.end,
        })
        .to_string()
    }
}

fn describe(error: &BandError) -> String {
    match error {
        BandError::IdentityMismatch { code, message } => {
            format!("the band didn't accept this owner key (0x{code:x}): {message}")
        }
        BandError::OwnershipRejected { code, message } => {
            format!("the band refused (0x{code:x}): {message}")
        }
        BandError::Protocol(message) | BandError::Busy(message) => message.clone(),
    }
}

fn gesture_name(gesture: Recognized) -> String {
    match gesture {
        Recognized::Swipe(direction) => format!(
            "swipe {}",
            match direction {
                Swipe::Left => "left",
                Swipe::Right => "right",
                Swipe::Up => "up",
                Swipe::Down => "down",
            }
        ),
        Recognized::Tap(tap) => {
            let action = match tap {
                Tap::IndexTap | Tap::MiddleTap => "tap",
                Tap::IndexDoubleTap | Tap::MiddleDoubleTap => "double tap",
                Tap::IndexHold | Tap::MiddleHold => "hold",
            };
            format!("{} {action}", tap.finger())
        }
    }
}

impl Link {
    /// `owner_key`: the 32-byte private key, optionally followed by the band's 65-byte key.
    pub fn new(owner_key: &[u8], scheme_guess: usize, now: f64) -> Result<Self, String> {
        let identity = match owner_key.len() {
            32 => EnrollmentIdentity::from_bytes(owner_key, None),
            97 => EnrollmentIdentity::from_bytes(&owner_key[..32], Some(&owner_key[32..])),
            n => return Err(format!("the owner key should be 32 or 97 bytes, not {n}")),
        }
        .map_err(|error| describe(&error))?;
        Ok(Self::with_session(BandSession::new(Some(identity), None, false).with_scheme_guess(scheme_guess), now))
    }

    /// Claim a band in pairing mode for a fresh owner key (Meta's ownership service signs it over).
    pub fn new_claim(now: f64) -> Self {
        let mut link = Self::with_session(BandSession::new(None, Some(OwnershipCeremony::default()), false), now);
        link.deadline = now + CLAIM_TIMEOUT;
        link
    }

    fn with_session(session: BandSession, now: f64) -> Self {
        let mut link = Self {
            session,
            router: GestureRouter::default(),
            start: now,
            deadline: now + STARTUP_TIMEOUT,
            live: false,
            last_read: now,
            last_query: now,
            last_input: None,
            standby: false,
            standby_last_data: now,
            next_battery: now,
            stopping: None,
            ended: None,
            bytes_out: 0,
            bytes_in: 0,
            power_logged: (now, 0, 0, Traffic::default()),
            battery_start: None,
            battery_latest: None,
            settings_read: false,
            pointer: Pointer::default(),
            twist: Twist::default(),
            hold_waits: true,
        };
        // Nothing here reads gyro or orientation (no dial, no air mouse on iOS): gestures and
        // the handwriting model only. In standby they come back on, so the band's silent
        // wake shows up as their samples resuming (see `set_standby`).
        let _ = link.session.set_motion(false);
        link
    }

    /// Meta's answer to a `claim-http` event, as JSON: `{"kind":"pair_request","signature":b64,
    /// "receipt":"…"}` or `{"kind":"pair","signature":b64,"receipt":"…","device_key":b64|null}`.
    pub fn claim_reply(&mut self, reply: &str, now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_some() {
            step.end = self.ended.clone();
            return self.done(step);
        }
        let parsed: Option<ClaimReply> = serde_json::from_str::<Value>(reply).ok().and_then(|value| {
            let bytes = |name: &str| value[name].as_str().and_then(|text| STANDARD.decode(text).ok());
            Some((value["kind"].as_str()?.to_owned(), bytes("signature")?, value["receipt"].as_str()?.to_owned(), bytes("device_key")))
        });
        let Some((kind, signature, receipt, device_key)) = parsed else {
            self.finish(&mut step, "the claim service's answer couldn't be read".into());
            return self.done(step);
        };
        self.deadline = now + CLAIM_TIMEOUT;
        let result = match kind.as_str() {
            "pair_request" => self.session.ceremony_pair_request_completed(&signature, &receipt),
            "pair" => self.session.ceremony_pair_completed(&signature, &receipt, device_key.as_deref()),
            _ => {
                self.finish(&mut step, format!("unknown claim step {kind}"));
                return self.done(step);
            }
        };
        match result {
            Ok(bytes) => {
                if let Some(pending) = self.session.pending_identity() {
                    step.events.push(json!({"t": "claim-pending", "key": STANDARD.encode(owner_key_bytes(&pending))}));
                }
                step.out = bytes;
            }
            Err(error) => self.fail(&mut step, error),
        }
        self.done(step)
    }

    fn done(&mut self, step: Step) -> String {
        self.bytes_out += step.out.len();
        step.json()
    }

    fn finish(&mut self, step: &mut Step, why: String) {
        self.ended = Some(why.clone());
        step.end = Some(why);
    }

    fn fail(&mut self, step: &mut Step, error: BandError) {
        self.finish(step, describe(&error));
    }

    fn begin_stop(&mut self, step: &mut Step, now: f64, why: &str) {
        match self.session.stop() {
            Ok(bytes) if !bytes.is_empty() => {
                step.out.extend(bytes);
                self.stopping = Some((now + STOP_WAIT, why.to_owned()));
            }
            _ => self.finish(step, why.to_owned()),
        }
    }

    fn report(&mut self, step: &mut Step, event: Event, now: f64) {
        match event {
            Event::Connected => {
                if !self.settings_read {
                    // Once a link: what the band's own power settings are (read only).
                    self.settings_read = true;
                    self.session.read_settings();
                }
                self.live = true;
                self.deadline = f64::INFINITY;
                self.last_input = Some(now);
                step.events.push(json!({"t": "connected"}));
            }
            Event::DataSeen => {
                self.last_input = Some(now);
                if self.standby {
                    let quiet = now - self.standby_last_data;
                    self.standby_last_data = now;
                    if quiet >= STANDBY_QUIET {
                        self.standby = false;
                        if let Ok(bytes) = self.session.set_motion(self.motion_wanted()) {
                            step.out.extend(bytes);
                        }
                        step.events.push(json!({"t": "band-woke", "quiet": quiet}));
                    }
                }
            }
            Event::Heartbeat => self.last_input = Some(now),
            Event::CeremonyStage(stage) => step.events.push(json!({"t": "claim-stage", "stage": stage})),
            Event::CeremonyHttp(request) => {
                // Meta's service answers in seconds; the band waits meanwhile.
                self.deadline = now + CLAIM_TIMEOUT;
                self.last_input = Some(now);
                step.events.push(match request {
                    CeremonyHttpRequest::PairRequest(request) => json!({
                        "t": "claim-http",
                        "kind": "pair_request",
                        "device_cert": STANDARD.encode(&request.identity.device_certificate),
                        "serial": request.identity.serial,
                        "secondary_cert": STANDARD.encode(&request.identity.secondary_certificate),
                        "nonce": STANDARD.encode(&request.nonce),
                        "app_public_key": STANDARD.encode(&request.app_public_key),
                    }),
                    CeremonyHttpRequest::Pair(pair) => json!({
                        "t": "claim-http",
                        "kind": "pair",
                        "receipt": pair.receipt,
                        "signature": STANDARD.encode(&pair.signature),
                    }),
                });
            }
            Event::CeremonyCompleted(identity) => {
                step.events.push(json!({"t": "claimed", "key": STANDARD.encode(owner_key_bytes(&identity))}));
            }
            Event::Orientation(q) if self.pointer.on => self.pointer.orientation(q),
            Event::Motion { timestamp_us, gyro } if self.pointer.on => {
                self.pointer.heard_at = Some(now);
                self.pointer.sample(timestamp_us, gyro);
            }
            Event::DialState(down) if self.pointer.on && down != self.pointer.pen => {
                // Movement up to now belongs to the old pen state.
                self.pointer.flush(step);
                self.pointer.pen = down;
                step.events.push(json!({"t": "pen", "down": down}));
            }
            Event::DialTurn(delta) if self.twist.on && !self.pointer.on => {
                self.twist.turned += delta.abs();
                if self.twist.twisting {
                    step.events.push(json!({"t": "dial", "d": delta}));
                } else {
                    self.twist.held += delta;
                    if self.twist.held.abs() >= TWIST_HOLD_TOLERANCE_DEG {
                        self.twist.twisting = true;
                        step.events.push(json!({"t": "dial", "d": self.twist.held}));
                        self.twist.held = 0.0;
                    }
                }
            }
            Event::Gesture(message) => {
                let index = message.finger == "index" && !message.synthetic;
                let pressed = message.action == "press" || message.derived_action == "buttonPress";
                let released = message.action == "release"
                    || message.derived_action == "buttonRelease"
                    || message.derived_action == "buttonHoldRelease";
                if self.twist.on && index && pressed {
                    self.twist.turned = 0.0;
                    self.twist.held = 0.0;
                    self.twist.twisting = false;
                    self.twist.hold_pending = false;
                }
                // A held pinch that didn't turn is the hold: reported before the release's own
                // events, so the app sees the hold and then its end.
                if self.twist.on && index && released {
                    if self.twist.hold_pending && !self.twist.twisting {
                        step.events.push(json!({"t": "gesture", "name": gesture_name(Recognized::Tap(Tap::IndexHold))}));
                    }
                    self.twist.hold_pending = false;
                    self.twist.turned = 0.0;
                    self.twist.held = 0.0;
                    self.twist.twisting = false;
                }
                if let Some(gesture) = self.router.gesture(&message, now) {
                    if self.twist.on && self.hold_waits && !self.pointer.on && matches!(gesture, Recognized::Tap(Tap::IndexHold)) {
                        // Wait for the release: a turned pinch was the dial, not a hold.
                        self.twist.hold_pending = true;
                    } else {
                        step.events.push(json!({"t": "gesture", "name": gesture_name(gesture)}));
                    }
                }
            }
            Event::BatteryStatus(status) => {
                if let Some(status) = &status {
                    let level = u64::from(status.level);
                    if status.charging != Some(false) {
                        self.battery_start = None;
                        self.battery_latest = None;
                    } else {
                        self.battery_start.get_or_insert((level, now));
                        self.battery_latest = Some((level, now));
                    }
                }
                step.events.push(match status {
                    Some(status) => json!({"t": "battery", "level": status.level, "charging": status.charging}),
                    None => json!({"t": "battery", "level": null, "charging": null}),
                });
            }
            _ => {}
        }
    }

    pub fn request(&mut self) -> String {
        let mut step = Step::default();
        match self.session.request() {
            Ok(bytes) => step.out = bytes,
            Err(error) => self.fail(&mut step, error),
        }
        self.done(step)
    }

    pub fn feed(&mut self, bytes: &[u8], now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_some() {
            step.end = self.ended.clone();
            return self.done(step);
        }
        self.last_read = now;
        self.bytes_in += bytes.len();
        let result = match self.session.feed(bytes, now) {
            Ok(result) => result,
            Err(error) => {
                self.fail(&mut step, error);
                return self.done(step);
            }
        };
        step.out = result.outgoing;
        let stopping = self.stopping.is_some();
        for event in result.events {
            if !stopping {
                self.report(&mut step, event, now);
            }
        }
        if !stopping && self.pointer.on {
            self.pointer.flush(&mut step);
        }
        if !stopping {
            for written in self.session.take_written() {
                step.events.push(json!({
                    "t": "written",
                    "index": written.index,
                    "symbol": symbol(written.index),
                    "margin": written.margin,
                    "letters": written.letters.to_vec(),
                }));
            }
        }
        if let Some((_, why)) = &self.stopping
            && self.session.stop_acknowledged()
        {
            let why = why.clone();
            self.finish(&mut step, why);
        }
        self.done(step)
    }

    pub fn tick(&mut self, now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_some() {
            step.end = self.ended.clone();
            return self.done(step);
        }
        if let Some((until, why)) = &self.stopping {
            if now >= *until {
                let why = why.clone();
                self.finish(&mut step, why);
            }
            return self.done(step);
        }
        if now >= self.deadline {
            self.finish(&mut step, "the band took too long to respond".into());
            return self.done(step);
        }
        for event in self.session.tick(now) {
            self.report(&mut step, event, now);
        }
        if self.session.streams_enabled() && now >= self.next_battery {
            self.next_battery = now + if self.standby { BATTERY_EVERY_STANDBY } else { BATTERY_EVERY };
            match self.session.query_battery_status(now) {
                Ok(bytes) => step.out.extend(bytes),
                Err(error) => {
                    self.fail(&mut step, error);
                    return self.done(step);
                }
            }
        }
        match self.session.flush_settings(now) {
            Ok(bytes) => step.out.extend(bytes),
            Err(error) => {
                self.fail(&mut step, error);
                return self.done(step);
            }
        }
        for line in self.session.take_settings_lines() {
            step.events.push(json!({"t": "log", "message": line}));
        }
        if self.pointer.on && self.session.streams_enabled() && !self.standby {
            let heard = *self.pointer.heard_at.get_or_insert(now);
            if now - heard >= POINTER_RESEND_SECONDS {
                self.pointer.heard_at = Some(now);
                match self.session.resend_motion() {
                    Ok(bytes) => {
                        step.out.extend(bytes);
                        step.events.push(json!({"t": "log", "message": "pointer: no motion, asked again"}));
                    }
                    Err(error) => {
                        self.fail(&mut step, error);
                        return self.done(step);
                    }
                }
            }
        }
        let motion = self.session.motion_streaming();
        let quiet = if motion { QUIET_QUERY } else { QUIET_QUERY_GESTURES_ONLY };
        // In standby the band is left alone: a query would wake its radio for nothing.
        if self.session.streams_enabled()
            && !self.standby
            && now - self.last_read >= quiet
            && now - self.last_query >= quiet
        {
            self.last_query = now;
            match self.session.query_stream_state() {
                Ok(bytes) => step.out.extend(bytes),
                Err(error) => {
                    self.fail(&mut step, error);
                    return self.done(step);
                }
            }
        }
        let silent = now - self.last_input.unwrap_or(self.start);
        let limit = match (self.live, motion) {
            (false, _) => STALL_BEFORE_INPUT,
            (true, true) => STALL_LIVE,
            (true, false) => STALL_LIVE_GESTURES_ONLY,
        };
        if silent > limit && !self.standby {
            self.begin_stop(&mut step, now, "the band stopped responding");
        }
        if self.live && now - self.power_logged.0 >= POWER_LOG_EVERY {
            step.events.push(self.power_report(now));
        }
        self.done(step)
    }

    /// What the band sent per second since the last report, what is subscribed, the device
    /// state asked for, and the battery's discharge while not charging.
    fn power_report(&mut self, now: f64) -> Value {
        let (since, bytes_in, bytes_out, before) = self.power_logged;
        let traffic = self.session.traffic();
        let seconds = (now - since).max(1.0);
        let rate = |now: (usize, usize), then: (usize, usize)| {
            json!({
                "frames": ((now.0 - then.0) as f64 / seconds * 10.0).round() / 10.0,
                "bytes": ((now.1 - then.1) as f64 / seconds).round(),
            })
        };
        let drain = match (self.battery_start, self.battery_latest) {
            (Some((first, at)), Some((latest, latest_at))) if latest_at - at >= POWER_LOG_EVERY => {
                Some(((first as f64 - latest as f64) / ((latest_at - at) / 3600.0) * 10.0).round() / 10.0)
            }
            _ => None,
        };
        self.power_logged = (now, self.bytes_in, self.bytes_out, traffic);
        json!({
            "t": "power",
            "seconds": seconds.round(),
            "inPerSecond": ((self.bytes_in - bytes_in) as f64 / seconds).round(),
            "outPerSecond": ((self.bytes_out - bytes_out) as f64 / seconds).round(),
            "gesture": rate(traffic.gesture, before.gesture),
            "gyro": rate(traffic.gyro, before.gyro),
            "orientation": rate(traffic.orientation, before.orientation),
            "inference": rate(traffic.inference, before.inference),
            "emg": rate(traffic.emg, before.emg),
            "replies": rate(traffic.reply, before.reply),
            "other": rate(traffic.other, before.other),
            "motion": self.session.motion_streaming(),
            "writing": self.session.band_writing(),
            "standby": self.standby,
            "battery": self.battery_latest.map(|(level, _)| level),
            "drainPerHour": drain,
        })
    }

    pub fn set_writing(&mut self, on: bool) -> String {
        let mut step = Step::default();
        match self.session.set_band_handwriting(on) {
            Ok(bytes) => {
                step.out = bytes;
                step.events.push(json!({"t": "writing", "on": on}));
            }
            Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
        }
        self.done(step)
    }

    /// Pointer mode for the Canvas app: motion streams and the phone gets `move` (rotation in
    /// degrees since the last one, per axis) and `pen` (index pinch held or released) events.
    /// Off restores gestures-only (motion stays on in standby).
    pub fn set_pointer(&mut self, on: bool) -> String {
        let mut step = Step::default();
        self.pointer = Pointer { on, ..Pointer::default() };
        match self.session.set_motion(on || self.twist.on || self.standby) {
            Ok(bytes) => {
                step.out = bytes;
                step.events.push(json!({"t": "pointer", "on": on}));
            }
            Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
        }
        self.done(step)
    }

    /// Pinch-and-twist on or off (see `Twist`): motion streams while it is on.
    pub fn set_twist(&mut self, on: bool) -> String {
        let mut step = Step::default();
        self.twist = Twist { on, ..Twist::default() };
        match self.session.set_motion(self.motion_wanted()) {
            Ok(bytes) => {
                step.out = bytes;
                step.events.push(json!({"t": "twist", "on": on}));
            }
            Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
        }
        self.done(step)
    }

    /// Whether an index hold waits for its release while the twist is on: yes where a twist
    /// does something (the hub, Music), no elsewhere, so the menu opens while still held.
    pub fn set_hold_waits(&mut self, on: bool) -> String {
        self.hold_waits = on;
        self.done(Step::default())
    }

    /// Whether motion should stream: pointer mode, the dial, or standby (see `set_standby`).
    fn motion_wanted(&self) -> bool {
        self.pointer.on || self.twist.on || self.standby
    }

    /// Opt-in power saving: the band's own standby (`ConfigReq.deviceState` 1) or active (2),
    /// the setting Meta's app and Rokid Lumen send on channel 0x8006. In standby the band sends
    /// no gestures and wakes itself silently on a middle double tap, so the app wakes it again
    /// (active) when the screen comes on. The band keeps the state, and every new link asks for
    /// active (`BandSession::request_active`), so a lost link can't leave it asleep.
    pub fn set_standby(&mut self, on: bool, now: f64) -> String {
        let mut step = Step::default();
        let config = field_int(DEVICE_STATE_FIELD, if on { DEVICE_STATE_STANDBY } else { DEVICE_STATE_ACTIVE });
        match self.session.write_config(&config) {
            Ok(bytes) => {
                step.out = bytes;
                // Motion on in standby only: if the band pauses it there, its samples resuming
                // are how its silent wake (middle double tap) shows. The power log tells whether
                // it does (gyro frames per second while "standby" is true).
                match self.session.set_motion(on || self.pointer.on || self.twist.on) {
                    Ok(motion) => step.out.extend(motion),
                    Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
                }
                self.standby = on;
                self.standby_last_data = now;
                // Silence measured from now on: waking shouldn't look like a stall.
                self.last_input = Some(now);
                step.events.push(json!({"t": "standby", "on": on}));
            }
            Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
        }
        self.done(step)
    }

    pub fn stop(&mut self, now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_none() && self.stopping.is_none() {
            self.begin_stop(&mut step, now, "disconnected");
        }
        self.done(step)
    }
}

// ---- C interface ----

fn into_c(text: String) -> *mut c_char {
    CString::new(text).unwrap_or_default().into_raw()
}

/// Run one link call, turning a panic into an ended link instead of aborting the whole app (a
/// panic can't cross `extern "C"`). The step names what went wrong, so it shows on the phone.
fn guarded(call: impl FnOnce() -> String) -> String {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)) {
        Ok(text) => text,
        Err(payload) => {
            let what = payload
                .downcast_ref::<&str>()
                .map(|text| (*text).to_owned())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown".to_owned());
            let message = format!("Band link error ({what}); reconnect the band.");
            Step { out: Vec::new(), events: vec![json!({"t": "error", "message": message})], end: Some(message) }.json()
        }
    }
}

/// # Safety
/// `key` must point to `key_len` readable bytes; `error` may be null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_new(
    key: *const u8,
    key_len: usize,
    scheme_guess: u32,
    now: f64,
    error: *mut *mut c_char,
) -> *mut Link {
    let key = if key.is_null() { &[][..] } else { unsafe { std::slice::from_raw_parts(key, key_len) } };
    match Link::new(key, scheme_guess as usize, now) {
        Ok(link) => Box::into_raw(Box::new(link)),
        Err(message) => {
            if !error.is_null() {
                unsafe { *error = into_c(message) };
            }
            std::ptr::null_mut()
        }
    }
}

/// A link that claims a band in pairing mode (see the claim events above).
#[unsafe(no_mangle)]
pub extern "C" fn band_link_new_claim(now: f64) -> *mut Link {
    Box::into_raw(Box::new(Link::new_claim(now)))
}

/// # Safety
/// `link` must be a live link; `reply` a NUL-terminated UTF-8 string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_claim_reply(link: *mut Link, reply: *const c_char, now: f64) -> *mut c_char {
    let reply = if reply.is_null() { String::new() } else { unsafe { CStr::from_ptr(reply) }.to_string_lossy().into_owned() };
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.claim_reply(&reply, now)))
}

/// # Safety
/// `link` must come from `band_link_new` and not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_free(link: *mut Link) {
    if !link.is_null() {
        drop(unsafe { Box::from_raw(link) });
    }
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_request(link: *mut Link) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.request()))
}

/// # Safety
/// `link` must be a live link; `bytes` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_feed(link: *mut Link, bytes: *const u8, len: usize, now: f64) -> *mut c_char {
    let bytes = if bytes.is_null() { &[][..] } else { unsafe { std::slice::from_raw_parts(bytes, len) } };
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.feed(bytes, now)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_tick(link: *mut Link, now: f64) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.tick(now)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_set_writing(link: *mut Link, on: bool) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.set_writing(on)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_set_pointer(link: *mut Link, on: bool) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.set_pointer(on)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_set_twist(link: *mut Link, on: bool) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.set_twist(on)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_set_hold_waits(link: *mut Link, on: bool) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.set_hold_waits(on)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_set_standby(link: *mut Link, on: bool, now: f64) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.set_standby(on, now)))
}

/// # Safety
/// `link` must be a live link.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_link_stop(link: *mut Link, now: f64) -> *mut c_char {
    let link = unsafe { &mut *link };
    into_c(guarded(|| link.stop(now)))
}

/// # Safety
/// `text` must come from one of the functions above, freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn band_string_free(text: *mut c_char) {
    if !text.is_null() {
        drop(unsafe { CString::from_raw(text) });
    }
}

/// Only for the tests: read back a returned string.
#[doc(hidden)]
pub fn read_c(text: *mut c_char) -> String {
    let value = unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned();
    unsafe { band_string_free(text) };
    value
}

#[cfg(test)]
mod pointer_tests {
    use super::{Pointer, Step, GYRO_DEGREES_PER_COUNT};

    /// An orientation (w, x, y, z) rolled `degrees` about the band's y axis (the forearm).
    fn rolled(degrees: f64) -> [f32; 4] {
        let half = (degrees / 2.0).to_radians();
        [half.cos() as f32, 0.0, half.sin() as f32, 0.0]
    }

    #[test]
    fn a_twisted_forearm_moves_the_cursor_as_it_did_untwisted() {
        let mut straight = Pointer { on: true, pen: true, ..Pointer::default() };
        straight.orientation(rolled(0.0));
        let mut twisted = Pointer { on: true, pen: true, ..Pointer::default() };
        twisted.orientation(rolled(0.0));
        // Same hand movement, after the forearm turned a quarter: the band sees it on another axis.
        twisted.orientation(rolled(90.0));
        for i in 0..10 {
            straight.sample(1_000_000 + i * 10_000, [1000.0, 0.0, 0.0]);
            twisted.sample(1_000_000 + i * 10_000, [0.0, 0.0, 1000.0]);
        }
        for axis in 0..3 {
            assert!((straight.pending[axis] - twisted.pending[axis]).abs() < 0.01, "{:?} vs {:?}", straight.pending, twisted.pending);
        }
        assert!(straight.pending[0].abs() > 1.0);
    }

    #[test]
    fn a_turning_hand_reports_degrees_and_a_still_one_learns_its_bias() {
        let mut pointer = Pointer { on: true, ..Pointer::default() };
        // 1000 counts for 0.1 s with the pen down: 7 degrees on x.
        pointer.pen = true;
        for i in 0..=10 {
            pointer.sample(1_000_000 + i * 10_000, [1000.0, 0.0, 0.0]);
        }
        let mut step = Step::default();
        pointer.flush(&mut step);
        let d = step.events[0]["d"][0].as_f64().unwrap();
        assert!((d - 1000.0 * GYRO_DEGREES_PER_COUNT * 0.1).abs() < 1e-9, "{d}");

        // Pen up, a small steady offset: the bias soaks it up, so movement fades.
        pointer.pen = false;
        for i in 0..1000 {
            pointer.sample(3_000_000 + i * 10_000, [20.0, 0.0, 0.0]);
        }
        pointer.pending = [0.0; 3];
        for i in 0..10 {
            pointer.sample(13_000_000 + i * 10_000, [20.0, 0.0, 0.0]);
        }
        assert!(pointer.pending[0].abs() < 0.01, "{:?}", pointer.pending);
    }

    #[test]
    fn a_gap_in_samples_adds_nothing() {
        let mut pointer = Pointer { on: true, pen: true, ..Pointer::default() };
        pointer.sample(1_000_000, [1000.0, 0.0, 0.0]);
        pointer.sample(2_000_000, [1000.0, 0.0, 0.0]);
        assert_eq!(pointer.pending, [0.0; 3]);
    }
}
