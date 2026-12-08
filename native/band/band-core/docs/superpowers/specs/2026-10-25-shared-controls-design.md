# Shared controls (gesture layer and profiles) — design

Date: 2026-10-25 · Approved by the owner in conversation the same day.
Part 1 of 3, which includes profiles on Linux. Then index hold and the middle dial, then palm-position overrides.

**Revised 2026-10-25 (band controls):** after the first build was tried on the phone, the owner moved
Controls on/off, Next profile and Previous profile **above the profiles**: one gesture each, the same in
every profile, in apps' own profiles and during calls. Profiles hold only normal actions. A profile's
action on a band-control gesture is kept and shown as paused, and runs again when the band control
moves. Mockups: https://claude.ai/artifact/H6SNBzoLUnqrEQYFEsjCiJ. The sections below are the revised
design; "Changes from the first build" lists what the code on the `controls` branches must change.

## Goal

Everything that turns band events into what the user wants done lives in `band-core`, once, for both
apps.

Today the Linux daemon and the Android bridge each carry a gesture controller:
- `air-gesturesd/src/controller.rs`, 518 lines;
- `rust/bridge/src/controller.rs`, 687 lines.

Android's is a copy of Linux's, with profile triple taps added. Android keeps its profiles in Kotlin.

The owner's rule: **everything that can be in band-core lives in band-core.**

Along the way:
- the lock ("controls on/off") and the profile switch stop being fixed to particular gestures;
- they become **band controls**: each sits on one gesture the user picks (or none), above the profiles;
- the defaults stay as today: middle hold, index triple tap, middle triple tap.

## What moves into band-core: module `controls`

Sans-IO, like the rest of band-core: no clocks, threads, files or platform calls. The caller passes
`now: f64` (seconds) and the band's `Event`s.

The module covers:
- **Gesture recognition on top of `GestureRouter`:**
  - single, double and triple taps, the middle hold, swipes;
  - the double-tap wait (0.4 s) and the triple gap (0.45 s);
  - the second tap extending a held single, and a double cancelling it;
  - swallowing the double tap that a triple's third tap also reports.
- **Dial engagement:**
  - arm on pinch, steps through `DialRouter`, the left hand reversed;
  - index taps ignored up to 0.6 s after a dial step, and up to 0.7 s after a pinch that turned is released.
- **Handedness:** the configured hand or a runtime override, requested once, with one automatic retry.
- **Controls on/off:**
  - pause, resume, toggle, and `autostart`;
  - the `ActionGate` debounce (0.4 s) for `Run` actions (band controls bypass it), and one action per hold (see Rules).
- **Profiles:** the list, the picked one, apps that have their own profile, next/previous with wraparound, and the call layer.
- **Status:**
  - paused, battery, charging, hand;
  - the last gesture and action, and a gesture count;
  - the active profile.
- **Profile warnings** (see Rules).

Removed with the move:
- the duplicate freshness check (`GestureRouter` already does it);
- Android's dead `dial.toggle` interception;
- Android's `dial.changed.*` output.

### Types (sketch; names are final unless the plan finds a clash)

