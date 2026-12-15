use std::collections::HashMap;

use nsh_core::{
    ApproxTextEngine, Bounds, CellSlot, Command, Core, MountBatch, MountItem, NodeId, Op, Points,
    Prop, ROOT_ID, Style, StylePatch, StyleValue, Tag,
    element::Percentage,
    geometry::{point, size},
};

fn style_op(id: NodeId, decls: &[(&str, StyleValue<'_>)]) -> Op {
    let mut style = Box::<Style>::default();
    let mut patch = StylePatch::default();
    for &(k, v) in decls {
        patch.set(&mut style, k, v).unwrap();
    }
    Op::SetStyle { id, style, patch }
}

fn px(v: f32) -> Points {
    Points(v)
}

fn apply_all(c: &mut Core<ApproxTextEngine>, ops: Vec<Op>) {
    for op in ops {
        c.apply(op).unwrap();
    }
}

fn apply_batch(
    batch: &MountBatch,
    list_id: NodeId,
    viewport_h: f32,
    frames: &mut HashMap<NodeId, Bounds<Points>>,
    hidden: &mut HashMap<NodeId, bool>,
    content_h: &mut f32,
    scroll_y: &mut f32,
) -> bool {
    let mut moved = false;
    for item in &batch.items {
        match item {
            MountItem::Frame { id, frame } => {
                frames.insert(*id, *frame);
            }
            MountItem::ViewStyle { id, style } => {
                hidden.insert(*id, style.hidden);
            }
            MountItem::ScrollContent { id, size } if *id == list_id => {
                *content_h = size.height.0;
                let max = (*content_h - viewport_h).max(0.0);
                if *scroll_y > max {
                    *scroll_y = max;
                    moved = true;
                }
            }
            MountItem::ScrollBy { id, dy, .. } if *id == list_id => {
                let max = (*content_h - viewport_h).max(0.0);
                *scroll_y = (*scroll_y + dy.0).clamp(0.0, max);
                moved = true;
            }
            MountItem::Command {
                id,
                command: Command::ScrollTo { y, .. },
            } if *id == list_id => {
                let max = (*content_h - viewport_h).max(0.0);
                *scroll_y = y.0.clamp(0.0, max);
                moved = true;
            }
            _ => {}
        }
    }
    moved
}

#[allow(clippy::too_many_arguments)]
fn pump(
    c: &mut Core<ApproxTextEngine>,
    list_id: NodeId,
    viewport_h: f32,
    next_id: &mut NodeId,
    cells: &mut Vec<(NodeId, NodeId)>,
    frames: &mut HashMap<NodeId, Bounds<Points>>,
    hidden: &mut HashMap<NodeId, bool>,
    text_for: &dyn Fn(u32) -> String,
    content_h: &mut f32,
    scroll_y: &mut f32,
) {
    for _ in 0..8 {
        let mut moved = false;
        if let Some(batch) = c.commit() {
            moved = apply_batch(&batch, list_id, viewport_h, frames, hidden, content_h, scroll_y);
        }
        let mut binds = Vec::new();
        c.take_list_binds(&mut binds);
        c.take_paced_list_binds(usize::MAX, &mut binds);
        if binds.is_empty() && !moved {
            break;
        }
        if moved {
            c.set_scroll_offset(list_id, point(px(0.0), px(*scroll_y)), u32::MAX);
        }
        for bind in binds {
            for (slot, index) in bind.binds {
                while cells.len() <= slot as usize {
                    let cell_id = *next_id;
                    let text_id = *next_id + 1;
                    let raw_id = *next_id + 2;
                    *next_id += 3;
                    apply_all(
                        c,
                        vec![
                            Op::Create {
                                id: cell_id,
                                tag: Tag::Cell,
                            },
                            Op::SetProp {
                                id: cell_id,
                                prop: Prop::Slot(CellSlot::Item(cells.len() as u32)),
                            },
                            Op::Insert {
                                parent: bind.list,
                                child: cell_id,
                                before: None,
                            },
                            Op::Create {
                                id: text_id,
                                tag: Tag::Text,
                            },
                            Op::Insert {
                                parent: cell_id,
                                child: text_id,
                                before: None,
                            },
                            Op::CreateText {
                                id: raw_id,
                                text: String::new(),
                            },
                            Op::Insert {
                                parent: text_id,
                                child: raw_id,
                                before: None,
                            },
                        ],
                    );
                    cells.push((cell_id, raw_id));
                }
                let (cell_id, raw_id) = cells[slot as usize];
                c.apply(Op::SetText {
                    id: raw_id,
                    text: text_for(index),
                })
                .unwrap();
                c.apply(Op::SetProp {
                    id: cell_id,
                    prop: Prop::CellIndex(index),
                })
                .unwrap();
            }
        }
    }
}

/// Checks every non-hidden cell within the render window (`scroll_y - viewport_h` .. `scroll_y + 2 * viewport_h`)
/// does not overlap any neighbor, and that at least 2 cells exist in the checked region.
fn assert_no_window_overlap(
    cells: &[(NodeId, NodeId)],
    frames: &HashMap<NodeId, Bounds<Points>>,
    hidden: &HashMap<NodeId, bool>,
    scroll_y: f32,
    viewport_h: f32,
) {
    let win_start = scroll_y - viewport_h;
    let win_end = scroll_y + viewport_h * 2.0;
    let mut in_window: Vec<(NodeId, f32, f32)> = Vec::new();
    for &(cell_id, _) in cells {
        if hidden.get(&cell_id).copied().unwrap_or(false) {
            continue;
        }
        let Some(&f) = frames.get(&cell_id) else {
            continue;
        };
        if !f.origin.y.0.is_finite() || f.size.height.0 <= 0.0 {
            continue;
        }
        let top = f.origin.y.0;
        let bottom = top + f.size.height.0;
        if bottom > win_start && top < win_end {
            in_window.push((cell_id, top, bottom));
        }
    }
    in_window.sort_by(|a, b| a.1.total_cmp(&b.1));
    assert!(
        in_window.len() >= 2,
        "expected at least 2 cells in render window [{win_start}..{win_end}], got {in_window:?}"
    );
    for pair in in_window.windows(2) {
        let (a_id, a_top, a_bot) = pair[0];
        let (b_id, b_top, b_bot) = pair[1];
        assert!(
            a_bot <= b_top + 0.5,
            "cells overlap: cell {a_id} [{a_top}..{a_bot}] overlaps cell {b_id} [{b_top}..{b_bot}] by {}",
            a_bot - b_top
        );
    }
}

fn setup_list(inverted: bool, viewport_h: f32) -> (Core<ApproxTextEngine>, NodeId) {
    let list_id = 2;
    let mut c = Core::new(ApproxTextEngine, size(px(960.0), px(viewport_h)));
    apply_all(
        &mut c,
        vec![
            Op::Create {
                id: list_id,
                tag: Tag::List,
            },
            style_op(
                list_id,
                &[
                    ("width", StyleValue::Number(960.0)),
                    ("height", StyleValue::Number(viewport_h)),
                ],
            ),
            Op::Insert {
                parent: ROOT_ID,
                child: list_id,
                before: None,
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::Inverted(inverted),
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::EstimatedItemSize(px(80.0)),
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::Count(10),
            },
        ],
    );
    (c, list_id)
}

/// Narrowing a split pane re-lays out unbound (`free`) cells at the narrower width;
/// jumping back to those items must not place them using stale wide-width cached sizes.
#[test]
fn inverted_list_free_cells_do_not_overlap_after_pane_narrows() {
    let viewport_h = 600.0;
    let (mut c, list_id) = setup_list(true, viewport_h);

    let long_paragraph = "The quick brown fox jumps over the lazy dog and wraps onto many lines when the pane narrows into split view. ".repeat(20);
    let text_for = |i: u32| format!("Item #{i}: {long_paragraph}");

    let mut next_id = 100;
    let mut cells = Vec::new();
    let mut frames = HashMap::new();
    let mut hidden = HashMap::new();
    let mut content_h = 0.0;
    let mut scroll_y = 0.0;

    // 1. Wide (960): jump to item 6 so upper items are bound and measured at 960pt width.
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 6,
            animated: false,
            view_position: Percentage(0.5),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);
    assert_no_window_overlap(&cells, &frames, &hidden, scroll_y, viewport_h);

    // 2. Jump back to newest (index 0) so item 6's cell leaves the render window into `free`.
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 0,
            animated: false,
            view_position: Percentage(0.0),
            view_offset: px(10_000.0),
        },
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 3. Narrow the list to split-pane width (420pt).
    c.apply(style_op(
        list_id,
        &[
            ("width", StyleValue::Number(420.0)),
            ("height", StyleValue::Number(viewport_h)),
        ],
    ))
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 4. Jump back to item 6 (re-adopting `own_slot` free cells without JS re-bind).
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 6,
            animated: false,
            view_position: Percentage(0.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_no_window_overlap(&cells, &frames, &hidden, scroll_y, viewport_h);

    // 5. Jump all the way to the oldest item (index 9, previously left_behind at wide width).
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 9,
            animated: false,
            view_position: Percentage(1.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_no_window_overlap(&cells, &frames, &hidden, scroll_y, viewport_h);
}

/// the reader is scrolled up) must be measured before it is placed when jumping back to it.
#[test]
fn inverted_list_free_cell_growing_while_unbound_does_not_overlap() {
    let viewport_h = 600.0;
    let (mut c, list_id) = setup_list(true, viewport_h);

    let medium = "A paragraph of agent analysis that fills several lines in a narrow pane. ".repeat(12);
    let text_for = |i: u32| format!("Item #{i}: {medium}");

    let mut next_id = 100;
    let mut cells = Vec::new();
    let mut frames = HashMap::new();
    let mut hidden = HashMap::new();
    let mut content_h = 0.0;
    let mut scroll_y = 0.0;

    // 1. Start narrow (420pt), measure bottom rows including index 0.
    c.apply(style_op(
        list_id,
        &[
            ("width", StyleValue::Number(420.0)),
            ("height", StyleValue::Number(viewport_h)),
        ],
    ))
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 2. Scroll up to item 9 so index 0's cell (cells[0]) becomes unbound in `free`.
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 9,
            animated: false,
            view_position: Percentage(1.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 3. Stream much more text into index 0's unbound cell while scrolled up.
    let (_cell0, raw0) = cells[0];
    c.apply(Op::SetText {
        id: raw0,
        text: format!("Item #0: {}", medium.repeat(5)),
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 4. Jump back to the top of index 0 (right where index 0 meets index 1).
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 0,
            animated: false,
            view_position: Percentage(1.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_no_window_overlap(&cells, &frames, &hidden, scroll_y, viewport_h);
}

/// Non-inverted list narrowing from wide to split-pane also re-measures free cells cleanly.
#[test]
fn normal_list_free_cells_do_not_overlap_after_pane_narrows() {
    let viewport_h = 600.0;
    let (mut c, list_id) = setup_list(false, viewport_h);

    let long_paragraph = "The quick brown fox jumps over the lazy dog and wraps onto many lines when the pane narrows into split view. ".repeat(20);
    let text_for = |i: u32| format!("Item #{i}: {long_paragraph}");

    let mut next_id = 100;
    let mut cells = Vec::new();
    let mut frames = HashMap::new();
    let mut hidden = HashMap::new();
    let mut content_h = 0.0;
    let mut scroll_y = 0.0;

    // 1. Wide: jump to item 8, then back to item 0 so item 8 goes to `free`.
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 8,
            animated: false,
            view_position: Percentage(0.5),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 0,
            animated: false,
            view_position: Percentage(0.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);

    // 2. Narrow to 420pt, then jump back to item 8.
    c.apply(style_op(
        list_id,
        &[
            ("width", StyleValue::Number(420.0)),
            ("height", StyleValue::Number(viewport_h)),
        ],
    ))
    .unwrap();
    pump(&mut c, list_id, viewport_h, &mut next_id, &mut cells, &mut frames, &mut hidden, &text_for, &mut content_h, &mut scroll_y);
    c.apply(Op::Command {
        id: list_id,
        command: Command::ScrollToIndex {
            index: 8,
            animated: false,
            view_position: Percentage(0.0),
            view_offset: px(0.0),
        },
    })
    .unwrap();
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_no_window_overlap(&cells, &frames, &hidden, scroll_y, viewport_h);
}

#[test]
fn fuzz_inverted_list_no_viewport_overlap() {
    use std::rc::Rc;
    use nsh_core::list_diff::ListDiff;
    use nsh_core::{EdgeInsets, ListContentStyle};

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn range(&mut self, n: usize) -> usize {
            (self.next() as usize) % n
        }
    }

    let mut rng = Rng(0xDEADBEEF_CAFEBABE);

    for seed in 0..80u64 {
        rng.0 = 0x1234_5678_9ABC_DEF0u64.wrapping_add(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let viewport_h = 560.0f32;
        let mut width = 820.0f32;
        let (mut c, list_id) = setup_list(true, viewport_h);
        c.set_content_culling(true);
        c.apply(Op::SetProp {
            id: list_id,
            prop: Prop::ListContent(ListContentStyle {
                padding: EdgeInsets {
                    top: px(20.0),
                    right: px(24.0),
                    bottom: px(20.0),
                    left: px(24.0),
                },
                row_gap: px(14.0),
                column_gap: px(0.0),
                align_items: None,
            }),
        })
        .unwrap();
        c.apply(style_op(
            list_id,
            &[
                ("width", StyleValue::Number(width)),
                ("height", StyleValue::Number(viewport_h)),
            ],
        ))
        .unwrap();

        let make_text = |id: u64, reps: usize| -> String {
            format!(
                "Msg#{id} {}",
                "This is a realistic markdown paragraph with code and lists that wraps. ".repeat(reps)
            )
        };

        let mut next_msg_id = 1u64;
        let mut items: Vec<(u64, String)> = (0..18)
            .map(|_| {
                let id = next_msg_id;
                next_msg_id += 1;
                let reps = 1 + rng.range(16);
                (id, make_text(id, reps))
            })
            .collect();
        c.apply(Op::SetProp {
            id: list_id,
            prop: Prop::Count(items.len() as u32),
        })
        .unwrap();

        let mut next_node_id = 100u32;
        // (cell_id, raw_id, current_js_index)
        let mut cells: Vec<(NodeId, NodeId, u32)> = Vec::new();
        let mut frames: HashMap<NodeId, Bounds<Points>> = HashMap::new();
        let mut hidden: HashMap<NodeId, bool> = HashMap::new();
        let mut content_h = 0.0f32;
        let mut scroll_y = 0.0f32;
        let mut applied = 0u32;
        let mut pending_binds: Vec<nsh_core::ListBind> = Vec::new();
        let mut history: Vec<String> = Vec::new();

        let apply_mount = |batch: &MountBatch,
                           frames: &mut HashMap<NodeId, Bounds<Points>>,
                           hidden: &mut HashMap<NodeId, bool>,
                           content_h: &mut f32,
                           scroll_y: &mut f32,
                           applied: &mut u32| -> bool {
            let mut moved = false;
            for item in &batch.items {
                match item {
                    MountItem::Frame { id, frame } => {
                        frames.insert(*id, *frame);
                    }
                    MountItem::ViewStyle { id, style } => {
                        hidden.insert(*id, style.hidden);
                    }
                    MountItem::ScrollContent { id, size } if *id == list_id => {
                        *content_h = size.height.0;
                        let max = (*content_h - viewport_h).max(0.0);
                        if *scroll_y > max {
                            *scroll_y = max;
                            moved = true;
                        }
                    }
                    MountItem::ScrollBy { id, dy, .. } if *id == list_id => {
                        *applied = applied.wrapping_add(1);
                        // Real macOS scroll_by does NOT clamp during batch!
                        *scroll_y += dy.0;
                        moved = true;
                    }
                    MountItem::Command {
                        id,
                        command: Command::ScrollTo { y, .. },
                    } if *id == list_id => {
                        *applied = applied.wrapping_add(1);
                        let max = (*content_h - viewport_h).max(0.0);
                        *scroll_y = y.0.clamp(0.0, max);
                        moved = true;
                    }
                    _ => {}
                }
            }
            moved
        };

        let run_turn = |c: &mut Core<ApproxTextEngine>,
                        items: &[(u64, String)],
                        next_node_id: &mut u32,
                        cells: &mut Vec<(NodeId, NodeId, u32)>,
                        frames: &mut HashMap<NodeId, Bounds<Points>>,
                        hidden: &mut HashMap<NodeId, bool>,
                        content_h: &mut f32,
                        scroll_y: &mut f32,
                        applied: &mut u32,
                        pending_binds: &mut Vec<nsh_core::ListBind>,
                        is_frame: bool| {
            c.begin_mount_turn();
            if !is_frame {
                c.hold_paced_mounts();
            }
            for _ in 0..8 {
                let binds: Vec<_> = pending_binds.drain(..).collect();
                for bind in binds {
                    for (slot, index) in bind.binds {
                        while cells.len() <= slot as usize {
                            let cell_id = *next_node_id;
                            let text_id = *next_node_id + 1;
                            let raw_id = *next_node_id + 2;
                            *next_node_id += 3;
                            apply_all(
                                c,
                                vec![
                                    Op::Create { id: cell_id, tag: Tag::Cell },
                                    Op::SetProp { id: cell_id, prop: Prop::Slot(CellSlot::Item(cells.len() as u32)) },
                                    Op::Insert { parent: bind.list, child: cell_id, before: None },
                                    Op::Create { id: text_id, tag: Tag::Text },
                                    Op::Insert { parent: cell_id, child: text_id, before: None },
                                    Op::CreateText { id: raw_id, text: String::new() },
                                    Op::Insert { parent: text_id, child: raw_id, before: None },
                                ],
                            );
                            cells.push((cell_id, raw_id, u32::MAX));
                        }
                        if (index as usize) < items.len() {
                            let (cell_id, raw_id, js_idx) = &mut cells[slot as usize];
                            if *js_idx != index {
                                *js_idx = index;
                                c.apply(Op::SetText {
                                    id: *raw_id,
                                    text: items[index as usize].1.clone(),
                                })
                                .unwrap();
                            }
                            c.apply(Op::SetProp {
                                id: *cell_id,
                                prop: Prop::CellIndex(index),
                            })
                            .unwrap();
                        }
                    }
                }
                if is_frame && c.has_paced_list_binds() {
                    let mut p = Vec::new();
                    c.take_paced_list_binds(1, &mut p);
                    for bind in p {
                        for (slot, index) in bind.binds {
                            while cells.len() <= slot as usize {
                                let cell_id = *next_node_id;
                                let text_id = *next_node_id + 1;
                                let raw_id = *next_node_id + 2;
                                *next_node_id += 3;
                                apply_all(
                                    c,
                                    vec![
                                        Op::Create { id: cell_id, tag: Tag::Cell },
                                        Op::SetProp { id: cell_id, prop: Prop::Slot(CellSlot::Item(cells.len() as u32)) },
                                        Op::Insert { parent: bind.list, child: cell_id, before: None },
                                        Op::Create { id: text_id, tag: Tag::Text },
                                        Op::Insert { parent: cell_id, child: text_id, before: None },
                                        Op::CreateText { id: raw_id, text: String::new() },
                                        Op::Insert { parent: text_id, child: raw_id, before: None },
                                    ],
                                );
                                cells.push((cell_id, raw_id, u32::MAX));
                            }
                            if (index as usize) < items.len() {
                                let (cell_id, raw_id, js_idx) = &mut cells[slot as usize];
                                if *js_idx != index {
                                    *js_idx = index;
                                    c.apply(Op::SetText {
                                        id: *raw_id,
                                        text: items[index as usize].1.clone(),
                                    })
                                    .unwrap();
                                }
                                c.apply(Op::SetProp {
                                    id: *cell_id,
                                    prop: Prop::CellIndex(index),
                                })
                                .unwrap();
                            }
                        }
                    }
                }
                if let Some(batch) = c.commit() {
                    apply_mount(&batch, frames, hidden, content_h, scroll_y, applied);
                }
                c.take_list_binds(pending_binds);
                if pending_binds.is_empty() && !(is_frame && c.has_paced_list_binds()) {
                    break;
                }
            }
        };

        // Initial settle.
        for _ in 0..4 {
            run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
            c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), applied);
        }

        for step in 0..120 {
            let op = rng.range(10);
            match op {
                0..=2 => {
                    // User scrolls smoothly up or down.
                    let max = (content_h - viewport_h).max(0.0);
                    let delta = (rng.range(900) as f32) - 450.0;
                    scroll_y = (scroll_y + delta).clamp(0.0, max);
                    let stale_applied = if rng.range(4) == 0 { applied.saturating_sub(1) } else { applied };
                    c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), stale_applied);
                    history.push(format!("step {step}: scroll delta={delta:.0} -> y={scroll_y:.1} (applied={stale_applied}/{applied})"));
                }
                3 => {
                    // Prepend 1..2 new messages at index 0 (inverted chat newest).
                    let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let add = 1 + rng.range(2);
                    for _ in 0..add {
                        let id = next_msg_id;
                        next_msg_id += 1;
                        let reps = 1 + rng.range(16);
                        items.insert(0, (id, make_text(id, reps)));
                    }
                    let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                    // Simulate JS items_run moving cell indices.
                    for (_, _, js_idx) in &mut cells {
                        if *js_idx != u32::MAX {
                            if let Some((moved, _)) = diff.new_index(*js_idx) {
                                *js_idx = moved;
                            }
                        }
                    }
                    c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                    history.push(format!("step {step}: prepend {add} -> len={}", items.len()));
                }
                4 => {
                    // Replace index 0 (working -> final reply) or remove index 0.
                    if items.len() > 5 {
                        let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        let id = next_msg_id;
                        next_msg_id += 1;
                        let reps = 1 + rng.range(16);
                        items[0] = (id, make_text(id, reps));
                        let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                        for (_, raw_id, js_idx) in &mut cells {
                            if *js_idx == 0 {
                                // Orphan reads new items[0] in JS!
                                c.apply(Op::SetText { id: *raw_id, text: items[0].1.clone() }).unwrap();
                            } else if *js_idx != u32::MAX {
                                if let Some((moved, _)) = diff.new_index(*js_idx) {
                                    *js_idx = moved;
                                }
                            }
                        }
                        c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                        c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                        history.push(format!("step {step}: replace[0] reps={reps}"));
                    }
                }
                5 => {
                    // Append older messages (loadOlder).
                    let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let add = 1 + rng.range(4);
                    for _ in 0..add {
                        let id = next_msg_id;
                        next_msg_id += 1;
                        let reps = 1 + rng.range(16);
                        items.push((id, make_text(id, reps)));
                    }
                    let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                    history.push(format!("step {step}: append {add} -> len={}", items.len()));
                }
                6 => {
                    // Resize pane width (narrow <-> wide), sometimes with set_resizing.
                    let live = rng.range(2) == 0;
                    width = [380.0, 520.0, 820.0][rng.range(3)];
                    if live {
                        c.set_resizing(true);
                    }
                    c.apply(style_op(
                        list_id,
                        &[
                            ("width", StyleValue::Number(width)),
                            ("height", StyleValue::Number(viewport_h)),
                        ],
                    ))
                    .unwrap();
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
                    if live {
                        c.set_resizing(false);
                    }
                    history.push(format!("step {step}: resize width={width} live={live}"));
                }
                7 => {
                    // ScrollToIndex jump.
                    let idx = rng.range(items.len()) as u32;
                    c.apply(Op::Command {
                        id: list_id,
                        command: Command::ScrollToIndex {
                            index: idx,
                            animated: false,
                            view_position: Percentage(0.5),
                            view_offset: px(0.0),
                        },
                    })
                    .unwrap();
                    history.push(format!("step {step}: scrollToIndex({idx})"));
                }
                8 => {
                    // Mutate an item's body height (streaming / image load).
                    let idx = rng.range(items.len());
                    let id = items[idx].0;
                    let reps = 1 + rng.range(20);
                    items[idx].1 = make_text(id, reps);
                    for &(_, raw_id, js_idx) in &cells {
                        if js_idx == idx as u32 {
                            c.apply(Op::SetText { id: raw_id, text: items[idx].1.clone() }).unwrap();
                        }
                    }
                    history.push(format!("step {step}: mutate item[{idx}] reps={reps}"));
                }
                _ => {
                    // Non-frame turn (timer/event) followed by frame turn.
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, false);
                    history.push(format!("step {step}: non-frame turn"));
                }
            }

            run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
            // Clamp at rest like scroll.rs tick() does.
            let max = (content_h - viewport_h).max(0.0);
            scroll_y = scroll_y.clamp(0.0, max);

            // Check ZERO OVERLAP immediately after 1 turn (even before extra scroll reports!).
            let check_overlap = |tag: &str,
                                 cells: &[(NodeId, NodeId, u32)],
                                 frames: &HashMap<NodeId, Bounds<Points>>,
                                 hidden: &HashMap<NodeId, bool>,
                                 scroll_y: f32,
                                 history: &[String]| {
                let mut in_vp: Vec<(NodeId, u32, f32, f32)> = Vec::new();
                for &(cell_id, _, js_idx) in cells {
                    if hidden.get(&cell_id).copied().unwrap_or(false) {
                        continue;
                    }
                    let Some(&f) = frames.get(&cell_id) else { continue };
                    if !f.origin.y.0.is_finite() || f.size.height.0 <= 0.0 {
                        continue;
                    }
                    let top = f.origin.y.0;
                    let bot = top + f.size.height.0;
                    if bot > scroll_y && top < scroll_y + viewport_h {
                        in_vp.push((cell_id, js_idx, top, bot));
                    }
                }
                in_vp.sort_by(|a, b| a.2.total_cmp(&b.2));
                for pair in in_vp.windows(2) {
                    let (a_id, a_idx, a_top, a_bot) = pair[0];
                    let (b_id, b_idx, b_top, b_bot) = pair[1];
                    assert!(
                        a_bot <= b_top + 0.5,
                        "seed {seed} step {step} ({tag}): OVERLAP in viewport [{scroll_y:.1}..{:.1}]! cell {a_id}(idx={a_idx}) [{a_top:.1}..{a_bot:.1}] overlaps cell {b_id}(idx={b_idx}) [{b_top:.1}..{b_bot:.1}] by {:.1}pt\nRecent history:\n{}",
                        scroll_y + viewport_h,
                        a_bot - b_top,
                        history.iter().rev().take(20).rev().cloned().collect::<Vec<_>>().join("\n")
                    );
                }
            };

            // Check ZERO OVERLAP immediately after 1 turn (even before extra scroll reports!).
            check_overlap("immediate", &cells, &frames, &hidden, scroll_y, &history);

            // Sometimes do NOT settle before the next step (simulates rapid stream + scroll + resize).
            if rng.range(3) == 0 {
                // Settle platform scroll report + paced binds, then assert clean!
                for _ in 0..6 {
                    c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), applied);
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
                    let max = (content_h - viewport_h).max(0.0);
                    scroll_y = scroll_y.clamp(0.0, max);
                    if pending_binds.is_empty() && !c.has_paced_list_binds() && !c.has_paced_mounts() {
                        break;
                    }
                }
                check_overlap("settled", &cells, &frames, &hidden, scroll_y, &history);
            }
        }
    }
}

