// parser.js
// ===================
// Browser port of ../statcrew_parser.py. Decodes the raw StatCrew "BB31"-era
// files (.BGM / .PL1-3 / .SUB / .SPE / .BRO) plus REPORTS/TEAM.XML.
//
// All byte offsets, field orders and quirks here are ported 1:1 from the
// Python module -- see that file's docstrings and ../FORMAT_NOTES.md for the
// full reverse-engineering writeup and confidence levels. Nothing here
// should diverge from the Python behavior without updating both.
//
// Text files are decoded with TextDecoder('iso-8859-1'), which (unlike utf-8)
// maps every byte 0x00-0xFF to exactly one JS UTF-16 code unit. That keeps
// string index == original byte offset, so every fixed-width slice below
// (r.substring(a, b)) lines up with the Python byte-offset slice it mirrors.

// ---------------------------------------------------------------------------
// TEAM.XML (season roster/schedule) -- REPORTS/TEAM.XML
// ---------------------------------------------------------------------------
// TEAM.XML is well-formed XML, so (unlike the Python original, which used
// hand-rolled regexes) this uses DOMParser directly -- more robust against
// line-wrapped attributes and entity escaping than re-deriving the regexes.

export function parseSeasonXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('REPORTS/TEAM.XML did not parse as XML');
  }
  const teamEl = doc.querySelector('team');
  if (!teamEl) throw new Error('REPORTS/TEAM.XML has no <team> element');

  const season = {
    teamCode: teamEl.getAttribute('code') || '',
    teamId: teamEl.getAttribute('id') || '',
    teamName: teamEl.getAttribute('name') || '',
    season: teamEl.getAttribute('season') || '',
    conf: teamEl.getAttribute('conf') || '',
    coach: teamEl.getAttribute('coach') || '',
    players: {},     // uni -> {name, pos, year}
    games: {},        // gameid -> {...}
    truthTotals: {},  // uni -> season-total box score, for validation
  };

  for (const p of doc.querySelectorAll('player')) {
    const uni = p.getAttribute('uni');
    if (!uni) continue;
    season.players[uni] = {
      name: p.getAttribute('name') || '',
      pos: p.getAttribute('pos') || '',
      year: p.getAttribute('year') || '',
    };
    const gp = p.getAttribute('gp');
    if (gp !== null) {
      const n = (attr) => parseInt(p.getAttribute(attr) || '0', 10);
      season.truthTotals[uni] = {
        name: p.getAttribute('name') || '', gp: n('gp'),
        fgm: n('fgm'), fga: n('fga'), fgm3: n('fgm3'), fga3: n('fga3'),
        ftm: n('ftm'), fta: n('fta'), tp: n('tp'),
        oreb: n('oreb'), dreb: n('dreb'), treb: n('treb'),
        blk: n('blk'), stl: n('stl'), ast: n('ast'), to: n('to'),
        pf: n('pf'), min: n('min'),
      };
    }
  }

  for (const g of doc.querySelectorAll('game')) {
    const gid = g.getAttribute('gameid');
    if (!gid) continue;
    season.games[gid] = {
      number: parseInt(g.getAttribute('number') || '0', 10),
      date: g.getAttribute('date') || '',
      oppcode: g.getAttribute('oppcode') || '',
      oppid: g.getAttribute('oppid') || '',
      oppname: g.getAttribute('oppname') || '',
      site: g.getAttribute('site') || '',
      league: g.getAttribute('leaguegame') || 'N',
      ownscore: parseInt(g.getAttribute('ownscore') || '0', 10),
      oppscore: parseInt(g.getAttribute('oppscore') || '0', 10),
      periods: parseInt(g.getAttribute('periods') || '0', 10),
      homeaway: g.getAttribute('homeaway') || '',
      attend: g.getAttribute('attend') || '',
    };
  }

  return season;
}

// ---------------------------------------------------------------------------
// .BRO -- opponent roster file, "<OPPID>.BRO" in the season root
// ---------------------------------------------------------------------------
// Fixed-width text, one line per player (plus one "TM" header line to skip):
//   cols 0-1   jersey ("TM" for the team header line, which is ignored)
//   cols 2-21  name, "Last, First", space-padded to 20 chars
//   col  22    always 'Y'
//   col  23    position letter (G/F/C/P) -- may be absent
//   cols 25-26 class (FR/SO/JR/SR)       -- may be absent

