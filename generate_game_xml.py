#!/usr/bin/env python3
"""
generate_game_xml.py
=====================
Build one bbgame-style XML per game directly from a StatCrew "BB31"-era
season folder's raw data files (GAME#W.BGM / .PL1 / .PL2 / .PL3 / .SUB /
.SPE, plus REPORTS\\TEAM.XML and the season root's *.BRO opponent rosters).
Does NOT read or depend on the HTML reports StatCrew can also generate.

See statcrew_parser.py for the file-format reverse-engineering notes, and
README.md / FORMAT_NOTES.md for the full writeup and known limitations.

Usage:
    python generate_game_xml.py <season_dir> [--out <dir>] [--games GAME1W,GAME3W]

    <season_dir>  e.g. "S:\\stats\\wbk\\2006-07" (must contain REPORTS\\TEAM.XML)
    --out         output directory for the generated XML files
                  (default: <season_dir>\\REPORTS, matching the layout seen
                  in other seasons such as 2009-10 where StatCrew itself
                  wrote GAME#W.xml next to TEAM.XML)
    --games       comma-separated gameids to limit the run to (default: all
                  games found in TEAM.XML that have a matching .BGM file)

Example:
    python generate_game_xml.py "S:\\stats\\wbk\\2006-07"
"""
import argparse
import os
from xml.sax.saxutils import escape as xesc

import statcrew_parser as sc


def esc(s):
    return xesc(str(s), {'"': '&quot;'})


def fmt_stats(tag, d, prd=None):
    prefix = f'prd="{prd}" ' if prd is not None else ''
    parts = ' '.join(f'{k}="{d[k]}"' for k in
                      ('fgm', 'fga', 'fgm3', 'fga3', 'ftm', 'fta', 'oreb', 'dreb',
                       'treb', 'pf', 'tp', 'ast', 'to', 'blk', 'stl'))
    return f'<{tag} {prefix}{parts}></{tag}>'


def fmt_team_stats(tag, d, prd=None):
    prefix = f'prd="{prd}" ' if prd is not None else ''
    parts = ' '.join(f'{k}="{d[k]}"' for k in ('oreb', 'dreb', 'treb', 'pf', 'to'))
    return f'<{tag} {prefix}{parts}></{tag}>'


def jersey_sort_key(j):
    try:
        return (0, int(j))
    except ValueError:
        return (1, j)


