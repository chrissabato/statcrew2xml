# FORMAT_NOTES.md — reverse-engineering writeup

This is the detailed history of how the StatCrew BB31-era file formats in
`statcrew_parser.py` were figured out, for whoever (human or Claude) picks
this up next. No official documentation for any of these formats was
found; everything below came from reading raw bytes/text and brute-force
correlating them against known-good numbers.

## Source material and ground rules

- Working folder: `S:\stats\wbk\2006-07` (Willamette women's basketball).
- The task constraint that shaped everything: **the final parser must work
  from the raw per-game files alone** (`.BGM`, `.PL1/.PL2/.PL3`, `.SUB`,
  `.SPE`, `.BRO`) — NOT from the HTML box score reports also sitting in
  that folder's `HTML\` subdirectory. HTML is not guaranteed to exist for
  other seasons. It was, however, fair game as a **development-time
  cross-reference** — i.e. "Rosetta stone" — to reverse engineer the raw
  formats, as long as the finished code in `statcrew_parser.py` /
  `generate_game_xml.py` never reads it.
- `REPORTS\TEAM.XML` is the one authoritative, already-understood XML
  file: it is StatCrew's own season-rollup export, and its season totals
  were used as the final acceptance test.
- A later season's folder, `S:\stats\wbk\2009-10\REPORTS\GAME1W.xml`, is a
  genuine StatCrew-produced per-game "bbgame"-schema XML and was used as
  the *target shape* to imitate (element/attribute names), though the
  2006-07 season predates whatever StatCrew version wrote that one, so
  this project's output is explicitly marked as a reconstruction, not
  a byte-identical StatCrew export.

## Methodology

For each raw file type: dump a handful of records as hex/text, form a
hypothesis about field boundaries from visual inspection (fixed record
lengths, repeating delimiter bytes, ASCII runs), then validate at scale by
extracting **ground truth** numbers from the HTML box score (via simple
line-based parsing, not treated as precision-critical since it was only
used for validation) and brute-force searching every plausible byte
offset/width in the raw file for one that reproduces the ground truth
across dozens to hundreds of samples. Treat anything below ~95% match rate
as "not it" and keep searching; a real field is either byte-exact or has
an explainable, consistent discrepancy (see the FG and score-baseline
stories below) — never a Vague partial correlation.

## `.BGM` — binary box score

### Record/block structure
File = N blocks of exactly 1118 bytes. 1118 = 26 × 43: 26 player slots
(StatCrew's roster cap) of 43 bytes each per team per period.

Block order: `[home-P1, away-P1, home-P2, away-P2, home-OT1, away-OT1, ...]`
— **each block holds that period's stats only**, not a running cumulative
total. This was the first and biggest wrong turn: the initial hypothesis
(from a shallower look) was a 4-block `[half1, half1-dup?, FULL, FULL]`
layout, which produced poor (30–90%, field-dependent) correlation rates.
Once corrected to "N period-blocks, sum same-side blocks for the full-game
total," correlation jumped to 100% for every counting stat.

### Per-player record (43 bytes)
```
byte 0        0x02  (record marker)
bytes 1-2     jersey number, ASCII text, left-justified ("TM" for the
              team-placeholder slot, or two spaces for an unused slot)
byte 3        0x02  (separator)
bytes 4-5     two flag-looking bytes — hypothesized to mark "started this
              period" but validation against the HTML box score's '*'
              starter marker was only 63% consistent (335/532 samples),
              including at least one entire game where visitor
              starter/bench flags appeared completely inverted. NOT used.
bytes 6-9     two little-endian 16-bit words, almost always 0x04B0 (=1200,
              seconds in a period) — looks like static template filler,
              not per-player data. Ignored.
byte 10       ASCII '1' if this slot had any recorded activity in this
              period, else likely '0' or unset.
bytes 11-37   fourteen single-byte counting stats, each 2 bytes apart
              (the byte in between is always 0x00 in every sample seen —
              i.e. these read cleanly as little-endian 16-bit fields with
              an unused high byte), in this order:
                11 fg2m   13 fg2a   15 fg3m   17 fg3a
                19 ftm    21 fta    23 oreb    25 dreb
                27 pf     29 tp     31 ast     33 to
                35 blk    37 stl
              Total fgm = fg2m+fg3m; total fga = fg2a+fg3a. This was the
              second big wrong turn: the field at offset 11/13 is 2-POINT
              makes/attempts ONLY, not the total — treating it as the
              total gave a systematic undercount on every player who hit
              a 3-pointer.
bytes 38-42   NOT decoded. Hypothesized to be minutes played (seconds or
              tenths-of-minutes); every offset/width tried (summed across
              period blocks, as both 1-byte and 2-byte little-endian)
              topped out around 15-20% exact match against minutes*60 from
              the HTML box score, with no systematic pattern to the misses
              (not simply "off by one," not a units mismatch). Open
              problem — see README.md "Known gaps" #2.
```

### The "TM" (team placeholder) slot
Its bytes 11-42 are **always zero** in every sample across all 25 games.
Team-credited rebounds/turnovers (the "Team" row the printed box score
shows separately from individual players — these represent, e.g.,
deadball/loose-ball rebounds with no individual credited, or a shot-clock
violation turnover) are simply not stored in `.BGM` at all. They were
recovered instead by counting specific play-by-play events — see the `.PL`
section below. This was the single bug that took longest to find in this
project: it silently produced all-zero team totals in every generated game
for a long stretch, passing XML well-formedness checks the whole time
because zero is a perfectly valid integer.

### Validation result
Summing `decode_bgm_record()` over all period blocks, for every one of
Willamette's 11 roster players, across all 25 games, reproduces
`TEAM.XML`'s season totals **exactly** for all 15 fields (165/165 checks).
This is the strongest-confidence part of the whole project.

## `.PL1` / `.PL2` / `.PL3` — play-by-play (one file per period)

Plain text. Records are separated by the literal byte `0x07` (BEL), each
record exactly 58 characters. Field layout (0-indexed, Python slice
convention):

```
[0:8]    8 digits, purpose not fully decoded (looked like it might be a
         sequence/session counter or possibly a legacy score baseline
         companion field) — never needed for reconstruction, ignored.
[8]      action code letter — see ACTION_MAP / shot-record branches in
         statcrew_parser.parse_pl()
[9:27]   18-char free-text description, format depends on the action code:
           - shot (B/N/Y/X): "GOOD!" or "MISSED" + shot-type letter
             (J=jumper, L=layup, Y=3ptr, P=tip-in, *=FT) + descriptive text,
             then for 2pt/3pt FG only, a 3-char suffix at [15:18] (relative
             to the start of [9:27], i.e. desc[15:18]) encoding
             fastbreak/paint — see decode_suffix() below.
           - REBOUND ('R'): "REBOUND" + 1 sub-code letter (not decoded —
             seems irrelevant to any printed stat) + "(DEF)" or "(OFF)"
           - FOUL ('F'): "FOUL   *" normally, "FOUL   *TECHNCL" for a
             technical foul (detected via substring "TECHNCL" anywhere in
             the desc field, not a fixed offset, since the exact column
             shifted depending on foul sub-type text length)
           - TIMEOUT ('O'): "TIMEOUT" + code, with "20sec"/"30sec"/"MEDIA"
             substrings when applicable, else treated as a full team timeout
           - ASSIST/BLOCK/STEAL/TURNOVER (A/K/S/T): fixed filler text with
             no further sub-type exposed in any printed report, so no
             sub-type is extracted.
[27:29]  jersey number, blank for team-level ("(TEAM)"/"(DEADBALL)") events
[29]     '-' literal separator
[30:45]  player name, 15 chars. For players on the "own" team's roster this
         is consistently "Last, First" (because it's actually looked up
         from the pre-loaded roster at parse time by whatever wrote this
         file); for the opposing team it is sometimes "First Last" with NO
         comma. **Never parse this name field for display** — always
         re-resolve by jersey number against the appropriate team roster
         (TEAM.XML for the own team, the opponent's `.BRO` file otherwise).
         Team-credited events use the literal placeholder text "(TEAM)" or
         "(DEADBALL)" here with a blank jersey field — this is the ONLY
         reliable way to detect a team-credited (vs. individually
         credited) event; do not try to infer it from a blank jersey alone,
         since some genuinely-individual events might theoretically have an
         unresolved jersey too (not observed in this season, but don't
         assume it can't happen in another).
[45]     side letter: 'H' (home) or 'V' (visitor). This literally matches
         the HOME TEAM:/VISITORS: section labels used in the printed box
         score for that same file — but it is NOT safe to assume 'H' means
         "the team that didn't travel," or that TEAM.XML's per-game
         "homeaway" attribute tells you which letter is the own team. At
         least one neutral-site game in this season had the own team
         recorded as 'H' despite TEAM.XML marking that game as an "away"
         trip. **Always determine the own side by comparing each side's
         .BGM jersey-number set against the known season roster** (see
         `pick_own_side()` in statcrew_parser.py) — never from any
         metadata field.
[46]     period digit as ASCII — should match which file you're reading
         (PL1 → '1', etc.), included for sanity-checking, not load-bearing.
[47:52]  clock, "MM:SS" remaining in the period.
[52:58]  6 digits, apparently "HHHVVV" (3-digit home score + 3-digit
         visitor score) running total — **DO NOT TRUST THIS FIELD.** See
         the dedicated section below; it carries a stale baseline bug.
```

### `decode_suffix()` — fastbreak/paint encoding
Cross-checked against the HTML play-by-play's `[FB]`/`[PNT]`/`[FB/PNT]`
inline tags across the whole season, 100% consistent once the rule below
was found:
- `fastbreak := suffix[0] == '9'` (vs `'0'` for a non-fastbreak shot — the
  middle and third characters of the suffix don't affect this).
- `paint := suffix[2] == 'P'  OR  shot_type in (LAYUP, TIPIN)` — i.e.
  layups and tip-ins are *always* counted as "in the paint" even when
  their suffix's third character is something else (observed values
  included `'D'` and `'A'` there too); only jumpers/3-pointers actually
  depend on the literal `'P'` character to be flagged as in-the-paint
  (this covers the rare "put-back jumper from point-blank range" case the
  box score still counts as a paint shot despite the shot-type letter
  being a jumper).

### The running-score field bug (resolved — do not re-trust this field)
The trailing 6-digit field in each `.PL` record looks exactly like a
"home score, visitor score" running total, and for `GAME1W` it happened to
be correct throughout. But `GAME12W`'s very first recorded play (before
any point had been scored in the actual game) showed `027028` in this
field — i.e. it was carrying a **stale baseline** left over from whatever
score was on-screen in the scorekeeping software before that game's
session started, not a reset-to-zero value. Checking several games showed
the **delta** between consecutive scoring plays' values was always
correct, only the absolute starting baseline could be wrong. The fix:
**never read this field.** Recompute the running score from scratch using
the action's point value (`GOOD` + `type` of `JUMPER`/`LAYUP`/`TIPIN` = 2,
`3PTR` = 3, `FT` = 1), accumulated per side across the whole game. This was
validated by checking `GAME12W`'s derived score against its known
period-end scores (32-31 after period 1, 59-59 tied at end of period 2
forcing overtime, 71-66 final) — all exact.

