/**
 * Maps files and folders onto the Windows 11 icon pack.
 *
 * Windows resolves icons through registry ProgIDs; we approximate with an
 * extension table. The mapping is deliberately generous — an unmatched
 * extension falling back to a blank page icon is what makes a file manager feel
 * cheap, so every family has a sensible default before `generic` is reached.
 */

/*
 * The icon pack sits outside the renderer, so it is resolved against this
 * module rather than against the document. Under Electron the two live in the
 * same directory; in the web build the page is at the site root and the modules
 * are three levels under it, and only the module-relative form survives both.
 */
const BASE = new URL('../../../assets/icons', import.meta.url).href;

/** Folder names that get a special icon, matched case-insensitively. */
const SPECIAL_FOLDERS = new Map(Object.entries({
  desktop: 'folders/desktop',
  documents: 'folders/documents',
  downloads: 'folders/downloads',
  pictures: 'folders/pictures',
  photos: 'folders/pictures',
  music: 'folders/music',
  videos: 'folders/videos',
  movies: 'folders/videos',
  '3d objects': 'folders/3dobjects',
  favorites: 'folders/favorites',
  links: 'folders/links',
  contacts: 'folders/contacts',
  searches: 'folders/search',
  fonts: 'folders/fonts',
  games: 'folders/games',
  onedrive: 'folders/onedrive',
  'icloud drive': 'folders/onedrive',
  public: 'folders/user',
  applications: 'folders/options',
  library: 'folders/options',
  '.trash': 'objects/recyclebinfull',
  trash: 'objects/recyclebinfull',
  node_modules: 'folders/compress',
  '.git': 'folders/options',
}));

/**
 * Extension → icon. Grouped by family so the table stays readable and gaps
 * are obvious.
 */
