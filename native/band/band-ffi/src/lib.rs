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
//! The timing rules (battery every 5 s, a stream query after 2 s of quiet, giving up after
//! 8 s of silence once live) follow air-gesturesd's link loop.

use std::ffi::{CStr, CString, c_char};

use band_core::BandError;
use band_core::events::Event;
use band_core::gestures::{GestureRouter, Recognized, Swipe, Tap};
use band_core::handwriting::symbol;
use band_core::identity::EnrollmentIdentity;
use band_core::proto::field_int;
use band_core::session::BandSession;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

const STARTUP_TIMEOUT: f64 = 30.0;
const BATTERY_EVERY: f64 = 5.0;
const QUIET_QUERY: f64 = 2.0;
const STALL_LIVE: f64 = 8.0;
const STALL_BEFORE_INPUT: f64 = 50.0;
const STOP_WAIT: f64 = 3.0;
/// `ConfigReq.deviceState` (field 6): 1 standby, 2 active.
const DEVICE_STATE_FIELD: u32 = 6;
const DEVICE_STATE_STANDBY: u64 = 1;
const DEVICE_STATE_ACTIVE: u64 = 2;
/// Seconds of no stream data in standby after which new data counts as the band waking.
const STANDBY_QUIET: f64 = 5.0;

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
        Ok(Self {
            session: BandSession::new(Some(identity), None, false).with_scheme_guess(scheme_guess),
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
        })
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
                        step.events.push(json!({"t": "band-woke", "quiet": quiet}));
                    }
                }
            }
            Event::Heartbeat => self.last_input = Some(now),
            Event::Gesture(message) => {
                if let Some(gesture) = self.router.gesture(&message, now) {
                    step.events.push(json!({"t": "gesture", "name": gesture_name(gesture)}));
                }
            }
            Event::BatteryStatus(status) => step.events.push(match status {
                Some(status) => json!({"t": "battery", "level": status.level, "charging": status.charging}),
                None => json!({"t": "battery", "level": null, "charging": null}),
            }),
            _ => {}
        }
    }

    pub fn request(&mut self) -> String {
        let mut step = Step::default();
        match self.session.request() {
            Ok(bytes) => step.out = bytes,
            Err(error) => self.fail(&mut step, error),
        }
        step.json()
    }

    pub fn feed(&mut self, bytes: &[u8], now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_some() {
            step.end = self.ended.clone();
            return step.json();
        }
        self.last_read = now;
        let result = match self.session.feed(bytes, now) {
            Ok(result) => result,
            Err(error) => {
                self.fail(&mut step, error);
                return step.json();
            }
        };
        step.out = result.outgoing;
        let stopping = self.stopping.is_some();
        for event in result.events {
            if !stopping {
                self.report(&mut step, event, now);
            }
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
        step.json()
    }

    pub fn tick(&mut self, now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_some() {
            step.end = self.ended.clone();
            return step.json();
        }
        if let Some((until, why)) = &self.stopping {
            if now >= *until {
                let why = why.clone();
                self.finish(&mut step, why);
            }
            return step.json();
        }
        if now >= self.deadline {
            self.finish(&mut step, "the band took too long to respond".into());
            return step.json();
        }
        for event in self.session.tick(now) {
            self.report(&mut step, event, now);
        }
        if self.session.streams_enabled() && now >= self.next_battery {
            self.next_battery = now + BATTERY_EVERY;
            match self.session.query_battery_status(now) {
                Ok(bytes) => step.out.extend(bytes),
                Err(error) => {
                    self.fail(&mut step, error);
                    return step.json();
                }
            }
        }
        if self.session.streams_enabled()
            && now - self.last_read >= QUIET_QUERY
            && now - self.last_query >= QUIET_QUERY
        {
            self.last_query = now;
            match self.session.query_stream_state() {
                Ok(bytes) => step.out.extend(bytes),
                Err(error) => {
                    self.fail(&mut step, error);
                    return step.json();
                }
            }
        }
        let silent = now - self.last_input.unwrap_or(self.start);
        let limit = if self.live { STALL_LIVE } else { STALL_BEFORE_INPUT };
        if silent > limit && !self.standby {
            self.begin_stop(&mut step, now, "the band stopped responding");
        }
        step.json()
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
        step.json()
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
                self.standby = on;
                self.standby_last_data = now;
                // Silence measured from now on: waking shouldn't look like a stall.
                self.last_input = Some(now);
                step.events.push(json!({"t": "standby", "on": on}));
            }
            Err(error) => step.events.push(json!({"t": "error", "message": describe(&error)})),
        }
        step.json()
    }

    pub fn stop(&mut self, now: f64) -> String {
        let mut step = Step::default();
        if self.ended.is_none() && self.stopping.is_none() {
            self.begin_stop(&mut step, now, "disconnected");
        }
        step.json()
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
