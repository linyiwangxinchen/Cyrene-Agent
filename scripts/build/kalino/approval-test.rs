// State machine only. Does not attach to a desktop or dispatch any real keys.
#[test]
fn cyrene_one_step() {
    crate::cyrene::simulate_reply();
    let mut s = Core::new("local", CoreConfig::default(), None);
    let step = Step {
        kind: "keys".into(),
        args: serde_json::from_value(json!({"combo":"ctrl+enter"})).unwrap(),
        label: "发送".into(),
        ..Step::default()
    };
    let why = s.blocked(&step, None);
    assert!(!why.is_empty());
    let out = s.left_to_user(Num::Float(1.0), &why, step.clone(), "fixture", "");
    assert!(matches!(&out[..], [Effect::Observe(_)]));
    let o = serde_json::from_value(json!({
        "obs_id":"two","t":12.0,"clock":"","tz":"UTC","frontmost":"fixture",
        "focused":"fixture","windows":[],"elements":[],
        "screen":{"width":300,"height":200,"scale":1.0}
    }))
    .unwrap();
    let check = Observed {
        t: Num::Float(12.0),
        request: s.observing.clone().unwrap(),
        observation: Some(o),
        error: String::new(),
    };
    let issued = s.observed(&check);
    let actions: Vec<_> = issued
        .iter()
        .filter_map(|e| {
            if let Effect::Dispatch(d) = e {
                Some(&d.action)
            } else {
                None
            }
        })
        .collect();
    assert_eq!(actions.len(), 1);
    assert_eq!(actions[0].window, "fixture");
    assert_eq!(actions[0].yes, why);
    assert!(s.observed(&check).is_empty());
    assert_eq!(s.blocked(&step, None), why);
}
