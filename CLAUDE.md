# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A reverse-engineered reader/converter for **StatCrew "BB31"-era** basketball
stat-crew files — an undocumented legacy DOS/Windows binary/text format.
It reconstructs per-game `bbgame`-style XML directly from the raw season
files, without depending on StatCrew's own HTML report output. There is no
official documentation for these formats; everything in this codebase was
derived by brute-force byte-offset correlation against a known-good ground
truth (`REPORTS\TEAM.XML` season totals for `S:\stats\wbk\2006-07`,
Willamette women's basketball 2006-07).

**Before changing `statcrew_parser.py`, read its module/function docstrings
and `FORMAT_NOTES.md` in full.** They record not just the byte layout but
*why* it's believed to be correct, what was tried and rejected, and which
pieces are still unsolved — that context is not recoverable from the code
alone and is expensive to rediscover.

## Commands

```
python generate_game_xml.py "S:\stats\wbk\2006-07"
python validate_against_teamxml.py "S:\stats\wbk\2006-07"
```

- `generate_game_xml.py --out <dir>` — write XML elsewhere (default: `<season_dir>\REPORTS`).
- `generate_game_xml.py --games GAME1W,GAME3W` — limit to specific games.
- `validate_against_teamxml.py --gamesdir <dir>` — where the generated XML lives, if not the default.

There is no test suite, linter, or build step. **The validator is the
regression test: run it after any change to `statcrew_parser.py`** and
confirm "total player-level field mismatches: 0" still holds against
`S:\stats\wbk\2006-07`. Both scripts require a real season folder (BGM/PL/SUB/SPE
files + `REPORTS\TEAM.XML`) to run against — there is no fixture data checked
into the repo.

## Architecture

Three files, strict layering, data flows one direction:

1. **`statcrew_parser.py`** — all format decoding. One section per file type
   (`.BGM`, `.PL1/.PL2/.PL3`, `.SUB`, `.SPE`, `.BRO`, `TEAM.XML`), each with the
   byte layout documented directly above the decoder function. Pure parsing;
   no XML generation, no CLI.
2. **`generate_game_xml.py`** — the only consumer of `statcrew_parser.py`.
   For each game in the season's `TEAM.XML` schedule, loads that game's raw
   files via the parser, assembles box-score totals (by player, by period,
   plus the unindividuated "TM" team placeholder), merges play-by-play with
   substitution events into a single chronological `<plays>` timeline, and
   writes one `GAME#W.xml` per game.
3. **`validate_against_teamxml.py`** — independent of the other two at
   runtime (it only reads the XML they produced plus `TEAM.XML` directly via
   regex, not via `statcrew_parser`). Sums every generated game and diffs
   against `TEAM.XML`'s season totals, player by player, field by field.

Key cross-file concepts worth understanding before editing either `.py`:

- **"Own" team vs. home/away is not reliable from `TEAM.XML`'s `homeaway`
  attribute.** The BB31 scorekeeper's H/V side assignment in the data files
  can go either way regardless of who actually travelled. The own team is
  identified by jersey-number overlap against the season roster
  (`pick_own_side()`), separately for every game.
- **Team-credited rebounds/turnovers (the "TM" row) are not in the `.BGM`
  file at all** — they only exist in the play-by-play, attributed to the
  literal player name `(TEAM)` (as opposed to `(DEADBALL)`, a different,
  excluded bucket). This reconstruction is best-effort and does not fully
  reconcile yet (see README "Known gaps").
- **Minutes played and starting lineups are reconstructed from `.SUB`
  events**, not read directly from any byte field (`compute_minutes_and_starters()`).
  This is also best-effort (~57% exact, ~76% within ±1 minute against the
  HTML box score's MIN column) and is simply unavailable for games with no
  `.SUB` file.
- A game is only skipped entirely if it has no `.BGM` file. Missing
  `.PL`/`.SUB`/`.SPE` degrade gracefully (box score totals still emitted;
  `<plays>`, `min`/`gs`, `<specials>` are simply omitted).

All byte offsets and encodings were derived from and validated against one
season folder only (2006-07). They're believed stable across other BB31-era
seasons but unconfirmed — if pointed at a different season, re-run
`validate_against_teamxml.py` before trusting the output.

## `web/` — browser port

A dependency-free static-page port of the same three scripts, meant for
GitHub Pages (see README's "Browser version" section for how to run/deploy
it). It mirrors the Python split file-for-file:

- `web/js/parser.js` ~ `statcrew_parser.py` (same byte offsets; TEAM.XML
  parsing uses `DOMParser` instead of regex since it's well-formed XML).
- `web/js/generator.js` ~ `generate_game_xml.py`.
- `web/js/validator.js` ~ `validate_against_teamxml.py` (also re-parses the
  generated XML via `DOMParser` rather than reusing generator.js's
  in-memory totals, to keep the same "catches serialization bugs too"
  property the Python version has).
- `web/js/files.js` / `web/js/zip.js` / `web/js/app.js` have no Python
  counterpart: folder-picker file lookup, a minimal STORE-only zip writer,
  and UI glue, respectively.

Text files are decoded with `TextDecoder('iso-8859-1')`, which (unlike
utf-8) maps each byte to one JS UTF-16 code unit, so every fixed-width
string slice in `parser.js` lines up with the byte-offset slice it mirrors
in the Python module — keep that property in mind before changing any
decoding in that file. There is no browser test runner; correctness was
checked by a scratch Node harness (not committed) that imports
`parser.js`/`generator.js` directly and diffs against a real season
folder's `TEAM.XML`, the same way `validate_against_teamxml.py` does.
