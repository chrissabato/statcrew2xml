// files.js
// ===================
// Turns the FileList from a <input webkitdirectory> picker into a
// case-insensitive lookup by path relative to the selected season folder,
// standing in for the path-joining the Python CLI does against a real
// filesystem. Nothing here is uploaded anywhere -- the File objects are read
// only via FileReader/arrayBuffer() in the browser that picked them.

export function buildFileMap(fileList) {
  const map = new Map(); // lowercase relative path -> File
  for (const file of fileList) {
    const rel = file.webkitRelativePath || file.name;
    const parts = rel.split('/');
    const withoutRoot = parts.length > 1 ? parts.slice(1).join('/') : rel;
    map.set(withoutRoot.toLowerCase(), file);
  }
  return map;
}

export function findFile(fileMap, relPath) {
  return fileMap.get(relPath.toLowerCase());
}

export async function readText(file) {
  const buf = await file.arrayBuffer();
  return new TextDecoder('iso-8859-1').decode(buf);
}

// StatCrew's own XML declares encoding="iso-8859-1"; writing the generated
// XML back out as UTF-8 would silently change any non-ASCII byte in a name.
// TextEncoder is UTF-8 only, so bytes are produced by hand here. Characters
// outside 0x00-0xFF (which should not occur in this latin-1 sourced text)
// fall back to '?' rather than throwing, since this only feeds a download.
export function encodeLatin1(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[i] = code <= 0xff ? code : 0x3f;
  }
  return bytes;
}
