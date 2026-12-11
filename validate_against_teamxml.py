#!/usr/bin/env python3
"""
validate_against_teamxml.py
=============================
Sanity check: sum every generated GAME#W.xml in a directory and compare the
season totals to the authoritative per-player and team totals embedded in
REPORTS\\TEAM.XML. This is the check that proved the .BGM decode in
statcrew_parser.py is byte-exact (see FORMAT_NOTES.md): with the 2006-07
Willamette folder, all 15 box-score fields matched for all 11 players
across all 25 games.

Usage:
    python validate_against_teamxml.py <season_dir> [--gamesdir <dir>]

    <season_dir>   e.g. "S:\\stats\\wbk\\2006-07" (reads REPORTS\\TEAM.XML)
    --gamesdir     where the GAME#W.xml files live (default: <season_dir>\\REPORTS)
"""
import argparse
import os
import re
import xml.etree.ElementTree as ET

FIELDS = ['fgm', 'fga', 'fgm3', 'fga3', 'ftm', 'fta', 'oreb', 'dreb', 'treb',
          'pf', 'tp', 'ast', 'to', 'blk', 'stl']

TRUTH_PLAYER_RE = re.compile(
    r'<player name="([^"]+)" checkname="[^"]+" uni="(\w+)" code="\w+"[^>]*gp="(\d+)"\s*\n?\s*'
    r'fgm="(\d+)" fga="(\d+)" fgm3="(\d+)" fga3="(\d+)" ftm="(\d+)" fta="(\d+)" tp="(\d+)" '
    r'oreb="(\d+)" dreb="(\d+)" treb="(\d+)"\s*\n?\s*'
    r'blk="(\d+)" stl="(\d+)" ast="(\d+)" to="(\d+)" pf="(\d+)" tf="(\d+)" min="(\d+)" dq="(\d+)"')


def load_truth(season_dir):
    text = open(os.path.join(season_dir, "REPORTS", "TEAM.XML"), encoding="latin-1").read()
    m = re.search(r'<team code="(\d+)" id="(\w+)"', text)
    own_id = m.group(2)
    truth = {}
    for pm in TRUTH_PLAYER_RE.finditer(text):
        (name, uni, gp, fgm, fga, fgm3, fga3, ftm, fta, tp, oreb, dreb, treb,
         blk, stl, ast, to, pf, tf, mins, dq) = pm.groups()
        truth[uni] = dict(name=name, gp=int(gp), fgm=int(fgm), fga=int(fga),
                           fgm3=int(fgm3), fga3=int(fga3), ftm=int(ftm), fta=int(fta),
                           tp=int(tp), oreb=int(oreb), dreb=int(dreb), treb=int(treb),
                           blk=int(blk), stl=int(stl), ast=int(ast), to=int(to),
                           pf=int(pf), min=int(mins))
    return own_id, truth


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('season_dir')
    ap.add_argument('--gamesdir', default=None)
    args = ap.parse_args()

    gamesdir = args.gamesdir or os.path.join(args.season_dir, "REPORTS")
    own_id, truth = load_truth(args.season_dir)

    season = {}
    team_tot = dict(oreb=0, dreb=0, treb=0, to=0)
    for fn in sorted(os.listdir(gamesdir)):
        if not re.match(r'GAME\d+W\.xml$', fn, re.IGNORECASE):
            continue
        root = ET.parse(os.path.join(gamesdir, fn)).getroot()
        for team in root.findall('team'):
            if team.get('id') != own_id:
                continue
            for player in team.findall('player'):
                uni = player.get('uni')
                stats = player.find('stats')
                if uni == 'TM':
                    for k in team_tot:
                        team_tot[k] += int(stats.get(k, 0))
                    continue
                d = season.setdefault(uni, {f: 0 for f in FIELDS})
                for f in FIELDS:
                    d[f] += int(stats.get(f, 0))

    print(f"{'uni':4} {'name':20} {'field':6} {'mine':6} {'truth':6}")
    mismatches = 0
    for uni in sorted(truth, key=lambda u: int(u) if u.isdigit() else 999):
        t = truth[uni]
        d = season.get(uni, {f: 0 for f in FIELDS})
        for f in FIELDS:
            mine, tv = d[f], t.get(f)
            if tv is None or mine == tv:
                continue
            mismatches += 1
            print(f"{uni:4} {t['name'][:20]:20} {f:6} {mine:6} {tv:6}")
    print(f"\ntotal player-level field mismatches: {mismatches} "
          f"(0 means every player/field matched TEAM.XML exactly)")
    print(f"TEAM placeholder (derived from play-by-play, best-effort): {team_tot}")


if __name__ == '__main__':
    main()