/// Heavy fuzzer with multi-view paced cells (>64 views -> `pace.rs` holding),
/// `remove[0]` (working row removed), `set_kept`, `contentStyle` padding changes,
/// animated `ScrollToIndex`, and macOS `Mounter::live_resize` (`unplaced`).
#[test]
fn fuzz_paced_multiview_and_remove_no_overlap() {
    use nsh_core::list_diff::ListDiff;
    use std::rc::Rc;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0 >> 16
        }
        fn range(&mut self, n: usize) -> usize {
            (self.next() as usize) % n
        }
    }

    let make_blocks = |id: u64, n_blocks: usize, reps: usize| -> Vec<String> {
        (0..n_blocks)
            .map(|b| format!("m{id}b{b}: {}", "word123456 ".repeat(reps)))
            .collect()
    };

    const BLOCKS_PER_CELL: usize = 10;

    for seed in 1u64..=200 {
        let mut rng = Rng(seed.wrapping_mul(0x517cc1b727220a95).wrapping_add(7));
        let viewport_h = 540.0f32;
        let mut width = 820.0f32;
        let mut c = Core::new(ApproxTextEngine, size(px(1200.0), px(viewport_h)));

        let list_id = 2u32;
        let mut items: Vec<(u64, Vec<String>)> = (0..18u64)
            .map(|id| {
                let reps = 2 + rng.range(18);
                (id, make_blocks(id, BLOCKS_PER_CELL, reps))
            })
            .collect();
        let mut next_msg_id = 1000u64;

        apply_all(
            &mut c,
            vec![
                Op::Create { id: list_id, tag: Tag::List },
                style_op(
                    list_id,
                    &[
                        ("width", StyleValue::Number(width)),
                        ("height", StyleValue::Number(viewport_h)),
                    ],
                ),
                Op::SetProp { id: list_id, prop: Prop::Inverted(true) },
                Op::SetProp { id: list_id, prop: Prop::EstimatedItemSize(px(80.0)) },
                Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) },
                Op::Insert { parent: ROOT_ID, child: list_id, before: None },
            ],
        );

        let mut next_node_id = 100u32;
        // (cell_id, raw_ids, current_js_index)
        let mut cells: Vec<(NodeId, Vec<NodeId>, u32)> = Vec::new();
        let mut created: HashMap<NodeId, bool> = HashMap::new();
        let mut frames: HashMap<NodeId, Bounds<Points>> = HashMap::new();
        let mut hidden: HashMap<NodeId, bool> = HashMap::new();
        let mut content_h = 0.0f32;
        let mut scroll_y = 0.0f32;
        let mut applied = 0u32;
        let mut pending_binds: Vec<nsh_core::ListBind> = Vec::new();
        let mut history: Vec<String> = Vec::new();

        let apply_mount = |batch: &MountBatch,
                           created: &mut HashMap<NodeId, bool>,
                           frames: &mut HashMap<NodeId, Bounds<Points>>,
                           hidden: &mut HashMap<NodeId, bool>,
                           content_h: &mut f32,
                           scroll_y: &mut f32,
                           applied: &mut u32| {
            for item in &batch.items {
                match item {
                    MountItem::Create { id, .. } => {
                        created.insert(*id, true);
                        frames.entry(*id).or_insert(Bounds::default());
                        hidden.entry(*id).or_insert(false);
                    }
                    MountItem::Delete { id } => {
                        created.remove(id);
                        frames.remove(id);
                        hidden.remove(id);
                    }
                    MountItem::Frame { id, frame } => {
                        frames.insert(*id, *frame);
                    }
                    MountItem::ViewStyle { id, style } => {
                        hidden.insert(*id, style.hidden);
                    }
                    MountItem::ScrollContent { id, size } if *id == list_id => {
                        *content_h = size.height.0;
                    }
                    MountItem::ScrollBy { id, dy, .. } if *id == list_id => {
                        *applied = applied.wrapping_add(1);
                        *scroll_y += dy.0;
                    }
                    MountItem::Command {
                        id,
                        command: Command::ScrollTo { y, animated, .. },
                    } if *id == list_id => {
                        *applied = applied.wrapping_add(1);
                        let max = (*content_h - viewport_h).max(0.0);
                        let target = y.0.clamp(0.0, max);
                        if *animated {
                            *scroll_y = *scroll_y + (target - *scroll_y) * 0.5;
                        } else {
                            *scroll_y = target;
                        }
                    }
                    _ => {}
                }
            }
        };

        let run_turn = |c: &mut Core<ApproxTextEngine>,
                        items: &[(u64, Vec<String>)],
                        next_node_id: &mut u32,
                        cells: &mut Vec<(NodeId, Vec<NodeId>, u32)>,
                        created: &mut HashMap<NodeId, bool>,
                        frames: &mut HashMap<NodeId, Bounds<Points>>,
                        hidden: &mut HashMap<NodeId, bool>,
                        content_h: &mut f32,
                        scroll_y: &mut f32,
                        applied: &mut u32,
                        pending_binds: &mut Vec<nsh_core::ListBind>,
                        is_frame: bool| {
            c.begin_mount_turn();
            if !is_frame {
                c.hold_paced_mounts();
            }
            let make_cell = |c: &mut Core<ApproxTextEngine>,
                             list: NodeId,
                             slot: u32,
                             next_node_id: &mut u32| -> (NodeId, Vec<NodeId>, u32) {
                let cell_id = *next_node_id;
                *next_node_id += 1;
                apply_all(
                    c,
                    vec![
                        Op::Create { id: cell_id, tag: Tag::Cell },
                        Op::SetProp { id: cell_id, prop: Prop::Slot(CellSlot::Item(slot)) },
                        Op::Insert { parent: list, child: cell_id, before: None },
                    ],
                );
                let mut raw_ids = Vec::with_capacity(BLOCKS_PER_CELL);
                for _ in 0..BLOCKS_PER_CELL {
                    let wrap_id = *next_node_id;
                    let text_id = *next_node_id + 1;
                    let raw_id = *next_node_id + 2;
                    *next_node_id += 3;
                    apply_all(
                        c,
                        vec![
                            Op::Create { id: wrap_id, tag: Tag::View },
                            Op::Insert { parent: cell_id, child: wrap_id, before: None },
                            Op::Create { id: text_id, tag: Tag::Text },
                            Op::Insert { parent: wrap_id, child: text_id, before: None },
                            Op::CreateText { id: raw_id, text: String::new() },
                            Op::Insert { parent: text_id, child: raw_id, before: None },
                        ],
                    );
                    raw_ids.push(raw_id);
                }
                (cell_id, raw_ids, u32::MAX)
            };

            for _ in 0..8 {
                let mut binds: Vec<_> = pending_binds.drain(..).collect();
                if is_frame && c.has_paced_list_binds() {
                    c.take_paced_list_binds(1, &mut binds);
                }
                for bind in binds {
                    for (slot, index) in bind.binds {
                        while cells.len() <= slot as usize {
                            let s = cells.len() as u32;
                            let entry = make_cell(c, bind.list, s, next_node_id);
                            cells.push(entry);
                        }
                        if (index as usize) < items.len() {
                            let (cell_id, raw_ids, js_idx) = &mut cells[slot as usize];
                            if *js_idx != index {
                                *js_idx = index;
                                for (r, txt) in raw_ids.iter().zip(&items[index as usize].1) {
                                    c.apply(Op::SetText { id: *r, text: txt.clone() }).unwrap();
                                }
                            }
                            c.apply(Op::SetProp { id: *cell_id, prop: Prop::CellIndex(index) }).unwrap();
                        }
                    }
                }
                if let Some(batch) = c.commit() {
                    apply_mount(&batch, created, frames, hidden, content_h, scroll_y, applied);
                }
                c.take_list_binds(pending_binds);
                if pending_binds.is_empty() && !(is_frame && c.has_paced_list_binds()) {
                    break;
                }
            }
        };

        for _ in 0..8 {
            run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut created, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
            let max = (content_h - viewport_h).max(0.0);
            scroll_y = scroll_y.clamp(0.0, max);
            c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), applied);
        }

        for step in 0..150 {
            let op = rng.range(12);
            match op {
                0..=2 => {
                    let max = (content_h - viewport_h).max(0.0);
                    let delta = (rng.range(900) as f32) - 450.0;
                    scroll_y = (scroll_y + delta).clamp(0.0, max);
                    let stale_applied = if rng.range(4) == 0 { applied.saturating_sub(1) } else { applied };
                    c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), stale_applied);
                    history.push(format!("step {step}: scroll delta={delta:.0} -> y={scroll_y:.1}"));
                }
                3 => {
                    // Prepend 1..2 new messages at index 0.
                    let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let add = 1 + rng.range(2);
                    for _ in 0..add {
                        let id = next_msg_id;
                        next_msg_id += 1;
                        items.insert(0, (id, make_blocks(id, BLOCKS_PER_CELL, 2 + rng.range(18))));
                    }
                    let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                    for (_, _, js_idx) in &mut cells {
                        if *js_idx != u32::MAX {
                            if let Some((moved, _)) = diff.new_index(*js_idx) {
                                *js_idx = moved;
                            }
                        }
                    }
                    c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                    history.push(format!("step {step}: prepend {add} -> len={}", items.len()));
                }
                4 => {
                    // Remove index 0 (working row removed!).
                    if items.len() > 6 {
                        let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        items.remove(0);
                        let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                        for (_, raw_ids, js_idx) in &mut cells {
                            if *js_idx == 0 {
                                // Orphan reads new items[0] in JS!
                                for (r, txt) in raw_ids.iter().zip(&items[0].1) {
                                    c.apply(Op::SetText { id: *r, text: txt.clone() }).unwrap();
                                }
                            } else if *js_idx != u32::MAX {
                                if let Some((moved, _)) = diff.new_index(*js_idx) {
                                    *js_idx = moved;
                                }
                            }
                        }
                        c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                        c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                        history.push(format!("step {step}: remove[0] -> len={}", items.len()));
                    }
                }
                5 => {
                    // Replace index 0.
                    if items.len() > 5 {
                        let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        let id = next_msg_id;
                        next_msg_id += 1;
                        items[0] = (id, make_blocks(id, BLOCKS_PER_CELL, 2 + rng.range(18)));
                        let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                        let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                        for (_, raw_ids, js_idx) in &mut cells {
                            if *js_idx == 0 {
                                for (r, txt) in raw_ids.iter().zip(&items[0].1) {
                                    c.apply(Op::SetText { id: *r, text: txt.clone() }).unwrap();
                                }
                            } else if *js_idx != u32::MAX {
                                if let Some((moved, _)) = diff.new_index(*js_idx) {
                                    *js_idx = moved;
                                }
                            }
                        }
                        c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                        c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                        history.push(format!("step {step}: replace[0]"));
                    }
                }
                6 => {
                    // Resize pane width + set_resizing.
                    let live = rng.range(2) == 0;
                    width = [360.0, 520.0, 820.0][rng.range(3)];
                    if live {
                        c.set_resizing(true);
                    }
                    c.apply(style_op(list_id, &[("width", StyleValue::Number(width)), ("height", StyleValue::Number(viewport_h))])).unwrap();
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut created, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
                    if live {
                        c.set_resizing(false);
                    }
                    history.push(format!("step {step}: resize width={width} live={live}"));
                }
                7 => {
                    // ScrollToIndex (instant or animated).
                    let idx = rng.range(items.len()) as u32;
                    let animated = rng.range(2) == 0;
                    c.apply(Op::Command {
                        id: list_id,
                        command: Command::ScrollToIndex {
                            index: idx,
                            animated,
                            view_position: Percentage(0.0),
                            view_offset: px(0.0),
                        },
                    }).unwrap();
                    history.push(format!("step {step}: scrollToIndex({idx}, anim={animated})"));
                }
                8 => {
                    // Mutate item height.
                    let idx = rng.range(items.len());
                    let id = items[idx].0;
                    items[idx].1 = make_blocks(id, BLOCKS_PER_CELL, 2 + rng.range(22));
                    for (_, raw_ids, js_idx) in &cells {
                        if *js_idx == idx as u32 {
                            for (r, txt) in raw_ids.iter().zip(&items[idx].1) {
                                c.apply(Op::SetText { id: *r, text: txt.clone() }).unwrap();
                            }
                        }
                    }
                    history.push(format!("step {step}: mutate[{idx}]"));
                }
                9 => {
                    // set_kept on a random cell's first text (simulates selection/hover overlay).
                    if !cells.is_empty() {
                        if rng.range(2) == 0 {
                            let s = rng.range(cells.len());
                            c.set_kept(&[cells[s].0]);
                            history.push(format!("step {step}: set_kept(cell {})", cells[s].0));
                        } else {
                            c.set_kept(&[]);
                            history.push(format!("step {step}: set_kept([])"));
                        }
                    }
                }
                10 => {
                    // Append older messages.
                    let old_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let add = 1 + rng.range(4);
                    for _ in 0..add {
                        let id = next_msg_id;
                        next_msg_id += 1;
                        items.push((id, make_blocks(id, BLOCKS_PER_CELL, 2 + rng.range(18))));
                    }
                    let new_keys: Vec<u64> = items.iter().map(|x| x.0).collect();
                    let diff = ListDiff::new(&old_keys, &new_keys).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::ListDiff(Rc::new(diff)) }).unwrap();
                    c.apply(Op::SetProp { id: list_id, prop: Prop::Count(items.len() as u32) }).unwrap();
                    history.push(format!("step {step}: append {add} -> len={}", items.len()));
                }
                _ => {
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut created, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, false);
                    history.push(format!("step {step}: non-frame turn"));
                }
            }

            run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut created, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
            let max = (content_h - viewport_h).max(0.0);
            scroll_y = scroll_y.clamp(0.0, max);

            let check_vp = |tag: &str,
                            cells: &[(NodeId, Vec<NodeId>, u32)],
                            created: &HashMap<NodeId, bool>,
                            frames: &HashMap<NodeId, Bounds<Points>>,
                            hidden: &HashMap<NodeId, bool>,
                            scroll_y: f32,
                            content_h: f32,
                            history: &[String]| {
                let mut in_vp: Vec<(NodeId, u32, f32, f32)> = Vec::new();
                for &(cell_id, _, js_idx) in cells {
                    if !created.get(&cell_id).copied().unwrap_or(false) {
                        continue;
                    }
                    if hidden.get(&cell_id).copied().unwrap_or(false) {
                        continue;
                    }
                    let Some(&f) = frames.get(&cell_id) else { continue };
                    if !f.origin.y.0.is_finite() || f.size.height.0 <= 0.0 {
                        continue;
                    }
                    let top = f.origin.y.0;
                    let bot = top + f.size.height.0;
                    if bot > scroll_y && top < scroll_y + viewport_h {
                        in_vp.push((cell_id, js_idx, top, bot));
                    }
                }
                in_vp.sort_by(|a, b| a.2.total_cmp(&b.2));
                for pair in in_vp.windows(2) {
                    let (a_id, a_idx, a_top, a_bot) = pair[0];
                    let (b_id, b_idx, b_top, b_bot) = pair[1];
                    assert!(
                        a_bot <= b_top + 0.5,
                        "seed {seed} step {step} ({tag}): OVERLAP in viewport [{scroll_y:.1}..{:.1}] (content_h={content_h:.1})! cell {a_id}(idx={a_idx}) [{a_top:.1}..{a_bot:.1}] overlaps cell {b_id}(idx={b_idx}) [{b_top:.1}..{b_bot:.1}] by {:.1}pt\nRecent history:\n{}",
                        scroll_y + viewport_h,
                        a_bot - b_top,
                        history.iter().rev().take(25).rev().cloned().collect::<Vec<_>>().join("\n")
                    );
                }
            };

            check_vp("immediate", &cells, &created, &frames, &hidden, scroll_y, content_h, &history);

            if rng.range(3) == 0 {
                for _ in 0..8 {
                    c.set_scroll_offset(list_id, point(px(0.0), px(scroll_y)), applied);
                    run_turn(&mut c, &items, &mut next_node_id, &mut cells, &mut created, &mut frames, &mut hidden, &mut content_h, &mut scroll_y, &mut applied, &mut pending_binds, true);
                    let max = (content_h - viewport_h).max(0.0);
                    scroll_y = scroll_y.clamp(0.0, max);
                    if pending_binds.is_empty() && !c.has_paced_list_binds() && !c.has_paced_mounts() {
                        break;
                    }
                }
                check_vp("settled", &cells, &created, &frames, &hidden, scroll_y, content_h, &history);
            }
        }
    }
}