export function loadBro(text) {
  const roster = {};
  if (!text) return roster;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (line.length < 24) continue;
    const jersey = line.substring(0, 2).trim();
    if (jersey === 'TM') continue;
    const name = line.substring(2, 22).trim();
    const rest = line.substring(22);
    const m = /^Y([A-Z]?)\s*([A-Z]{2})?/.exec(rest);
    const pos = m ? (m[1] || '') : '';
    const year = m ? (m[2] || '') : '';
    roster[jersey] = { name, pos, year };
  }
  return roster;
}

// ---------------------------------------------------------------------------
// .BGM -- binary per-player box score
// ---------------------------------------------------------------------------
// File = N blocks of 1118 bytes. block 0 = HOME period 1, 1 = AWAY period 1,
// 2 = HOME period 2, 3 = AWAY period 2, 4 = HOME OT1, 5 = AWAY OT1, ...
// Each block = 26 player-slots of 43 bytes. Per 43-byte record, 14 single-byte
// counting stats live 2 bytes apart starting at offset 11 (the byte between
// each pair is always 0 -- effectively little-endian 16-bit fields whose high
// byte is unused), in this exact order: fg2m fg2a fg3m fg3a ftm fta oreb dreb
// pf tp ast to blk stl. See statcrew_parser.py for the full byte map,
// including the bytes that are NOT reliably decoded (4-5, 38-42).

export const STAT_BYTE_OFFSETS = [11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37];
export const STAT_RAW_NAMES = ['fg2m', 'fg2a', 'fg3m', 'fg3a', 'ftm', 'fta',
  'oreb', 'dreb', 'pf', 'tp', 'ast', 'to', 'blk', 'stl'];

export const ZERO_STATS = Object.freeze({
  fgm: 0, fga: 0, fgm3: 0, fga3: 0, ftm: 0, fta: 0, oreb: 0, dreb: 0,
  treb: 0, pf: 0, tp: 0, ast: 0, to: 0, blk: 0, stl: 0,
});

export function decodeBgmRecord(rec) {
  const vals = {};
  for (let i = 0; i < STAT_BYTE_OFFSETS.length; i++) {
    vals[STAT_RAW_NAMES[i]] = rec[STAT_BYTE_OFFSETS[i]];
  }
  const fgm = vals.fg2m + vals.fg3m;
  const fga = vals.fg2a + vals.fg3a;
  return {
    fgm, fga, fgm3: vals.fg3m, fga3: vals.fg3a, ftm: vals.ftm, fta: vals.fta,
    oreb: vals.oreb, dreb: vals.dreb, treb: vals.oreb + vals.dreb, pf: vals.pf,
    tp: vals.tp, ast: vals.ast, to: vals.to, blk: vals.blk, stl: vals.stl,
  };
}

export function addStats(a, b) {
  const out = {};
  for (const k of Object.keys(a)) out[k] = a[k] + b[k];
  return out;
}

