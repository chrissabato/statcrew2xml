"""
statcrew_parser.py
===================
Parsing library for StatCrew "BB31"-era basketball stat-crew data files
(the DOS/Windows desktop product that wrote GAME#W.BGM / .PL1 / .PL2 / .PL3 /
.SUB / .SPE / .BRO files, seen here e.g. in S:\\stats\\wbk\\2006-07).

This module only reads the *raw* per-game data files -- it does not depend
on the HTML reports StatCrew can also generate. See FORMAT_NOTES.md in this
folder for the full story of how each byte layout below was reverse
engineered (including the validation methodology), and README.md for how to
use this to produce a bbgame-style XML per game.

All offsets/encodings here were derived empirically against the 2006-07
Willamette women's basketball season folder and verified to reproduce the
official season totals in REPORTS\\TEAM.XML exactly (all 15 box-score fields,
all 11 players, summed over all 25 games). They should carry over to any
other BB31-era season folder with the same file set, but have only been
exercised on that one season -- see "Confidence levels" in FORMAT_NOTES.md.
"""
import os
import re

# ---------------------------------------------------------------------------
# XML entity helpers
# ---------------------------------------------------------------------------

def xml_unescape(s):
    return (s.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>')
             .replace('&quot;', '"').replace('&apos;', "'"))


# ---------------------------------------------------------------------------
# TEAM.XML (season roster / schedule for the "own" team) -- REPORTS\TEAM.XML
# ---------------------------------------------------------------------------

class SeasonInfo:
    """Parsed contents of REPORTS\\TEAM.XML: own-team identity, season
    roster (uni -> name/pos/year), and the game schedule (gameid -> dict)."""

    def __init__(self, base_dir):
        self.base_dir = base_dir
        self.reports_dir = os.path.join(base_dir, "REPORTS")
        path = os.path.join(self.reports_dir, "TEAM.XML")
        text = open(path, encoding="latin-1").read()

        m = re.search(
            r'<team code="(\d+)" id="(\w+)" name="([^"]+)" season="([^"]+)" '
            r'conf="([^"]*)" coach="([^"]*)"', text)
        self.team_code, self.team_id, self.team_name, self.season, self.conf, self.coach = m.groups()
        self.team_name = xml_unescape(self.team_name)

        self.players = {}  # uni -> dict(name, pos, year)
        for pm in re.finditer(
            r'<player name="([^"]+)" checkname="[^"]+" uni="(\w+)" code="(\w+)" '
            r'pos="([^"]*)" year="([^"]*)"', text):
            name, uni, code, pos, year = pm.groups()
            self.players[uni] = dict(name=xml_unescape(name), pos=pos, year=year)

        self.games = {}  # gameid -> dict
        for gm in re.finditer(
            r'<game number="(\d+)" gameid="(\w+)" date="([^"]+)" oppcode="([^"]*)" '
            r'oppid="([^"]*)" oppname="([^"]+)" site="([^"]+)"(\s+leaguegame="([^"]+)")?\s*\n?\s*'
            r'ownscore="(\d+)" oppscore="(\d+)" periods="(\d+)" homeaway="(\w)" attend="([^"]*)"',
            text):
            (num, gid, date, oppcode, oppid, oppname, site, _junk, league,
             ownscore, oppscore, periods, homeaway, attend) = gm.groups()
            self.games[gid] = dict(
                number=int(num), date=date, oppcode=oppcode, oppid=oppid,
                oppname=xml_unescape(oppname), site=xml_unescape(site),
                league=league or 'N', ownscore=int(ownscore), oppscore=int(oppscore),
                periods=int(periods), homeaway=homeaway, attend=attend)


# ---------------------------------------------------------------------------
# .BRO -- opponent roster file, "<OPPID>.BRO" in the season root
# ---------------------------------------------------------------------------
# Fixed-width text, one line per player (plus one "TM" header line to skip):
#   cols 0-1   jersey ("TM" for the team header line, which is ignored)
#   cols 2-21  name, "Last, First", space-padded to 20 chars
#   col  22    always 'Y'
#   col  23    position letter (G/F/C/P) -- may be absent
#   cols 25-26 class (FR/SO/JR/SR)       -- may be absent
# e.g. "12Hanson, Nicholle    YG SO                                            "

