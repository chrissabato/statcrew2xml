// app.js
// ===================
// UI glue: folder picking, driving generator.js across every game in the
// season, rendering results, and offering downloads. Nothing in this file
// touches the network -- all file reads come from the browser's own folder
// picker and all downloads are Blob URLs, so no data ever leaves the page.

import * as sc from './parser.js';
import { buildFileMap, findFile, readText, encodeLatin1 } from './files.js';
import { buildGame } from './generator.js';
import { validateSeason } from './validator.js';
import { makeZip } from './zip.js';

const els = {
  picker: document.getElementById('folder-picker'),
  pickBtn: document.getElementById('pick-btn'),
  status: document.getElementById('status'),
  seasonPanel: document.getElementById('season-panel'),
  seasonSummary: document.getElementById('season-summary'),
  gamesBody: document.getElementById('games-body'),
  generateAllBtn: document.getElementById('generate-all-btn'),
  downloadAllBtn: document.getElementById('download-all-btn'),
  validatePanel: document.getElementById('validate-panel'),
  validateSummary: document.getElementById('validate-summary'),
  validateBody: document.getElementById('validate-body'),
  teamPlaceholder: document.getElementById('team-placeholder'),
  viewer: document.getElementById('viewer'),
  viewerTitle: document.getElementById('viewer-title'),
  viewerPre: document.getElementById('viewer-pre'),
  viewerClose: document.getElementById('viewer-close'),
};

let fileMap = null;
let season = null;
/** @type {Map<string, string>} gid -> generated XML text */
const generated = new Map();

function setStatus(msg, isError = false) {
  els.status.textContent = msg;
  els.status.classList.toggle('error', isError);
}

els.pickBtn.addEventListener('click', () => els.picker.click());

els.picker.addEventListener('change', async () => {
  const files = els.picker.files;
  if (!files || !files.length) return;
  generated.clear();
  els.validatePanel.hidden = true;
  els.downloadAllBtn.disabled = true;

  fileMap = buildFileMap(files);
  const teamXmlFile = findFile(fileMap, 'REPORTS/TEAM.XML');
  if (!teamXmlFile) {
    setStatus('No REPORTS/TEAM.XML found. Select the season folder itself (the one that directly contains REPORTS\\TEAM.XML and the GAME#W.* files).', true);
    els.seasonPanel.hidden = true;
    return;
  }

  try {
    const xmlText = await readText(teamXmlFile);
    season = sc.parseSeasonXml(xmlText);
  } catch (err) {
    setStatus(`Failed to parse REPORTS/TEAM.XML: ${err.message}`, true);
    els.seasonPanel.hidden = true;
    return;
  }

  setStatus(`Loaded ${Object.keys(season.games).length} game(s) from TEAM.XML. Nothing has left your browser.`);
  renderSeason();
});

function renderSeason() {
  els.seasonPanel.hidden = false;
  els.seasonSummary.textContent =
    `${season.teamName} (${season.teamId}/${season.teamCode}) -- season ${season.season}, ` +
    `${Object.keys(season.players).length} roster players, ${Object.keys(season.games).length} games in TEAM.XML.`;

  const rows = Object.entries(season.games).sort((a, b) => a[1].number - b[1].number);
  els.gamesBody.innerHTML = '';
  for (const [gid, info] of rows) {
    const tr = document.createElement('tr');
    tr.dataset.gid = gid;
    tr.innerHTML = `
      <td>${info.number}</td>
      <td>${gid}</td>
      <td>${info.date}</td>
      <td>${info.oppname}</td>
      <td>${info.site}</td>
      <td>${info.ownscore}-${info.oppscore}</td>
      <td class="row-status">not generated</td>
      <td class="row-actions"></td>
    `;
    els.gamesBody.appendChild(tr);
  }
  els.downloadAllBtn.disabled = true;
}

function rowFor(gid) {
  return els.gamesBody.querySelector(`tr[data-gid="${gid}"]`);
}