/// Regression for upstream longbridge/nsh PR #6228: growing a row at offset 0
/// shifts bound rows into the folded overscan past `render_window`, so unbound
/// cells evicted there must hide instead of overlapping the newly placed rows.
#[test]
fn left_behind_cells_hide_when_overlapping_folded_overscan() {
    let viewport_h = 400.0;
    let list_id = 2;
    let mut c = Core::new(ApproxTextEngine, size(px(300.0), px(viewport_h)));
    apply_all(
        &mut c,
        vec![
            Op::Create {
                id: list_id,
                tag: Tag::List,
            },
            style_op(
                list_id,
                &[
                    ("width", StyleValue::Number(300.0)),
                    ("height", StyleValue::Number(viewport_h)),
                ],
            ),
            Op::SetProp {
                id: list_id,
                prop: Prop::EstimatedItemSize(px(50.0)),
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::Count(1000),
            },
            Op::Insert {
                parent: ROOT_ID,
                child: list_id,
                before: None,
            },
        ],
    );

    let mut next_id = 100;
    let mut cells: Vec<NodeId> = Vec::new();
    let mut frames: HashMap<NodeId, Bounds<Points>> = HashMap::new();
    let mut hidden: HashMap<NodeId, bool> = HashMap::new();
    let mut content_h = 0.0;
    let mut scroll_y = 0.0;

    let render_fixed = |c: &mut Core<ApproxTextEngine>,
                        next_id: &mut NodeId,
                        cells: &mut Vec<NodeId>,
                        h: f32|
     -> usize {
        let mut binds = Vec::new();
        c.take_list_binds(&mut binds);
        c.take_paced_list_binds(usize::MAX, &mut binds);
        let mut n = 0;
        for bind in binds {
            for (slot, index) in bind.binds {
                while cells.len() <= slot as usize {
                    let id = *next_id;
                    *next_id += 1;
                    apply_all(
                        c,
                        vec![
                            Op::Create { id, tag: Tag::Cell },
                            Op::SetProp {
                                id,
                                prop: Prop::Slot(CellSlot::Item(cells.len() as u32)),
                            },
                            Op::Insert {
                                parent: bind.list,
                                child: id,
                                before: None,
                            },
                        ],
                    );
                    cells.push(id);
                }
                let cell_id = cells[slot as usize];
                apply_all(
                    c,
                    vec![
                        style_op(cell_id, &[("height", StyleValue::Number(h))]),
                        Op::SetProp {
                            id: cell_id,
                            prop: Prop::CellIndex(index),
                        },
                    ],
                );
                n += 1;
            }
        }
        n
    };

    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_eq!(render_fixed(&mut c, &mut next_id, &mut cells, 50.0), 25);
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }

    // Grow row 0 from 50 to 250 pt: rows 21..24 leave the folded overscan and
    // must hide instead of staying visible on top of shifted rows 17..20.
    apply_all(
        &mut c,
        vec![style_op(cells[0], &[("height", StyleValue::Number(250.0))])],
    );
    let batch = c.commit().unwrap();
    apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    for &cell in &cells[21..24] {
        assert_eq!(
            hidden.get(&cell).copied(),
            Some(true),
            "unbound cell {cell} overlapping folded overscan should hide"
        );
    }
}