def build_game(season_dir, season, gid, info):
    bgm_path = os.path.join(season_dir, f"{gid}.BGM")
    if not os.path.exists(bgm_path):
        return None, f"no .BGM file for {gid}"

    blocks = sc.load_bgm(bgm_path)
    nblocks = len(blocks)
    periods = info['periods']  # actual periods (2, or 3+ for OT) from TEAM.XML

    own_jset = set(season.players.keys())
    own_is_home = sc.pick_own_side(blocks, own_jset)

    opp_bro = sc.load_bro(season_dir, info['oppid'])

    def side_meta(is_home):
        if is_home == own_is_home:
            return dict(id=season.team_id, name=season.team_name, code=season.team_code,
                        roster_lookup=lambda j: season.players.get(j))
        else:
            return dict(id=info['oppid'] or 'OPP', name=info['oppname'], code='',
                        roster_lookup=lambda j: opp_bro.get(j))

    home_meta = side_meta(True)
    away_meta = side_meta(False)

    def period_block(side_idx, period_num):
        block_idx = (period_num - 1) * 2 + side_idx
        return blocks[block_idx] if block_idx < nblocks else {}

    def team_totals(side_idx):
        total = dict(sc.ZERO_STATS)
        by_prd = {}
        for p in range(1, periods + 1):
            block = period_block(side_idx, p)
            prd_total = dict(sc.ZERO_STATS)
            for jersey, rec in block.items():
                if not jersey or jersey == 'TM':
                    continue
                prd_total = sc.add_stats(prd_total, sc.decode_bgm_record(rec))
            by_prd[p] = prd_total
            total = sc.add_stats(total, prd_total)
        return total, by_prd

    home_total, home_byprd = team_totals(0)
    away_total, away_byprd = team_totals(1)

    # Team-credited (un-individualized) rebounds/turnovers: NOT in the BGM
    # file, derived from play-by-play (see statcrew_parser.team_rebounds_turnovers).
    pl_events_by_period = {
        p: sc.parse_pl(os.path.join(season_dir, f"{gid}.PL{p}")) for p in range(1, periods + 1)
    }

    def team_placeholder(side_letter):
        total = dict(oreb=0, dreb=0, treb=0, pf=0, to=0)
        by_prd = {}
        for p in range(1, periods + 1):
            d = sc.team_rebounds_turnovers(pl_events_by_period[p], side_letter)
            prd = dict(oreb=d['oreb'], dreb=d['dreb'], treb=d['treb'], pf=0, to=d['to'])
            by_prd[p] = prd
            for k in total:
                total[k] += prd[k]
        return total, by_prd

    home_tm, home_tm_byprd = team_placeholder('H')
    away_tm, away_tm_byprd = team_placeholder('V')

    def roster_jerseys(side_idx):
        s = set()
        for p in range(1, periods + 1):
            s |= set(j for j in period_block(side_idx, p) if j and j != 'TM')
        return s

    home_jerseys = roster_jerseys(0)
    away_jerseys = roster_jerseys(1)

    def player_full(side_idx, jersey):
        total = dict(sc.ZERO_STATS)
        by_prd = {}
        for p in range(1, periods + 1):
            rec = period_block(side_idx, p).get(jersey)
            d = sc.decode_bgm_record(rec) if rec else dict(sc.ZERO_STATS)
            by_prd[p] = d
            total = sc.add_stats(total, d)
        return total, by_prd

    subs = sc.parse_sub(os.path.join(season_dir, f"{gid}.SUB"))
    minutes, starters = ({}, {})
    if subs:
        minutes, starters = sc.compute_minutes_and_starters(subs, blocks, periods)

    def gs_flag(side_idx, jersey):
        side_letter = 'H' if side_idx == 0 else 'V'
        return jersey in starters.get((side_letter, 1), set())

    def min_val(side_idx, jersey):
        side_letter = 'H' if side_idx == 0 else 'V'
        secs = minutes.get((side_letter, jersey))
        return None if secs is None else round(secs / 60.0)

    def team_xml(side_idx, meta, jerseys, total, by_prd, tm_total, tm_byprd):
        vh = 'H' if side_idx == 0 else 'V'
        line = ','.join(str(by_prd[p]['tp']) for p in range(1, periods + 1))
        lines_xml = ''.join(
            f'\n      <lineprd prd="{p}" score="{by_prd[p]["tp"]}"></lineprd>'
            for p in range(1, periods + 1))
        out = [f'  <team vh="{vh}" id="{esc(meta["id"])}" name="{esc(meta["name"])}" code="{esc(meta["code"])}">']
        out.append(f'    <linescore line="{line}" score="{sum(by_prd[p]["tp"] for p in range(1, periods+1))}">{lines_xml}')
        out.append('    </linescore>')
        out.append('    <totals>')
        out.append('      ' + fmt_stats('stats', total))
        for p in range(1, periods + 1):
            out.append('      ' + fmt_stats('statsbyprd', by_prd[p], prd=p))
        out.append('    </totals>')
        for jersey in sorted(jerseys, key=jersey_sort_key):
            bio = meta['roster_lookup'](jersey) or {}
            name = bio.get('name', '')
            checkname = name.upper().replace(' ', '') if name else ''
            pos = bio.get('pos', '')
            year = bio.get('year', '')
            is_gs = gs_flag(side_idx, jersey)
            mv = min_val(side_idx, jersey)
            ptotal, pbyprd = player_full(side_idx, jersey)
            attrs = f'uni="{esc(jersey)}" code="{esc(jersey)}" name="{esc(name)}" checkname="{esc(checkname)}"'
            if year:
                attrs += f' class="{esc(year)}"'
            if pos:
                attrs += f' pos="{esc(pos)}"'
            if is_gs:
                attrs += ' gs="Y"'
            if mv is not None:
                attrs += f' min="{mv}"'
            out.append(f'    <player {attrs}>')
            out.append('      ' + fmt_stats('stats', ptotal))
            for p in range(1, periods + 1):
                out.append('      ' + fmt_stats('statsbyprd', pbyprd[p], prd=p))
            out.append('    </player>')
        out.append('    <player uni="TM" code="TM" name="TEAM" checkname="TEAM">')
        out.append('      ' + fmt_team_stats('stats', tm_total))
        for p in range(1, periods + 1):
            out.append('      ' + fmt_team_stats('statsbyprd', tm_byprd[p], prd=p))
        out.append('    </player>')
        out.append('  </team>')
        return '\n'.join(out)

    team_xml_str = team_xml(0, home_meta, home_jerseys, home_total, home_byprd, home_tm, home_tm_byprd)
    team_xml_str += '\n' + team_xml(1, away_meta, away_jerseys, away_total, away_byprd, away_tm, away_tm_byprd)

    def resolve_player(side_idx, jersey, name):
        meta = home_meta if side_idx == 0 else away_meta
        bio = meta['roster_lookup'](jersey) if jersey else None
        full = bio['name'] if (bio and bio.get('name')) else name
        checkname = full.upper().replace(' ', '') if full else ''
        return full, checkname

    plays_xml = []
    running = {'H': 0, 'V': 0}
    any_pbp = False
    for p in range(1, periods + 1):
        pl_events = pl_events_by_period[p]
        sub_events = [e for e in subs if e['period'] == p]
        if not pl_events and not sub_events:
            continue
        any_pbp = True
        merged = sorted(pl_events + sub_events, key=lambda e: (-e['clock_sec'], e.get('seq', 0)))
        period_plays = []
        for e in merged:
            side_idx = 0 if e['side'] == 'H' else 1
            meta = home_meta if side_idx == 0 else away_meta
            jersey = e['jersey']
            name = e.get('name') or ''
            if not jersey or '(TEAM)' in name or '(DEADBALL)' in name:
                uni, checkname = 'TM', 'TEAM'
            else:
                _full, checkname = resolve_player(side_idx, jersey, name)
                uni = jersey
            attrs = (f'vh="{e["side"]}" time="{e["clock_sec"]//60:02d}:{e["clock_sec"]%60:02d}" '
                     f'uni="{esc(uni)}" team="{esc(meta["id"])}" checkname="{esc(checkname)}" '
                     f'action="{e["action"]}"')
            if e.get('type'):
                attrs += f' type="{esc(e["type"])}"'
            if e['action'] == 'GOOD' and e.get('type') in sc.SHOT_POINTS:
                running[e['side']] += sc.SHOT_POINTS[e['type']]
                attrs += f' hscore="{running["H"]}" vscore="{running["V"]}"'
                if e.get('fastbreak'):
                    attrs += ' fastb="Y"'
                if e.get('paint'):
                    attrs += ' paint="Y"'
            period_plays.append(f'      <play {attrs}></play>')
        plays_xml.append(f'    <period number="{p}">\n' + '\n'.join(period_plays) + '\n    </period>')

    plays_block = ''
    if any_pbp:
        plays_block = '\n  <plays format="tokens">\n' + '\n'.join(plays_xml) + '\n  </plays>'

    spe = sc.parse_spe(os.path.join(season_dir, f"{gid}.SPE"))
    specials_block = ''
    if spe:
        rows = []
        for key, d in spe.items():
            side = 'H' if key.startswith('H') else 'V'
            category = key[1:]
            rows.append(f'    <special vh="{side}" category="{category}" points="{d["points"]}" '
                        f'ftpoints="{d["ft_points"]}" fgpoints="{d["fg_points"]}"></special>')
        specials_block = '\n  <specials>\n' + '\n'.join(rows) + '\n  </specials>'

    venue = (f'  <venue gameid="{esc(gid)}" visid="{esc(away_meta["id"])}" visname="{esc(away_meta["name"])}" '
             f'homeid="{esc(home_meta["id"])}" homename="{esc(home_meta["name"])}" date="{esc(info["date"])}" '
             f'location="{esc(info["site"])}" leaguegame="{esc(info["league"])}" attend="{esc(info["attend"])}"></venue>')

    doc = [
        '<?xml version="1.0" encoding="iso-8859-1"?>',
        '<bbgame source="Reconstructed from StatCrew BB31 data files '
        '(.BGM/.PL/.SUB/.SPE) -- not an original StatCrew export" generated="reconstruction">',
        venue,
        team_xml_str,
        plays_block,
        specials_block,
        '</bbgame>',
    ]
    return '\n'.join(x for x in doc if x), None


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('season_dir', help=r'Season folder, e.g. S:\stats\wbk\2006-07')
    ap.add_argument('--out', default=None, help='Output directory (default: <season_dir>\\REPORTS)')
    ap.add_argument('--games', default=None, help='Comma-separated gameids to limit to')
    args = ap.parse_args()

    season_dir = args.season_dir
    outdir = args.out or os.path.join(season_dir, 'REPORTS')
    os.makedirs(outdir, exist_ok=True)

    season = sc.SeasonInfo(season_dir)
    print(f"{season.team_name} ({season.team_id}/{season.team_code}), "
          f"season {season.season}, {len(season.players)} roster players, "
          f"{len(season.games)} games in TEAM.XML")

    wanted = set(args.games.split(',')) if args.games else None

    ok, skipped = 0, []
    for gid, info in sorted(season.games.items(), key=lambda kv: kv[1]['number']):
        if wanted and gid not in wanted:
            continue
        xml, err = build_game(season_dir, season, gid, info)
        if err:
            skipped.append((gid, err))
            continue
        outpath = os.path.join(outdir, f'{gid}.xml')
        with open(outpath, 'w', encoding='iso-8859-1') as f:
            f.write(xml)
        ok += 1
        print('wrote', outpath)

    print(f'{ok} game(s) written, {len(skipped)} skipped')
    for gid, err in skipped:
        print(' skipped', gid, '-', err)


if __name__ == '__main__':
    main()