export function loadBgm(arrayBuffer) {
  const data = new Uint8Array(arrayBuffer);
  const nblocks = Math.floor(data.length / 1118);
  const blocks = [];
  for (let b = 0; b < nblocks; b++) {
    const base = b * 1118;
    const recs = {};
    for (let off = base; off + 43 <= base + 1118; off += 43) {
      const rec = data.subarray(off, off + 43);
      const jersey = String.fromCharCode(rec[1], rec[2]).trim();
      recs[jersey] = rec;
    }
    blocks.push(recs);
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// .PL1 / .PL2 / .PL3 -- play-by-play, one file per period
// ---------------------------------------------------------------------------
// Records separated by byte 0x07 (BEL), each fixed at 58 characters. See
// statcrew_parser.py for the full field map and the note on why the running
// score field (desc[52:58]) must NOT be used -- scores are recomputed here
// from action codes instead.

export const ACTION_MAP = {
  A: ['ASSIST', null],
  E: ['GOOD', 'FT'],
  M: ['MISS', 'FT'],
  F: ['FOUL', null],
  K: ['BLOCK', null],
  S: ['STEAL', null],
  T: ['TURNOVER', null],
};

export const SHOT_TYPE_LETTERS = { J: 'JUMPER', L: 'LAYUP', Y: '3PTR', P: 'TIPIN', '*': 'FT' };
export const SHOT_POINTS = { JUMPER: 2, LAYUP: 2, TIPIN: 2, '3PTR': 3, FT: 1 };

export function decodeSuffix(shotType, suffix) {
  if (!suffix.trim()) return [false, shotType === 'LAYUP' || shotType === 'TIPIN'];
  const fastbreak = suffix[0] === '9';
  const paint = suffix[2] === 'P' || shotType === 'LAYUP' || shotType === 'TIPIN';
  return [fastbreak, paint];
}

export function parsePl(text) {
  if (!text) return [];
  const out = [];
  for (const r of text.split('\x07')) {
    if (r.length < 58) continue;
    const code = r[8];
    const desc = r.substring(9, 27);
    const jersey = r.substring(27, 29).trim();
    const name = r.substring(30, 45).trim();
    const side = r[45];
    const period = parseInt(r[46], 10);
    const [mm, ss] = r.substring(47, 52).split(':');
    const clock_sec = parseInt(mm, 10) * 60 + parseInt(ss, 10);

    let action = null, type = null, fastbreak = false, paint = false;
    if (code in ACTION_MAP) {
      [action, type] = ACTION_MAP[code];
      if (code === 'F' && desc.includes('TECHNCL')) type = 'TECHNICAL';
    } else if (code === 'R') {
      action = 'REBOUND';
      type = desc.includes('(DEF)') ? 'DEF' : (desc.includes('(OFF)') ? 'OFF' : null);
    } else if (code === 'O') {
      action = 'TIMEOUT';
      if (desc.includes('20sec')) type = '20SEC';
      else if (desc.includes('30sec')) type = '30SEC';
      else if (desc.toUpperCase().includes('MEDIA')) type = 'MEDIA';
      else type = 'TEAM';
    } else if (code === 'B' || code === 'N') {
      action = code === 'B' ? 'GOOD' : 'MISS';
      type = SHOT_TYPE_LETTERS[desc[7]] || desc[7];
      [fastbreak, paint] = decodeSuffix(type, desc.substring(15, 18));
    } else if (code === 'Y' || code === 'X') {
      action = code === 'Y' ? 'GOOD' : 'MISS';
      type = '3PTR';
      [fastbreak, paint] = decodeSuffix(type, desc.substring(15, 18));
    } else {
      action = code;
    }
    out.push({ period, clock_sec, side, action, type, jersey, name, fastbreak, paint, seq: out.length });
  }
  return out;
}

export function teamReboundsTurnovers(plEvents, side) {
  const d = { oreb: 0, dreb: 0, to: 0 };
  for (const e of plEvents) {
    if (e.side !== side) continue;
    if (e.action === 'REBOUND' && e.name === '(TEAM)') {
      if (e.type === 'OFF') d.oreb += 1;
      else if (e.type === 'DEF') d.dreb += 1;
    } else if (e.action === 'TURNOVER' && e.name === '(TEAM)') {
      d.to += 1;
    }
  }
  d.treb = d.oreb + d.dreb;
  return d;
}

// ---------------------------------------------------------------------------
// .SUB -- substitutions
// ---------------------------------------------------------------------------
// CRLF-separated, each line exactly 10 characters:
//   [0] period digit, [1:6] clock MM:SS, [6] side H/V, [7:9] jersey, [9] I/O

export function parseSub(text) {
  if (!text) return [];
  const out = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (line.length !== 10) continue;
    const period = parseInt(line[0], 10);
    const [mm, ss] = line.substring(1, 6).split(':');
    const clock_sec = parseInt(mm, 10) * 60 + parseInt(ss, 10);
    const side = line[6];
    const jersey = line.substring(7, 9).trim();
    const io = line[9];
    out.push({ period, clock_sec, side, action: 'SUB', type: io === 'I' ? 'IN' : 'OUT', jersey, name: null });
  }
  return out;
}

export const PERIOD_LENGTH_SECONDS = { 1: 1200, 2: 1200, 3: 300, 4: 300, 5: 300 };

export function computeMinutesAndStarters(subs, bgmBlocks, maxPeriod) {
  const minutes = {};   // "side|jersey" -> seconds
  const starters = {};  // "side|period" -> Set(jersey)

  function hadActivity(periodIdx, side, jersey) {
    const block = bgmBlocks[periodIdx * 2 + (side === 'H' ? 0 : 1)];
    const rec = block && block[jersey];
    if (!rec) return false;
    for (let o = 11; o < 38; o++) if (rec[o] !== 0) return true;
    return false;
  }

  for (const side of ['H', 'V']) {
    let onCourt = null;
    for (let period = 1; period <= maxPeriod; period++) {
      const plen = PERIOD_LENGTH_SECONDS[period] || 1200;
      const pevents = subs
        .filter((e) => e.period === period && e.side === side)
        .slice()
        .sort((a, b) => b.clock_sec - a.clock_sec);

      const firstEvent = {};
      for (const e of pevents) {
        if (!(e.jersey in firstEvent)) firstEvent[e.jersey] = e.type;
      }
      const evidenceStarters = new Set(Object.keys(firstEvent).filter((j) => firstEvent[j] === 'OUT'));

      let initial;
      if (onCourt === null) {
        initial = new Set(evidenceStarters);
        const block = bgmBlocks[(period - 1) * 2 + (side === 'H' ? 0 : 1)] || {};
        for (const jersey of Object.keys(block)) {
          if (jersey && jersey !== 'TM' && !(jersey in firstEvent) && hadActivity(period - 1, side, jersey)) {
            initial.add(jersey);
          }
        }
      } else {
        initial = new Set(onCourt);
      }
      starters[`${side}|${period}`] = new Set(initial);

      const cur = new Set(initial);
      const stintStart = {};
      for (const j of cur) stintStart[j] = plen;
      for (const e of pevents) {
        const j = e.jersey;
        if (e.type === 'OUT') {
          if (cur.has(j)) {
            const dur = (stintStart[j] !== undefined ? stintStart[j] : plen) - e.clock_sec;
            minutes[`${side}|${j}`] = (minutes[`${side}|${j}`] || 0) + dur;
            cur.delete(j);
          }
          delete stintStart[j];
        } else {
          cur.add(j);
          stintStart[j] = e.clock_sec;
        }
      }
      for (const j of cur) {
        minutes[`${side}|${j}`] = (minutes[`${side}|${j}`] || 0) + (stintStart[j] !== undefined ? stintStart[j] : plen);
      }
      onCourt = cur;
    }
  }
  return [minutes, starters];
}

// ---------------------------------------------------------------------------
// .SPE -- optional "special" points breakdown
// ---------------------------------------------------------------------------
// "<H|V><CATEGORY>,<total_points>,<ft_points>,<fg_points>"

export function parseSpe(text) {
  const out = {};
  if (!text) return out;
  for (let line of text.split(/\r\n|\r|\n/)) {
    line = line.trim();
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length !== 4) continue;
    out[parts[0]] = { points: parseInt(parts[1], 10), ft_points: parseInt(parts[2], 10), fg_points: parseInt(parts[3], 10) };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helper: decide which BGM side (0=home,1=away) is the season's "own" team
// ---------------------------------------------------------------------------
// NOT derived from TEAM.XML's homeaway attribute -- see statcrew_parser.py's
// note on why that attribute is unreliable. Decided instead by jersey-number
// overlap with the known season roster, per game.

export function pickOwnSide(bgmBlocks, ownRosterJerseySet) {
  const homeJset = new Set(Object.keys(bgmBlocks[0] || {}).filter((j) => j && j !== 'TM'));
  const awayJset = new Set(Object.keys(bgmBlocks[1] || {}).filter((j) => j && j !== 'TM'));
  const overlap = (set) => { let n = 0; for (const j of set) if (ownRosterJerseySet.has(j)) n++; return n; };
  return overlap(homeJset) >= overlap(awayJset);
}