def load_bro(base_dir, oppid):
    path = os.path.join(base_dir, f"{oppid}.BRO")
    roster = {}
    if not oppid or not os.path.exists(path):
        return roster
    for line in open(path, encoding='latin-1').read().splitlines():
        if len(line) < 24:
            continue
        jersey = line[0:2].strip()
        if jersey == 'TM':
            continue
        name = line[2:22].strip()
        rest = line[22:]
        m = re.match(r'Y([A-Z]?)\s*([A-Z]{2})?', rest)
        pos = m.group(1) if m else ''
        year = (m.group(2) or '') if m else ''
        roster[jersey] = dict(name=name, pos=pos, year=year)
    return roster


# ---------------------------------------------------------------------------
# .BGM -- binary per-player box score
# ---------------------------------------------------------------------------
# Layout (reverse engineered; see FORMAT_NOTES.md):
#   File = N blocks of 1118 bytes, N = 4 (regulation) or 8 (one OT), etc.
#     block 0 = HOME team, period 1      block 1 = AWAY team, period 1
#     block 2 = HOME team, period 2      block 3 = AWAY team, period 2
#     block 4 = HOME team, OT1           block 5 = AWAY team, OT1
#     ... (trailing blocks beyond the actual period count are all zero)
#   Each block = 26 player-slots of 43 bytes (one may be unused/blank).
#   Per 43-byte record:
#     byte 0      0x02 (record marker)
#     bytes 1-2   jersey number as ASCII text ("TM" for the team placeholder,
#                 or two spaces for an unused slot)
#     byte 3      0x02 (separator)
#     bytes 4-5   two flag bytes (purpose not reliably decoded -- do not
#                 trust this as a "started the game" flag, it is NOT
#                 consistent across halves for the same player)
#     bytes 6-9   two little-endian 16-bit words, both frequently 0x04B0
#                 (=1200, period length in seconds) -- looks like template
#                 filler, not useful per-player data
#     byte 10     ASCII '1' when the slot has any game activity this period
#     bytes 11-37 fourteen SINGLE-BYTE counting stats, 2 bytes apart
#                 (the byte in between is always 0 in every record we've
#                 seen -- i.e. effectively little-endian 16-bit fields whose
#                 high byte is unused), in this exact order:
#                   11  2-point field goals MADE      (NOT total FGM!)
#                   13  2-point field goals ATTEMPTED (NOT total FGA!)
#                   15  3-point field goals made   (fgm3)
#                   17  3-point field goals attempted (fga3)
#                   19  free throws made (ftm)
#                   21  free throws attempted (fta)
#                   23  offensive rebounds (oreb)
#                   25  defensive rebounds (dreb)
#                   27  personal fouls (pf)
#                   29  total points (tp)
#                   31  assists (ast)
#                   33  turnovers (to)
#                   35  blocks (blk)
#                   37  steals (stl)
#                 Total fgm = (byte 11) + (byte 15); total fga = (byte 13) + (byte 17).
#     bytes 38-42 NOT reliably decoded as minutes (tried several encodings,
#                 best candidates only correlated ~60% with the box score
#                 MIN column even after summing across period-blocks --
#                 minutes-played is instead reconstructed from the .SUB
#                 file; see compute_minutes_and_starters()).
#   IMPORTANT: the "TM" team-placeholder slot's stat bytes (11-42) are
#   ALWAYS ZERO. Team-credited rebounds/turnovers (the "Team" row in the
#   printed box score) are NOT stored in the BGM file at all -- they must be
#   derived by counting REBOUND/TURNOVER plays attributed to the literal
#   player name "(TEAM)" in the play-by-play (.PL1/.PL2/.PL3) files. See
#   team_rebounds_turnovers() below. (Rebounds attributed to "(DEADBALL)"
#   are a different bucket and are excluded from the official team total.)
#
# Validation: summing fgm/fga/fgm3/fga3/ftm/fta/oreb/dreb/pf/tp/ast/to/blk/stl
# for every one of Willamette's 11 players, across all period-blocks of all
# 25 games in the 2006-07 folder, reproduces REPORTS\TEAM.XML's season
# totals EXACTLY (165/165 field checks passed).

