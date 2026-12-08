# Pinch gestures, palm position and drawings — design

Date: 2026-10-25 · Approved by the owner in conversation the same day, after six recordings on
the owner's band (below). Builds on `2026-10-25-shared-controls-design.md` (revised: band
controls above the profiles). Mockups: https://claude.ai/artifact/H6SNBzoLUnqrEQYFEsjCiJ
(boards 9–16 and 13b).

The types below supersede part 1's sketch where they overlap (`BandControls`, a profile's
gestures and dial, the call layer).

Everything here lives in `band-core` (owner's rule: everything that can be in band-core lives
there). The Linux daemon and the Android app add config, storage and screens on top.

## What the recordings showed (firmware 1054928927, right wrist)

Recorded with a listen-only tool (no band config written). Gyro raw units × 0.07 = °/s, so the
integrals below are degrees.

1. **Holds:** the band sends `buttonHold` once per hold, 0.28–0.32 s after the press (12 of 12,
   index and middle), then `buttonHoldRelease` on release. No repeats on this firmware.
2. **Turning starts late:** asked to turn at once, the wrist passed 5° at 0.6–0.8 s and 10° at
   0.8–0.9 s. Holding still stayed under 3° for 2 s. So the hold message always comes first.
3. **Turn vs drags (20 pinches, index and middle alike; 8 more for up/down):** a turn moves
   one axis (the forearm's) 110–123° and the others ≤ 25°. The six drags (left, right, toward,
   away, up, down) each land in their own direction; none is a pure axis (toward also swings
   sideways; up/down also turn the forearm axis ~30°). At 15° of movement (0.4–1.3 s into the
   pinch) every pinch was already in its own group.
4. **Palm position:** while held, orientation is rock steady; down→sideways ~57°, sideways→up
   ~55°, down→up ~105°. As rolls about the forearm (right wrist): palm down ≈ −11° (the
   owner's own calibration later: +2°), palm up ≈ −142° (calibration: −126°). The recording's
   palm-down and palm-up steps were labelled the wrong way round; band-core's defaults
   followed them until 2026-10-26. Thumb swipes work in every position. One sideways step reported middle
   taps where index taps were meant (unconfirmed by the owner); checked again at the hardware
   test.
5. **No other gestures:** thumb sends only the four swipes; nothing sends `click`, `wake`,
   `swipeIn`/`Out` or the `partial…` actions.
6. **Drawings:** pinch-and-draw in the air gives clean, repeatable shapes (circle, Z, check,
   star, a two-part lightbulb drawn as one pinch), 25–30° of movement. A fingertip sliding on a
   table without a pinch flattens to side-to-side sweeps and can't lift the pen. **Pen grip
   (thumb + index pinched) writing small on a table works:** the band keeps the pinch while
   pressing, shapes are 4–12° and noisier but the two check marks matched; once the band read
   the pen-grip pinch as the middle finger.

The trimmed recordings (gyro, orientation and gesture lines only) become test fixtures.

## Part 2 — the pinch: hold, turn (dial), drag

### Gestures (24, was 11)

Swipes ×4; index tap, double, triple, **hold**; middle tap, double, triple, hold; **index drag
left / right / toward / away / up / down; middle drag ×6.** Keys `index_hold`,
`index_drag_left` … `middle_drag_down`; labels "index hold", "index drag left" … (pinned in
tests, like the others).

### One pinch, one meaning

From the press (`press` / `buttonPress`) to the release, band-core accumulates the wrist's
rotation **R** (bias-corrected gyro, in the pinch frame below). Then:

- **Released before anything was decided → the hold** (if the pinch lasted ≥ 0.3 s, else it's a
  tap, which the band reports itself).
- **|R| reaches 15° → classify** by direction: the nearest of eight prototype directions (turn +,
  turn −, left, right, toward, away, up, down), cosine similarity. If the best beats the second
  by less than 0.1, wait until 25° and take the best.
  - **Turn** → the finger's **dial** for the rest of the pinch (as today's index dial: the
    accumulated turn applies at once, then steps; sensitivity as today). Only the turn
    component drives it, so drags never move the volume.
  - **A drag** → depends on the finger's **drag mode** in the active profile:
    - *Gestures:* fires that drag gesture once (with palm overrides, band controls, call layer,
      like any gesture); the rest of the pinch is ignored.
    - *Sliders:* the slider of that drag's pair (left/right, toward/away, up/down) follows the
      component along that pair's axis for the rest of the pinch, like the dial. Positive =
      right / away / up.
  - A class that does nothing in the active profile consumes the pinch (no hold either).
