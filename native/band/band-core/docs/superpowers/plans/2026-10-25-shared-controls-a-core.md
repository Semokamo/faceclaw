# Shared controls, plan A: the `controls` module in band-core

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One sans-IO gesture layer in band-core: band events in; gestures, actions, built-ins, profile changes and status out. Both apps can then drop their own controllers. Also fix the busy-band error message.

**Architecture:**
- New module `src/controls/`:
  - `profiles.rs`: what each gesture does. Gestures, built-ins, actions, profiles, the call layer, warnings.
  - `mod.rs`: the engine `Controls<A>`. It ports the Android bridge's controller (`~/Projects/air-gestures-android/rust/bridge/src/controller.rs`, the superset of the Linux one) to generic bindings and built-in actions.
- The existing `gestures.rs` (`GestureRouter`, `ActionGate`, `DialRouter`) is reused unchanged.
- Plans B (Linux) and C (Android) switch the apps over afterwards. This plan touches only band-core.

**Tech Stack:** Rust 2024, MSRV 1.88, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-25-shared-controls-design.md` in this repo.

**Rules for whoever runs this:**
- Work in `~/Projects/band-core` on a branch `controls` (create it from `main` first: `git switch -c controls`).
- No push and no tags. Pushing needs the owner's OK; plans B and C pin the commit locally first.
- No sudo. Never run `iwctl`.
- Commit messages end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo
  ```
- Run `cargo test` and `cargo clippy --all-targets -- -D warnings` before every commit.

## Files

- Modify: `src/session.rs` (two link-setup checks), `src/responder.rs` (a `busy` switch).
- Create: `tests/session_busy.rs`.
- Create: `src/controls/mod.rs`, `src/controls/profiles.rs`.
- Modify: `src/lib.rs` (`pub mod controls;`).
- Create:
  - `tests/controls_common/mod.rs` (test helpers);
  - `tests/controls_profiles.rs` (types, defaults, warnings);
  - `tests/controls_triples.rs` (the 7 Android controller tests, ported);
  - `tests/controls_linux.rs` (the 24 Linux controller tests, ported);
  - `tests/controls_builtins.rs` (new behaviour).
- Modify: `Cargo.toml` (version 0.5.0), `CHANGELOG.md`.

---

### Task 1: Say so when the band is busy with another device

**Files:**
- Modify: `src/responder.rs` (struct field, `new`, a setter, the `(0x8001, Some(0x02001000))` arm)
- Modify: `src/session.rs:1392-1396` and `src/session.rs:1470-1480`
- Create: `tests/session_busy.rs`

- [ ] **Step 1: Give the simulated band a "busy" switch**

In `src/responder.rs`:
1. Add a field to `pub struct Responder`, after `stopped: bool,`:
   ```rust
       /// Answer link setup the way a band held by another device does (no status field).
       busy: bool,
   ```
2. Add `busy: false,` after `stopped: false,` in `Responder::new`.
3. Add this method inside `impl Responder`, right after `pub fn new`:

```rust
    /// Behave like a band connected to another device: its link-setup reply leaves out
    /// the status field (seen on 2026-10-25 while a phone held the band).
    pub fn set_busy(&mut self, busy: bool) {
        self.busy = busy;
    }
```

In the `(0x8001, Some(0x02001000)) =>` arm, replace the `reply(…)` call that ends the arm with:

```rust
                let status: &[u8] = if self.busy { &[] } else { &field_int(1, 1) };
                reply(
                    band,
                    0x8001,
                    0x02001000,
                    &[status, &field_bytes(2, &[1; 16])].concat(),
                )
```

- [ ] **Step 2: Write the failing tests**

Create `tests/session_busy.rs`:

```rust
mod common;

use band_core::identity::EnrollmentIdentity;
use band_core::responder::{Responder, SimMode};
use band_core::session::BandSession;
use common::*;
use p256::ecdsa::SigningKey;
use rand_core::OsRng;

/// Connect an owner to a simulated enrolled band; the first error, if any.
fn connect(busy: bool) -> Result<(), String> {
    let identity = EnrollmentIdentity::new(SigningKey::random(&mut OsRng), None);
    let mut session = BandSession::new(Some(identity), None, false);
    let mut band = Responder::new(SimMode::Enrolled, SigningKey::random(&mut OsRng));
    band.set_busy(busy);
    let mut to_band = session.request().map_err(|e| e.to_string())?;
    for _ in 0..64 {
        if to_band.is_empty() {
            return Ok(());
        }
        let reply = band.respond(&to_band).map_err(|e| e.to_string())?;
        to_band = session.feed(&reply, 1.0).map_err(|e| e.to_string())?.outgoing;
    }
    Ok(())
}

#[test]
fn a_band_busy_with_another_device_says_so() {
    let error = connect(true).unwrap_err();
    assert!(error.contains("connected to another device"), "{error}");
}

#[test]
fn a_free_band_connects() {
    connect(false).unwrap();
}

#[test]
fn a_legacy_band_busy_with_another_device_says_so_too() {
    let mut peer = Peer::legacy(false, false);
    let error = peer
        .exchange(0x8001, LINK, &band_core::proto::field_bytes(2, &[1; 16]), 0.0)
        .unwrap_err()
        .to_string();
    assert!(error.contains("connected to another device"), "{error}");
}
```

- [ ] **Step 3: Run them to see the busy tests fail**

Run: `cargo test --test session_busy 2>&1 | grep -E "test |panicked|Missing"`

Expected:
- `a_free_band_connects ... ok`;
- both busy tests FAIL, and the panic text shows `Missing protobuf integer`.

- [ ] **Step 4: One check for both setup paths**

In `src/session.rs`, add near the top, after the `const LINK_SETUP` line:

```rust
/// What a band held by another device answers to link setup: no status field at all.
const BAND_BUSY: &str = "The band refused the connection: it is probably connected to another device \
(your phone or the Meta AI app). Disconnect it there and it reconnects here.";

/// A link-setup reply's status: `Ok(true)` when the band accepted (field 1 = 1). A missing
/// status means the band is busy with another device.
fn link_accepted(fields: &ProtoFields) -> Result<bool> {
    match fields.integer(1)? {
        0 => Err(perr(BAND_BUSY)),
        status => Ok(status == 1),
    }
}
```

Replace the enrolled check (around line 1394):

```rust
            if fields.required_integer(1)? != 1 || fields.bytes(2)?.len() != 16 {
                return Err(perr("Unexpected band link setup response"));
            }
```

with

```rust
            if !link_accepted(&fields)? || fields.bytes(2)?.len() != 16 {
                return Err(perr("Unexpected band link setup response"));
            }
```

Replace the legacy check (around line 1476):

```rust
            if fields.required_integer(1)? != 1 {
```

with

```rust
            if !link_accepted(&fields)? {
```

`ProtoFields::integer` already returns 0 for an absent field. A field explicitly set to 0 encodes the same way in protobuf, so both mean "busy".

- [ ] **Step 5: Run everything**

Run: `cargo test 2>&1 | grep -E "^error|FAILED|test result" | sort | uniq -c`

Expected:
- no `error` and no `FAILED`;
- `session_busy` passes 3;
- `a_failed_link_setup_is_an_error` in `session_startup.rs` still passes, since field 1 = 2 is still an error with the old message.

- [ ] **Step 6: Commit**

```bash
git add src/session.rs src/responder.rs tests/session_busy.rs
git commit -q -m "Say the band is busy with another device instead of \"Missing protobuf integer\"

A band held by a phone answers link setup without its status field; the bare parser
message hid that. Both setup paths now say what's going on.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

---

### Task 2: What each gesture does (`controls/profiles.rs`)

**Files:**
- Create: `src/controls/profiles.rs`
- Create: `src/controls/mod.rs` (only the module line and re-exports for now)
- Modify: `src/lib.rs`
- Create: `tests/controls_profiles.rs`

- [ ] **Step 1: Write the failing tests**

Create `tests/controls_profiles.rs`:

```rust
use std::collections::BTreeMap;

use band_core::controls::{Action, Builtin, CallBinding, Gesture, Profile, Profiles, Warning};

fn named(name: &str, bindings: &[(Gesture, Action<String>)]) -> Profile<String> {
    let mut profile = Profile::new(name);
    profile.gestures.extend(bindings.iter().cloned());
    profile
}

fn list(profiles: Vec<Profile<String>>) -> Profiles<String> {
    Profiles { list: profiles, picked: 0, apps: BTreeMap::new(), calls: BTreeMap::new() }
}