STAT_BYTE_OFFSETS = list(range(11, 38, 2))
STAT_RAW_NAMES = ['fg2m', 'fg2a', 'fg3m', 'fg3a', 'ftm', 'fta',
                  'oreb', 'dreb', 'pf', 'tp', 'ast', 'to', 'blk', 'stl']

ZERO_STATS = dict(fgm=0, fga=0, fgm3=0, fga3=0, ftm=0, fta=0, oreb=0, dreb=0,
                   treb=0, pf=0, tp=0, ast=0, to=0, blk=0, stl=0)


def decode_bgm_record(rec):
    """Decode one 43-byte BGM player record into the 15 standard fields."""
    vals = {STAT_RAW_NAMES[i]: rec[STAT_BYTE_OFFSETS[i]] for i in range(len(STAT_BYTE_OFFSETS))}
    fgm = vals['fg2m'] + vals['fg3m']
    fga = vals['fg2a'] + vals['fg3a']
    return dict(fgm=fgm, fga=fga, fgm3=vals['fg3m'], fga3=vals['fg3a'],
                ftm=vals['ftm'], fta=vals['fta'], oreb=vals['oreb'], dreb=vals['dreb'],
                treb=vals['oreb'] + vals['dreb'], pf=vals['pf'], tp=vals['tp'],
                ast=vals['ast'], to=vals['to'], blk=vals['blk'], stl=vals['stl'])


def add_stats(a, b):
    return {k: a[k] + b[k] for k in a}


def load_bgm(path):
    """Returns a list of blocks; blocks[i] is {jersey: raw 43-byte record}.
    blocks[0]=home-P1, [1]=away-P1, [2]=home-P2, [3]=away-P2, [4]=home-OT1,
    [5]=away-OT1, ... Use len(blocks)//2 to know how many period-slots exist
    (some trailing ones may be all-zero if fewer periods were actually played)."""
    data = open(path, 'rb').read()
    nblocks = len(data) // 1118
    blocks = []
    for b in range(nblocks):
        base = b * 1118
        recs = {}
        for off in range(base, base + 1118, 43):
            rec = data[off:off + 43]
            if len(rec) < 43:
                continue
            jersey = rec[1:3].decode('latin-1').strip()
            recs[jersey] = rec
        blocks.append(recs)
    return blocks


