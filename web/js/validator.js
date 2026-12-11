// validator.js
// ===================
// Browser port of ../validate_against_teamxml.py. Sums every generated
// game's XML and diffs the result against REPORTS/TEAM.XML's authoritative
// season totals, field by field, player by player.
//
// Like the Python version, this re-parses the generated XML text itself
// (via DOMParser) rather than reusing generator.js's in-memory totals, so it
// also catches bugs in XML serialization, not just in parser.js's decoding.

const FIELDS = ['fgm', 'fga', 'fgm3', 'fga3', 'ftm', 'fta', 'oreb', 'dreb', 'treb',
  'pf', 'tp', 'ast', 'to', 'blk', 'stl'];

function jerseySortKey(uni) {
  const n = parseInt(uni, 10);
  return Number.isNaN(n) ? [1, uni] : [0, n];
}

/**
 * @param {object} season        from parser.parseSeasonXml()
 * @param {{gid: string, xml: string}[]} generatedGames
 */
export function validateSeason(season, generatedGames) {
  const seasonTotals = {}; // uni -> {field: sum}
  const teamTot = { oreb: 0, dreb: 0, treb: 0, to: 0 };

  for (const { xml } of generatedGames) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    for (const teamEl of doc.querySelectorAll('team')) {
      if (teamEl.getAttribute('id') !== season.teamId) continue;
      for (const playerEl of teamEl.querySelectorAll('player')) {
        const uni = playerEl.getAttribute('uni');
        const statsEl = playerEl.querySelector('stats');
        if (!statsEl) continue;
        if (uni === 'TM') {
          for (const k of Object.keys(teamTot)) teamTot[k] += parseInt(statsEl.getAttribute(k) || '0', 10);
          continue;
        }
        const d = seasonTotals[uni] || (seasonTotals[uni] = Object.fromEntries(FIELDS.map((f) => [f, 0])));
        for (const f of FIELDS) d[f] += parseInt(statsEl.getAttribute(f) || '0', 10);
      }
    }
  }

  const mismatches = [];
  const unis = Object.keys(season.truthTotals).sort((a, b) => {
    const ka = jerseySortKey(a), kb = jerseySortKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    return ka[0] === 0 ? ka[1] - kb[1] : String(ka[1]).localeCompare(String(kb[1]));
  });
  for (const uni of unis) {
    const t = season.truthTotals[uni];
    const d = seasonTotals[uni] || Object.fromEntries(FIELDS.map((f) => [f, 0]));
    for (const f of FIELDS) {
      const mine = d[f], truth = t[f];
      if (truth === undefined || mine === truth) continue;
      mismatches.push({ uni, name: t.name, field: f, mine, truth });
    }
  }

  return { mismatches, teamTot };
}