```rust
pub enum Gesture {               // 11 bindable gestures
    SwipeLeft, SwipeRight, SwipeUp, SwipeDown,
    IndexTap, IndexDouble, IndexTriple,
    MiddleTap, MiddleDouble, MiddleTriple, MiddleHold,
}
impl Gesture {
    pub const ALL: [Gesture; 11];
    pub fn key(self) -> &'static str;   // "swipe_left", "index_double", "index_triple", "middle_hold"…
    pub fn label(self) -> &'static str; // "swipe left", "index double tap", "index triple tap", "middle hold"…
    pub fn from_key(key: &str) -> Option<Gesture>;
}

pub enum Builtin { Controls, NextProfile, PreviousProfile }
impl Builtin {
    pub const ALL: [Builtin; 3];
    pub fn key(self) -> &'static str;   // "controls", "next-profile", "previous-profile"
    pub fn from_key(key: &str) -> Option<Builtin>;
}

// The band controls: one gesture each (None = no gesture), above every profile.
pub struct BandControls { pub controls: Option<Gesture>, pub next: Option<Gesture>, pub previous: Option<Gesture> }
impl BandControls {
    pub fn on(&self, gesture: Gesture) -> Option<Builtin>;  // Controls, then Next, then Previous if two share one
    pub fn gesture(&self, builtin: Builtin) -> Option<Gesture>;
    pub fn standard() -> Self;                              // middle hold, index triple, middle triple
}

pub struct Dial<A> { pub up: A, pub down: A }       // A = String on both platforms

pub struct Profile<A> {
    pub name: String,
    pub gestures: BTreeMap<Gesture, A>,          // absent = does nothing; kept even on a band-control gesture
    pub dial: Option<Dial<A>>,                   // None = the dial does nothing
}

pub enum CallBinding<A> { AsUsual, Nothing, Do(A) }

pub struct Profiles<A> {
    pub band: BandControls,
    pub list: Vec<Profile<A>>,                   // never empty
    pub picked: usize,
    pub apps: BTreeMap<String, usize>,           // app id → its own profile
    pub calls: BTreeMap<Gesture, CallBinding<A>>,
}

pub enum Place { Profile(usize), Calls }
pub struct Use<'a, A> { pub place: Place, pub action: &'a A }
impl<A> Profiles<A> {
    pub fn uses(&self, gesture: Gesture) -> Vec<Use<'_, A>>;               // every profile and the call layer that has an action on it
    pub fn paused(&self) -> Vec<(Builtin, Gesture, Use<'_, A>)>;           // uses on band-control gestures: kept, not run
    pub fn warnings(&self) -> Vec<Warning>;
}

pub struct Options { pub hand: HandSetting, pub autostart: bool, pub dial_sensitivity: f64 }

pub enum Output<A> {
    Gesture(Gesture),                    // every recognized gesture, even while off (for practice/UI)
    Run(A),                              // an action to execute
    Controls { enabled: bool },          // the controls went on/off (from any cause)
    Profile { index: usize, step: i8 },  // the active profile changed (+1 next, −1 previous, 0 other)
    ProfileHeld { app: String },         // next/previous refused: the app in front has its own profile
    SetHand(Hand),                       // write handedness to the band
    Practiced(A),                        // practice only: what the gesture would have run (never executed)
}

pub struct Controls<A> { /* … */ }
impl<A: Clone> Controls<A> {
    pub fn new(options: Options, profiles: Profiles<A>) -> Self;
    pub fn set_options(&mut self, options: Options) -> Vec<Output<A>>;    // like today's set_config: resets hand request state; may SetHand
    pub fn set_profiles(&mut self, profiles: Profiles<A>) -> Vec<Output<A>>; // keeps dial, hand and pending-tap state; Profile{index, step: 0} if the active one changed
    pub fn set_dial(&mut self, dial: Option<Dial<A>>);     // runtime override of the active profile's dial (Linux IPC); cleared when the active profile changes
    pub fn clear_dial(&mut self);                          // back to the active profile's dial
    pub fn set_foreground(&mut self, app: Option<String>) -> Vec<Output<A>>;
    pub fn set_in_call(&mut self, in_call: bool);
    pub fn set_practice(&mut self, practice: bool);        // see Practice
    pub fn pick(&mut self, index: usize) -> Vec<Output<A>>;
    pub fn on_event(&mut self, event: &Event, now: f64) -> Vec<Output<A>>;
    pub fn next_deadline(&self) -> Option<f64>;            // when a held tap is due
    pub fn poll(&mut self, now: f64) -> Vec<Output<A>>;    // fire what is due
    pub fn pause(&mut self) -> Vec<Output<A>>;
    pub fn resume(&mut self, now: f64) -> Vec<Output<A>>;
    pub fn toggle(&mut self, now: f64) -> Vec<Output<A>>;
    pub fn request_hand(&mut self, hand: Hand) -> Vec<Output<A>>;
    pub fn on_disconnect(&mut self);
    pub fn status(&self) -> &ControlStatus;
    pub fn active(&self) -> usize;
    pub fn options(&self) -> &Options;
    pub fn profiles(&self) -> &Profiles<A>;
    pub fn dial(&self) -> Option<&Dial<A>>;                // the effective dial: the override, else the active profile's
    pub fn dial_overridden(&self) -> bool;
    pub fn in_call(&self) -> bool;
    pub fn foreground(&self) -> Option<&str>;
    pub fn practice(&self) -> bool;
    pub fn live(&self) -> bool;                            // the band's input is up
    pub fn enabled(&self) -> bool;                         // the controls are on
}
```