# ---------------------------------------------------------------------------
# .PL1 / .PL2 / .PL3 -- play-by-play, one file per period
# ---------------------------------------------------------------------------
# Plain text, records separated by the literal byte 0x07 (BEL), each record
# fixed at 58 characters:
#   [0:8]   8-digit number: NOT the running score (see note below) -- not
#           needed for reconstruction; roughly period*1e5 + some internal
#           sequencing, never fully decoded, safely ignored.
#   [8]     one-letter action code (see ACTION_MAP / shot-record handling)
#   [9:27]  18-char description field:
#             - for shot records: "GOOD!  " or "MISSED " + shot-type-letter
#               (J=jumper, L=layup, Y=3ptr, P=tip-in, *=FT) + shot name text,
#               then (for 2pt/3pt FG only) an optional 3-char suffix at
#               [15:18] encoding fastbreak/paint (see decode_suffix below)
#             - for REBOUND: "REBOUND" + 1 sub-code letter (not decoded,
#               appears irrelevant to the box score) + "(DEF)" or "(OFF)"
#             - for FOUL: "FOUL   *" or "FOUL   *TECHNCL" (technical foul)
#             - for TIMEOUT: "TIMEOUT" + code + "20sec"/"30sec"/"MEDIA"/"TEAM"
#             - ASSIST / BLOCK / STEAL / TURNOVR: fixed filler text, no
#               sub-type is surfaced in the printed reports
#   [27:29] jersey number (blank for team-level events)
#   [29]    '-' separator
#   [30:45] player name, 15 chars. For the "own" team this is "Last, First"
#           (pulled from the pre-loaded roster); for a visiting/typed-in
#           team it is sometimes "First Last" with NO comma -- don't rely
#           on name formatting, always resolve by jersey number against the
#           team's roster instead. Team-credited events use the literal
#           placeholder names "(TEAM)" or "(DEADBALL)" with a blank jersey.
#   [45]    side letter: 'H' (home) or 'V' (visitor) -- this matches the
#           literal HOME TEAM:/VISITORS: labels in the printed box score,
#           which is NOT necessarily the "own" team (see note on
#           determining which side is the own team, below).
#   [46]    period digit (matches the file: PL1->'1', PL2->'2', PL3->'3', ...)
#   [47:52] clock "MM:SS" remaining in the period
#   [52:58] 6 digits that LOOK like "home score, away score" (3+3 digits)
#           but are UNRELIABLE: they can carry a stale baseline offset left
#           over from whatever was last displayed on screen before this
#           game started (confirmed by comparing several games against
#           their official halftime/final score -- the running DELTA always
#           matches point-values correctly, but the starting baseline is
#           sometimes garbage, e.g. 027-028 at the very first play of a
#           game). DO NOT USE THIS FIELD. Instead recompute the running
#           score yourself from the action codes (2 pts for a made 2pt shot,
#           3 for a made 3, 1 for a made FT) -- this was verified to
#           reproduce the official period and final scores exactly,
#           including across an overtime period.
#
# Determining which side (H or V) is the "own" team for a given game: do
# NOT use TEAM.XML's per-game "homeaway" attribute for this -- it describes
# whether the own team *travelled*, but the scorekeeper's H/V assignment in
# the data files can still go either way for neutral-site games, and we
# found at least one true "away" game where the own team was nonetheless
# recorded as the literal "home" side in the files. Instead, compare each
# side's set of jersey numbers (from the .BGM blocks) against the known
# season roster from TEAM.XML and pick whichever side has the larger
# overlap (see pick_own_side()).

ACTION_MAP = {
    'A': ('ASSIST', None),
    'E': ('GOOD', 'FT'),
    'M': ('MISS', 'FT'),
    'F': ('FOUL', None),
    'K': ('BLOCK', None),
    'S': ('STEAL', None),
    'T': ('TURNOVER', None),
}

SHOT_TYPE_LETTERS = {'J': 'JUMPER', 'L': 'LAYUP', 'Y': '3PTR', 'P': 'TIPIN', '*': 'FT'}

SHOT_POINTS = {'JUMPER': 2, 'LAYUP': 2, 'TIPIN': 2, '3PTR': 3, 'FT': 1}


def decode_suffix(shot_type, suffix):
    """suffix is the 3 chars at desc[15:18] on a made/missed FG record.
    Returns (fastbreak: bool, paint: bool).
    Rule (empirically derived + cross-checked against hundreds of HTML
    [PNT]/[FB]/[FB/PNT] tags across the 2006-07 season, 100% consistent):
      - fastbreak := suffix[0] == '9'
      - paint     := suffix[2] == 'P'  OR  shot_type in (LAYUP, TIPIN)
        (layups/tip-ins are always "in the paint" by definition, even when
        their suffix letter is 'D' or 'A' instead of 'P' -- those other
        letters do not carry paint/fastbreak meaning by themselves, only
        the leading '9' vs '0' digit does.)
    """
    if not suffix.strip():
        return (False, shot_type in ('LAYUP', 'TIPIN'))
    fastbreak = suffix[0] == '9'
    paint = (suffix[2] == 'P') or (shot_type in ('LAYUP', 'TIPIN'))
    return (fastbreak, paint)


