pub mod emulator;
pub mod ffi;
pub mod shm;

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::emulator::{ScreenColors, VtEngine};
    use crate::shm::{
        FLAG_ALTERNATE, FLAG_CURSOR_HIDDEN, ShmCell, ShmReader, UnpackedColor, unpack_color,
    };

    fn tmp_shm(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("deskfolk-vt-shm-{tag}-{nanos}.shm"))
    }

    #[test]
    fn writer_and_reader_share_cells_tear_free_and_survive_resize() {
        let path = tmp_shm("basic");
        let mut engine = VtEngine::new(4, 20, 100, Some(path.clone()));
        engine.feed(b"\x1b[31mhello\x1b[0m \xf0\x9f\x98\x80\x1b[6n", false, 18);
        assert_eq!(engine.take_replies(), vec!["\x1b[1;9R"]);

        let mut reader = ShmReader::open(&path).expect("open shm");
        let hdr = reader.header_snapshot();
        assert_eq!((hdr.rows, hdr.cols, hdr.stream_offset), (4, 20, 18));
        assert_eq!((hdr.cursor_row, hdr.cursor_col), (0, 8));

        let mut line: Vec<ShmCell> = Vec::new();
        assert!(reader.read_line(0, &mut line));
        assert_eq!(char::from_u32(line[0].ch), Some('h'));
        assert_eq!(unpack_color(line[0].fg), UnpackedColor::Indexed(1));
        assert_eq!(char::from_u32(line[6].ch), Some('😀'));
        assert_eq!(line[7].ch, 0);

        // Resize wider than initial stride triggers atomic rename + FLAG_REMAP; reader remaps cleanly.
        engine.resize(10, 160);
        engine.feed(b"\r\nresized", false, 27);
        let hdr2 = reader.header_snapshot();
        assert_eq!((hdr2.rows, hdr2.cols), (10, 160));
        assert!(reader.read_line(1, &mut line));
        assert_eq!(char::from_u32(line[0].ch), Some('r'));

        drop(reader);
        drop(engine);
        assert!(!path.exists(), "shm file is unlinked on drop");
    }

    #[test]
    fn alternate_screen_colors_and_queries_match_contract() {
        let mut engine = VtEngine::new(10, 40, 200, None);
        engine.set_colors(ScreenColors {
            foreground: Some("#0f172a".into()),
            background: Some("#ffffff".into()),
            cursor: None,
            palette: vec![Some("#0f172a".into()), Some("#dc2626".into())],
        });
        // Quiet restore suppresses replies.
        engine.feed(b"\x1b[c\x1b]11;?\x07", true, 10);
        assert!(engine.take_replies().is_empty());

        // Live queries answer.
        engine.feed(b"\x1b[c\x1b]11;?\x07\x1b]10;?\x1b\\\x1b]4;1;?\x07", false, 30);
        assert_eq!(
            engine.take_replies(),
            vec![
                "\x1b[?1;2c",
                "\x1b]11;rgb:ffff/ffff/ffff\x1b\\",
                "\x1b]10;rgb:0f0f/1717/2a2a\x1b\\",
                "\x1b]4;1;rgb:dcdc/2626/2626\x1b\\",
            ]
        );

        // Alternate screen + hidden cursor + scroll region + pen isolation.
        engine.feed(
            b"$ vim\r\n\x1b[?1049h\x1b[H\x1b[?25l\x1b[2;9r\x1b[5;7Hhere\x1b[94m~",
            false,
            90,
        );
        let path = tmp_shm("alt");
        let mut e2 = VtEngine::new(10, 40, 200, Some(path.clone()));
        let snap = engine.serialize(200, 640 * 1024);
        e2.feed(snap.as_bytes(), true, 90);
        let mut reader = ShmReader::open(&path).unwrap();
        let hdr = reader.header_snapshot();
        assert_ne!(hdr.flags & FLAG_ALTERNATE, 0);
        assert_ne!(hdr.flags & FLAG_CURSOR_HIDDEN, 0);
        drop(e2);
    }
}