#[test]
fn keys_and_labels_are_the_contract_with_both_apps() {
    let pairs: Vec<(&str, &str)> = Gesture::ALL.iter().map(|g| (g.key(), g.label())).collect();
    assert_eq!(
        pairs,
        [
            ("swipe_left", "swipe left"),
            ("swipe_right", "swipe right"),
            ("swipe_up", "swipe up"),
            ("swipe_down", "swipe down"),
            ("index_tap", "index tap"),
            ("index_double", "index double tap"),
            ("index_triple", "index triple tap"),
            ("middle_tap", "middle tap"),
            ("middle_double", "middle double tap"),
            ("middle_triple", "middle triple tap"),
            ("middle_hold", "middle hold"),
        ]
    );
    for gesture in Gesture::ALL {
        assert_eq!(Gesture::from_key(gesture.key()), Some(gesture));
    }
    assert_eq!(Gesture::from_key("index_hold"), None);
}

#[test]
fn the_builtin_defaults_fill_only_free_gestures() {
    let mut profile = named("p", &[(Gesture::MiddleHold, Action::Run("lock-screen".into()))]);
    profile.add_builtin_defaults();
    assert_eq!(profile.gestures[&Gesture::MiddleHold], Action::Run("lock-screen".into()));
    assert_eq!(profile.gestures[&Gesture::IndexTriple], Action::Builtin(Builtin::NextProfile));
    assert_eq!(profile.gestures[&Gesture::MiddleTriple], Action::Builtin(Builtin::PreviousProfile));
    let mut fresh: Profile<String> = Profile::new("q");
    fresh.add_builtin_defaults();
    assert_eq!(fresh.gestures[&Gesture::MiddleHold], Action::Builtin(Builtin::Controls));
}

#[test]
fn an_apps_own_profile_wins_over_the_picked_one() {
    let mut profiles = list(vec![named("a", &[]), named("b", &[]), named("c", &[])]);
    profiles.picked = 1;
    profiles.apps.insert("org.videolan.vlc".into(), 2);
    assert_eq!(profiles.active(None), 1);
    assert_eq!(profiles.active(Some("com.example.other")), 1);
    assert_eq!(profiles.active(Some("org.videolan.vlc")), 2);
    assert_eq!(profiles.held_by(Some("org.videolan.vlc")), Some("org.videolan.vlc"));
    assert_eq!(profiles.held_by(Some("com.example.other")), None);
}

#[test]
fn out_of_range_indexes_fall_back_to_the_picked_or_first_profile() {
    let mut profiles = list(vec![named("a", &[]), named("b", &[])]);
    profiles.picked = 7;
    profiles.apps.insert("x".into(), 9);
    assert_eq!(profiles.active(Some("x")), 1);
    assert_eq!(profiles.held_by(Some("x")), None);
}

#[test]
fn warnings_name_profiles_without_a_lock_or_a_way_out() {
    let lock = (Gesture::MiddleHold, Action::Builtin(Builtin::Controls));
    let next = (Gesture::IndexTriple, Action::Builtin(Builtin::NextProfile));
    let one = list(vec![named("solo", &[])]);
    assert_eq!(one.warnings(), [Warning::NoControls { profile: 0 }]);
    let two = list(vec![named("a", &[lock.clone(), next.clone()]), named("b", &[lock.clone()])]);
    assert_eq!(two.warnings(), [Warning::NoWayOut { profile: 1 }]);
    let fine = list(vec![named("a", &[lock.clone(), next.clone()]), named("b", &[lock, next])]);
    assert!(fine.warnings().is_empty());
}

#[test]
fn the_call_layer_is_part_of_the_profiles() {
    let mut profiles = list(vec![named("a", &[])]);
    profiles.calls.insert(Gesture::IndexDouble, CallBinding::Do(Action::Run("call.answer".into())));
    profiles.calls.insert(Gesture::MiddleTap, CallBinding::Nothing);
    assert_eq!(profiles.calls.len(), 2);
}
```

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test --test controls_profiles 2>&1 | grep -E "error\[E" | head -3`

Expected: `error[E0432]: unresolved import \`band_core::controls\``.

- [ ] **Step 3: Write `src/controls/profiles.rs`**

