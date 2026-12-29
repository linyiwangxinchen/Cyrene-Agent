//! Platform independent part of the native input safety checks.
pub fn take_over(origin: &mut (i32, i32), to: (i32, i32), injected: bool, paused: bool) -> bool {
    if injected || paused {
        *origin = to;
        return false;
    }
    let x = i64::from(origin.0) - i64::from(to.0);
    let y = i64::from(origin.1) - i64::from(to.1);
    x.abs() > 8 || y.abs() > 8 || x * x + y * y > 64
}

pub fn clipboard_text(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

// Called with the clipboard locked. A concurrent copy wins, even if the
// newer text happens to have exactly the same bytes as our paste payload.
pub fn restore<T>(
    expected: u32,
    actual: u32,
    before: &mut Option<T>,
    replace: impl FnOnce(Option<T>) -> bool,
) -> bool {
    expected != actual || replace(before.take())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn physical_motion() {
        let mut origin = (0, 0);
        assert!(!take_over(&mut origin, (-1920, 20), true, false));
        for x in 0..=8 {
            assert!(!take_over(&mut origin, (-1920 + x, 20), false, false))
        }
        assert!(take_over(&mut origin, (-1912, 21), false, false));
        assert!(!take_over(&mut origin, (10, 200), false, true));
        assert!(take_over(&mut origin, (20, 200), false, false));
    }
    #[test]
    fn chinese_clipboard() {
        let initial = clipboard_text("之前的文字，保留换行\n🌺");
        let mut old = Some(initial.clone());
        let mut current = clipboard_text("春风送来一封信");
        assert_eq!(current.last(), Some(&0));
        assert_eq!(
            String::from_utf16(&current[..current.len() - 1]).unwrap(),
            "春风送来一封信"
        );
        assert!(restore(4, 4, &mut old, |s| {
            current = s.unwrap();
            true
        }));
        assert_eq!(current, initial);
        let mut old = Some(initial);
        assert!(restore(4, 5, &mut old, |_| panic!(
            "new user clipboard must be preserved"
        )));
        assert!(restore(7, 7, &mut None::<Vec<u16>>, |s| s.is_none()));
        assert!(!restore(7, 7, &mut old, |_| false));
    }
}