const BY_EXTENSION = new Map(Object.entries({
  /* --- Office ---------------------------------------------------------- */
  doc: 'files/office/worddocument', docx: 'files/office/worddocument',
  dot: 'files/office/worddocument', dotx: 'files/office/worddocument',
  rtf: 'files/office/worddocument', odt: 'files/office/worddocument',
  xls: 'files/office/excelsheet', xlsx: 'files/office/excelsheet',
  xlsm: 'files/office/excelscript', xlt: 'files/office/excelsheet',
  xltx: 'files/office/excelsheet', ods: 'files/office/excelsheet',
  csv: 'files/office/exceltablepage', tsv: 'files/office/exceltablepage',
  ppt: 'files/office/powerpointpresent', pptx: 'files/office/powerpointpresent',
  pps: 'files/office/powerpointpresent', ppsx: 'files/office/powerpointpresent',
  potx: 'files/office/powerpointpresent', odp: 'files/office/powerpointpresent',
  one: 'applications/onenote', onetoc2: 'applications/onenote',
  mdb: 'files/office/accesstable', accdb: 'files/office/accesstable',
  pub: 'files/office/publication',
  vsd: 'files/office/visiodiagram', vsdx: 'files/office/visiodiagram',
  mpp: 'files/office/project',
  msg: 'files/office/outlook', eml: 'files/office/outlook', pst: 'files/office/outlook',

  /* --- documents ------------------------------------------------------- */
  pdf: 'files/document',
  txt: 'files/text', log: 'files/text', nfo: 'files/text',
  md: 'files/text2', markdown: 'files/text2', rst: 'files/text2',
  epub: 'files/document', mobi: 'files/document', azw3: 'files/document',
  pages: 'files/office/worddocument', numbers: 'files/office/excelsheet',
  key: 'files/office/powerpointpresent',

  /* --- images ---------------------------------------------------------- */
  png: 'files/image', jpg: 'files/image', jpeg: 'files/image', jpe: 'files/image',
  gif: 'files/image', bmp: 'files/image', webp: 'files/image', avif: 'files/image',
  tif: 'files/image', tiff: 'files/image', heic: 'files/image', heif: 'files/image',
  svg: 'files/image', ico: 'files/image', icns: 'files/image', psd: 'applications/paint',
  ai: 'applications/paint', xcf: 'applications/paint', sketch: 'applications/paint',
  raw: 'files/image', cr2: 'files/image', nef: 'files/image', arw: 'files/image',
  dng: 'files/image', orf: 'files/image', rw2: 'files/image',

  /* --- audio / video --------------------------------------------------- */
  mp3: 'files/audio', wav: 'files/audio', flac: 'files/audio', aac: 'files/audio',
  m4a: 'files/audio', ogg: 'files/audio', oga: 'files/audio', opus: 'files/audio',
  wma: 'files/audio', aiff: 'files/audio', aif: 'files/audio', mid: 'files/audio2',
  midi: 'files/audio2', ape: 'files/audio', alac: 'files/audio',
  mp4: 'files/video', m4v: 'files/video', mov: 'files/video', avi: 'files/video',
  mkv: 'files/video', webm: 'files/video', wmv: 'files/video', flv: 'files/video',
  mpg: 'files/video', mpeg: 'files/video', '3gp': 'files/video', ts: 'files/video',
  vob: 'files/video', ogv: 'files/video', m2ts: 'files/video',

  /* --- archives -------------------------------------------------------- */
  zip: 'folders/zip', rar: 'folders/zip', '7z': 'folders/zip', tar: 'folders/zip',
  gz: 'folders/zip', tgz: 'folders/zip', bz2: 'folders/zip', xz: 'folders/zip',
  zst: 'folders/zip', cab: 'folders/zip', lz: 'folders/zip', lzma: 'folders/zip',
  iso: 'devices/discs/disc', img: 'devices/discs/disc', dmg: 'devices/discs/disc',
  vhd: 'devices/drives/drive', vhdx: 'devices/drives/drive', vmdk: 'devices/drives/drive',

  /* --- code ------------------------------------------------------------ */
  js: 'applications/visualcode', mjs: 'applications/visualcode', cjs: 'applications/visualcode',
  ts: 'applications/visualcode', tsx: 'applications/visualcode', jsx: 'applications/visualcode',
  py: 'applications/visualcode', pyc: 'applications/visualcode', rb: 'applications/visualcode',
  go: 'applications/visualcode', rs: 'applications/visualcode', java: 'applications/visualcode',
  c: 'applications/visualcode', h: 'applications/visualcode', cpp: 'applications/visualcode',
  hpp: 'applications/visualcode', cc: 'applications/visualcode', cs: 'applications/visualstudio',
  swift: 'applications/visualcode', kt: 'applications/visualcode', php: 'applications/visualcode',
  lua: 'applications/visualcode', pl: 'applications/visualcode', r: 'applications/visualcode',
  scala: 'applications/visualcode', dart: 'applications/visualcode', vue: 'applications/visualcode',
  svelte: 'applications/visualcode', sql: 'files/office/accesstable',
  html: 'applications/edge', htm: 'applications/edge', xhtml: 'applications/edge',
  css: 'applications/visualcode', scss: 'applications/visualcode', sass: 'applications/visualcode',
  less: 'applications/visualcode',
  ipynb: 'applications/visualcode',

  /* --- config / data --------------------------------------------------- */
  json: 'files/configuration', jsonc: 'files/configuration', yaml: 'files/configuration',
  yml: 'files/configuration', toml: 'files/configuration', xml: 'files/configuration',
  ini: 'files/configuration2', cfg: 'files/configuration2', conf: 'files/configuration2',
  plist: 'files/configuration2', properties: 'files/configuration2',
  env: 'files/configuration2', gitignore: 'files/configuration2',
  reg: 'files/configuration', lock: 'files/configuration2',

  /* --- executables & scripts ------------------------------------------- */
  exe: 'files/windowexecutable', msi: 'applications/setup', msix: 'applications/setup',
  appx: 'applications/setup', bat: 'applications/terminal', cmd: 'applications/terminal',
  ps1: 'applications/terminal', sh: 'applications/terminal', bash: 'applications/terminal',
  zsh: 'applications/terminal', fish: 'applications/terminal', com: 'files/windowexecutable',
  app: 'files/windowprogram', deb: 'applications/setup', rpm: 'applications/setup',
  appimage: 'files/windowprogram', flatpak: 'applications/setup', snap: 'applications/setup',
  pkg: 'applications/setup', run: 'applications/terminal',
  dll: 'files/configuration', so: 'files/configuration', dylib: 'files/configuration',
  sys: 'files/configuration', bin: 'files/generic',

  /* --- fonts ----------------------------------------------------------- */
  ttf: 'files/font', otf: 'files/font', woff: 'files/font2', woff2: 'files/font2',
  ttc: 'files/font', eot: 'files/font2', fon: 'files/font',

  /* --- cloud-native documents ----------------------------------------- */
  // Google Drive and Proton Drive both write small stub files for documents
  // that really live on the server; without these they'd all show as generic.
  gdoc: 'files/office/worddocument', gsheet: 'files/office/excelsheet',
  gslides: 'files/office/powerpointpresent', gdraw: 'applications/paint',
  gform: 'applications/forms', gsite: 'applications/edge', gtable: 'files/office/accesstable',
  gjam: 'applications/whiteboard', gmap: 'applications/maps', gscript: 'applications/visualcode',
  protondoc: 'files/office/worddocument', protonsheet: 'files/office/excelsheet',
  protonslides: 'files/office/powerpointpresent',

  /* --- shortcuts & misc ------------------------------------------------ */
  lnk: 'files/windowprogram', url: 'applications/edge', webloc: 'applications/edge',
  desktop: 'files/windowprogram', torrent: 'emblems/download',
  crt: 'objects/credentials', pem: 'objects/key', key_: 'objects/key',
  p12: 'objects/credentials', pfx: 'objects/credentials',
  ics: 'applications/calendar', vcf: 'folders/contacts',
  obj: 'applications/3dviewer', fbx: 'applications/3dviewer', stl: 'applications/3dviewer',
  glb: 'applications/3dviewer', gltf: 'applications/3dviewer', blend: 'applications/3dviewer',
  '3mf': 'applications/3dviewer',
}));