```rust
//! What each gesture does: the bindable gestures, the built-in actions, profiles, which
//! profile is active and the call layer on top.

use std::collections::BTreeMap;

use crate::gestures::{Recognized, Swipe, Tap};

/// The gestures an action can go on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Gesture {
    SwipeLeft,
    SwipeRight,
    SwipeUp,
    SwipeDown,
    IndexTap,
    IndexDouble,
    IndexTriple,
    MiddleTap,
    MiddleDouble,
    MiddleTriple,
    MiddleHold,
}

impl Gesture {
    pub const ALL: [Gesture; 11] = [
        Gesture::SwipeLeft,
        Gesture::SwipeRight,
        Gesture::SwipeUp,
        Gesture::SwipeDown,
        Gesture::IndexTap,
        Gesture::IndexDouble,
        Gesture::IndexTriple,
        Gesture::MiddleTap,
        Gesture::MiddleDouble,
        Gesture::MiddleTriple,
        Gesture::MiddleHold,
    ];

    /// The name in config files and stored profiles (`index_double`).
    pub fn key(self) -> &'static str {
        match self {
            Gesture::SwipeLeft => "swipe_left",
            Gesture::SwipeRight => "swipe_right",
            Gesture::SwipeUp => "swipe_up",
            Gesture::SwipeDown => "swipe_down",
            Gesture::IndexTap => "index_tap",
            Gesture::IndexDouble => "index_double",
            Gesture::IndexTriple => "index_triple",
            Gesture::MiddleTap => "middle_tap",
            Gesture::MiddleDouble => "middle_double",
            Gesture::MiddleTriple => "middle_triple",
            Gesture::MiddleHold => "middle_hold",
        }
    }

    /// What status and lessons show (`index double tap`). The Android lessons match these.
    pub fn label(self) -> &'static str {
        match self {
            Gesture::SwipeLeft => "swipe left",
            Gesture::SwipeRight => "swipe right",
            Gesture::SwipeUp => "swipe up",
            Gesture::SwipeDown => "swipe down",
            Gesture::IndexTap => "index tap",
            Gesture::IndexDouble => "index double tap",
            Gesture::IndexTriple => "index triple tap",
            Gesture::MiddleTap => "middle tap",
            Gesture::MiddleDouble => "middle double tap",
            Gesture::MiddleTriple => "middle triple tap",
            Gesture::MiddleHold => "middle hold",
        }
    }

    pub fn from_key(key: &str) -> Option<Gesture> {
        Gesture::ALL.into_iter().find(|gesture| gesture.key() == key)
    }

    /// The finger of a tap, double or triple tap (the hold has its own rules).
    pub(crate) fn finger(self) -> Option<Finger> {
        match self {
            Gesture::IndexTap | Gesture::IndexDouble | Gesture::IndexTriple => Some(Finger::Index),
            Gesture::MiddleTap | Gesture::MiddleDouble | Gesture::MiddleTriple => Some(Finger::Middle),
            _ => None,
        }
    }

    pub(crate) fn of(recognized: Recognized) -> Gesture {
        match recognized {
            Recognized::Swipe(Swipe::Left) => Gesture::SwipeLeft,
            Recognized::Swipe(Swipe::Right) => Gesture::SwipeRight,
            Recognized::Swipe(Swipe::Up) => Gesture::SwipeUp,
            Recognized::Swipe(Swipe::Down) => Gesture::SwipeDown,
            Recognized::Tap(Tap::IndexTap) => Gesture::IndexTap,
            Recognized::Tap(Tap::IndexDoubleTap) => Gesture::IndexDouble,
            Recognized::Tap(Tap::MiddleTap) => Gesture::MiddleTap,
            Recognized::Tap(Tap::MiddleDoubleTap) => Gesture::MiddleDouble,
            Recognized::Tap(Tap::MiddleHold) => Gesture::MiddleHold,
        }
    }
}

/// A tapping finger: its single, double and triple tap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Finger {
    Index,
    Middle,
}

impl Finger {
    pub(crate) fn single(self) -> Gesture {
        match self {
            Finger::Index => Gesture::IndexTap,
            Finger::Middle => Gesture::MiddleTap,
        }
    }

    pub(crate) fn double(self) -> Gesture {
        match self {
            Finger::Index => Gesture::IndexDouble,
            Finger::Middle => Gesture::MiddleDouble,
        }
    }

    pub(crate) fn triple(self) -> Gesture {
        match self {
            Finger::Index => Gesture::IndexTriple,
            Finger::Middle => Gesture::MiddleTriple,
        }
    }
}

/// What band-core does itself, on whatever gesture the user puts it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Builtin {
    /// Controls on/off (the lock). Works while the controls are off.
    Controls,
    NextProfile,
    PreviousProfile,
}

/// A gesture's action: a built-in, or one the app runs (`A`: a shell command, an action id).
#[derive(Debug, Clone, PartialEq)]
pub enum Action<A> {
    Builtin(Builtin),
    Run(A),
}

/// Pinch and turn: one action per step each way.
#[derive(Debug, Clone, PartialEq)]
pub struct Dial<A> {
    pub up: A,
    pub down: A,
}

/// A named set of gesture actions.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile<A> {
    pub name: String,
    /// Gestures without an entry do nothing.
    pub gestures: BTreeMap<Gesture, Action<A>>,
    /// `None`: the dial does nothing.
    pub dial: Option<Dial<A>>,
}

impl<A> Profile<A> {
    pub fn new(name: &str) -> Self {
        Self { name: name.into(), gestures: BTreeMap::new(), dial: None }
    }

    /// The first profile's built-ins, where nothing else is on those gestures yet: middle
    /// hold = controls on/off, index triple = next profile, middle triple = previous one.
    pub fn add_builtin_defaults(&mut self) {
        for (gesture, builtin) in [
            (Gesture::MiddleHold, Builtin::Controls),
            (Gesture::IndexTriple, Builtin::NextProfile),
            (Gesture::MiddleTriple, Builtin::PreviousProfile),
        ] {
            self.gestures.entry(gesture).or_insert(Action::Builtin(builtin));
        }
    }

    fn has(&self, builtin: Builtin) -> bool {
        self.gestures.values().any(|action| matches!(action, Action::Builtin(b) if *b == builtin))
    }
}

/// During a call, per gesture, on top of the active profile.
#[derive(Debug, Clone, PartialEq)]
pub enum CallBinding<A> {
    AsUsual,
    Nothing,
    Do(Action<A>),
}

/// Something about a profile the user may want to fix (never blocking).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Warning {
    /// No gesture turns the controls on/off here: the band can't lock in this profile.
    NoControls { profile: usize },
    /// 2+ profiles, but no gesture leaves this one: the band can't switch away from it.
    NoWayOut { profile: usize },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Profiles<A> {
    /// Never empty once inside `Controls` (an empty list gets one empty profile).
    pub list: Vec<Profile<A>>,
    pub picked: usize,
    /// App id → that app's own profile, active while the app is in front.
    pub apps: BTreeMap<String, usize>,
    pub calls: BTreeMap<Gesture, CallBinding<A>>,
}

impl<A> Profiles<A> {
    /// One profile, nothing else.
    pub fn single(profile: Profile<A>) -> Self {
        Self { list: vec![profile], picked: 0, apps: BTreeMap::new(), calls: BTreeMap::new() }
    }

    /// The active profile: the app in front's own, else the picked one (else the last).
    pub fn active(&self, foreground: Option<&str>) -> usize {
        self.held_by(foreground)
            .and_then(|app| self.apps.get(app).copied())
            .unwrap_or_else(|| self.picked.min(self.list.len().saturating_sub(1)))
    }

    /// The app in front, when it has a profile of its own (which next/previous then leave alone).
    pub fn held_by<'a>(&self, foreground: Option<&'a str>) -> Option<&'a str> {
        foreground.filter(|app| self.apps.get(*app).is_some_and(|&index| index < self.list.len()))
    }

    pub fn warnings(&self) -> Vec<Warning> {
        let mut warnings = Vec::new();
        for (profile, entry) in self.list.iter().enumerate() {
            if !entry.has(Builtin::Controls) {
                warnings.push(Warning::NoControls { profile });
            }
            if self.list.len() >= 2 && !entry.has(Builtin::NextProfile) && !entry.has(Builtin::PreviousProfile) {
                warnings.push(Warning::NoWayOut { profile });
            }
        }
        warnings
    }

    /// Inside `Controls`: at least one profile, indexes in range.
    pub(crate) fn normalize(&mut self) {
        if self.list.is_empty() {
            self.list.push(Profile::new("default"));
        }
        self.picked = self.picked.min(self.list.len() - 1);
        let count = self.list.len();
        self.apps.retain(|_, index| *index < count);
    }
}
```

Create `src/controls/mod.rs` with just:

```rust
//! The gesture layer shared by both apps: band events in, what to do out.

mod profiles;

pub use profiles::{Action, Builtin, CallBinding, Dial, Gesture, Profile, Profiles, Warning};
```

In `src/lib.rs`, add `pub mod controls;` between `pub mod ceremony;` and `pub mod datax;`.

- [ ] **Step 4: Run them to see them pass**

Run: `cargo test --test controls_profiles 2>&1 | grep -E "test result|FAILED|warning: unused"`

Expected: `test result: ok. 6 passed`. Unused warnings for `Finger`, `of` and `normalize` are fine until Task 3, but clippy `-D warnings` will flag them. So in this commit only, put `#[allow(dead_code)]` on those three items with the comment `// used by the engine (next commit)`. Task 3 removes the allows.

- [ ] **Step 5: Commit**

```bash
cargo clippy --all-targets -- -D warnings 2>&1 | tail -1
git add src/lib.rs src/controls tests/controls_profiles.rs
git commit -q -m "controls: gestures, built-in actions, profiles, call layer and warnings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

---

### Task 3: The engine (`Controls<A>`), driven by the Android triple-tap tests

**Files:**
- Modify: `src/controls/mod.rs` (the whole engine)
- Modify: `src/controls/profiles.rs` (remove the three `#[allow(dead_code)]`)
- Create: `tests/controls_common/mod.rs`, `tests/controls_triples.rs`

- [ ] **Step 1: Test helpers**

Create `tests/controls_common/mod.rs`:

```rust
#![allow(dead_code)] // each test file uses some of these

use std::collections::BTreeMap;

use band_core::controls::{Action, Builtin, Controls, Dial, Gesture, Options, Output, Profile, Profiles};
use band_core::events::{Event, GestureMessage};

pub const NEXT: Action<String> = Action::Builtin(Builtin::NextProfile);
pub const PREVIOUS: Action<String> = Action::Builtin(Builtin::PreviousProfile);
pub const CONTROLS: Action<String> = Action::Builtin(Builtin::Controls);

pub fn run(command: &str) -> Action<String> {
    Action::Run(command.into())
}

pub fn profile(name: &str, bindings: &[(Gesture, Action<String>)]) -> Profile<String> {
    let mut profile = Profile::new(name);
    profile.gestures.extend(bindings.iter().cloned());
    profile
}

pub fn dial(up: &str, down: &str) -> Option<Dial<String>> {
    Some(Dial { up: up.into(), down: down.into() })
}

pub fn profiles(list: Vec<Profile<String>>) -> Profiles<String> {
    Profiles { list, picked: 0, apps: BTreeMap::new(), calls: BTreeMap::new() }
}

/// Controls with these profiles, the band live (connected) at t = 0.
pub fn live(profiles: Profiles<String>) -> Controls<String> {
    live_with(Options::default(), profiles)
}

pub fn live_with(options: Options, profiles: Profiles<String>) -> Controls<String> {
    let mut controls = Controls::new(options, profiles);
    controls.on_event(&Event::Connected, 0.0);
    controls
}

pub fn message(finger: &str, action: &str, sequence: u64, t: f64) -> GestureMessage {
    GestureMessage {
        sequence,
        timestamp_us: sequence * 1_000,
        finger: finger.into(),
        action: action.into(),
        derived_action: String::new(),
        synthetic: false,
        received_at: t,
    }
}

/// A fresh band gesture (`action`: tap, doubletap, hold; or left/right/up/down for the thumb).
pub fn gesture(c: &mut Controls<String>, finger: &str, action: &str, sequence: u64, t: f64) -> Vec<Output<String>> {
    c.on_event(&Event::Gesture(message(finger, action, sequence, t)), t)
}

/// Three taps the way the band reports them: the 2nd and 3rd also come with a double tap.
pub fn triple(c: &mut Controls<String>, finger: &str, at: f64) -> Vec<Output<String>> {
    let mut out = Vec::new();
    out.extend(gesture(c, finger, "tap", 1, at));
    out.extend(gesture(c, finger, "tap", 2, at + 0.2));
    out.extend(gesture(c, finger, "doubletap", 3, at + 0.2));
    out.extend(gesture(c, finger, "tap", 4, at + 0.4));
    out.extend(gesture(c, finger, "doubletap", 5, at + 0.4));
    out.extend(c.poll(at + 1.5));
    out
}

pub fn runs(out: &[Output<String>]) -> Vec<String> {
    out.iter().filter_map(|o| match o { Output::Run(a) => Some(a.clone()), _ => None }).collect()
}

pub fn switches(out: &[Output<String>]) -> Vec<(usize, i8)> {
    out.iter().filter_map(|o| match o { Output::Profile { index, step } => Some((*index, *step)), _ => None }).collect()
}

pub fn toggles(out: &[Output<String>]) -> Vec<bool> {
    out.iter().filter_map(|o| match o { Output::Controls { enabled } => Some(*enabled), _ => None }).collect()
}

pub fn gestures(out: &[Output<String>]) -> Vec<Gesture> {
    out.iter().filter_map(|o| match o { Output::Gesture(g) => Some(*g), _ => None }).collect()
}
```

