//! Drive the C interface against band-core's simulated band, the way the app does.

use band_core::identity::EnrollmentIdentity;
use band_core::responder::{Responder, SimMode};
use band_ffi::*;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use p256::ecdsa::SigningKey;
use rand_core::OsRng;
use serde_json::Value;

fn parse(text: *mut std::ffi::c_char) -> Value {
    serde_json::from_str(&read_c(text)).unwrap()
}

fn out(step: &Value) -> Vec<u8> {
    STANDARD.decode(step["out"].as_str().unwrap()).unwrap()
}

/// Pass bytes back and forth until neither side has anything to say; collect events.
fn pump(link: *mut Link, band: &mut Responder, mut to_band: Vec<u8>, now: f64) -> Vec<Value> {
    let mut events = Vec::new();
    for _ in 0..50 {
        if to_band.is_empty() {
            break;
        }
        let reply = band.respond(&to_band).unwrap();
        to_band.clear();
        if reply.is_empty() {
            break;
        }
        let step = parse(unsafe { band_link_feed(link, reply.as_ptr(), reply.len(), now) });
        assert!(step["end"].is_null(), "link ended: {step}");
        events.extend(step["events"].as_array().unwrap().iter().cloned());
        to_band = out(&step);
    }
    events
}

#[test]
fn an_owner_key_connects_streams_gestures_and_battery() {
    let band_key = SigningKey::random(&mut OsRng);
    let identity = EnrollmentIdentity::new(SigningKey::random(&mut OsRng), Some(*band_key.verifying_key()));
    let mut key = identity.private_bytes().to_vec();
    key.extend(identity.band_key_x963().unwrap());
    assert_eq!(key.len(), 97);
    let mut band = Responder::new(SimMode::Enrolled, band_key);

    let mut error = std::ptr::null_mut();
    let link = unsafe { band_link_new(key.as_ptr(), key.len(), 0, 0.0, &mut error) };
    assert!(!link.is_null());

    let request = parse(unsafe { band_link_request(link) });
    let events = pump(link, &mut band, out(&request), 0.1);
    assert!(events.iter().any(|e| e["t"] == "connected"), "{events:?}");

    // The first tick asks for the battery.
    let tick = parse(unsafe { band_link_tick(link, 0.2) });
    let events = pump(link, &mut band, out(&tick), 0.2);
    let battery = events.iter().find(|e| e["t"] == "battery").expect("battery");
    assert_eq!(battery["level"], 80);

    // Swipe up: action up=6, finger thumb=1.
    let gesture = band.gesture(6, 1, 0).unwrap();
    let step = parse(unsafe { band_link_feed(link, gesture.as_ptr(), gesture.len(), 0.3) });
    let names: Vec<_> = step["events"].as_array().unwrap().iter().filter(|e| e["t"] == "gesture").collect();
    assert_eq!(names.len(), 1, "{step}");
    assert_eq!(names[0]["name"], "swipe up");

    // Writing on produces bytes for the band.
    let writing = parse(unsafe { band_link_set_writing(link, true) });
    assert!(!out(&writing).is_empty());
    pump(link, &mut band, out(&writing), 0.4);

    // Standby: bytes for the band, and a quiet band then doesn't end the link.
    let standby = parse(unsafe { band_link_set_standby(link, true, 0.5) });
    assert!(!out(&standby).is_empty());
    pump(link, &mut band, out(&standby), 0.5);
    assert!(standby["events"].as_array().unwrap().iter().any(|e| e["t"] == "standby" && e["on"] == true), "{standby}");
    let quiet = parse(unsafe { band_link_tick(link, 0.5 + 30.0) });
    assert!(quiet["end"].is_null(), "{quiet}");
    pump(link, &mut band, out(&quiet), 30.5);
    // Data after a quiet spell: the band woke itself (its middle double tap).
    let data = band.gesture(6, 1, 0).unwrap();
    let woke = parse(unsafe { band_link_feed(link, data.as_ptr(), data.len(), 30.55) });
    assert!(woke["events"].as_array().unwrap().iter().any(|e| e["t"] == "band-woke"), "{woke}");
    // Awake again, the motion streams go back off: the band hears that first.
    pump(link, &mut band, out(&woke), 30.55);
    let active = parse(unsafe { band_link_set_standby(link, false, 30.6) });
    assert!(!out(&active).is_empty());
    pump(link, &mut band, out(&active), 30.6);

    // Stopping ends the link once the band acknowledges (or after the wait).
    let stop = parse(unsafe { band_link_stop(link, 31.0) });
    let reply = band.respond(&out(&stop)).unwrap();
    let step = parse(unsafe { band_link_feed(link, reply.as_ptr(), reply.len(), 31.1) });
    let end = if step["end"].is_null() { parse(unsafe { band_link_tick(link, 35.0) })["end"].clone() } else { step["end"].clone() };
    assert_eq!(end, "disconnected");
    unsafe { band_link_free(link) };
}