- **The fast hold:** if, in the active profile (call layer and band controls included), the
  finger's dial and all six of its drags do nothing, the hold acts at the band's `buttonHold`
  (0.3 s) and motion is ignored, as today. With the defaults (index dial = volume, middle dial
  = nothing, drags = nothing) the **middle hold, and so the lock, stays as fast as today**; the
  index hold acts on release.
- On a firmware without an index `buttonHold`, the hold is detected from press → release ≥ 0.3 s.
- Index taps stay ignored right after dial steps (0.6 s) and after a pinch that moved (0.7 s),
  now for drags and sliders too.

**The pinch frame:** at the press, band-core takes the latest orientation sample and builds a
frame from gravity and the forearm's horizontal heading; R is the gyro rotated into it. So drags
mean the same thing with the palm down, up or sideways. The eight prototypes are stored in this
frame; defaults come from the recordings (converted with the recording's own orientation). An
optional **"teach your drags"** (each direction once) replaces them per band and hand. With no
orientation for 0.5 s, the band is taken to be palm down (the right hand's −11.3°, or the
calibrated palm down).

### Dials and sliders (per finger, per profile)

```rust
pub struct Finger<A> {
    pub dial: Option<Dial<A>>,          // the turn; None = nothing
    pub drags: DragMode<A>,
}
pub enum DragMode<A> {
    Gestures,                            // the six drag gestures in Profile::gestures
    Sliders { left_right: Option<Dial<A>>, toward_away: Option<Dial<A>>, up_down: Option<Dial<A>> },
}
// Profile<A> gains: index: Finger<A>, middle: Finger<A> (replaces `dial`)
```

Defaults: index dial = the platform's current dial (volume), middle dial = none, both drag
modes = Gestures with nothing on them. `Controls::set_dial` (the Linux IPC override) overrides
the index dial, as today.

A band control on a drag gesture (allowed) pauses that pair's slider in profiles where the
finger's drags are sliders (shown and counted as paused).

## Part 3 — palm position

- **Positions:** `Palm::{Down, Side, Up}`. band-core keeps the latest orientation sample; the
  gravity direction in the band frame is compared with a **calibration**: D (palm down) and U
  (palm up), unit vectors; Side is the rotation halfway from D to U. Position = the nearest of
  the three along that arc, with 10° hysteresis.
- **When:** at the gesture's start (the first press of a tap sequence, the press of a hold or
  drag, the swipe message). No sample in the last 0.5 s → Down.
- **Calibration:** `PalmCalibration::from_samples(down, up)` from ~2 s still in each position;
  refused if either isn't still or D and U are under 60° apart. Stored by the apps per band and
  hand. Defaults for the right hand from the recording; the left hand has none: until it's
  calibrated, every gesture counts as Down and the apps ask to calibrate. Switching hands asks
  again.
- **Overrides:** every gesture (taps, holds, swipes, drags) has its normal action plus at most
  two palm overrides; the normal action covers the remaining position(s). Dials and sliders
  don't depend on the palm.

```rust
pub struct Binding<A> { pub normal: A, pub palm: BTreeMap<Palm, A> }   // palm.len() <= 2
// Profile::gestures: BTreeMap<Gesture, Binding<A>>; CallBinding::Do(Binding<A>)
pub enum PalmSet { All, Only(BTreeSet<Palm>) }                          // Only: 1–2 positions
pub struct BandControl { pub gesture: Gesture, pub palm: PalmSet }
// BandControls { controls, next, previous, draw: Option<BandControl> }
```

- **Band controls** sit on a gesture in all positions (default) or one or two; in the other
  positions the gesture does what the profile says. `uses`, `paused` and the conflict prompt
  work per gesture and position ("Index triple tap · palm up is used in 2 places").
- **Triple waiting** uses the palm at the first tap.

## Part 4 — drawings

- **Draw** is a fourth band control (gesture + palm positions). Making it opens a draw session;
  making it again cancels. In a session:
  - **the pen is any pinch** (index or middle: the band may read a pen grip as middle): press =
    pen down, release = pen up. Turns, drags, holds and taps don't act;
  - each stroke is the rotation in the pinch frame projected on two axes: the side axis (x)
    and the tilt axis (y), the pair that drew the air recording cleanly (the plan pins the
    exact projection against the fixtures, air and table), in a fixed drawing frame
    (`draw::FRAME_ROLL`, whatever the calibration): the air Z and check marks come out the
    right way up and unmirrored (`tests/draw.rs`); sampled at the gyro rate
    (~50 Hz) and reported live for the pad (`Output::DrawStroke`);
  - the session ends **1.0 s after the last pen-up** (or 10 s with no stroke: cancelled).
