// generator.js
// ===================
// Browser port of ../generate_game_xml.py. Builds one bbgame-style XML
// string per game directly from a season folder's raw files, using
// parser.js. Does not read or depend on StatCrew's own HTML reports.
//
// The only difference in shape from the Python version: instead of joining
// paths and calling open(), this looks files up in the in-memory fileMap
// (see files.js) built from the browser's folder picker, and reads them
// asynchronously via File.arrayBuffer().

import * as sc from './parser.js';
import { findFile, readText } from './files.js';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STAT_FIELDS = ['fgm', 'fga', 'fgm3', 'fga3', 'ftm', 'fta', 'oreb', 'dreb',
  'treb', 'pf', 'tp', 'ast', 'to', 'blk', 'stl'];
const TEAM_FIELDS = ['oreb', 'dreb', 'treb', 'pf', 'to'];

function fmtStats(tag, d, prd = null) {
  const prefix = prd !== null ? `prd="${prd}" ` : '';
  const parts = STAT_FIELDS.map((k) => `${k}="${d[k]}"`).join(' ');
  return `<${tag} ${prefix}${parts}></${tag}>`;
}

function fmtTeamStats(tag, d, prd = null) {
  const prefix = prd !== null ? `prd="${prd}" ` : '';
  const parts = TEAM_FIELDS.map((k) => `${k}="${d[k]}"`).join(' ');
  return `<${tag} ${prefix}${parts}></${tag}>`;
}