def parse_pl(path):
    """Parse one .PLn file. Returns a list of event dicts:
    period, clock_sec (seconds remaining in the period), side ('H'/'V'),
    action, type, jersey, name, fastbreak, paint, seq (file order)."""
    if not os.path.exists(path):
        return []
    data = open(path, 'r', encoding='latin-1').read()
    out = []
    for r in data.split('\x07'):
        if len(r) < 58:
            continue
        code = r[8]
        desc = r[9:27]
        jersey = r[27:29].strip()
        name = r[30:45].strip()
        side = r[45]
        period = int(r[46])
        mm, ss = r[47:52].split(':')
        clock_sec = int(mm) * 60 + int(ss)

        action = None
        typ = None
        fastbreak = False
        paint = False
        if code in ACTION_MAP:
            action, typ = ACTION_MAP[code]
            if code == 'F' and 'TECHNCL' in desc:
                typ = 'TECHNICAL'
        elif code == 'R':
            action = 'REBOUND'
            typ = 'DEF' if '(DEF)' in desc else ('OFF' if '(OFF)' in desc else None)
        elif code == 'O':
            action = 'TIMEOUT'
            if '20sec' in desc:
                typ = '20SEC'
            elif '30sec' in desc:
                typ = '30SEC'
            elif 'MEDIA' in desc.upper():
                typ = 'MEDIA'
            else:
                typ = 'TEAM'
        elif code in ('B', 'N'):
            action = 'GOOD' if code == 'B' else 'MISS'
            typ = SHOT_TYPE_LETTERS.get(desc[7], desc[7])
            fastbreak, paint = decode_suffix(typ, desc[15:18])
        elif code in ('Y', 'X'):
            action = 'GOOD' if code == 'Y' else 'MISS'
            typ = '3PTR'
            fastbreak, paint = decode_suffix(typ, desc[15:18])
        else:
            action = code  # unrecognized code letter -- kept raw for inspection
        out.append(dict(period=period, clock_sec=clock_sec, side=side, action=action,
                         type=typ, jersey=jersey, name=name, fastbreak=fastbreak,
                         paint=paint, seq=len(out)))
    return out


def team_rebounds_turnovers(pl_events, side):
    """Count team-credited (not individually-credited) rebounds/turnovers
    for one side from a list of parse_pl() events for a single period.
    Returns dict(oreb, dreb, treb, to). "(DEADBALL)"-named rebounds are
    excluded -- they are a separate StatCrew bucket, not part of the
    official team-rebound total shown in the printed box score."""
    d = dict(oreb=0, dreb=0, to=0)
    for e in pl_events:
        if e['side'] != side:
            continue
        if e['action'] == 'REBOUND' and e.get('name') == '(TEAM)':
            if e['type'] == 'OFF':
                d['oreb'] += 1
            elif e['type'] == 'DEF':
                d['dreb'] += 1
        elif e['action'] == 'TURNOVER' and e.get('name') == '(TEAM)':
            d['to'] += 1
    d['treb'] = d['oreb'] + d['dreb']
    return d


# ---------------------------------------------------------------------------
# .SUB -- substitutions
# ---------------------------------------------------------------------------
# Plain text, CRLF-separated, each line EXACTLY 10 characters:
#   [0]    period digit
#   [1:6]  clock "MM:SS" remaining
#   [6]    side letter 'H'/'V'
#   [7:9]  jersey number (2 chars)
#   [9]    'I' (sub IN) or 'O' (sub OUT)
# e.g. "118:33V40I" = period 1, 18:33 remaining, visitor jersey 40 enters.
# There is no explicit "period start" sub record even when the starting
# five changes between periods with no logged event at the period's exact
# start time -- i.e. whoever was on court when a period ends is assumed to
# start the next period on court too, unless a sub event says otherwise.

def parse_sub(path):
    if not os.path.exists(path):
        return []
    out = []
    for line in open(path, 'r', encoding='latin-1').read().splitlines():
        if len(line) != 10:
            continue
        period = int(line[0])
        mm, ss = line[1:6].split(':')
        clock_sec = int(mm) * 60 + int(ss)
        side = line[6]
        jersey = line[7:9].strip()
        io = line[9]
        out.append(dict(period=period, clock_sec=clock_sec, side=side, action='SUB',
                         type='IN' if io == 'I' else 'OUT', jersey=jersey, name=None))
    return out


PERIOD_LENGTH_SECONDS = {1: 1200, 2: 1200, 3: 300, 4: 300, 5: 300}  # periods 3+ are 5-min OTs