- [ ] **Step 2: The Android controller's tests, ported (failing)**

Create `tests/controls_triples.rs`. These are the 7 tests of `air-gestures-android/rust/bridge/src/controller.rs:621-686`, with `triples=profiles` written as two profiles that have the built-in triples:

```rust
mod controls_common;

use band_core::controls::Gesture;
use controls_common::*;

/// Two profiles; the first has these bindings.
fn two(bindings: &[(Gesture, band_core::controls::Action<String>)]) -> band_core::controls::Controls<String> {
    live(profiles(vec![profile("one", bindings), profile("two", &[])]))
}

#[test]
fn an_index_triple_tap_is_the_next_profile() {
    let mut c = two(&[(Gesture::IndexTap, run("media.play_pause")), (Gesture::IndexTriple, NEXT)]);
    let out = triple(&mut c, "index", 2.0);
    assert_eq!(switches(&out), [(1, 1)]);
    assert!(runs(&out).is_empty());
}

#[test]
fn a_middle_triple_tap_is_the_previous_profile() {
    let mut c = two(&[(Gesture::MiddleDouble, run("volume.mute")), (Gesture::MiddleTriple, PREVIOUS)]);
    assert_eq!(switches(&triple(&mut c, "middle", 2.0)), [(1, -1)]);
}

#[test]
fn with_one_profile_three_taps_are_just_taps() {
    let mut c = live(profiles(vec![profile(
        "solo",
        &[(Gesture::IndexTap, run("media.play_pause")), (Gesture::IndexTriple, NEXT)],
    )]));
    let out = triple(&mut c, "index", 2.0);
    assert!(switches(&out).is_empty());
    assert!(runs(&out).contains(&"media.play_pause".to_owned()));
}

#[test]
fn with_profile_triples_a_lone_tap_still_runs_once_after_the_wait() {
    let mut c = two(&[(Gesture::IndexTap, run("media.play_pause")), (Gesture::IndexTriple, NEXT)]);
    assert!(runs(&gesture(&mut c, "index", "tap", 1, 2.0)).is_empty());
    assert!(runs(&c.poll(2.2)).is_empty());
    assert_eq!(runs(&c.poll(2.45)), ["media.play_pause"]);
    assert!(runs(&c.poll(3.0)).is_empty());
}

#[test]
fn a_slow_triple_tap_without_band_doubles_runs_no_single_tap() {
    let mut c = two(&[(Gesture::IndexTap, run("media.play_pause")), (Gesture::IndexTriple, NEXT)]);
    let mut out = Vec::new();
    // 0.38 s apart: too slow for the band's own double tap, quick enough for a triple.
    out.extend(gesture(&mut c, "index", "tap", 1, 2.0));
    out.extend(c.poll(2.3));
    out.extend(gesture(&mut c, "index", "tap", 2, 2.38));
    out.extend(c.poll(2.7));
    out.extend(gesture(&mut c, "index", "tap", 3, 2.76));
    out.extend(c.poll(4.0));
    assert!(runs(&out).is_empty());
    assert_eq!(switches(&out), [(1, 1)]);
}

#[test]
fn a_middle_hold_right_after_a_profile_triple_still_toggles_the_controls() {
    let mut c = two(&[
        (Gesture::MiddleDouble, run("volume.mute")),
        (Gesture::MiddleTriple, PREVIOUS),
        (Gesture::MiddleHold, CONTROLS),
    ]);
    triple(&mut c, "middle", 2.0);
    gesture(&mut c, "middle", "hold", 9, 2.9);
    assert!(c.status().paused);
}

#[test]
fn profile_triples_do_nothing_while_controls_are_off() {
    let mut c = two(&[(Gesture::IndexTap, run("media.play_pause")), (Gesture::IndexTriple, NEXT)]);
    c.pause();
    assert!(switches(&triple(&mut c, "index", 2.0)).is_empty());
}
```

Run: `cargo test --test controls_triples 2>&1 | grep -E "error\[E" | head -3`

Expected: errors such as `cannot find type \`Controls\``, because the engine doesn't exist yet.

- [ ] **Step 3: Write the engine**

Replace `src/controls/mod.rs` with:

```rust
//! The gesture layer shared by both apps: band events in, what to do out.
//!
//! It makes single, double and triple taps and the hold out of the band's taps, runs the
//! pinch-and-turn dial, keeps the controls on or off, follows profiles (an app's own, the
//! picked one, the call layer) and asks the band for the configured hand. Pure like the
//! rest of band-core: no clock and no I/O; the caller passes `now` in seconds.

mod profiles;

pub use profiles::{Action, Builtin, CallBinding, Dial, Gesture, Profile, Profiles, Warning};

use profiles::Finger;

use crate::events::{Event, GestureMessage, Hand};
use crate::gestures::{ActionGate, DialRouter, GestureRouter};

/// How long a single tap waits for its double tap. On the band the second tap follows
/// 0.25–0.33 s after the first, and the double tap arrives with it.
pub const DOUBLE_TAP_WAIT: f64 = 0.4;
/// The most time between the taps of a triple tap (a little slower than a double).
pub const TRIPLE_TAP_GAP: f64 = 0.45;
/// A held single tap's second tap: its double tap comes right with it.
const DOUBLE_EXTEND: f64 = 0.08;
/// The band repeats a hold while it lasts: one action per hold.
const HOLD_REPEAT: f64 = 1.0;
/// The third tap of a triple also reports a double tap, this soon.
const TRIPLE_ECHO: f64 = 0.15;
/// Index taps this soon after a dial step, or after letting go of a pinch that turned,
/// belong to the wrist turn.
const DIAL_STEP_QUIET: f64 = 0.6;
const DIAL_RELEASE_QUIET: f64 = 0.7;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum HandSetting {
    /// Whatever the band is set to.
    #[default]
    Band,
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Options {
    pub hand: HandSetting,
    /// The controls start on.
    pub autostart: bool,
    /// 0.5–4 (see `DialRouter::turn`).
    pub dial_sensitivity: f64,
}

impl Default for Options {
    fn default() -> Self {
        Self { hand: HandSetting::Band, autostart: true, dial_sensitivity: 1.0 }
    }
}

/// What the caller does next.
#[derive(Debug, Clone, PartialEq)]
pub enum Output<A> {
    /// A gesture was recognized (also while the controls are off, and in practice).
    Gesture(Gesture),
    /// Run this action.
    Run(A),
    /// The controls went on or off, by a gesture or a call to `pause` / `resume` / `toggle`.
    Controls { enabled: bool },
    /// The active profile changed: +1 next, −1 previous, 0 anything else.
    Profile { index: usize, step: i8 },
    /// Next/previous refused: the app in front has its own profile.
    ProfileHeld { app: String },
    /// Write this hand to the band.
    SetHand(Hand),
    /// Practice only: what would have run. Never execute it.
    Practiced(A),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ControlStatus<A> {
    /// The controls are off (the link can still be up).
    pub paused: bool,
    pub battery: Option<u8>,
    pub charging: Option<bool>,
    /// As the band confirmed it.
    pub hand: Option<Hand>,
    pub last_gesture: Option<&'static str>,
    pub last_action: Option<A>,
    /// Gestures recognized since the controls were made.
    pub gestures: u64,
    /// The active profile.
    pub profile: usize,
    pub practice: bool,
}

impl<A> Default for ControlStatus<A> {
    fn default() -> Self {
        Self {
            paused: false,
            battery: None,
            charging: None,
            hand: None,
            last_gesture: None,
            last_action: None,
            gestures: 0,
            profile: 0,
            practice: false,
        }
    }
}

/// A gesture held back while a longer one (its double or triple tap) may still come.
#[derive(Debug, Clone, Copy)]
struct Held {
    gesture: Gesture,
    fire_at: f64,
    received_at: f64,
}

pub struct Controls<A> {
    options: Options,
    profiles: Profiles<A>,
    /// A runtime dial instead of the active profile's (`set_dial`), until `clear_dial`.
    dial_override: Option<Option<Dial<A>>>,
    foreground: Option<String>,
    in_call: bool,
    practice: bool,
    router: GestureRouter,
    gate: ActionGate,
    dial_gate: ActionGate,
    dial_router: DialRouter,
    /// The controls are on.
    enabled: bool,
    /// The band's input subscription is up.
    live: bool,
    hand: Option<Hand>,
    hand_confirmed: bool,
    hand_requested: bool,
    /// The one automatic retry of a hand request has been used.
    hand_retry_used: bool,
    /// A runtime hand (`request_hand`) that wins over the options until they change.
    hand_override: Option<Hand>,
    dial_armed: bool,
    dial_engaged: bool,
    dial_turned: bool,
    dial_ended_at: f64,
    last_dial_action: f64,
    held: Option<Held>,
    /// Recent single taps of one finger, for its triple tap.
    taps: Vec<f64>,
    tap_finger: Option<Finger>,
    /// When a triple tap last fired (its third tap may also report a double).
    tripled_at: f64,
    /// When a hold last acted (the band repeats holds).
    held_at: f64,
    status: ControlStatus<A>,
}

impl<A: Clone> Controls<A> {
    pub fn new(options: Options, mut profiles: Profiles<A>) -> Self {
        profiles.normalize();
        let enabled = options.autostart;
        let mut controls = Self {
            options,
            profiles,
            dial_override: None,
            foreground: None,
            in_call: false,
            practice: false,
            router: GestureRouter::default(),
            gate: ActionGate::default(),
            dial_gate: ActionGate::new(0.0),
            dial_router: DialRouter::default(),
            enabled,
            live: false,
            hand: None,
            hand_confirmed: false,
            hand_requested: false,
            hand_retry_used: false,
            hand_override: None,
            dial_armed: false,
            dial_engaged: false,
            dial_turned: false,
            dial_ended_at: f64::NEG_INFINITY,
            last_dial_action: f64::NEG_INFINITY,
            held: None,
            taps: Vec::new(),
            tap_finger: None,
            tripled_at: f64::NEG_INFINITY,
            held_at: f64::NEG_INFINITY,
            status: ControlStatus { paused: !enabled, ..ControlStatus::default() },
        };
        controls.status.profile = controls.active();
        controls
    }

    pub fn status(&self) -> &ControlStatus<A> {
        &self.status
    }

    pub fn options(&self) -> &Options {
        &self.options
    }

    pub fn profiles(&self) -> &Profiles<A> {
        &self.profiles
    }

    /// The active profile's index.
    pub fn active(&self) -> usize {
        self.profiles.active(self.foreground.as_deref())
    }

    /// New options (a reloaded config): the hand is requested afresh, the dial re-arms.
    pub fn set_options(&mut self, options: Options) -> Vec<Output<A>> {
        self.options = options;
        self.hand_override = None;
        self.hand_requested = false;
        self.hand_retry_used = false;
        self.reset_dial();
        self.maybe_request_hand()
    }

    /// New bindings (a profile edited, added or removed). A pinch, a held tap and a triple
    /// tap in progress carry on.
    pub fn set_profiles(&mut self, mut profiles: Profiles<A>) {
        profiles.normalize();
        self.profiles = profiles;
        self.status.profile = self.active();
    }

    /// Turn the dial with these actions instead of the active profile's (`None`: not at all).
    pub fn set_dial(&mut self, dial: Option<Dial<A>>) {
        self.dial_override = Some(dial);
        self.reset_dial();
    }

    /// Back to the active profile's dial.
    pub fn clear_dial(&mut self) {
        self.dial_override = None;
        self.reset_dial();
    }

    /// The app in front (its own profile, if it has one, becomes the active one).
    pub fn set_foreground(&mut self, app: Option<String>) -> Vec<Output<A>> {
        let before = self.active();
        self.foreground = app;
        self.switched(before, 0)
    }

    pub fn set_in_call(&mut self, in_call: bool) {
        self.in_call = in_call;
    }

    /// Practice: gestures and what they'd run are reported, nothing runs and built-ins
    /// don't act.
    pub fn set_practice(&mut self, practice: bool) {
        self.practice = practice;
        self.status.practice = practice;
    }

    /// Pick a profile (from the app's UI or IPC).
    pub fn pick(&mut self, index: usize) -> Vec<Output<A>> {
        if index >= self.profiles.list.len() {
            return Vec::new();
        }
        let before = self.active();
        self.profiles.picked = index;
        self.switched(before, 0)
    }

    pub fn pause(&mut self) -> Vec<Output<A>> {
        if !self.enabled {
            return Vec::new();
        }
        self.enabled = false;
        self.status.paused = true;
        self.suspend();
        vec![Output::Controls { enabled: false }]
    }

    pub fn resume(&mut self, now: f64) -> Vec<Output<A>> {
        if self.enabled {
            return Vec::new();
        }
        self.enabled = true;
        self.status.paused = false;
        if self.live {
            self.gate.arm(now);
        }
        self.reset_dial();
        vec![Output::Controls { enabled: true }]
    }

    pub fn toggle(&mut self, now: f64) -> Vec<Output<A>> {
        if self.enabled { self.pause() } else { self.resume(now) }
    }

    /// Write this hand now (e.g. from the control socket); wins until the options change.
    pub fn request_hand(&mut self, hand: Hand) -> Vec<Output<A>> {
        self.hand_override = Some(hand);
        self.hand_requested = false;
        self.hand_retry_used = false;
        self.maybe_request_hand()
    }

    pub fn on_disconnect(&mut self) {
        self.live = false;
        self.hand = None;
        self.hand_confirmed = false;
        self.hand_requested = false;
        self.hand_retry_used = false;
        self.suspend();
        self.held = None;
        self.taps.clear();
        self.tap_finger = None;
        self.router.reset();
        self.status.charging = None;
    }

    pub fn on_event(&mut self, event: &Event, now: f64) -> Vec<Output<A>> {
        match event {
            Event::Connected => {
                self.live = true;
                if self.enabled {
                    self.gate.arm(now);
                }
                self.maybe_request_hand()
            }
            Event::Handedness(hand) => {
                self.hand = Some(*hand);
                self.hand_confirmed = true;
                self.status.hand = Some(*hand);
                // The band still disagrees with an outstanding request: the write may
                // have been lost or refused. Retry once.
                if self.hand_requested
                    && !self.hand_retry_used
                    && self.desired_hand().is_some_and(|wanted| wanted != *hand)
                {
                    self.hand_retry_used = true;
                    self.hand_requested = false;
                }
                self.maybe_request_hand()
            }
            Event::HandednessFailure(_) => {
                self.hand_confirmed = false;
                Vec::new()
            }
            Event::BatteryStatus(Some(battery)) => {
                self.status.battery = Some(battery.level);
                self.status.charging = battery.charging;
                Vec::new()
            }
            Event::BatteryStatus(None) => {
                self.status.charging = None;
                Vec::new()
            }
            Event::Gesture(message) => self.gesture(message, now),
            Event::DialState(engaged) => {
                self.dial_state(*engaged, now);
                Vec::new()
            }
            Event::DialTurn(rotation) => self.dial_turn(*rotation, now),
            _ => Vec::new(),
        }
    }

    /// When a held gesture is due (then call `poll`).
    pub fn next_deadline(&self) -> Option<f64> {
        self.held.map(|held| held.fire_at)
    }

    /// Run a held gesture whose longer form never came.
    pub fn poll(&mut self, now: f64) -> Vec<Output<A>> {
        let Some(held) = self.held.filter(|held| now >= held.fire_at) else {
            return Vec::new();
        };
        self.held = None;
        self.dispatch(held.gesture, held.received_at, now, true)
    }

    /// The action on this gesture now: the call layer, else the active profile.
    fn action(&self, gesture: Gesture) -> Option<&Action<A>> {
        if self.in_call {
            match self.profiles.calls.get(&gesture) {
                Some(CallBinding::Nothing) => return None,
                Some(CallBinding::Do(action)) => return Some(action),
                Some(CallBinding::AsUsual) | None => {}
            }
        }
        self.profiles.list[self.active()].gestures.get(&gesture)
    }

    /// Whether this gesture's action would do anything (a profile switch needs 2+ profiles
    /// and no app holding its own).
    fn does_something(&self, gesture: Gesture) -> bool {
        match self.action(gesture) {
            None => false,
            Some(Action::Builtin(Builtin::NextProfile | Builtin::PreviousProfile)) => {
                self.profiles.list.len() >= 2 && self.profiles.held_by(self.foreground.as_deref()).is_none()
            }
            Some(_) => true,
        }
    }

    fn gesture(&mut self, message: &GestureMessage, now: f64) -> Vec<Output<A>> {
        let Some(recognized) = self.router.gesture(message, now) else {
            return Vec::new();
        };
        let gesture = Gesture::of(recognized);
        let received = message.received_at;
        // Letting go of a wrist turn must not also be an index tap.
        if matches!(gesture, Gesture::IndexTap | Gesture::IndexDouble)
            && (now - self.last_dial_action <= DIAL_STEP_QUIET || now - self.dial_ended_at <= DIAL_RELEASE_QUIET)
        {
            return Vec::new();
        }
        if gesture == Gesture::MiddleHold {
            if now - self.held_at < HOLD_REPEAT {
                return Vec::new();
            }
            self.held_at = now;
            return self.dispatch(gesture, received, now, false);
        }
        if let Some(finger) = gesture.finger() {
            if self.does_something(finger.triple()) {
                if gesture == finger.single() {
                    if self.tap_finger != Some(finger)
                        || self.taps.last().is_some_and(|&last| now - last > TRIPLE_TAP_GAP)
                    {
                        self.taps.clear();
                        self.tap_finger = Some(finger);
                    }
                    self.taps.push(now);
                    if self.taps.len() >= 3 {
                        self.taps.clear();
                        self.held = None;
                        self.tripled_at = now;
                        return self.dispatch(finger.triple(), received, now, false);
                    }
                } else if now - self.tripled_at < TRIPLE_ECHO {
                    // The third tap's own double tap: part of the triple.
                    return Vec::new();
                } else {
                    // This double tap may be the start of a triple tap.
                    self.held = Some(Held { gesture, fire_at: now + TRIPLE_TAP_GAP, received_at: received });
                    return Vec::new();
                }
            }
            // A double tap supersedes the single tap(s) it was made of.
            if gesture == finger.double() && self.held.is_some_and(|held| held.gesture == finger.single()) {
                self.held = None;
            }
            // A single tap waits to see whether it is the start of its double tap; with a
            // triple tap in play it waits out the whole triple (slow taps come without the
            // band's double tap), else a triple would also run it.
            if gesture == finger.single() && self.does_something(gesture) {
                let triple = self.does_something(finger.triple());
                if triple || self.does_something(finger.double()) {
                    match &mut self.held {
                        Some(held) if held.gesture == gesture => {
                            held.fire_at = held.fire_at.max(now + if triple { TRIPLE_TAP_GAP } else { DOUBLE_EXTEND })
                        }
                        _ => {
                            self.held = Some(Held {
                                gesture,
                                fire_at: now + if triple { TRIPLE_TAP_GAP } else { DOUBLE_TAP_WAIT },
                                received_at: received,
                            })
                        }
                    }
                    return Vec::new();
                }
            }
        }
        self.dispatch(gesture, received, now, false)
    }

    /// A recognized gesture: report it, then do its action if the rules allow.
    fn dispatch(&mut self, gesture: Gesture, received_at: f64, now: f64, was_held: bool) -> Vec<Output<A>> {
        self.status.gestures += 1;
        self.status.last_gesture = Some(gesture.label());
        let mut out = vec![Output::Gesture(gesture)];
        let Some(action) = self.action(gesture).cloned() else {
            return out;
        };
        if self.practice {
            if let Action::Run(action) = action {
                out.push(Output::Practiced(action));
            }
            return out;
        }
        match action {
            Action::Builtin(Builtin::Controls) => {
                if self.live {
                    out.extend(self.toggle(now));
                }
            }
            _ if !self.enabled => {}
            Action::Builtin(Builtin::NextProfile) => {
                if self.live {
                    out.extend(self.step(1));
                }
            }
            Action::Builtin(Builtin::PreviousProfile) => {
                if self.live {
                    out.extend(self.step(-1));
                }
            }
            Action::Run(action) => {
                let allowed = if was_held {
                    self.gate.allows_held(received_at, true, now, self.live)
                } else {
                    self.gate.allows(received_at, now, self.live, true)
                };
                if allowed {
                    self.status.last_action = Some(action.clone());
                    out.push(Output::Run(action));
                }
            }
        }
        out
    }

    /// Next (+1) or previous (−1) profile, wrapping around.
    fn step(&mut self, step: i8) -> Vec<Output<A>> {
        if let Some(app) = self.profiles.held_by(self.foreground.as_deref()) {
            return vec![Output::ProfileHeld { app: app.to_owned() }];
        }
        let count = self.profiles.list.len();
        if count < 2 {
            return Vec::new();
        }
        let before = self.active();
        self.profiles.picked = (self.profiles.picked as isize + isize::from(step)).rem_euclid(count as isize) as usize;
        self.switched(before, step)
    }

    fn switched(&mut self, before: usize, step: i8) -> Vec<Output<A>> {
        let index = self.active();
        self.status.profile = index;
        if index == before {
            return Vec::new();
        }
        vec![Output::Profile { index, step }]
    }

    fn dial(&self) -> Option<&Dial<A>> {
        match &self.dial_override {
            Some(dial) => dial.as_ref(),
            None => self.profiles.list[self.active()].dial.as_ref(),
        }
    }

    fn dial_state(&mut self, engaged: bool, now: f64) {
        if !self.live {
            self.reset_dial();
            return;
        }
        // A pinch that turned has just ended: its release is not a tap.
        if !engaged && self.dial_turned {
            self.dial_ended_at = now;
        }
        self.dial_turned = false;
        self.dial_engaged = engaged;
        self.reset_dial();
        if engaged && (self.enabled || self.practice) {
            self.dial_armed = true;
            self.dial_gate.arm(now);
        }
    }

    fn dial_turn(&mut self, rotation: f64, now: f64) -> Vec<Output<A>> {
        if !self.live || !self.hand_confirmed || !self.dial_engaged || !rotation.is_finite() {
            return Vec::new();
        }
        // The same intended turn gives the opposite gyro sign on the left wrist.
        let delta = if self.hand == Some(Hand::Left) { -rotation } else { rotation };
        self.dial_turned = true;
        if !(self.enabled || self.practice) || !self.dial_armed || self.dial().is_none() {
            return Vec::new();
        }
        if !self.dial_gate.allows(now, now, self.live, true) {
            return Vec::new();
        }
        let steps = self.dial_router.turn(delta, self.options.dial_sensitivity, now);
        if steps == 0 {
            return Vec::new();
        }
        self.last_dial_action = now;
        let dial = self.dial().expect("checked above");
        let action = if steps > 0 { dial.up.clone() } else { dial.down.clone() };
        self.status.last_gesture = Some(if steps > 0 { "wrist turn +" } else { "wrist turn \u{2212}" });
        if self.practice {
            return vec![Output::Practiced(action)];
        }
        self.status.last_action = Some(action.clone());
        vec![Output::Run(action)]
    }

    fn desired_hand(&self) -> Option<Hand> {
        if let Some(hand) = self.hand_override {
            return Some(hand);
        }
        match self.options.hand {
            HandSetting::Band => None,
            HandSetting::Left => Some(Hand::Left),
            HandSetting::Right => Some(Hand::Right),
        }
    }

    fn maybe_request_hand(&mut self) -> Vec<Output<A>> {
        match (self.desired_hand(), self.hand) {
            (Some(wanted), Some(current))
                if self.live && self.hand_confirmed && wanted != current && !self.hand_requested =>
            {
                self.hand_requested = true;
                vec![Output::SetHand(wanted)]
            }
            _ => Vec::new(),
        }
    }

    fn reset_dial(&mut self) {
        self.dial_armed = false;
        self.dial_gate.pause();
        self.dial_router.reset();
    }

    fn suspend(&mut self) {
        self.gate.pause();
        self.reset_dial();
        self.dial_engaged = false;
    }
}
```