/// Regression for upstream longbridge/nsh PR #6228: in an inverted list,
/// changing `content_len` shifts inverted coordinates below a resized row, so
/// untouched left-behind cells must hide until placed again.
#[test]
fn left_behind_cells_hide_when_inverted_content_length_changes() {
    let viewport_h = 400.0;
    let list_id = 2;
    let mut c = Core::new(ApproxTextEngine, size(px(300.0), px(viewport_h)));
    apply_all(
        &mut c,
        vec![
            Op::Create {
                id: list_id,
                tag: Tag::List,
            },
            style_op(
                list_id,
                &[
                    ("width", StyleValue::Number(300.0)),
                    ("height", StyleValue::Number(viewport_h)),
                ],
            ),
            Op::SetProp {
                id: list_id,
                prop: Prop::Inverted(true),
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::EstimatedItemSize(px(50.0)),
            },
            Op::SetProp {
                id: list_id,
                prop: Prop::Count(1000),
            },
            Op::Insert {
                parent: ROOT_ID,
                child: list_id,
                before: None,
            },
        ],
    );

    let mut next_id = 100;
    let mut cells: Vec<NodeId> = Vec::new();
    let mut frames: HashMap<NodeId, Bounds<Points>> = HashMap::new();
    let mut hidden: HashMap<NodeId, bool> = HashMap::new();
    let mut content_h = 0.0;
    let mut scroll_y = 0.0;

    let render_fixed = |c: &mut Core<ApproxTextEngine>,
                        next_id: &mut NodeId,
                        cells: &mut Vec<NodeId>,
                        h: f32|
     -> usize {
        let mut binds = Vec::new();
        c.take_list_binds(&mut binds);
        c.take_paced_list_binds(usize::MAX, &mut binds);
        let mut n = 0;
        for bind in binds {
            for (slot, index) in bind.binds {
                while cells.len() <= slot as usize {
                    let id = *next_id;
                    *next_id += 1;
                    apply_all(
                        c,
                        vec![
                            Op::Create { id, tag: Tag::Cell },
                            Op::SetProp {
                                id,
                                prop: Prop::Slot(CellSlot::Item(cells.len() as u32)),
                            },
                            Op::Insert {
                                parent: bind.list,
                                child: id,
                                before: None,
                            },
                        ],
                    );
                    cells.push(id);
                }
                let cell_id = cells[slot as usize];
                apply_all(
                    c,
                    vec![
                        style_op(cell_id, &[("height", StyleValue::Number(h))]),
                        Op::SetProp {
                            id: cell_id,
                            prop: Prop::CellIndex(index),
                        },
                    ],
                );
                n += 1;
            }
        }
        n
    };

    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    while render_fixed(&mut c, &mut next_id, &mut cells, 30.0) > 0 {
        if let Some(batch) = c.commit() {
            apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
        }
    }
    assert!(cells.len() > 25);

    c.set_scroll_offset(list_id, point(px(0.0), px(40_000.0)), u32::MAX);
    if let Some(batch) = c.commit() {
        apply_batch(&batch, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    }
    assert_eq!(render_fixed(&mut c, &mut next_id, &mut cells, 50.0), 25);
    let placed = c.commit().unwrap();
    apply_batch(&placed, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    let placed_ids: Vec<NodeId> = placed
        .items
        .iter()
        .filter_map(|i| match i {
            MountItem::Frame { id, .. } => Some(*id),
            _ => None,
        })
        .collect();
    let left_behind: Vec<NodeId> = cells
        .iter()
        .copied()
        .filter(|id| !placed_ids.contains(id))
        .collect();
    let visible_cell = cells
        .iter()
        .copied()
        .find(|id| placed_ids.contains(id))
        .expect("visible cell");
    assert!(!left_behind.is_empty());

    apply_all(
        &mut c,
        vec![style_op(visible_cell, &[("height", StyleValue::Number(250.0))])],
    );
    let grew = c.commit().unwrap();
    apply_batch(&grew, list_id, viewport_h, &mut frames, &mut hidden, &mut content_h, &mut scroll_y);
    for &cell in &left_behind {
        assert_eq!(
            hidden.get(&cell).copied(),
            Some(true),
            "left-behind inverted cell {cell} should hide when content_len changes"
        );
    }
}
