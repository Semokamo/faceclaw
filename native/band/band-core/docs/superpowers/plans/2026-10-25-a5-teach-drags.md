# A5: Teach your drags — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the apps teach a hand's turn and six drag directions: while teaching, every pinch reports the direction it moved in (forearm frame, at the decision distance) and nothing acts; the apps collect one sample per direction and build `Prototypes` from them.

**Architecture:** `Controls::set_drag_teaching(bool)`; in that mode a pinch that reaches `DECIDE_AT` (after `DECIDE_AFTER`) emits `Output::DragSample { finger, direction }` and is finished; holds, dials, drags and band controls don't act (gestures are still reported, like practice). `Prototypes::taught(turn, drags, palm_down_roll)` normalises and checks the samples.

**Tech Stack:** Rust (band-core). Spec: part 2 of `docs/superpowers/specs/2026-10-25-pinch-palm-drawings-design.md` ("teach your drags").

**House rules:** local `controls` branch; no `cargo fmt`; never push; stage by name; trailers:
```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MLDqGPYx8bTGKJcVLgoyzo
```

---

### Task 1: `Prototypes::taught`

**Files:** `src/controls/pinch.rs`

- [ ] **Step 1: Test first** (in `pinch.rs` tests):
```rust
    #[test]
    fn taught_prototypes_are_unit_and_refuse_lookalikes() {
        let p = Prototypes::right_hand();
        let drags = p.drags.unwrap().map(|v| v.map(|x| x * 20.0));
        let taught = Prototypes::taught(p.turn.map(|x| x * 30.0), drags, -140.0).expect("distinct");
        assert!((norm(taught.turn) - 1.0).abs() < 1e-12);
        assert_eq!(taught.palm_down_roll, -140.0);
        for (drag, v) in Drag::ALL.iter().zip(taught.drags.unwrap()) {
            assert_eq!(taught.classify(v).0, Class::Drag(*drag));
        }
        // Two drags taught the same way can't be told apart.
        let mut same = drags;
        same[1] = same[0];
        assert_eq!(Prototypes::taught(p.turn, same, -140.0), Err(TaughtError::TooAlike(Drag::Left, Drag::Right)));
        // A drag taught like the turn neither.
        let mut turnish = drags;
        turnish[2] = p.turn;
        assert_eq!(Prototypes::taught(p.turn, turnish, -140.0), Err(TaughtError::LikeTheTurn(Drag::Toward)));
        assert_eq!(Prototypes::taught([0.0; 3], drags, -140.0), Err(TaughtError::NoTurn));
    }
```
- [ ] **Step 2: Implement**
```rust
/// Two taught directions closer than this (cosine) can't be told apart.
pub const TAUGHT_DISTINCT: f64 = 0.9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaughtError {
    /// The turn sample has no length.
    NoTurn,
    /// This drag sample has no length.
    NoDrag(Drag),
    /// These two drags were taught (nearly) the same way.
    TooAlike(Drag, Drag),
    /// This drag was taught like the turn.
    LikeTheTurn(Drag),
}

impl Prototypes {
    /// From taught samples (any length; forearm frame): the turn and the six drags in
    /// `Drag::ALL` order, for a hand whose palm-down roll is `palm_down_roll`.
    pub fn taught(turn: [f64; 3], drags: [[f64; 3]; 6], palm_down_roll: f64) -> Result<Self, TaughtError> {
        if !(norm(turn) > 0.0) {
            return Err(TaughtError::NoTurn);
        }
        let turn = unit(turn);
        let mut units = [[0.0; 3]; 6];
        for (i, drag) in Drag::ALL.into_iter().enumerate() {
            if !(norm(drags[i]) > 0.0) {
                return Err(TaughtError::NoDrag(drag));
            }
            units[i] = unit(drags[i]);
            if dot(units[i], turn).abs() >= TAUGHT_DISTINCT {
                return Err(TaughtError::LikeTheTurn(drag));
            }
            for j in 0..i {
                if dot(units[i], units[j]) >= TAUGHT_DISTINCT {
                    return Err(TaughtError::TooAlike(Drag::ALL[j], drag));
                }
            }
        }
        Ok(Self { palm_down_roll, turn, drags: Some(units) })
    }
}
```
(Re-export `TaughtError` from `controls::pinch`; it's already public there.)
- [ ] **Step 3:** `cargo test --lib controls::pinch` passes; commit `controls: prototypes from taught samples` (trailers).

### Task 2: Drag teaching in the engine

**Files:** `src/controls/mod.rs`; `tests/controls_pinch.rs`

- [ ] **Step 1: Tests first** (in `tests/controls_pinch.rs`, using the existing helpers `ready`, `pinch`, `turn_dir`, `drag_dir`):
```rust
#[test]
fn teaching_drags_reports_each_pinchs_direction_and_nothing_acts() {
    let mut p = profile("a", &[(Gesture::IndexDragRight, run("x")), (Gesture::IndexHold, run("hold"))]);
    p.index.dial = dial("vol-up", "vol-down");
    let mut c = ready(with_band(profiles(vec![p]), BandControls::standard()), Hand::Right);
    c.set_drag_teaching(true);
    let out = pinch(&mut c, "index", drag_dir(Drag::Right), 40.0, 1.0, true);
    let samples: Vec<_> = out.iter().filter_map(|o| match o {
        Output::DragSample { finger, direction } => Some((*finger, *direction)),
        _ => None,
    }).collect();
    assert_eq!(samples.len(), 1);
    assert_eq!(samples[0].0, Finger::Index);
    let d = samples[0].1;
    let r = drag_dir(Drag::Right);
    let cos = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / (d[0].hypot(d[1]).hypot(d[2]));
    assert!(cos > 0.99, "{d:?}");
    assert!(runs(&out).is_empty());
    // A turn is a sample too; a still pinch is no sample and no hold; the lock doesn't act.
    assert!(pinch(&mut c, "index", turn_dir(), 40.0, 3.0, true).iter().any(|o| matches!(o, Output::DragSample { .. })));
    let still_out = pinch(&mut c, "index", turn_dir(), 0.0, 5.0, true);
    assert!(runs(&still_out).is_empty() && !still_out.iter().any(|o| matches!(o, Output::DragSample { .. })));
    assert!(toggles(&pinch(&mut c, "middle", turn_dir(), 0.0, 7.0, true)).is_empty());
    c.set_drag_teaching(false);
    assert_eq!(runs(&pinch(&mut c, "index", drag_dir(Drag::Right), 40.0, 9.0, true)), ["x"]);
}

#[test]
fn taught_drags_replace_the_measured_ones() {
    use band_core::controls::pinch::Prototypes;
    let p = Prototypes::right_hand();
    // Teach "right" as what was measured as "up", and "up" as "right".
    let mut drags = p.drags.unwrap();
    drags.swap(Drag::Right.index(), Drag::Up.index());
    let mut options = band_core::controls::Options::default();
    options.drags = Some(Prototypes::taught(p.turn, drags, p.palm_down_roll).unwrap());
    let mut profile_a = profile("a", &[(Gesture::IndexDragRight, run("right"))]);
    profile_a.index.dial = None;
    let mut c = ready_with(options, profiles(vec![profile_a]), Hand::Right);
    assert_eq!(runs(&pinch(&mut c, "index", drag_dir(Drag::Up), 40.0, 1.0, true)), ["right"]);
}
```
(`Finger`, `Drag`, `Output`, `BandControls` come from `band_core::controls`; add any missing `use`s.)
- [ ] **Step 2: Implement** in `src/controls/mod.rs`:
  - `Output::DragSample { finger: Finger, direction: [f64; 3] }` (doc: "Teaching drags: where this pinch moved (forearm frame, at the decision distance). Nothing acts while teaching.").
  - Field `drag_teaching: bool`; `pub fn set_drag_teaching(&mut self, on: bool)` (doc: "Teach drags: every pinch that moves reports `DragSample` and nothing acts (holds, dials, drags, band controls); gestures are still reported."); `pub fn drag_teaching(&self) -> bool`.
  - In `motion()`: while teaching, a live undecided pinch that has lasted `DECIDE_AFTER` and moved `DECIDE_AT` → output `DragSample { finger, direction: unit(moved) }` and finish the pinch (no classification, no steps).
  - While teaching: `hold_message` and the release-time hold do nothing (the hold isn't reported as acting; `Output::Gesture` for the hold message is fine), `dispatch` doesn't act (treat like practice for band controls and runs, without `Practiced`).
- [ ] **Step 3:** `cargo test` and `cargo clippy --all-targets` pass; commit `controls: teach your drags` (trailers).

### Task 3: Changelog

- [ ] Add to the 0.5.0 controls entry: "- Teach your drags: `Controls::set_drag_teaching` reports each pinch's direction (`Output::DragSample`) and acts on nothing; `Prototypes::taught` builds a hand's prototypes from one sample per direction, refusing lookalikes." Commit `changelog: teach your drags` (trailers).