What a gesture does is resolved in this order:
1. **a band control on that gesture** acts, in every profile, in an app's own profile and during a call (the lock you locked with always unlocks);
2. while the controls are off, nothing else;
3. the call layer, while in a call and the binding isn't `AsUsual` (`Nothing` means nothing runs);
4. otherwise the profile.

A profile's or the call layer's action on a band-control gesture never runs; it stays stored ("paused") and applies again as soon as no band control is on that gesture.

The profile is the active one, except for a held tap: it runs in the profile that was active when it was made, even if a swipe switched profiles while it waited.

The active profile is the foreground app's own profile if it has one, otherwise `picked`.

## Band controls and rules

- **Band controls:** `Controls` (on/off), `NextProfile` and `PreviousProfile` each sit on one gesture (any of the 11) or none, in `Profiles::band`. Two on the same gesture is a caller error that the apps prevent; if it happens anyway, `BandControls::on` picks Controls, then Next, then Previous.
- **The `ActionGate`** (fresh, after arming, at most one action per 0.4 s) applies to `Run` actions only. All band controls bypass it: `Controls` so the lock always works, `NextProfile` / `PreviousProfile` as on Android before the move.
- **While controls are off:**
  - only the `Controls` band-control gesture does anything (it turns the controls on); Next and Previous do nothing while off;
  - recognition still runs, so `Output::Gesture` and the status count still report every gesture, as today.
- **Triple taps:**
  - a finger's single and double taps wait for a third tap only when that finger's triple does something: the band control on it can act, or (no band control on it) the call layer or the active profile has an action on it;
  - `Controls` always can; `NextProfile` or `PreviousProfile` only when there are 2+ profiles and the app in front has no own profile;
  - so with one profile, or in an app with its own profile, taps don't wait, as today.
  - The slow-triple fix (no single tap leaks out before the third tap) applies to every triple. Linux's toggle triple has that bug today.
  - The double tap the third tap also reports is swallowed (within 0.15 s, same finger), whatever the profile the triple switched to binds on that double.
- **Held taps:**
  - a held gesture is never dropped: when another finger's tap is held instead, or another finger's triple fires, the held one runs first;
  - a gesture event first fires a held gesture that is already due, so a late `poll` can't merge two slow taps into one;
  - a held tap that fires ends its tap sequence: the next tap starts a new one.
- **Profile switches:**
  - next and previous wrap around;
  - they're refused, with `ProfileHeld`, while the app in front has its own profile;
  - they work only while the controls are on.
- **Controls on/off:**
  - bypasses the `ActionGate` and works while off;
  - the gate re-arms when the controls turn on.