### Team rebounds/turnovers: how they're derived, and unresolved edge cases
Since `.BGM`'s "TM" slot is always zero (see above), team-credited
rebounds/turnovers are recovered by scanning every period's `.PL` events
for `action == 'REBOUND'` or `action == 'TURNOVER'` where the **name**
field is literally `"(TEAM)"` (not `"(DEADBALL)"`), split by `side` and, for
rebounds, by `type` (`OFF`/`DEF`). This matched Willamette's home-team row
exactly for `GAME1W` (7 OFF + 5 DEF `(TEAM)` events summed across both
periods vs. the printed box score's "Team" row showing oreb=7, dreb=5) —
and for that same game, the visitor's `(TEAM)`-OFF count (1) undercounted
the printed oreb (shown as 1 — actually this one matched too) while 2
additional `(DEADBALL)`-OFF events existed that were correctly *excluded*.

But this rule does **not** fully generalize: a spot check across several
games (see the "Known gaps" list in README.md) found cases like `GAME4W`
where the home team's printed box-score oreb (4) has NO matching
`(TEAM)`-OFF events at all in the play-by-play — only 2 `(DEADBALL)`-OFF
events exist for that side/period, which is short of 4 by itself, and
simply including deadball rebounds unconditionally breaks the `GAME1W`
match that motivated excluding them in the first place. The likely
explanation (not yet confirmed) is that the `(TEAM)` vs `(DEADBALL)` label
depends on some additional context not yet identified — maybe whether the
reboundING team is the same team that missed the free throw, or maybe
there's a third rebound-event shape not yet seen that also needs counting.
**This is the one open accuracy gap in the whole project** (see
README.md's "Known gaps" #1) — the season-wide aggregate currently
comes out to oreb=47/dreb=63/to=13 against a true oreb=52/dreb=71/to=17,
and part of that is structurally unrecoverable (GAME10W/GAME11W have zero
play-by-play at all), but not all of it. If you pick this up: get more
per-game HTML "Team" row ground truth (purely for diagnosis, same as the
rest of this project) and look for a feature that distinguishes the
`GAME1W`-shaped cases from the `GAME4W`-shaped ones.

## `.SUB` — substitutions

Plain text, CRLF-separated lines, each **exactly 10 characters**:
```
[0]     period digit
[1:6]   clock "MM:SS" remaining
[6]     side letter 'H'/'V'
[7:9]   jersey number
[9]     'I' (sub in) or 'O' (sub out)
```
No explicit "period start" record exists even when the lineup changes
between periods with no corresponding sub event logged exactly at the
period boundary — whoever was on court when a period's last sub event
left them there is assumed to carry over into the next period unless a
new sub event for that period says otherwise. `compute_minutes_and_starters()`
in `statcrew_parser.py` implements this by, for each side and period,
walking events from the start of the period's clock backward (sorted by
descending seconds-remaining) and tracking an "on-court" set, seeded either
from evidence in the sub events themselves (anyone whose very first event
that period is an 'OUT' must have started it) or carried over from the
previous period if there's no evidence either way.

Accuracy: matched the HTML box score's `MIN` column exactly for ~57% of
player-games, within ±1 minute for ~76%, across every game that has a
`.SUB` file. Treated as a documented best-effort approximation, not an
exact decode — see README.md "Known gaps" #2 for where to push further.

## `.SPE` — special points breakdown

CSV-ish text, one line per category, present only for some games:
```
<H|V><CATEGORY>,<total_points>,<ft_points>,<fg_points>
```
`CATEGORY` observed values: `PTSPAINT`, `PTSFASTB`, `PTS2NDCH`, `PTSTURNO`
(points in the paint / fastbreak points / second-chance points / points off
turnovers). `ft_points + fg_points == total_points` held in every sample
seen.

## `.BRO` — opponent roster

Fixed-width text, one line per player, in the season root directory named
`<OPPID>.BRO` (OPPID comes from TEAM.XML's per-game `oppid` attribute):
```
[0:2]   jersey ("TM" for a team-header line — skip it)
[2:22]  name, "Last, First", space-padded to 20 chars
[22]    literal 'Y'
[23]    position letter (G/F/C/P), may be blank
[24]    space
[25:27] class (FR/SO/JR/SR), may be blank
```
Implemented with a short regex (`r'Y([A-Z]?)\s*([A-Z]{2})?'`) over
everything from column 22 onward rather than fixed slicing, since the
position/class fields are sometimes entirely absent rather than
blank-padded to a fixed width.

## `TEAM.XML` — season roster/schedule (already-understood format)

StatCrew's own export, not reverse engineered — included here only because
`SeasonInfo` in `statcrew_parser.py` parses it with regexes tied to its
exact attribute order, which is StatCrew's own and could differ slightly
between StatCrew versions/seasons. If a future season's `TEAM.XML` fails
to parse, check whether the attribute order or line-wrapping in the
`<player>`/`<game>`/`<totals>` elements has shifted and adjust the regexes
in `SeasonInfo.__init__` / `validate_against_teamxml.py`'s `TRUTH_PLAYER_RE`
accordingly — don't assume the format is identical across every season.

## Confidence summary

| Data | Confidence | Basis |
|---|---|---|
| `.BGM` 14 counting stats | Exact | 165/165 field checks vs. TEAM.XML season totals |
| `.PL` shot type, fastbreak, paint | High | 100% match vs. HTML `[FB]`/`[PNT]` tags across season (dev-time only) |
| `.PL` running score | Exact (when recomputed; raw field unusable) | Matched known period/final scores across multiple games incl. an OT |
| `.PL`/`.SUB`-derived team rebounds/turnovers | Approximate, known gap | See "unresolved edge cases" above |
| `.SUB`-derived minutes/starters | Approximate (~57% exact, ~76% within 1 min) | Checked vs. HTML MIN column (dev-time only) |
| `.BGM` bytes 4-5 ("starter" flag) | Rejected hypothesis | Only 63% match, one game fully inverted |
| `.BGM` bytes 38-42 (hypothesized minutes) | Rejected hypothesis | Best offset only ~15-20% exact |
