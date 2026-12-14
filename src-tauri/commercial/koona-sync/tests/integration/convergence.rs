//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! Convergence: three or four replicas make random edits from small pools of addresses, names,
//! tags and feeds (so they collide, also when an address or a name is changed), and sync between random pairs with chunks duplicated, reordered
//! and cut off, sometimes while the sender keeps editing. Then every pair syncs cleanly until
//! nothing changes: every library must hold the same records with the same clocks, and the same
//! vector. No step may fail (a UNIQUE violation would), and no library may ever hold a link or a
//! clock of a record that is gone.
//!
//! `PROPTEST_CASES=2000 cargo test -p koona-sync --release --test integration convergence` for a longer run.

use crate::common::*;
use crate::ops::*;
use koona_sync::Delta;
use proptest::prelude::*;
use rusqlite::Connection;

#[derive(Debug, Clone)]
enum Step {
    Edit { replica: usize, op: Op },
    Sync {
        from: usize,
        to: usize,
        max_bytes: usize,
        /// Per chunk: 0–5 delivered once, 6 twice, 7 swapped with the next, 8 the session breaks.
        faults: Vec<u8>,
        /// An edit on the sender after the first chunk is made.
        meanwhile: Option<Op>,
    },
    /// Time passes on one replica's wall clock, or runs back.
    Clock { replica: usize, ms: i64 },
}

fn steps(replicas: usize) -> impl Strategy<Value = Vec<Step>> {
    let step = prop_oneof![
        6 => (0..replicas, op()).prop_map(|(replica, op)| Step::Edit { replica, op }),
        3 => (0..replicas, 0..replicas, prop_oneof![Just(1usize), Just(300), Just(1200), Just(1 << 20)],
              prop::collection::vec(0u8..9, 0..12), prop::option::weighted(0.2, op()))
            .prop_map(|(from, to, max_bytes, faults, meanwhile)| Step::Sync { from, to, max_bytes, faults, meanwhile }),
        1 => (0..replicas, -3_000i64..20_000).prop_map(|(replica, ms)| Step::Clock { replica, ms }),
    ];
    prop::collection::vec(step, 1..70)
}

struct Replica {
    conn: Connection,
    wall: u64,
}

impl Replica {
    fn tick(&mut self) {
        self.wall += 3;
        koona_sync::set_wall_clock(&self.conn, Some(self.wall)).unwrap();
    }
}

/// A session with faults: chunks are made one by one (the sender may edit in between), then
/// delivered in the faulty order.
fn faulty_sync(
    replicas: &mut [Replica],
    serial: &mut u64,
    (from, to, max_bytes): (usize, usize, usize),
    faults: &[u8],
    meanwhile: &Option<Op>,
) {
    if from == to {
        return;
    }
    replicas[from].tick();
    replicas[to].tick();
    let since = vector(&replicas[to].conn);
    let mut chunks = Vec::new();
    {
        let sender = &replicas[from].conn;
        let mut delta = Delta::new(sender, &since).unwrap();
        while let Some(chunk) = delta.next_chunk(max_bytes).unwrap() {
            chunks.push(chunk);
            if chunks.len() == 1 {
                if let Some(op) = meanwhile {
                    edit(sender, op, serial);
                }
            }
        }
    }
    let mut order: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < chunks.len() {
        match faults.get(i).copied().unwrap_or(0) {
            6 => order.extend([i, i]),
            7 if i + 1 < chunks.len() => {
                order.extend([i + 1, i]);
                i += 1;
            }
            8 => break,
            _ => order.push(i),
        }
        i += 1;
    }
    let receiver = &replicas[to].conn;
    let mut session = Session::new();
    for index in order {
        session.receive(receiver, index, &chunks[index]);
        check_invariants(receiver);
    }
    check_invariants(&replicas[from].conn);
}

