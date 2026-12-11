# statcrew

Tools for reading **StatCrew "BB31"-era** basketball stat-crew data files —
the proprietary, undocumented binary/text format written by a legacy
DOS/Windows desktop scorekeeping product — and reconstructing a per-game
XML (in the style of the "bbgame" schema StatCrew itself emits in later
seasons) directly from the raw files, **without** depending on StatCrew's
own HTML report output.

Origin: built against `S:\stats\wbk\2006-07` (Willamette University
women's basketball, 2006-07 season) by reverse-engineering every file
format from scratch, byte by byte, and validating the result against that
folder's `REPORTS\TEAM.XML` season totals. If you are picking this up in a
new session, **read this file and `FORMAT_NOTES.md` before touching
anything** — they contain everything learned about these formats, which
was not derived from any documentation (none exists / was found) but from
hundreds of brute-force byte-offset correlation searches against
ground-truth box scores.

## What's here

| File | Purpose |
|---|---|
| `statcrew_parser.py` | The actual format decoders: `.BGM` (box score), `.PL1/.PL2/.PL3` (play-by-play), `.SUB` (substitutions), `.SPE` (special points splits), `.BRO` (opponent roster), `TEAM.XML` (season roster/schedule). Every byte offset and quirk is documented inline — **read the module docstrings before changing anything**, they explain *why* the code does what it does, not just what. |
| `generate_game_xml.py` | CLI. Builds one `GAME#W.xml` per game found in a season's `TEAM.XML`, writing into `<season_dir>\REPORTS` by default (matching how other seasons, e.g. 2009-10, already have StatCrew-native `GAME#W.xml` sitting next to `TEAM.XML`). |
| `validate_against_teamxml.py` | Regression check: sums every generated `GAME#W.xml` in a folder and diffs against `TEAM.XML`'s season totals, field by field, player by player. Run this after *any* change to `statcrew_parser.py`. |
| `FORMAT_NOTES.md` | The full reverse-engineering writeup: methodology, every dead end, every validated byte offset, confidence levels, and the known unsolved pieces. |

## Usage

```
python generate_game_xml.py "S:\stats\wbk\2006-07"
python validate_against_teamxml.py "S:\stats\wbk\2006-07"
```

### Browser version (`web/`)

`web/` is a from-scratch JavaScript port of all three scripts above (same
byte offsets, same logic -- see `web/js/parser.js`, `generator.js`,
`validator.js`), as a static page with no server and no build step. Pick a
season folder with the browser's folder picker; every file is read and
parsed client-side (nothing is uploaded), and it generates, views,
downloads, and validates the per-game XML the same way the CLI does.

To try it locally, serve the folder over HTTP (ES module `import`s are
blocked under a bare `file://` URL):

```
cd web
python -m http.server 8000
# open http://localhost:8000
```

To publish it on GitHub Pages: push this repo to GitHub, then in
**Settings -> Pages**, set the source to the branch you pushed and the
`/web` folder.

Optional flags:
- `--out <dir>` — write XML somewhere other than `<season_dir>\REPORTS`.
- `--games GAME1W,GAME3W` — only process specific games.
- `--gamesdir <dir>` (validator only) — where the generated XML lives, if not the default.

This was last run end-to-end for `S:\stats\wbk\2006-07`, producing
`GAME1W.xml` ... `GAME25W.xml` in that season's `REPORTS` folder. **Those
files already exist there** — re-running the generator for that season
will overwrite them (that's fine, it's idempotent and deterministic from
the raw inputs — just don't run it against a *different* season's folder
and expect anything but a fresh, non-destructive write: it only ever
writes `GAME#W.xml`, it never touches any pre-existing StatCrew file).

## What's required to run it, per game

For a given `GAMExW`, in the season root:
- `GAMExW.BGM` — **required**. Without it there is no box score at all and the game is skipped.
- `GAMExW.PL1`, `.PL2`, `.PL3` (one per period, only as many as were played) — optional. Without these, no play-by-play, no derived minutes/starters, and the team-rebound/turnover placeholder stays at zero.
- `GAMExW.SUB` — optional. Without it, no derived minutes/starters.
- `GAMExW.SPE` — optional. Without it, no `<specials>` block.
- `<OPPID>.BRO` in the season root — optional. Without it, opposing players appear with blank name/position/class (jersey number is always known from the BGM file itself).
- `REPORTS\TEAM.XML` — **required** at the season level: this is where the own-team roster, season identity, and the full game schedule (opponent, date, site, score, home/away) come from.

Two of the 25 games in the 2006-07 folder (`GAME10W`, `GAME11W`) have a
`.BGM` but no `.PL`/`.SUB` files at all — StatCrew simply never logged
play-by-play for them. The generator handles this gracefully: it still
emits full box-score totals for those two games, just no `<plays>` block
and no `min`/`gs` player attributes.

## Validated accuracy

Summing every player's stats across all 25 generated games and comparing
to `REPORTS\TEAM.XML`'s authoritative season totals:

- **All 11 Willamette players, all 15 box-score fields (fgm/fga/fgm3/fga3/ftm/fta/oreb/dreb/treb/pf/tp/ast/to/blk/stl), all 25 games: exact match.** This is the core deliverable and it's byte-verified, not approximate.
- Team-level "TM" placeholder (team-credited rebounds/turnovers with no
  individual recipient) is a **best-effort** reconstruction from
  play-by-play and is NOT exact — see "Known gaps" below.
- `min` (minutes played) and `gs` (started) are a **best-effort**
  reconstruction from `.SUB` substitution events — matched exactly for
  ~57% of player-games and within ±1 minute for ~76% against the HTML box
  score's MIN column (used only during development for cross-validation,
  never as a runtime dependency). There's no way to recover these for a
  game with no `.SUB` file.