function jerseyCompare(a, b) {
  const an = /^\d+$/.test(a) ? parseInt(a, 10) : null;
  const bn = /^\d+$/.test(b) ? parseInt(b, 10) : null;
  if (an !== null && bn !== null) return an - bn;
  if (an !== null) return -1;
  if (bn !== null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param {Map<string, File>} fileMap
 * @param {object} season  from parser.parseSeasonXml()
 * @param {string} gid     e.g. "GAME1W"
 * @param {object} info    season.games[gid]
 * @returns {Promise<{xml: string|null, error: string|null}>}
 */
export async function buildGame(fileMap, season, gid, info) {
  const bgmFile = findFile(fileMap, `${gid}.BGM`);
  if (!bgmFile) return { xml: null, error: `no .BGM file for ${gid}` };

  const blocks = sc.loadBgm(await bgmFile.arrayBuffer());
  const nblocks = blocks.length;
  const periods = info.periods;

  const ownJset = new Set(Object.keys(season.players));
  const ownIsHome = sc.pickOwnSide(blocks, ownJset);

  const broFile = info.oppid ? findFile(fileMap, `${info.oppid}.BRO`) : null;
  const oppBro = sc.loadBro(broFile ? await readText(broFile) : '');

  function sideMeta(isHome) {
    if (isHome === ownIsHome) {
      return { id: season.teamId, name: season.teamName, code: season.teamCode, rosterLookup: (j) => season.players[j] };
    }
    return { id: info.oppid || 'OPP', name: info.oppname, code: '', rosterLookup: (j) => oppBro[j] };
  }
  const homeMeta = sideMeta(true);
  const awayMeta = sideMeta(false);

  function periodBlock(sideIdx, periodNum) {
    const idx = (periodNum - 1) * 2 + sideIdx;
    return idx < nblocks ? blocks[idx] : {};
  }

  function teamTotals(sideIdx) {
    let total = { ...sc.ZERO_STATS };
    const byPrd = {};
    for (let p = 1; p <= periods; p++) {
      const block = periodBlock(sideIdx, p);
      let prdTotal = { ...sc.ZERO_STATS };
      for (const [jersey, rec] of Object.entries(block)) {
        if (!jersey || jersey === 'TM') continue;
        prdTotal = sc.addStats(prdTotal, sc.decodeBgmRecord(rec));
      }
      byPrd[p] = prdTotal;
      total = sc.addStats(total, prdTotal);
    }
    return [total, byPrd];
  }
  const [homeTotal, homeByPrd] = teamTotals(0);
  const [awayTotal, awayByPrd] = teamTotals(1);

  const plEventsByPeriod = {};
  for (let p = 1; p <= periods; p++) {
    const plFile = findFile(fileMap, `${gid}.PL${p}`);
    plEventsByPeriod[p] = sc.parsePl(plFile ? await readText(plFile) : '');
  }

  function teamPlaceholder(sideLetter) {
    const total = { oreb: 0, dreb: 0, treb: 0, pf: 0, to: 0 };
    const byPrd = {};
    for (let p = 1; p <= periods; p++) {
      const d = sc.teamReboundsTurnovers(plEventsByPeriod[p], sideLetter);
      const prd = { oreb: d.oreb, dreb: d.dreb, treb: d.treb, pf: 0, to: d.to };
      byPrd[p] = prd;
      for (const k of Object.keys(total)) total[k] += prd[k];
    }
    return [total, byPrd];
  }
  const [homeTm, homeTmByPrd] = teamPlaceholder('H');
  const [awayTm, awayTmByPrd] = teamPlaceholder('V');

  function rosterJerseys(sideIdx) {
    const s = new Set();
    for (let p = 1; p <= periods; p++) {
      for (const j of Object.keys(periodBlock(sideIdx, p))) if (j && j !== 'TM') s.add(j);
    }
    return s;
  }
  const homeJerseys = rosterJerseys(0);
  const awayJerseys = rosterJerseys(1);

  function playerFull(sideIdx, jersey) {
    let total = { ...sc.ZERO_STATS };
    const byPrd = {};
    for (let p = 1; p <= periods; p++) {
      const rec = periodBlock(sideIdx, p)[jersey];
      const d = rec ? sc.decodeBgmRecord(rec) : { ...sc.ZERO_STATS };
      byPrd[p] = d;
      total = sc.addStats(total, d);
    }
    return [total, byPrd];
  }

  const subFile = findFile(fileMap, `${gid}.SUB`);
  const subs = sc.parseSub(subFile ? await readText(subFile) : '');
  let minutes = {}, starters = {};
  if (subs.length) [minutes, starters] = sc.computeMinutesAndStarters(subs, blocks, periods);

  function gsFlag(sideIdx, jersey) {
    const side = sideIdx === 0 ? 'H' : 'V';
    return (starters[`${side}|1`] || new Set()).has(jersey);
  }
  function minVal(sideIdx, jersey) {
    const side = sideIdx === 0 ? 'H' : 'V';
    const secs = minutes[`${side}|${jersey}`];
    return secs === undefined ? null : Math.round(secs / 60.0);
  }

  function teamXml(sideIdx, meta, jerseys, total, byPrd, tmTotal, tmByPrd) {
    const vh = sideIdx === 0 ? 'H' : 'V';
    const line = Array.from({ length: periods }, (_, i) => byPrd[i + 1].tp).join(',');
    const scoreSum = Array.from({ length: periods }, (_, i) => byPrd[i + 1].tp).reduce((a, b) => a + b, 0);
    const linesXml = Array.from({ length: periods }, (_, i) => {
      const p = i + 1;
      return `\n      <lineprd prd="${p}" score="${byPrd[p].tp}"></lineprd>`;
    }).join('');

    const out = [];
    out.push(`  <team vh="${vh}" id="${esc(meta.id)}" name="${esc(meta.name)}" code="${esc(meta.code)}">`);
    out.push(`    <linescore line="${line}" score="${scoreSum}">${linesXml}`);
    out.push('    </linescore>');
    out.push('    <totals>');
    out.push('      ' + fmtStats('stats', total));
    for (let p = 1; p <= periods; p++) out.push('      ' + fmtStats('statsbyprd', byPrd[p], p));
    out.push('    </totals>');

    for (const jersey of Array.from(jerseys).sort(jerseyCompare)) {
      const bio = meta.rosterLookup(jersey) || {};
      const name = bio.name || '';
      const checkname = name ? name.toUpperCase().replace(/ /g, '') : '';
      const pos = bio.pos || '';
      const year = bio.year || '';
      const isGs = gsFlag(sideIdx, jersey);
      const mv = minVal(sideIdx, jersey);
      const [ptotal, pbyprd] = playerFull(sideIdx, jersey);

      let attrs = `uni="${esc(jersey)}" code="${esc(jersey)}" name="${esc(name)}" checkname="${esc(checkname)}"`;
      if (year) attrs += ` class="${esc(year)}"`;
      if (pos) attrs += ` pos="${esc(pos)}"`;
      if (isGs) attrs += ' gs="Y"';
      if (mv !== null) attrs += ` min="${mv}"`;

      out.push(`    <player ${attrs}>`);
      out.push('      ' + fmtStats('stats', ptotal));
      for (let p = 1; p <= periods; p++) out.push('      ' + fmtStats('statsbyprd', pbyprd[p], p));
      out.push('    </player>');
    }

    out.push('    <player uni="TM" code="TM" name="TEAM" checkname="TEAM">');
    out.push('      ' + fmtTeamStats('stats', tmTotal));
    for (let p = 1; p <= periods; p++) out.push('      ' + fmtTeamStats('statsbyprd', tmByPrd[p], p));
    out.push('    </player>');
    out.push('  </team>');
    return out.join('\n');
  }

  let teamXmlStr = teamXml(0, homeMeta, homeJerseys, homeTotal, homeByPrd, homeTm, homeTmByPrd);
  teamXmlStr += '\n' + teamXml(1, awayMeta, awayJerseys, awayTotal, awayByPrd, awayTm, awayTmByPrd);

  function resolvePlayer(sideIdx, jersey, name) {
    const meta = sideIdx === 0 ? homeMeta : awayMeta;
    const bio = jersey ? meta.rosterLookup(jersey) : null;
    const full = bio && bio.name ? bio.name : name;
    const checkname = full ? full.toUpperCase().replace(/ /g, '') : '';
    return [full, checkname];
  }

  const playsXmlParts = [];
  const running = { H: 0, V: 0 };
  let anyPbp = false;
  for (let p = 1; p <= periods; p++) {
    const plEvents = plEventsByPeriod[p];
    const subEvents = subs.filter((e) => e.period === p);
    if (!plEvents.length && !subEvents.length) continue;
    anyPbp = true;
    const merged = [...plEvents, ...subEvents].sort((a, b) => {
      const ca = -a.clock_sec, cb = -b.clock_sec;
      if (ca !== cb) return ca - cb;
      return (a.seq ?? 0) - (b.seq ?? 0);
    });
    const periodPlays = [];
    for (const e of merged) {
      const sideIdx = e.side === 'H' ? 0 : 1;
      const meta = sideIdx === 0 ? homeMeta : awayMeta;
      const jersey = e.jersey;
      const name = e.name || '';
      let uni, checkname;
      if (!jersey || name.includes('(TEAM)') || name.includes('(DEADBALL)')) {
        uni = 'TM'; checkname = 'TEAM';
      } else {
        [, checkname] = resolvePlayer(sideIdx, jersey, name);
        uni = jersey;
      }
      const mm = String(Math.floor(e.clock_sec / 60)).padStart(2, '0');
      const ss = String(e.clock_sec % 60).padStart(2, '0');
      let attrs = `vh="${e.side}" time="${mm}:${ss}" uni="${esc(uni)}" team="${esc(meta.id)}" ` +
        `checkname="${esc(checkname)}" action="${e.action}"`;
      if (e.type) attrs += ` type="${esc(e.type)}"`;
      if (e.action === 'GOOD' && e.type in sc.SHOT_POINTS) {
        running[e.side] += sc.SHOT_POINTS[e.type];
        attrs += ` hscore="${running.H}" vscore="${running.V}"`;
        if (e.fastbreak) attrs += ' fastb="Y"';
        if (e.paint) attrs += ' paint="Y"';
      }
      periodPlays.push(`      <play ${attrs}></play>`);
    }
    playsXmlParts.push(`    <period number="${p}">\n${periodPlays.join('\n')}\n    </period>`);
  }
  const playsBlock = anyPbp ? `\n  <plays format="tokens">\n${playsXmlParts.join('\n')}\n  </plays>` : '';

  const speFile = findFile(fileMap, `${gid}.SPE`);
  const spe = sc.parseSpe(speFile ? await readText(speFile) : '');
  let specialsBlock = '';
  if (Object.keys(spe).length) {
    const rows = Object.entries(spe).map(([key, d]) => {
      const side = key.startsWith('H') ? 'H' : 'V';
      const category = key.slice(1);
      return `    <special vh="${side}" category="${category}" points="${d.points}" ` +
        `ftpoints="${d.ft_points}" fgpoints="${d.fg_points}"></special>`;
    });
    specialsBlock = `\n  <specials>\n${rows.join('\n')}\n  </specials>`;
  }

  const venue = `  <venue gameid="${esc(gid)}" visid="${esc(awayMeta.id)}" visname="${esc(awayMeta.name)}" ` +
    `homeid="${esc(homeMeta.id)}" homename="${esc(homeMeta.name)}" date="${esc(info.date)}" ` +
    `location="${esc(info.site)}" leaguegame="${esc(info.league)}" attend="${esc(info.attend)}"></venue>`;

  const doc = [
    '<?xml version="1.0" encoding="iso-8859-1"?>',
    '<bbgame source="Reconstructed from StatCrew BB31 data files ' +
    '(.BGM/.PL/.SUB/.SPE) -- not an original StatCrew export" generated="reconstruction">',
    venue,
    teamXmlStr,
    playsBlock,
    specialsBlock,
    '</bbgame>',
  ];
  return { xml: doc.filter(Boolean).join('\n'), error: null };
}