Export the remaining public types: change the `pub use` line in `src/controls/mod.rs` (already above) and make sure `HandSetting`, `Options`, `Output`, `ControlStatus` and `Controls` are `pub` (they are). Remove the three `#[allow(dead_code)]` lines added in Task 2.

- [ ] **Step 4: Run them to see them pass**

Run: `cargo test --test controls_triples --test controls_profiles 2>&1 | grep -E "test result|FAILED|panicked"`

Expected: `test result: ok. 7 passed` and `test result: ok. 6 passed`.

- [ ] **Step 5: Clippy, the whole suite, commit**

```bash
cargo clippy --all-targets -- -D warnings 2>&1 | tail -1      # Finished …
cargo test 2>&1 | grep -cE "FAILED|^error"                      # 0
git add src/controls tests/controls_common tests/controls_triples.rs
git commit -q -m "controls: the gesture engine, from the Android controller, on profiles and built-ins

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

---

### Task 4: The Linux controller's 24 tests, ported

**Files:**
- Create: `tests/controls_linux.rs`
- Read (source of truth): `~/Projects/air-gestures/air-gesturesd/tests/controller.rs`

Port **every** test in that file, keeping its name and what it checks. Use `mod controls_common; use controls_common::*;` for the helpers.

| Linux test code | Ported to |
|---|---|
| `Config::default()` with `config.gestures.<key> = "cmd"` | `profile("p", &[(Gesture::<Key>, run("cmd"))])` with only the bindings the test sets or relies on (read the Linux defaults in `air-gesturesd/src/config.rs:75-103` when a test relies on one) |
| `config.band.toggle = ToggleGesture::MiddleHold` / `IndexTriple` / `MiddleTriple` | that gesture bound to `CONTROLS` |
| `config.band.on_toggle = "…"` plus asserting the exported command | assert `toggles(&out) == [true]` (or `[false]`); the hook is now the platform's job |
| `config.band.autostart = false` | `live_with(Options { autostart: false, ..Options::default() }, …)` |
| `config.band.hand = HandSetting::Left` | `Options { hand: HandSetting::Left, .. }` (`band_core::controls::HandSetting`) |
| `config.dial` target Volume with `volume_up`/`volume_down` commands | the profile's `dial = dial("vol-up", "vol-down")` with the same strings |
| switching the dial target to brightness | `c.set_dial(dial("bri-up", "bri-down"))` |
| target `Off` | `c.set_dial(None)` |
| `config.dial.sensitivity` | `Options { dial_sensitivity, .. }` |
| `Controller::new(config)` then `on_event(&Event::Connected, t)` | `live(...)`, or `Controls::new` plus `on_event` when the test needs a non-zero connect time |
| `held_tap_due()` / `fire_held_tap(t)` | `next_deadline()` / `poll(t)` |
| `Command::Run(x)` | `Output::Run(x)` (use `runs(&out)`) |
| `Command::SetHand(h)` | `Output::SetHand(h)` |
| `controller.set_config(config)` (a reload) | `c.set_options(options)` for hand tests, `c.set_profiles(...)` for binding tests |
| `status.hand == Some("left")` | `status().hand == Some(Hand::Left)` |
| `status.dial` assertions | drop them; the dial target is platform state now (plan B) |

Two Linux tests change meaning on purpose. Keep their names, but assert the new behaviour and add a comment saying why:
- **`slow_taps_are_not_a_triple_tap`:** keep as is. It must still pass: taps more than 0.45 s apart are not a triple.
- **`the_toggle_fingers_double_tap_waits_for_a_possible_third_tap`:** keep it. Also add a test, `a_slow_toggle_triple_runs_no_single_tap`. It is the Android slow-triple test from Task 3, with `IndexTriple` bound to `CONTROLS` and `IndexTap` to `run("play")`. It checks `runs(&out).is_empty()` and `toggles(&out) == [false]`. This is the Linux bug the shared engine fixes.

- [ ] **Step 1: Write `tests/controls_linux.rs` with all 24 ported tests, plus `a_slow_toggle_triple_runs_no_single_tap`**
- [ ] **Step 2: Run it**

Run: `cargo test --test controls_linux 2>&1 | grep -E "test |test result"`

Expected: `test result: ok. 25 passed`.

If a test fails, compare against the Linux controller (`air-gesturesd/src/controller.rs`). Fix the **engine** only when the Linux behaviour is the intended one per the spec. Otherwise report the difference: do not loosen an assertion silently.

- [ ] **Step 3: Clippy and commit**

```bash
cargo clippy --all-targets -- -D warnings 2>&1 | tail -1
git add tests/controls_linux.rs src/controls
git commit -q -m "controls: the Linux controller's tests, on the shared engine

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