## Known gaps / open work for the next session

1. **Team placeholder (TM) rebounds/turnovers don't fully reconcile.**
   Season total across all 25 games currently comes out to
   oreb=47/dreb=63/treb=110/to=13 against a truth of oreb=52/dreb=71/
   treb=123/to=17. Some of that gap is structurally unrecoverable (games
   10/11 have no play-by-play at all, so their team rebounds/turnovers are
   necessarily 0). But per-game spot checks (see `FORMAT_NOTES.md` →
   "Team rebounds/turnovers: unresolved edge cases") found games where the
   `(TEAM)` vs `(DEADBALL)` rebound-type split doesn't cleanly explain the
   HTML box score's team row — e.g. GAME4W's home team shows 0 counted
   `(TEAM)`-OFF rebounds and 2 `(DEADBALL)`-OFF rebounds in the
   play-by-play, but the official box score's team row says oreb=4. The
   `(TEAM)` vs `(DEADBALL)` inclusion rule most likely needs a
   context-dependent refinement (e.g. maybe it depends on whether the
   *same* team or the *opposing* team shot the free throw that produced
   the deadball rebound) that hasn't been found yet. This is a nice-to-have,
   not a blocker — the individual-player numbers (by far the most
   important data) are already exact.
2. **BGM bytes 4-5 and 38-42 are still not understood.** Bytes 4-5 looked
   like a "started the game" flag but validation against the HTML box
   score's `*` starter marker was only 63% consistent (see
   `FORMAT_NOTES.md`), so it's not used. Bytes 38-42 were hypothesized to
   be minutes played but no byte-width/offset combination correlated
   above ~20% exactly, so minutes come from `.SUB` simulation instead. If
   a future session wants to push past the ~76%-within-1-minute accuracy
   ceiling on minutes, this is the place to dig (possibly these bytes hold
   something else entirely, like a running plus/minus or seconds-since-
   last-event counter, not a cumulative total).
3. **DQ (disqualified / 5-foul-out) is not emitted.** Trivial to add as
   `pf >= 5` on the player's final totals, just hasn't been wired into
   `generate_game_xml.py`'s `<player>` attributes yet.
4. **Only exercised against one season folder.** All byte offsets here
   were derived from `S:\stats\wbk\2006-07`. They are believed to be
   stable across other seasons using the same legacy software (BB31), but
   that has not been confirmed — if you point this at a different
   season's folder, re-run `validate_against_teamxml.py` before trusting
   the output, and watch for `.BGM` files whose block count doesn't follow
   the `4 + 2*OT_periods` pattern assumed by `load_bgm()`.