fn run(replica_count: usize, steps: &[Step]) -> Result<(), TestCaseError> {
    let mut replicas: Vec<Replica> = (0..replica_count)
        .map(|i| {
            let conn = library(replica_id(i as u8 + 1));
            // Skewed clocks that collide: equal milliseconds on different replicas happen.
            let wall = 1_760_000_000_000 + (i as u64 % 2) * 50;
            koona_sync::set_wall_clock(&conn, Some(wall)).unwrap();
            Replica { conn, wall }
        })
        .collect();
    let mut serial = 0;
    for step in steps {
        match step {
            Step::Edit { replica, op } => {
                replicas[*replica].tick();
                edit(&replicas[*replica].conn, op, &mut serial);
            }
            Step::Sync { from, to, max_bytes, faults, meanwhile } => {
                faulty_sync(&mut replicas, &mut serial, (*from, *to, *max_bytes), faults, meanwhile);
            }
            Step::Clock { replica, ms } => {
                let r = &mut replicas[*replica];
                r.wall = (r.wall as i64 + ms) as u64;
                koona_sync::set_wall_clock(&r.conn, Some(r.wall)).unwrap();
            }
        }
    }
    // Every pair, cleanly, until nothing moves.
    let mut rounds = 0;
    loop {
        rounds += 1;
        let before: Vec<_> = replicas.iter().map(|r| (dump(&r.conn), vector(&r.conn))).collect();
        for from in 0..replica_count {
            for to in 0..replica_count {
                if from != to {
                    replicas[from].tick();
                    replicas[to].tick();
                    sync(&replicas[from].conn, &replicas[to].conn, 4_000);
                }
            }
        }
        let after: Vec<_> = replicas.iter().map(|r| (dump(&r.conn), vector(&r.conn))).collect();
        if before == after {
            break;
        }
        prop_assert!(rounds < 12, "no quiescence after {rounds} rounds");
    }
    for r in &replicas {
        check_invariants(&r.conn);
    }
    if std::env::var_os("KOONA_SYNC_STATS").is_some() {
        // What a case exercised, to see that the pools collide: merges, purges, what is left.
        let c = &replicas[0].conn;
        eprintln!(
            "stats merged={} purged={} bookmarks={} collections={} tags={} links={} feeds={} feeds_merged={} rounds={rounds}",
            one::<i64>(c, "SELECT count(*) FROM tombstones WHERE merged_into IS NOT NULL"),
            one::<i64>(c, "SELECT count(*) FROM tombstones WHERE merged_into IS NULL"),
            one::<i64>(c, "SELECT count(*) FROM bookmarks"),
            one::<i64>(c, "SELECT count(*) FROM collections"),
            one::<i64>(c, "SELECT count(*) FROM tags"),
            one::<i64>(c, "SELECT count(*) FROM bookmark_tags"),
            one::<i64>(c, "SELECT count(*) FROM feeds"),
            one::<i64>(c, "SELECT count(*) FROM tombstones WHERE kind = 'feed' AND merged_into IS NOT NULL"),
        );
    }
    let first = dump(&replicas[0].conn);
    let first_vector = vector(&replicas[0].conn);
    for (i, r) in replicas.iter().enumerate().skip(1) {
        let other = dump(&r.conn);
        if other != first {
            let a: std::collections::BTreeSet<_> = first.iter().collect();
            let b: std::collections::BTreeSet<_> = other.iter().collect();
            let only_a: Vec<_> = a.difference(&b).collect();
            let only_b: Vec<_> = b.difference(&a).collect();
            prop_assert!(false, "replica 0 and {i} differ:\n only in 0: {only_a:#?}\n only in {i}: {only_b:#?}");
        }
        prop_assert_eq!(&vector(&r.conn), &first_vector, "vectors differ");
    }
    Ok(())
}

fn cases() -> u32 {
    let default = if cfg!(debug_assertions) { 64 } else { 300 };
    std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), max_shrink_iters: 4_000, ..ProptestConfig::default() })]

    #[test]
    fn three_replicas_converge(steps in steps(3)) {
        run(3, &steps)?;
    }

    #[test]
    fn four_replicas_converge(steps in steps(4)) {
        run(4, &steps)?;
    }
}