- **Recognition:** the $P point-cloud recogniser (multi-stroke; order, direction and scale
  free): resample to 32 points, normalise position and size, nearest template by $P distance.
  A match needs distance under a threshold and a margin over the next drawing (both tuned on
  the fixtures). Result: `Output::Drawn { name }` then the action, or `Output::NotDrawn`
  (the apps buzz twice).
- **Teaching:** 3 tries. They must be alike (mutual distance under the teach threshold),
  otherwise "these don't look alike: try again, or draw bigger". A drawing too close to an
  existing one gets "looks like Circle". Teaching runs through the same session with practice
  on, so nothing runs.
- **Library and actions:** one library of drawings (name + 3 templates, each a list of strokes
  of points). Actions: a shared map (name → action) plus per-profile maps; a profile's own
  action wins ("replaces shared"); a drawing with only profile actions is that profile's own.
  Only drawings with an action in the active profile are matched.
- **Air or table:** the same mode. Air drawings are big and clean; pen-grip writing on a table
  is small and noisier. Teaching the way you'll draw it is what makes the table work; the teach
  check rejects drawings that come out too inconsistent.

## Platform side

**Android**
- The profiles JSON gains per gesture `{normal, palm}`, `index` / `middle` `{dial, drags}`, the
  band controls with palm sets (and `draw`), and the drawings' actions; drawings' templates are
  stored separately and passed once per connection.
- Screens (mockups): the profile grouped Thumb / Index / Middle with Hold rows, palm tags under
  actions, a Dials card; the gesture editor with the 3-position strip and up to 2 overrides; the
  middle-dial picker with its "hold acts when you let go" note; the drags screen (Gestures /
  Sliders); band controls with "Any position / Only with the palm…"; palm calibration; teach your
  drags; the draw pad overlay; drawings list (shared + profile's own); teach a drawing.
- New JNI: palm calibration from samples, drag teaching, drawing teaching and matching, the
  live stroke and palm readouts for the screens.

**Linux** (`config.toml`)
```toml
[band]
toggle = "middle_hold"              # band controls: toggle, next_profile, previous_profile, draw
draw = "middle_double"
next_profile = "index_triple"
next_profile_palm = ["up"]          # optional; any band control; default = all positions

[gestures]
index_tap   = "playerctl play-pause"
index_dial  = "volume"              # "volume" | "brightness" | "off"; default from [dial] target
middle_dial = "off"
index_drags = "gestures"            # or "sliders"
index_drag_right = "playerctl next"
middle_drags = "sliders"
middle_slider_left_right = "volume" # toward_away / up_down likewise; default "off"

[gestures.palm_up]                  # overrides, same keys (palm_up, sideways, palm_down); ≤ 2 per gesture
index_tap = "playerctl next"

[drawings]                          # shared; [profile.drawings] for a profile's own
lightbulb = "hass-cli light toggle"
```
- `air-gestures calibrate` (palm), `air-gestures teach-drags`, `air-gestures draw
  teach|list|delete <name>`: guided in the terminal with desktop notifications; templates in
  `~/.local/share/air-gestures/drawings/`, calibrations in the store.
- Draw results show as a notification; no pad on Linux in this round.
- The daemon logs config problems (three overrides on a gesture, two band controls on one
  gesture and position) as errors, and overridden/paused entries as warnings.

## Testing

- **Fixtures** (trimmed recordings): hold vs turn timing; the 28 turn/drag pinches all classified
  right, index and middle; palm down/side/up from the still windows; the air drawings matched to
  each other (circle vs circle, check vs check, lightbulb vs lightbulb) and not across; the pen-grip
  check marks matched.
- **Unit:** the fast-hold rule per profile; release-before-decision = hold; a class that does
  nothing consumes the pinch; sliders per pair and sign; a band control on a drag pausing its
  slider; palm hysteresis, stale samples, calibration refusal; ≤ 2 overrides; band controls per
  palm set; triple waiting by palm; $P resample/normalise; teach consistency and "looks like";
  session end and cancel; practice reports without acting.
- **Each app:** config/JSON parsing; the screens' logic (uses/paused per position, the prompt).
- **Hardware (owner):** all of it on the laptop and the phone, plus a focused sideways check
  (index taps, palm sideways) and drags with the palm up.

## Build order

Part 1 (band controls) → part 2 (pinch) → part 3 (palm) → part 4 (drawings), each in
band-core first, then Linux, then Android, on the existing local `controls` branches. Nothing is
pushed, merged or tagged without the owner.

## Out of scope

- Drawing with a fingertip and no pinch; anything from the raw muscle signal.
- The band's handwriting for shortcuts (letters only, shapes unavailable).
- A drawing pad on Linux.
- Releases and version numbers (the owner picks).
