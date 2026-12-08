# A1: Band controls above the profiles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Controls on/off, Next profile and Previous profile out of the profiles into one band-wide `BandControls` setting that wins over every profile and the call layer; profiles hold plain actions; a profile's action on a band-control gesture is kept but never runs ("paused").

**Architecture:** In `band-core/src/controls/profiles.rs` the `Action<A>` enum goes away (profiles and the call layer hold `A`), `Profiles` gains `band: BandControls`, and `uses()` / `paused()` report what sits on a gesture. In `src/controls/mod.rs` one resolver decides what a gesture does: band control first, then the call layer, then the profile. Tests in `tests/controls_*.rs` are converted and a new `tests/controls_band.rs` pins the new rules.

**Tech Stack:** Rust 2024 (band-core crate), cargo test, clippy. Spec: `docs/superpowers/specs/2026-10-25-shared-controls-design.md` (revised 2026-10-25).

**House rules:** work on the local `controls` branch of `~/Projects/band-core`; do NOT run `cargo fmt` (the crate isn't rustfmt-clean by convention); never push; commit trailers:
```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo
```
`tests/fixtures/recordings/` is untracked on purpose: don't add it in this plan.

---

## File structure

- Modify `src/controls/profiles.rs`: `BandControls`, `Place`, `Use`, plain-`A` profiles and call layer, new `warnings`, `uses`, `paused`; remove `Action`, `Profile::add_builtin_defaults`, `Profile::has`.
- Modify `src/controls/mod.rs`: re-exports; `Resolved` + `resolve_in` replace `action`/`action_in`; `does_something` and `dispatch` use it.
- Modify `tests/controls_common/mod.rs`, `tests/controls_builtins.rs`, `tests/controls_triples.rs`, `tests/controls_timing.rs`, `tests/controls_linux.rs`, `tests/controls_profiles.rs`.
- Create `tests/controls_band.rs`.
- Modify `CHANGELOG.md` (band-core's, Unreleased section).

---

### Task 1: The types in `profiles.rs`

**Files:**
- Modify: `src/controls/profiles.rs`
- Modify: `src/controls/mod.rs:10` (re-exports only)

- [ ] **Step 1: Replace `Action`, `Profile` helpers, `CallBinding`, `Warning`, `Profiles` in `src/controls/profiles.rs`**

Delete the `Action<A>` enum and its doc comment. Change `Profile`, `CallBinding`, `Warning` and `Profiles` and add the new types so the file's tail (from `/// Pinch and turn` to the end) reads exactly:

```rust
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
    /// Gestures without an entry do nothing. An entry on a band-control gesture is kept but
    /// doesn't run (it's "paused") while that band control is there.
    pub gestures: BTreeMap<Gesture, A>,
    /// `None`: the dial does nothing.
    pub dial: Option<Dial<A>>,
}

impl<A> Profile<A> {
    pub fn new(name: &str) -> Self {
        Self { name: name.into(), gestures: BTreeMap::new(), dial: None }
    }
}

/// During a call, per gesture, on top of the active profile.
#[derive(Debug, Clone, PartialEq)]
pub enum CallBinding<A> {
    AsUsual,
    Nothing,
    Do(A),
}

/// Controls on/off, next and previous profile: one gesture each, above every profile, the
/// call layer and an app's own profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BandControls {
    pub controls: Option<Gesture>,
    pub next: Option<Gesture>,
    pub previous: Option<Gesture>,
}

impl BandControls {
    /// Today's gestures: middle hold, index triple tap, middle triple tap.
    pub fn defaults() -> Self {
        Self {
            controls: Some(Gesture::MiddleHold),
            next: Some(Gesture::IndexTriple),
            previous: Some(Gesture::MiddleTriple),
        }
    }

    /// The band control on this gesture. Two on one gesture is the caller's mistake: Controls
    /// wins, then Next, then Previous.
    pub fn on(&self, gesture: Gesture) -> Option<Builtin> {
        Builtin::ALL.into_iter().find(|&builtin| self.gesture(builtin) == Some(gesture))
    }

    pub fn gesture(&self, builtin: Builtin) -> Option<Gesture> {
        match builtin {
            Builtin::Controls => self.controls,
            Builtin::NextProfile => self.next,
            Builtin::PreviousProfile => self.previous,
        }
    }
}

/// Where an action on a gesture sits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Profile(usize),
    Calls,
}

/// An action on a gesture, and where (see [`Profiles::uses`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Use<'a, A> {
    pub place: Place,
    pub action: &'a A,
}

/// Something about the band controls the user may want to fix (never blocking).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Warning {
    /// No gesture turns the controls on/off: the band can't lock.
    NoControls,
    /// 2+ profiles, but neither next nor previous has a gesture: the band can't switch.
    NoWayOut,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Profiles<A> {
    /// Above every profile and the call layer.
    pub band: BandControls,
    /// Never empty once inside `Controls` (an empty list gets one empty profile).
    pub list: Vec<Profile<A>>,
    pub picked: usize,
    /// App id → that app's own profile, active while the app is in front.
    pub apps: BTreeMap<String, usize>,
    pub calls: BTreeMap<Gesture, CallBinding<A>>,
}

impl<A> Profiles<A> {
    /// One profile, no band controls, nothing else.
    pub fn single(profile: Profile<A>) -> Self {
        Self { band: BandControls::default(), list: vec![profile], picked: 0, apps: BTreeMap::new(), calls: BTreeMap::new() }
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
        if self.band.controls.is_none() {
            warnings.push(Warning::NoControls);
        }
        if self.list.len() >= 2 && self.band.next.is_none() && self.band.previous.is_none() {
            warnings.push(Warning::NoWayOut);
        }
        warnings
    }

    /// Every action on this gesture: each profile's, in order, then the call layer's
    /// (`CallBinding::Do` only; `Nothing` isn't an action).
    pub fn uses(&self, gesture: Gesture) -> Vec<Use<'_, A>> {
        let mut uses: Vec<Use<'_, A>> = self
            .list
            .iter()
            .enumerate()
            .filter_map(|(index, profile)| profile.gestures.get(&gesture).map(|action| Use { place: Place::Profile(index), action }))
            .collect();
        if let Some(CallBinding::Do(action)) = self.calls.get(&gesture) {
            uses.push(Use { place: Place::Calls, action });
        }
        uses
    }

    /// The actions that don't run because a band control is on their gesture, per band
    /// control (in `Builtin::ALL` order).
    pub fn paused(&self) -> Vec<(Builtin, Gesture, Use<'_, A>)> {
        Builtin::ALL
            .into_iter()
            .filter_map(|builtin| self.band.gesture(builtin).map(|gesture| (builtin, gesture)))
            .flat_map(|(builtin, gesture)| self.uses(gesture).into_iter().map(move |used| (builtin, gesture, used)))
            .collect()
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

Also update the `Builtin` doc comment to: `/// The band controls: what band-core does itself, on the gesture the user picks for each.` and the module doc (line 1–2) to: `//! What each gesture does: the bindable gestures, the band controls above the profiles, the profiles, which one is active and the call layer on top.`

- [ ] **Step 2: Update the re-export in `src/controls/mod.rs`**

Replace line 10:
```rust
pub use profiles::{BandControls, Builtin, CallBinding, Dial, Gesture, Place, Profile, Profiles, Use, Warning};
```

- [ ] **Step 3: Check it doesn't compile yet only where expected**

Run: `cd ~/Projects/band-core && cargo build 2>&1 | grep -E "^error" | head`
Expected: errors only in `src/controls/mod.rs` (uses of `Action`); none in `profiles.rs`. Don't commit yet (Task 2 makes it build).

### Task 2: The resolver in `mod.rs`

**Files:**
- Modify: `src/controls/mod.rs` (the `action`, `action_in`, `does_something` and `dispatch` functions)

- [ ] **Step 1: Add the `Resolved` type** after the `continues` function:

```rust
/// What a gesture does right now.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Resolved<'a, A> {
    /// A band control (above everything).
    Band(Builtin),
    /// The call layer's or the profile's action.
    Run(&'a A),
}
```

- [ ] **Step 2: Replace `action` and `action_in`** with:

```rust
    /// What this gesture does now, in the active profile.
    fn resolve(&self, gesture: Gesture) -> Option<Resolved<'_, A>> {
        self.resolve_in(self.active(), gesture)
    }

    /// What this gesture does in this profile (the active one if it is gone): a band
    /// control, else the call layer while in a call, else the profile's action.
    fn resolve_in(&self, profile: usize, gesture: Gesture) -> Option<Resolved<'_, A>> {
        if let Some(builtin) = self.profiles.band.on(gesture) {
            return Some(Resolved::Band(builtin));
        }
        if self.in_call {
            match self.profiles.calls.get(&gesture) {
                Some(CallBinding::Nothing) => return None,
                Some(CallBinding::Do(action)) => return Some(Resolved::Run(action)),
                Some(CallBinding::AsUsual) | None => {}
            }
        }
        let profile = self.profiles.list.get(profile).unwrap_or(&self.profiles.list[self.active()]);
        profile.gestures.get(&gesture).map(Resolved::Run)
    }
```

- [ ] **Step 3: Replace `does_something`** with:

```rust
    /// Whether this gesture would do anything (a profile switch needs 2+ profiles and no app
    /// holding its own).
    fn does_something(&self, gesture: Gesture) -> bool {
        match self.resolve(gesture) {
            None => false,
            Some(Resolved::Band(Builtin::NextProfile | Builtin::PreviousProfile)) => {
                self.profiles.list.len() >= 2 && self.profiles.held_by(self.foreground.as_deref()).is_none()
            }
            Some(_) => true,
        }
    }
```

- [ ] **Step 4: Replace the body of `dispatch` after the status lines** so the whole function reads:

```rust
    /// A recognized gesture: report it, then do what it does in `profile` if the rules allow.
    fn dispatch(&mut self, gesture: Gesture, received_at: f64, now: f64, was_held: bool, profile: usize) -> Vec<Output<A>> {
        self.status.gestures += 1;
        self.status.last_gesture = Some(gesture.label());
        let mut out = vec![Output::Gesture(gesture)];
        let resolved = match self.resolve_in(profile, gesture) {
            None => return out,
            Some(Resolved::Band(builtin)) => Resolved::Band(builtin),
            Some(Resolved::Run(action)) => {
                let action = action.clone();
                if self.practice {
                    out.push(Output::Practiced(action));
                    return out;
                }
                if !self.enabled {
                    return out;
                }
                let allowed = if was_held {
                    self.gate.allows_held(received_at, true, now, self.live)
                } else {
                    self.gate.allows(received_at, now, self.live, true)
                };
                if allowed {
                    self.status.last_action = Some(action.clone());
                    out.push(Output::Run(action));
                }
                return out;
            }
        };
        // Band controls: not in practice; next/previous only while the controls are on.
        if self.practice || !self.live {
            return out;
        }
        match resolved {
            Resolved::Band(Builtin::Controls) => out.extend(self.toggle(now)),
            Resolved::Band(_) if !self.enabled => {}
            Resolved::Band(Builtin::NextProfile) => out.extend(self.step(1)),
            Resolved::Band(Builtin::PreviousProfile) => out.extend(self.step(-1)),
            Resolved::Run(_) => unreachable!("handled above"),
        }
        out
    }
```

- [ ] **Step 5: Fix the remaining `Action` uses**

Run: `cargo build 2>&1 | grep -E "^error" -A5 | head -40`
Expected: no errors in `src/`. (The module doc of `mod.rs` line 1–6 stays; add "band controls above the profiles" after "keeps the controls on or off,".) If any `Action::` remains in `src/`, replace it per the resolver above.

- [ ] **Step 6: Commit (tests still red, that's Task 3)**

```bash
cd ~/Projects/band-core && git add src/controls && git commit -m "controls: band controls above the profiles; profiles hold plain actions

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

### Task 3: Convert the existing tests

**Files:**
- Modify: `tests/controls_common/mod.rs`, `tests/controls_builtins.rs`, `tests/controls_triples.rs`, `tests/controls_timing.rs`, `tests/controls_linux.rs`, `tests/controls_profiles.rs`

- [ ] **Step 1: Rewrite the helpers in `tests/controls_common/mod.rs`**

Replace the `use` line, the three consts, `run`, `profile` and `profiles` with:

```rust
use band_core::controls::{BandControls, Controls, Dial, Gesture, Options, Output, Profile, Profiles};
use band_core::events::{Event, GestureMessage};

pub fn run(command: &str) -> String {
    command.into()
}

pub fn profile(name: &str, bindings: &[(Gesture, String)]) -> Profile<String> {
    let mut profile = Profile::new(name);
    profile.gestures.extend(bindings.iter().cloned());
    profile
}

/// No band controls (as the Linux default).
pub fn profiles(list: Vec<Profile<String>>) -> Profiles<String> {
    Profiles { band: BandControls::default(), list, picked: 0, apps: BTreeMap::new(), calls: BTreeMap::new() }
}

/// These band controls: (controls on/off, next, previous).
pub fn band(controls: Option<Gesture>, next: Option<Gesture>, previous: Option<Gesture>) -> BandControls {
    BandControls { controls, next, previous }
}

pub fn with_band(mut list: Profiles<String>, band: BandControls) -> Profiles<String> {
    list.band = band;
    list
}
```
Keep `dial`, `live`, `live_with`, `message`, `gesture`, `triple`, `runs`, `switches`, `toggles`, `gestures` as they are.

- [ ] **Step 2: Conversion rules for every test file**

Apply mechanically:
1. `Action::Run(x)` → `x` (a `String`); `Action<String>` in helper signatures → `String`; drop `Action`/`Builtin` from `use` lines where unused.
2. A binding `(G, CONTROLS)` / `(G, NEXT)` / `(G, PREVIOUS)` inside a profile → remove it from the profile and set it on the band: wrap the `profiles(…)` call in `with_band(…, band(Some(G), None, None))` (controls), `band(None, Some(G), None)` (next) or `band(None, None, Some(G))` (previous), combining when a test uses several.
3. Tests whose meaning changes because band controls are global — rewrite exactly as follows:

`tests/controls_builtins.rs`:
```rust
#[test]
fn a_profile_switch_can_sit_on_a_double_tap() {
    let mut c = live(with_band(profiles(vec![profile("a", &[]), profile("b", &[])]), band(None, Some(Gesture::IndexDouble), None)));
    gesture(&mut c, "index", "tap", 1, 1.0);
    assert_eq!(switches(&gesture(&mut c, "index", "doubletap", 2, 1.25)), [(1, 1)]);
    gesture(&mut c, "index", "tap", 3, 3.0);
    // Next from the last profile wraps to the first.
    assert_eq!(switches(&gesture(&mut c, "index", "doubletap", 4, 3.25)), [(0, 1)]);
}

#[test]
fn a_band_control_wins_over_the_call_layer() {
    let mut list = with_band(profiles(vec![profile("a", &[])]), band(Some(Gesture::SwipeDown), None, None));
    list.calls.insert(Gesture::SwipeDown, CallBinding::Do(run("call.hangup")));
    let mut c = live(list);
    c.set_in_call(true);
    let out = gesture(&mut c, "thumb", "down", 1, 1.0);
    assert_eq!(toggles(&out), [false]);
    assert!(runs(&out).is_empty());
}

#[test]
fn while_off_the_lock_works_even_where_the_call_layer_says_otherwise() {
    let mut list = with_band(profiles(vec![profile("a", &[])]), band(Some(Gesture::MiddleHold), None, None));
    list.calls.insert(Gesture::MiddleHold, CallBinding::Nothing);
    list.calls.insert(Gesture::SwipeDown, CallBinding::Do(run("call.hangup")));
    let mut c = live(list);
    c.set_in_call(true);
    // On: the band control wins over the call layer; other call bindings run.
    assert_eq!(toggles(&gesture(&mut c, "middle", "hold", 1, 1.0)), [false]);
    assert!(runs(&gesture(&mut c, "thumb", "down", 2, 2.0)).is_empty(), "off now");
    assert_eq!(toggles(&gesture(&mut c, "middle", "hold", 3, 4.0)), [true]);
    assert_eq!(runs(&gesture(&mut c, "thumb", "down", 4, 5.0)), ["call.hangup"]);
}

#[test]
fn while_off_a_lock_triple_is_still_waited_for_in_a_call() {
    let mut list = with_band(
        profiles(vec![profile("a", &[(Gesture::MiddleTap, run("mute"))])]),
        band(Some(Gesture::MiddleTriple), None, None),
    );
    list.calls.insert(Gesture::MiddleTriple, CallBinding::Nothing);
    let mut c = live(list);
    c.set_in_call(true);
    c.pause();
    let out = triple(&mut c, "middle", 2.0);
    assert_eq!(toggles(&out), [true]);
    assert!(runs(&out).is_empty());
}
```
Delete `a_builtin_in_the_call_layer_acts` (replaced by `a_band_control_wins_over_the_call_layer`). In `practice_reports_without_acting` the band is `band(Some(Gesture::MiddleHold), Some(Gesture::SwipeUp), None)` and the profile keeps only `(Gesture::IndexTap, run("play"))`; assertions unchanged.

`tests/controls_triples.rs`: `two(bindings)` becomes
```rust
/// Two profiles (the first with these bindings) and today's band controls.
fn two(bindings: &[(Gesture, String)]) -> band_core::controls::Controls<String> {
    live(with_band(profiles(vec![profile("one", bindings), profile("two", &[])]), band_core::controls::BandControls::defaults()))
}
```
Remove `(Gesture::IndexTriple, NEXT)` / `(Gesture::MiddleTriple, PREVIOUS)` / `(Gesture::MiddleHold, CONTROLS)` entries from the bindings passed to `two` and to `profile` in this file; `with_one_profile_three_taps_are_just_taps` and `new_bindings_mid_triple_keep_counting_its_taps` wrap their `profiles(…)` in `with_band(…, BandControls::defaults())`. Rewrite:
```rust
#[test]
fn a_middle_hold_right_after_a_profile_triple_still_toggles_the_controls() {
    let mut c = two(&[(Gesture::MiddleDouble, run("volume.mute"))]);
    triple(&mut c, "middle", 2.0);
    gesture(&mut c, "middle", "hold", 9, 2.9);
    assert!(c.status().paused);
}
```

`tests/controls_timing.rs`: `twice` takes `&[(Gesture, String)]`. Rewrite the echo test's setup to
```rust
    let mut c = live(with_band(
        profiles(vec![profile("a", &[]), profile("b", &[(Gesture::IndexDouble, run("b-double"))])]),
        band(None, Some(Gesture::IndexTriple), Some(Gesture::MiddleTriple)),
    ));
```
(the assertions stay). Other tests in this file follow rule 2.

`tests/controls_linux.rs`: `with_toggle_tap()` → profile `[(SwipeLeft, run(LEFT)), (MiddleDouble, run(MUTE))]` with `band(Some(Gesture::MiddleTriple), None, None)`; `a_slow_toggle_triple_runs_no_single_tap` → profile `[(IndexTap, run("play"))]` with `band(Some(Gesture::IndexTriple), None, None)`; `with_hold_toggle()` → profile `[(MiddleDouble, run(MUTE))]` with `band(Some(Gesture::MiddleHold), None, None)`; update the doc comments' "bound to the controls on/off" to "the band control for controls on/off".

`tests/controls_profiles.rs`: helper `named(name, &[(Gesture, String)])`; delete `the_builtin_defaults_fill_only_free_gestures`, `warnings_name_profiles_without_a_lock_or_a_way_out` and `a_previous_profile_alone_is_a_way_out` (Task 4 covers them); `the_call_layer_is_part_of_the_profiles` uses `CallBinding::Do("call.answer".into())`; add `band: BandControls::default()` wherever a `Profiles { … }` literal appears; `builtin_keys_are_the_contract_with_both_apps` stays.

- [ ] **Step 3: Run all tests**

Run: `cd ~/Projects/band-core && cargo test 2>&1 | grep -E "^test result|FAILED|panicked" | head -30`
Expected: every `test result: ok`. A failure means a conversion changed a meaning the rules above didn't cover: fix the test setup (band vs profile), never the engine, unless the failure contradicts the spec.

- [ ] **Step 4: Commit**

```bash
git add tests && git commit -m "tests: band controls instead of built-ins in profiles

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

### Task 4: The new rules, pinned

**Files:**
- Create: `tests/controls_band.rs`

- [ ] **Step 1: Write the tests**

```rust
//! Band controls: above every profile, the call layer and an app's own profile; what they
//! cover is paused, not lost.

mod controls_common;

use band_core::controls::{BandControls, Builtin, CallBinding, Gesture, Output, Place, Warning};
use controls_common::*;

fn three_with_lock_on_hold() -> band_core::controls::Profiles<String> {
    let mut list = with_band(
        profiles(vec![
            profile("a", &[(Gesture::MiddleHold, run("a-hold"))]),
            profile("b", &[(Gesture::MiddleHold, run("b-hold"))]),
            profile("vlc", &[(Gesture::MiddleHold, run("vlc-hold"))]),
        ]),
        BandControls::defaults(),
    );
    list.apps.insert("org.videolan.vlc".into(), 2);
    list.calls.insert(Gesture::MiddleHold, CallBinding::Do(run("call-hold")));
    list
}

#[test]
fn a_band_control_wins_in_every_profile_an_apps_own_and_a_call() {
    let mut c = live(three_with_lock_on_hold());
    for (sequence, at, setup) in [(1u64, 1.0, 0), (3, 4.0, 1), (5, 7.0, 2), (7, 10.0, 3)] {
        match setup {
            1 => { c.pick(1); }
            2 => { c.set_foreground(Some("org.videolan.vlc".into())); }
            3 => c.set_in_call(true),
            _ => {}
        }
        let out = gesture(&mut c, "middle", "hold", sequence, at);
        assert_eq!(toggles(&out), [false], "setup {setup}");
        assert!(runs(&out).is_empty(), "setup {setup}: {out:?}");
        assert_eq!(toggles(&gesture(&mut c, "middle", "hold", sequence + 1, at + 1.5)), [true]);
    }
}

#[test]
fn the_gesture_you_locked_with_unlocks_after_an_apps_profile_comes_to_the_front() {
    let mut c = live(three_with_lock_on_hold());
    assert_eq!(toggles(&gesture(&mut c, "middle", "hold", 1, 1.0)), [false]);
    c.set_foreground(Some("org.videolan.vlc".into()));
    assert_eq!(toggles(&gesture(&mut c, "middle", "hold", 2, 3.0)), [true]);
}

#[test]
fn a_paused_action_runs_again_once_its_band_control_moves() {
    let list = || with_band(
        profiles(vec![profile("a", &[(Gesture::MiddleDouble, run("back"))])]),
        band(None, Some(Gesture::MiddleDouble), None),
    );
    let mut c = live(list());
    gesture(&mut c, "middle", "tap", 1, 1.0);
    let out = gesture(&mut c, "middle", "doubletap", 2, 1.25);
    assert!(runs(&out).is_empty(), "paused: {out:?}");
    let mut moved = list();
    moved.band.next = Some(Gesture::IndexTriple);
    c.set_profiles(moved);
    gesture(&mut c, "middle", "tap", 3, 3.0);
    let mut out = gesture(&mut c, "middle", "doubletap", 4, 3.25);
    out.extend(c.poll(5.0));
    assert_eq!(runs(&out), ["back"]);
}

#[test]
fn next_and_previous_do_nothing_while_off_and_their_gesture_stays_theirs() {
    let mut c = live(with_band(
        profiles(vec![profile("a", &[(Gesture::SwipeUp, run("up"))]), profile("b", &[])]),
        band(Some(Gesture::MiddleHold), Some(Gesture::SwipeUp), None),
    ));
    c.pause();
    let out = gesture(&mut c, "thumb", "up", 1, 1.0);
    assert!(switches(&out).is_empty());
    assert!(runs(&out).is_empty());
    assert_eq!(c.active(), 0);
}

#[test]
fn practice_never_acts_on_a_band_control() {
    let mut c = live(with_band(profiles(vec![profile("a", &[]), profile("b", &[])]), BandControls::defaults()));
    c.set_practice(true);
    assert_eq!(gesture(&mut c, "middle", "hold", 1, 1.0), [Output::Gesture(Gesture::MiddleHold)]);
    assert!(switches(&triple(&mut c, "index", 2.0)).is_empty());
    assert!(!c.status().paused);
}

#[test]
fn uses_and_paused_list_every_profile_and_the_call_layer() {
    let list = three_with_lock_on_hold();
    let places: Vec<Place> = list.uses(Gesture::MiddleHold).iter().map(|used| used.place).collect();
    assert_eq!(places, [Place::Profile(0), Place::Profile(1), Place::Profile(2), Place::Calls]);
    let paused: Vec<(Builtin, Gesture, String)> =
        list.paused().iter().map(|(builtin, gesture, used)| (*builtin, *gesture, used.action.clone())).collect();
    assert_eq!(
        paused,
        [
            (Builtin::Controls, Gesture::MiddleHold, "a-hold".to_owned()),
            (Builtin::Controls, Gesture::MiddleHold, "b-hold".to_owned()),
            (Builtin::Controls, Gesture::MiddleHold, "vlc-hold".to_owned()),
            (Builtin::Controls, Gesture::MiddleHold, "call-hold".to_owned()),
        ]
    );
    assert!(list.uses(Gesture::SwipeLeft).is_empty());
}

#[test]
fn a_call_layer_nothing_is_not_a_use() {
    let mut list = profiles(vec![profile("a", &[])]);
    list.calls.insert(Gesture::IndexTap, CallBinding::Nothing);
    assert!(list.uses(Gesture::IndexTap).is_empty());
}

#[test]
fn the_two_warnings() {
    let mut list = profiles(vec![profile("a", &[])]);
    assert_eq!(list.warnings(), [Warning::NoControls]);
    list.list.push(profile("b", &[]));
    assert_eq!(list.warnings(), [Warning::NoControls, Warning::NoWayOut]);
    list.band = band(Some(Gesture::MiddleHold), None, Some(Gesture::MiddleTriple));
    assert!(list.warnings().is_empty(), "previous alone is a way out");
}

#[test]
fn two_band_controls_on_one_gesture_resolve_in_a_fixed_order() {
    let both = band(Some(Gesture::SwipeUp), Some(Gesture::SwipeUp), Some(Gesture::SwipeUp));
    assert_eq!(both.on(Gesture::SwipeUp), Some(Builtin::Controls));
    let next_and_previous = band(None, Some(Gesture::SwipeUp), Some(Gesture::SwipeUp));
    assert_eq!(next_and_previous.on(Gesture::SwipeUp), Some(Builtin::NextProfile));
    assert_eq!(BandControls::defaults().on(Gesture::IndexTriple), Some(Builtin::NextProfile));
    assert_eq!(BandControls::defaults().gesture(Builtin::Controls), Some(Gesture::MiddleHold));
    assert_eq!(BandControls::default().on(Gesture::MiddleHold), None);
}
```

- [ ] **Step 2: Run them**

Run: `cargo test --test controls_band 2>&1 | grep -E "^test |test result"`
Expected: 9 passed. (These exercise code from Tasks 1–2, so they should pass at once; a failure is a real engine bug: fix `resolve_in` / `dispatch`, not the test.)

- [ ] **Step 3: Full suite and clippy**

Run: `cargo test 2>&1 | grep -E "^test result" | grep -v " 0 failed" ; cargo clippy --all-targets 2>&1 | grep -E "^(warning|error)" | sort | uniq -c`
Expected: no failing result lines; no new clippy warnings vs `main` (compare with `git stash; cargo clippy --all-targets …; git stash pop` if unsure).

- [ ] **Step 4: Commit**

```bash
git add tests/controls_band.rs && git commit -m "tests: band controls win everywhere; paused actions come back

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```

### Task 5: Changelog

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1:** Under the existing `## Unreleased` (or the 0.5.0 controls entry if that's where the controls module is described), add:

```markdown
- Band controls: Controls on/off, Next profile and Previous profile sit on one gesture each
  (`Profiles::band`), above every profile, the call layer and an app's own profile.
  Profiles and the call layer hold plain actions; an action on a band-control gesture is
  kept but doesn't run (`Profiles::paused`, `Profiles::uses`). The warnings are now
  `NoControls` and `NoWayOut` for the whole set.
```

- [ ] **Step 2: Commit**

```bash
git add CHANGELOG.md && git commit -m "changelog: band controls

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo"
```