- **Holds:** the band repeats a hold's message (~every 0.3 s) while it lasts. One action per physical hold: a hold message acts only when it comes 1.0 s or more after the previous hold message (a new hold), whatever is bound to it.
- **The dial override** (`set_dial`, e.g. the Linux IPC dial cycle) is cleared whenever the active profile changes; the new profile's own dial applies.
- **Warnings** (`Profiles::warnings`; the apps show them but never block):
  - `NoControls`: no gesture turns the controls on/off. You can't lock from the band; nothing is unsafe.
  - `NoWayOut`: there are 2+ profiles, but neither Next nor Previous has a gesture, so the band can't switch.

  The apps can always fix either from their own UI or config. (Paused actions are not warnings: they're shown where they are, see the platforms.)
- **Defaults:** Android: middle hold → `Controls`, index triple → `NextProfile`, middle triple → `PreviousProfile` (today's fixed gestures). Linux: none, as today (`[band] toggle` defaults to `"none"`).
- **Migration (Android, from 0.7.7):** the band controls get the defaults; 0.7.7 profiles have no actions on those three gestures, so nothing is paused and behaviour stays. With one profile the triples don't wait (rule above).

## Practice (Android lessons and the text-field mode)

`set_practice(true)` means:
- gestures are still recognized and reported as `Output::Gesture`;
- the action the gesture would run is reported as `Output::Practiced(a)`, never as `Output::Run`, so nothing can execute it by mistake;
- band controls don't act: no lock and no profile change. A band-control gesture reports `Output::Gesture` only.

This replaces three Android workarounds:
- forcing the controls on for practice;
- undoing a hold in a lesson;
- the 1.5 s "who flipped pause" heuristic.

## Platform side after the move

**Android (bridge + Kotlin):**
- **Bridge:**
  - Kotlin passes the profiles as JSON (the stored format, plus the call layer and `"band": {"controls", "next", "previous"}` as gesture keys or null), along with the foreground app and call state.
  - `Connection` converts that JSON into `Profiles<String>` with serde, which the bridge already has. band-core stays free of serde.
  - The mapping string goes away.
  - Actions come back as today's action ids. Band controls arrive as outputs: profile changes drive the toast, speech and buzz, and controls changes drive the notification.
  - Static JNI calls (no connection, like `profileWarnings`) give the UI `uses(gesture)` and `paused()` from band-core, so the counts and the prompt follow the same rules as the engine.
- **UI** (the mockups):
  - **Gestures screen:** a "Band controls · All profiles" card above Profiles, three rows (Controls on/off, Next profile, Previous profile) with their gesture. A row whose gesture has paused actions shows a coral number badge (e.g. **3**); each profile row (and During calls) with paused actions shows its own coral number. Digits are centred optically in the badge.
  - **Picking a band control's gesture:** Nothing plus the gestures, each with "used in N" / "free"; the gesture already chosen shows "Now"; gestures held by the other two band controls aren't listed.
  - **The prompt:** picking a used gesture asks first: "Middle double tap is used in 3 places", each place with its action and a coral **Will pause** chip, "they stay saved and come back if you move Next profile to another gesture", **Cancel / Use it anyway**. A free gesture is set without asking.
  - **In a profile (and During calls):** every row shows the profile's own action. A paused one shows a coral **Paused** chip before the action ("Paused · Back"); a band-control gesture with no action just says "Nothing". A note under the card names the gestures that are band controls right now. No "all profiles" line, no lock, nothing greyed out.
  - **Editing a band-control gesture in a profile** opens the normal action picker: any action can be chosen; a coral **Paused** banner says which band control is on it and that the choice runs once it moves, with a link to Band controls.
  - When a band control moves away, its paused actions simply show as normal again; no toast.
  - Controls on/off, Next profile and Previous profile are not in the action picker. Index triple, middle triple and middle hold are normal editable rows.
  - The Gestures screen shows the core's two warnings.
- **Storage:** the band controls are stored once (not per profile). From 0.7.7 they get the defaults (see Migration).

**Linux (daemon + `config.toml`):**
- `[gestures]` stays and is the first profile, named `default`, unless `[band] profile = "<name>"` names it.
- More profiles go in `[[profile]]` tables, each with `name` and the same gesture keys as `[gestures]`. The new keys are `index_triple` and `middle_triple`.
- **Band controls** live in `[band]`: `toggle` (Controls on/off, as today), and the new `next_profile` and `previous_profile`. Each takes a gesture key (any of the 11) or `"none"`, the default. Two on the same gesture is a config error.
- Gesture values are shell commands, as before. A value starting with `@` is a config error that points to the `[band]` keys (the `@controls` / `@next-profile` values of the first build are gone; they were never released).
- **Back compatibility:** `[band] toggle = "middle_hold" | "index_triple" | "middle_triple"` works as before and now accepts any gesture key; the old documented config's `middle_hold = ""` is simply an empty entry.
- **Paused entries:** a profile's entry on a band-control gesture is kept and not run. On every config load the daemon logs one warning per entry, e.g. `middle_double in profile "media" is overridden by [band] next_profile`; changing the `[band]` key makes it run again.
- **Hooks:**
  - `on_toggle` stays as it is.
  - `on_profile` (new) runs on a profile change, with `AIR_GESTURES_PROFILE=<name>` exported, e.g. for an OSD.
- **Elsewhere:**
  - status (`air-gestures status`, waybar) shows the active profile when there's more than one;
  - `air-gestures profile next | previous | <name>` switches over IPC;
  - the daemon logs `Profiles::warnings` on every config load; for `NoWayOut` it suggests `air-gestures profile next` or setting `[band] next_profile`;
  - the dial target cycle over IPC uses `Controls::set_dial`;
  - no per-app profiles on Linux in this part.

## Also in this part: a clear message when the band is busy

The band's `LINK_SETUP` reply (`0x02001000` on route 0x8001) sometimes arrives without field 1. It did so on 2026-10-25 while the phone held the band.

Today that fails with the parser's bare "Missing protobuf integer". Instead, a missing field 1 (busy) fails with:

> The band refused the connection: it is probably connected to another device (your phone or the Meta AI app). Disconnect it there and it reconnects here.

A present non-1 value keeps the old error. (The parser reads a missing field as 0, so a present 0 also reads as busy.)

It gets a test in `session_startup.rs`.

## Testing

- **The behaviour spec:**
  - Linux's 24 controller tests and the controller-relevant config tests;
  - Android's 7 controller tests (profile triples) and the controller-relevant connection tests.

  All of them move into `band-core/tests/controls*.rs`, rewritten against `Controls<String>`. They must pass unchanged in meaning.
- **New tests:**
  - every band control on every kind of gesture (tap, double, triple, hold, swipe);
  - a band control wins in every profile, in an app's own profile and over the call layer;
  - only the Controls gesture works while off; unlocking works after an app's own profile came to the front while off;
  - a paused action doesn't run, and runs again once its band control moves (`set_profiles`);
  - `uses` and `paused` list every place (profiles, the call layer);
  - triple waiting follows the band controls, the active profile, the profile count and the app in front;
  - the call layer (as usual / nothing / an action);
  - a profile held by the app in front;
  - practice reports without acting;
  - `set_profiles` keeps the dial and pending taps;
  - both warnings;
  - label strings pinned, because the Kotlin lessons match them.
- **Each app:**
  - its own config/JSON parsing tests;
  - its existing integration tests (Linux `daemon.rs`, Android `connection.rs`), adjusted only where outputs are now explicit.
- **Hardware:** the laptop band and the phone, checking gestures, band controls on non-default gestures, a paused action coming back, profile switching, and the lock while off (including after an app's own profile comes to the front).

## Changes from the first build (the `controls` branches)

- **band-core:** `Action<A>` goes; profiles and the call layer hold `A`; `Profiles` gains `band: BandControls`; resolution as above; `uses` / `paused`; the warnings lose their profile field; `Profile::add_builtin_defaults` (the per-profile migration) goes.
- **Linux:** `@…` values become a config error; `[band] next_profile` / `previous_profile`; `toggle` takes any gesture; paused-entry warnings on load.
- **Android:** the profiles JSON gains `band`; built-ins leave the action picker and the stored profiles (dev-build values for them are dropped); the Band controls card, the picker, the prompt, the Paused chips and banner, the coral numbers; the JNI `uses` / `paused` calls.

## Out of scope

- Index hold and the middle dial (part 3).
- Palm-position overrides (part 4).
- Per-app profiles on Linux.
- A "go to profile N" action (useful later with handwriting digits).
- Any release or tag: the owner picks versions.