---

### Task 5: Built-ins anywhere, and the new rules

**Files:**
- Create: `tests/controls_builtins.rs`

- [ ] **Step 1: Write the tests**

```rust
mod controls_common;

use band_core::controls::{Action, CallBinding, Gesture, Output};
use band_core::events::Event;
use controls_common::*;

#[test]
fn controls_on_off_works_on_any_gesture_and_only_it_works_while_off() {
    let mut c = live(profiles(vec![profile(
        "p",
        &[(Gesture::SwipeLeft, CONTROLS), (Gesture::SwipeRight, run("next-workspace"))],
    )]));
    assert_eq!(toggles(&gesture(&mut c, "thumb", "left", 1, 1.0)), [false]);
    assert!(c.status().paused);
    assert!(runs(&gesture(&mut c, "thumb", "right", 2, 2.0)).is_empty());
    assert_eq!(toggles(&gesture(&mut c, "thumb", "left", 3, 3.0)), [true]);
    assert_eq!(runs(&gesture(&mut c, "thumb", "right", 4, 4.0)), ["next-workspace"]);
}

#[test]
fn a_profile_switch_can_sit_on_a_double_tap() {
    let mut c = live(profiles(vec![
        profile("a", &[(Gesture::IndexDouble, NEXT)]),
        profile("b", &[(Gesture::IndexDouble, PREVIOUS)]),
    ]));
    gesture(&mut c, "index", "tap", 1, 1.0);
    let out = gesture(&mut c, "index", "doubletap", 2, 1.25);
    assert_eq!(switches(&out), [(1, 1)]);
    assert_eq!(c.active(), 1);
    gesture(&mut c, "index", "tap", 3, 3.0);
    assert_eq!(switches(&gesture(&mut c, "index", "doubletap", 4, 3.25)), [(0, -1)]);
}

#[test]
fn next_and_previous_wrap_around() {
    let three = || profiles(vec![
        profile("a", &[(Gesture::SwipeUp, NEXT), (Gesture::SwipeDown, PREVIOUS)]),
        profile("b", &[(Gesture::SwipeUp, NEXT), (Gesture::SwipeDown, PREVIOUS)]),
        profile("c", &[(Gesture::SwipeUp, NEXT), (Gesture::SwipeDown, PREVIOUS)]),
    ]);
    let mut c = live(three());
    assert_eq!(switches(&gesture(&mut c, "thumb", "down", 1, 1.0)), [(2, -1)]);
    assert_eq!(switches(&gesture(&mut c, "thumb", "up", 2, 2.0)), [(0, 1)]);
}

#[test]
fn a_single_tap_does_not_wait_for_a_triple_that_does_nothing() {
    // One profile: the triple's next-profile can't act, so the tap runs at once.
    let mut c = live(profiles(vec![profile(
        "solo",
        &[(Gesture::IndexTap, run("play")), (Gesture::IndexTriple, NEXT)],
    )]));
    assert_eq!(runs(&gesture(&mut c, "index", "tap", 1, 1.0)), ["play"]);
}

#[test]
fn an_app_with_its_own_profile_holds_it_and_its_taps_do_not_wait() {
    let mut list = profiles(vec![
        profile("a", &[(Gesture::IndexTap, run("play")), (Gesture::IndexTriple, NEXT)]),
        profile("vlc", &[(Gesture::IndexTap, run("play")), (Gesture::IndexTriple, NEXT)]),
    ]);
    list.apps.insert("org.videolan.vlc".into(), 1);
    let mut c = live(list);
    assert_eq!(switches(&c.set_foreground(Some("org.videolan.vlc".into()))), [(1, 0)]);
    // No wait: the triple can't switch here.
    assert_eq!(runs(&gesture(&mut c, "index", "tap", 1, 1.0)), ["play"]);
    // A slow third tap: three plain taps, and no switch.
    gesture(&mut c, "index", "tap", 2, 1.3);
    let out = gesture(&mut c, "index", "tap", 3, 1.6);
    assert!(switches(&out).is_empty());
    assert_eq!(switches(&c.set_foreground(None)), [(0, 0)]);
}

#[test]
fn a_switch_refused_by_the_app_in_front_says_which_app() {
    let mut list = profiles(vec![
        profile("a", &[(Gesture::SwipeUp, NEXT)]),
        profile("b", &[(Gesture::SwipeUp, NEXT)]),
    ]);
    list.apps.insert("com.example.reader".into(), 0);
    let mut c = live(list);
    c.set_foreground(Some("com.example.reader".into()));
    // The reader's profile has no triple in play, so the swipe itself is dispatched.
    let out = gesture(&mut c, "thumb", "up", 1, 1.0);
    assert!(out.contains(&Output::ProfileHeld { app: "com.example.reader".into() }));
}

#[test]
fn the_call_layer_overrides_then_steps_back() {
    let mut list = profiles(vec![profile(
        "a",
        &[(Gesture::IndexTap, run("play")), (Gesture::MiddleTap, run("mute"))],
    )]);
    list.calls.insert(Gesture::IndexTap, CallBinding::Do(run("call.answer")));
    list.calls.insert(Gesture::MiddleTap, CallBinding::Nothing);
    let mut c = live(list);
    c.set_in_call(true);
    assert_eq!(runs(&gesture(&mut c, "index", "tap", 1, 1.0)), ["call.answer"]);
    assert!(runs(&gesture(&mut c, "middle", "tap", 2, 2.0)).is_empty());
    c.set_in_call(false);
    assert_eq!(runs(&gesture(&mut c, "index", "tap", 3, 3.0)), ["play"]);
}

#[test]
fn a_builtin_in_the_call_layer_acts() {
    let mut list = profiles(vec![profile("a", &[])]);
    list.calls.insert(Gesture::SwipeDown, CallBinding::Do(CONTROLS));
    let mut c = live(list);
    c.set_in_call(true);
    assert_eq!(toggles(&gesture(&mut c, "thumb", "down", 1, 1.0)), [false]);
}

#[test]
fn practice_reports_without_acting() {
    let mut c = live(profiles(vec![
        profile("a", &[(Gesture::IndexTap, run("play")), (Gesture::MiddleHold, CONTROLS), (Gesture::SwipeUp, NEXT)]),
        profile("b", &[]),
    ]));
    c.set_practice(true);
    let tap = gesture(&mut c, "index", "tap", 1, 1.0);
    assert_eq!(tap, [Output::Gesture(Gesture::IndexTap), Output::Practiced("play".into())]);
    let hold = gesture(&mut c, "middle", "hold", 2, 2.0);
    assert_eq!(hold, [Output::Gesture(Gesture::MiddleHold)]);
    assert!(!c.status().paused);
    assert_eq!(gesture(&mut c, "thumb", "up", 3, 3.0), [Output::Gesture(Gesture::SwipeUp)]);
    assert_eq!(c.active(), 0);
}

#[test]
fn practice_works_while_the_controls_are_off() {
    let mut c = live(profiles(vec![profile("a", &[(Gesture::IndexTap, run("play"))])]));
    c.pause();
    c.set_practice(true);
    assert!(gesture(&mut c, "index", "tap", 1, 1.0).contains(&Output::Practiced("play".into())));
}

#[test]
fn every_gesture_is_reported_even_while_off() {
    let mut c = live(profiles(vec![profile("a", &[(Gesture::SwipeLeft, run("x"))])]));
    c.pause();
    assert_eq!(gestures(&gesture(&mut c, "thumb", "left", 1, 1.0)), [Gesture::SwipeLeft]);
    assert_eq!(c.status().gestures, 1);
}

#[test]
fn new_bindings_keep_a_held_tap_and_the_dial() {
    let bindings = [(Gesture::IndexTap, run("play")), (Gesture::IndexDouble, run("dial-switch"))];
    let mut first = profile("a", &bindings);
    first.dial = dial("up", "down");
    let mut c = live(profiles(vec![first.clone()]));
    c.on_event(&Event::Handedness(band_core::events::Hand::Right), 0.1);
    gesture(&mut c, "index", "tap", 1, 1.0); // held for its double
    c.set_profiles(profiles(vec![first]));
    assert_eq!(runs(&c.poll(1.45)), ["play"]);
    c.on_event(&Event::DialState(true), 2.0);
    c.set_profiles(profiles(vec![{
        let mut p = profile("a", &bindings);
        p.dial = dial("up2", "down2");
        p
    }]));
    let mut out = Vec::new();
    for step in 0..10 {
        out.extend(c.on_event(&Event::DialTurn(3.0), 2.1 + f64::from(step) * 0.1));
    }
    assert!(runs(&out).iter().all(|a| a == "up2"), "{out:?}");
    assert!(!runs(&out).is_empty());
}

#[test]
fn pause_and_resume_report_once() {
    let mut c = live(profiles(vec![profile("a", &[])]));
    assert_eq!(toggles(&c.pause()), [false]);
    assert!(c.pause().is_empty());
    assert_eq!(toggles(&c.resume(1.0)), [true]);
    assert!(c.resume(2.0).is_empty());
}

#[test]
fn picking_a_profile_reports_the_switch_unless_an_app_holds_one() {
    let mut list = profiles(vec![profile("a", &[]), profile("b", &[])]);
    list.apps.insert("app".into(), 0);
    let mut c = live(list);
    assert_eq!(switches(&c.pick(1)), [(1, 0)]);
    c.set_foreground(Some("app".into()));
    assert!(c.pick(0).is_empty() || c.active() == 0);
    assert!(c.pick(9).is_empty());
}

#[test]
fn a_run_action_can_be_anything_the_app_understands() {
    let mut c: band_core::controls::Controls<String> =
        live(profiles(vec![profile("a", &[(Gesture::MiddleHold, Action::Run("lock-screen".into()))])]));
    assert_eq!(runs(&gesture(&mut c, "middle", "hold", 1, 1.0)), ["lock-screen"]);
    // The band repeats a hold; it acts once.
    assert!(runs(&gesture(&mut c, "middle", "hold", 2, 1.4)).is_empty());
}
```