/** Whole filenames that override extension matching. */
const BY_NAME = new Map(Object.entries({
  'readme.md': 'files/text2',
  'license': 'files/document',
  'makefile': 'applications/terminal',
  'dockerfile': 'files/configuration',
  '.gitignore': 'files/configuration2',
  '.gitconfig': 'files/configuration2',
  '.ds_store': 'files/configuration2',
  'package.json': 'files/configuration',
  '.zshrc': 'applications/terminal',
  '.bashrc': 'applications/terminal',
}));

/** Cache resolved URLs — this runs once per row in a 10k-file directory. */
const resolved = new Map();

/**
 * Icon URL for an entry.
 * @param {{name:string, isDir:boolean, ext:string, isLink?:boolean, path?:string}} entry
 * @param {number} size  rendered px; picks the 32px asset for small views
 */
export function iconFor(entry, size = 32) {
  const key = `${entry.isDir ? 'd' : 'f'}:${entry.isDir ? entry.name.toLowerCase() : entry.ext}:${size <= 32 ? 's' : 'l'}`;
  const hit = resolved.get(key);
  if (hit) return hit;

  const url = `${BASE}/${resolveName(entry)}${size <= 32 ? '.32' : ''}.png`;
  resolved.set(key, url);
  return url;
}

function resolveName(entry) {
  if (entry.isDir) {
    return SPECIAL_FOLDERS.get(entry.name.toLowerCase()) || 'folders/folder';
  }
  const lower = entry.name.toLowerCase();
  return BY_NAME.get(lower) || BY_EXTENSION.get(entry.ext) || 'files/generic';
}

/** Arbitrary icon by pack-relative path, e.g. `folders/network`. */
export function packIcon(relative, size = 32) {
  return `${BASE}/${relative}${size <= 32 ? '.32' : ''}.png`;
}

/* ------------------------------------------------------------ file kinds */

/**
 * The human "Type" column. Windows shows registered descriptions like
 * "Microsoft Word Document"; this table covers the common ones and derives a
 * reasonable "XYZ File" for everything else.
 */