def compute_minutes_and_starters(subs, bgm_blocks, max_period):
    """Reconstruct minutes played and starting lineups from the .SUB events
    plus BGM per-period "did this jersey record any stat this period" signal
    (used only to detect players who played an entire period with zero
    recorded substitutions and zero recorded stats vs. players who simply
    never played that period at all).

    Returns:
      minutes:  {(side, jersey): total_seconds_played}
      starters: {(side, period): set(jersey)}  -- who started that period

    This is a best-effort reconstruction, not a byte-verified decode: when
    validated against the HTML box score's MIN column across the games that
    have a .SUB file, it matched exactly for ~57% of player-games and was
    within +/-1 minute for ~76%. The starters set is derived from the same
    evidence and should be treated with the same confidence level. There is
    no known way to recover minutes/starters for a game that has no .SUB
    file at all (this happens -- e.g. 2 of the 25 games in the 2006-07
    folder have BGM but no PL/SUB files whatsoever).
    """
    minutes = {}
    starters = {}

    def had_activity(period_idx, side, jersey):
        block = bgm_blocks[period_idx * 2 + (0 if side == 'H' else 1)]
        rec = block.get(jersey)
        if not rec:
            return False
        return any(rec[o] != 0 for o in range(11, 38))

    for side in ('H', 'V'):
        on_court = None
        for period in range(1, max_period + 1):
            plen = PERIOD_LENGTH_SECONDS.get(period, 1200)
            pevents = sorted(
                [e for e in subs if e['period'] == period and e['side'] == side],
                key=lambda e: -e['clock_sec'])
            first_event = {}
            for e in pevents:
                if e['jersey'] not in first_event:
                    first_event[e['jersey']] = e['type']
            evidence_starters = {j for j, t in first_event.items() if t == 'OUT'}
            if on_court is None:
                initial = set(evidence_starters)
                for jersey in bgm_blocks[(period - 1) * 2 + (0 if side == 'H' else 1)]:
                    if jersey and jersey != 'TM' and jersey not in first_event \
                            and had_activity(period - 1, side, jersey):
                        initial.add(jersey)
            else:
                initial = set(on_court)
            starters[(side, period)] = set(initial)
            cur = set(initial)
            stint_start = {j: plen for j in cur}
            for e in pevents:
                j = e['jersey']
                if e['type'] == 'OUT':
                    if j in cur:
                        dur = stint_start.get(j, plen) - e['clock_sec']
                        minutes[(side, j)] = minutes.get((side, j), 0) + dur
                        cur.discard(j)
                    stint_start.pop(j, None)
                else:
                    cur.add(j)
                    stint_start[j] = e['clock_sec']
            for j in list(cur):
                minutes[(side, j)] = minutes.get((side, j), 0) + stint_start.get(j, plen)
            on_court = cur
    return minutes, starters


# ---------------------------------------------------------------------------
# .SPE -- optional "special" points breakdown (points in paint / fastbreak /
#         2nd-chance / off-turnovers). Not present for every game.
# ---------------------------------------------------------------------------
# CSV-ish text, one category per line:
#   "<H|V><CATEGORY>,<total_points>,<ft_points>,<fg_points>"
# where ft_points + fg_points == total_points, and CATEGORY is one of
# PTSPAINT / PTSFASTB / PTS2NDCH / PTSTURNO. e.g.:
#   HPTSPAINT,08,04,04
#   VPTSPAINT,20,04,16

def parse_spe(path):
    if not os.path.exists(path):
        return {}
    out = {}
    for line in open(path, encoding='latin-1').read().splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(',')
        if len(parts) != 4:
            continue
        key = parts[0]
        out[key] = dict(points=int(parts[1]), ft_points=int(parts[2]), fg_points=int(parts[3]))
    return out


# ---------------------------------------------------------------------------
# Helper: decide which BGM side (0=home,1=away) is the season's "own" team
# ---------------------------------------------------------------------------

def pick_own_side(bgm_blocks, own_roster_jerseys):
    """Returns True if block index 0 (home) is the own team, False if block
    index 1 (away) is, based on jersey-number overlap with the known season
    roster. See the long note above parse_pl() for why TEAM.XML's homeaway
    attribute is not reliable for this."""
    home_jset = set(j for j in bgm_blocks[0] if j and j != 'TM')
    away_jset = set(j for j in bgm_blocks[1] if j and j != 'TM')
    return len(home_jset & own_roster_jerseys) >= len(away_jset & own_roster_jerseys)