- [ ] **Step 2: Run them**

Run: `cargo test --test controls_builtins 2>&1 | grep -E "test |test result"`

Expected: `test result: ok. 15 passed`.

If one fails, read the assertion message, fix the engine where it contradicts the spec, and re-run. If the spec itself looks wrong for that case, stop and report it; do not edit the test to match.

- [ ] **Step 3: Clippy and commit**

```bash
cargo clippy --all-targets -- -D warnings 2>&1 | tail -1
git add tests/controls_builtins.rs src/controls
git commit -q -m "controls: built-ins on any gesture, practice, the call layer, apps holding a profile

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

---

### Task 6: Version and changelog

**Files:**
- Modify: `Cargo.toml` (`version = "0.5.0"`), `CHANGELOG.md`

- [ ] **Step 1: Bump and describe**

In `Cargo.toml`, change `version = "0.4.0"` to `version = "0.5.0"`.

At the top of `CHANGELOG.md`, under `# Changelog`, add:

```markdown
## 0.5.0

- `controls`: the gesture layer both apps used to keep in their own controllers. Its parts:
  - single, double and triple taps, and the hold;
  - the pinch-and-turn dial;
  - controls on/off;
  - handedness;
  - profiles: an app's own profile, next/previous, and a call layer on top;
  - a practice mode that reports without acting.

  Controls on/off and next/previous profile are built-in actions that can go on any gesture.
  The first profile defaults to the middle hold for on/off and the triple taps for profiles.
  A slow triple tap no longer runs its finger's single tap first, whichever action the triple has.
- A band busy with another device now says so, instead of "Missing protobuf integer".
```

- [ ] **Step 2: Everything green**

```bash
cargo test 2>&1 | grep -E "^error|FAILED" | wc -l                 # 0
cargo clippy --all-targets -- -D warnings 2>&1 | tail -1         # Finished …
```

- [ ] **Step 3: Commit**

```bash
git add Cargo.toml Cargo.lock CHANGELOG.md
git commit -q -m "0.5.0: the shared controls layer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

Stop here. Merging `controls` into `main` and pushing happen only with the owner's OK. Plans B and C use this branch's commit locally.