const KIND_NAMES = new Map(Object.entries({
  docx: 'Microsoft Word Document', doc: 'Microsoft Word 97-2003 Document',
  xlsx: 'Microsoft Excel Worksheet', xls: 'Microsoft Excel 97-2003 Worksheet',
  pptx: 'Microsoft PowerPoint Presentation', ppt: 'Microsoft PowerPoint 97-2003 Presentation',
  pdf: 'PDF Document', txt: 'Text Document', md: 'Markdown Document',
  rtf: 'Rich Text Document', csv: 'Comma Separated Values File',
  png: 'PNG Image', jpg: 'JPEG Image', jpeg: 'JPEG Image', gif: 'GIF Image',
  webp: 'WebP Image', bmp: 'Bitmap Image', svg: 'SVG Image', ico: 'Icon',
  heic: 'HEIF Image', tiff: 'TIFF Image', tif: 'TIFF Image', avif: 'AVIF Image',
  mp3: 'MP3 Audio', wav: 'Wave Audio', flac: 'FLAC Audio', m4a: 'MPEG-4 Audio',
  aac: 'AAC Audio', ogg: 'OGG Audio',
  mp4: 'MP4 Video', mov: 'QuickTime Movie', mkv: 'Matroska Video',
  avi: 'AVI Video', webm: 'WebM Video', m4v: 'MPEG-4 Video',
  zip: 'Compressed (zipped) Folder', rar: 'RAR Archive', '7z': '7-Zip Archive',
  tar: 'TAR Archive', gz: 'GZip Archive', dmg: 'Apple Disk Image', iso: 'Disc Image File',
  exe: 'Application', app: 'Application', msi: 'Windows Installer Package',
  dll: 'Application Extension', sh: 'Shell Script', ps1: 'PowerShell Script',
  bat: 'Windows Batch File', py: 'Python Source File', js: 'JavaScript File',
  ts: 'TypeScript File', json: 'JSON Source File', html: 'HTML Document',
  css: 'Cascading Style Sheet', xml: 'XML Document', yaml: 'YAML Document',
  yml: 'YAML Document', ttf: 'TrueType Font File', otf: 'OpenType Font File',
  lnk: 'Shortcut', url: 'Internet Shortcut',
  gdoc: 'Google Docs Document', gsheet: 'Google Sheets Spreadsheet',
  gslides: 'Google Slides Presentation', gdraw: 'Google Drawing',
  gform: 'Google Form', gsite: 'Google Site', gjam: 'Google Jamboard',
  protondoc: 'Proton Docs Document', protonsheet: 'Proton Sheets Spreadsheet',
  protonslides: 'Proton Slides Presentation',
}));

/** The string Explorer would put in the Type column. */
export function kindOf(entry) {
  if (entry.isDir) return entry.isLink ? 'Folder Shortcut' : 'File folder';
  if (entry.isLink) return 'Shortcut';
  const known = KIND_NAMES.get(entry.ext);
  if (known) return known;
  if (!entry.ext) return 'File';
  return `${entry.ext.toUpperCase()} File`;
}

/** Coarse family, used for grouping and for choosing a preview strategy. */
export function familyOf(entry) {
  if (entry.isDir) return 'folder';
  const e = entry.ext;
  if (/^(png|jpe?g|gif|bmp|webp|avif|svg|ico|tiff?|heic|heif)$/.test(e)) return 'image';
  if (/^(mp3|wav|flac|aac|m4a|ogg|oga|opus|wma|aiff?)$/.test(e)) return 'audio';
  if (/^(mp4|m4v|mov|avi|mkv|webm|wmv|flv|mpe?g|3gp|ogv)$/.test(e)) return 'video';
  if (/^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|cab|iso|dmg)$/.test(e)) return 'archive';
  if (/^(docx?|xlsx?|pptx?|pdf|odt|ods|odp|pages|numbers|key|rtf)$/.test(e)) return 'document';
  if (/^(gdoc|gsheet|gslides|gdraw|gform|gsite|gjam|proton(doc|sheet|slides))$/.test(e)) return 'document';
  if (/^(txt|md|log|json|ya?ml|xml|csv|ini|cfg|conf|toml)$/.test(e)) return 'text';
  if (/^(js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|hpp|cs|swift|kt|php|sh|css|scss|html?|vue|svelte|sql|lua|pl|r)$/.test(e)) return 'code';
  if (/^(exe|msi|app|deb|rpm|appimage|dmg|pkg|bat|cmd|ps1)$/.test(e)) return 'program';
  return 'file';
}