function renderRowActions(gid) {
  const tr = rowFor(gid);
  const actions = tr.querySelector('.row-actions');
  actions.innerHTML = '';
  if (!generated.has(gid)) return;
  const viewBtn = document.createElement('button');
  viewBtn.textContent = 'View';
  viewBtn.className = 'small';
  viewBtn.addEventListener('click', () => openViewer(gid));
  const dlBtn = document.createElement('button');
  dlBtn.textContent = 'Download';
  dlBtn.className = 'small';
  dlBtn.addEventListener('click', () => downloadOne(gid));
  actions.append(viewBtn, dlBtn);
}

function openViewer(gid) {
  els.viewerTitle.textContent = `${gid}.xml`;
  els.viewerPre.textContent = generated.get(gid);
  els.viewer.hidden = false;
}
els.viewerClose.addEventListener('click', () => { els.viewer.hidden = true; });

function downloadBlob(filename, bytes) {
  const blob = new Blob([bytes], { type: 'application/xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadOne(gid) {
  downloadBlob(`${gid}.xml`, encodeLatin1(generated.get(gid)));
}

els.generateAllBtn.addEventListener('click', async () => {
  els.generateAllBtn.disabled = true;
  els.validatePanel.hidden = true;
  generated.clear();

  const rows = Object.entries(season.games).sort((a, b) => a[1].number - b[1].number);
  let ok = 0;
  const skipped = [];
  for (const [gid, info] of rows) {
    const tr = rowFor(gid);
    const statusCell = tr.querySelector('.row-status');
    statusCell.textContent = 'generating...';
    setStatus(`Generating ${gid}...`);
    try {
      const { xml, error } = await buildGame(fileMap, season, gid, info);
      if (error) {
        statusCell.textContent = `skipped (${error})`;
        skipped.push([gid, error]);
      } else {
        generated.set(gid, xml);
        statusCell.textContent = 'ok';
        ok += 1;
        renderRowActions(gid);
      }
    } catch (err) {
      statusCell.textContent = `error: ${err.message}`;
      skipped.push([gid, err.message]);
    }
  }

  setStatus(`${ok} game(s) generated, ${skipped.length} skipped.` + (skipped.length ? ' See table for reasons.' : ''));
  els.generateAllBtn.disabled = false;
  els.downloadAllBtn.disabled = generated.size === 0;

  if (generated.size > 0) runValidation();
});

function runValidation() {
  const generatedGames = Array.from(generated.entries()).map(([gid, xml]) => ({ gid, xml }));
  const { mismatches, teamTot } = validateSeason(season, generatedGames);

  els.validatePanel.hidden = false;
  els.validateBody.innerHTML = '';
  for (const m of mismatches) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${m.uni}</td><td>${m.name}</td><td>${m.field}</td><td>${m.mine}</td><td>${m.truth}</td>`;
    els.validateBody.appendChild(tr);
  }

  if (mismatches.length === 0) {
    els.validateSummary.textContent =
      `All player-level fields match TEAM.XML exactly across ${generated.size} generated game(s).`;
    els.validateSummary.classList.remove('error');
  } else {
    els.validateSummary.textContent =
      `${mismatches.length} player-level field mismatch(es) against TEAM.XML across ${generated.size} generated game(s).`;
    els.validateSummary.classList.add('error');
  }

  els.teamPlaceholder.textContent =
    `TEAM placeholder (derived from play-by-play, best-effort, not exact -- see README "Known gaps"): ` +
    `oreb=${teamTot.oreb} dreb=${teamTot.dreb} treb=${teamTot.treb} to=${teamTot.to}`;
}

els.downloadAllBtn.addEventListener('click', () => {
  const files = Array.from(generated.entries()).map(([gid, xml]) => ({
    name: `${gid}.xml`,
    data: encodeLatin1(xml),
  }));
  const zipBytes = makeZip(files);
  const blob = new Blob([zipBytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${season.season || 'season'}-games.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});