#[test]
fn a_bad_key_is_refused_with_a_message() {
    let mut error = std::ptr::null_mut();
    let link = unsafe { band_link_new([1u8; 5].as_ptr(), 5, 0, 0.0, &mut error) };
    assert!(link.is_null());
    assert!(read_c(error).contains("32 or 97"));
}

/// Run a pump, answering each claim-http event the way the app answers it from Meta's service.
fn pump_claim(link: *mut Link, band: &mut Responder, band_key: &SigningKey, first: Vec<u8>) -> Vec<Value> {
    let mut events = Vec::new();
    let mut to_band = first;
    for round in 0..10 {
        let got = pump(link, band, std::mem::take(&mut to_band), 1.0 + round as f64);
        events.extend(got.iter().cloned());
        let Some(http) = got.iter().find(|e| e["t"] == "claim-http") else { break };
        let reply = match http["kind"].as_str().unwrap() {
            "pair_request" => {
                assert!(!http["device_cert"].as_str().unwrap().is_empty());
                assert_eq!(STANDARD.decode(http["nonce"].as_str().unwrap()).unwrap().len(), 16);
                serde_json::json!({"kind": "pair_request", "signature": STANDARD.encode([1u8; 71]), "receipt": "{\"pending\":1}"})
            }
            _ => serde_json::json!({
                "kind": "pair",
                "signature": STANDARD.encode([2u8; 71]),
                "receipt": "{\"final\":1}",
                "device_key": STANDARD.encode(band_key.verifying_key().to_encoded_point(false).as_bytes()),
            }),
        };
        let text = std::ffi::CString::new(reply.to_string()).unwrap();
        let step = parse(unsafe { band_link_claim_reply(link, text.as_ptr(), 1.5 + round as f64) });
        assert!(step["end"].is_null(), "claim ended: {step}");
        events.extend(step["events"].as_array().unwrap().iter().cloned());
        to_band = out(&step);
    }
    events
}

#[test]
fn a_band_in_pairing_mode_is_claimed_and_goes_live_with_the_new_key() {
    let band_key = SigningKey::random(&mut OsRng);
    let mut band = Responder::new(SimMode::Ceremony, band_key.clone());
    let link = band_link_new_claim(0.0);
    let request = parse(unsafe { band_link_request(link) });
    let events = pump_claim(link, &mut band, &band_key, out(&request));

    let kinds: Vec<_> = events.iter().filter(|e| e["t"] == "claim-http").map(|e| e["kind"].clone()).collect();
    assert_eq!(kinds, ["pair_request", "pair"], "{events:?}");
    let pending = events.iter().find(|e| e["t"] == "claim-pending").expect("pending key");
    let claimed = events.iter().find(|e| e["t"] == "claimed").expect("claimed");
    assert_eq!(pending["key"], claimed["key"]);
    let key = STANDARD.decode(claimed["key"].as_str().unwrap()).unwrap();
    assert_eq!(key.len(), 97, "private key and the band's key");
    assert!(events.iter().any(|e| e["t"] == "connected"), "{events:?}");
    unsafe { band_link_free(link) };

    // The stored key then connects as the owner.
    let mut error = std::ptr::null_mut();
    let owned = unsafe { band_link_new(key.as_ptr(), key.len(), 0, 0.0, &mut error) };
    assert!(!owned.is_null());
    let mut enrolled = Responder::new(SimMode::Enrolled, band_key);
    let request = parse(unsafe { band_link_request(owned) });
    assert!(pump(owned, &mut enrolled, out(&request), 0.1).iter().any(|e| e["t"] == "connected"));
    unsafe { band_link_free(owned) };
}
