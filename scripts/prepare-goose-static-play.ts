import assert from 'node:assert/strict';

// Only the measured legacy Cocos export uses this startup layout. Do not apply
// the optimization to a replacement bundle, even if it has the same game ID.
const LEGACY_GOOSE_SHA256 = '70f18b9bd3a1809ce5fc9f50b7cace5b17fdb13a2fbc76f5b91a775c36fa634f';
const INTERNAL_JSON = 'assets/internal/import/0f/0f5ad00a5.json';
const INTERNAL_MAP = 'var MAP={"assets/internal/import/0f/0f5ad00a5.json":["0f5ad00a5.json.part0","0f5ad00a5.json.part1"]};';

const STARTUP_SCRIPTS = ['index.js', 'application.js', 'cocos-js/cc.js'];
const STARTUP_BUNDLES = ['internal', 'main', 'item0', 'prefabs', 'spine', 'sounds', 'item1'];
// The first loading scene discovers these small dependencies serially.
const STARTUP_FETCHES = [
  'src/import-map.json',
  'src/settings.json',
  'cocos-js/_virtual_cc-208ddbac.part0.js',
  'cocos-js/_virtual_cc-208ddbac.part1.js',
  'cocos-js/_virtual_cc-208ddbac.part2.js',
  'cocos-js/_virtual_cc-208ddbac.part3.js',
  'cocos-js/assets/meshopt_decoder.wasm-12c0a404.wasm',
  'cocos-js/assets/spine-59f406dc.wasm',
  'cocos-js/assets/bullet.release.wasm-10f8cbd4.wasm',
  INTERNAL_JSON,
  ...STARTUP_BUNDLES.map(name => `assets/${name}/config.json`),
  'assets/main/import/15/1523702b-f45a-4b86-a2ce-fe6a9634afdf.json',
  'assets/prefabs/import/e5/e54f9ea5-e13e-456a-bc6a-77122f1dd3eb.json',
  'assets/prefabs/import/0d/0d5e9fbb0.json',
  'assets/prefabs/import/0a/0ad64508d.json',
  'assets/prefabs/import/33/33165d2d-c612-40a4-8a3f-68c37683717f.json',
  'assets/prefabs/import/0f/0ff8cea1d.json',
  'assets/prefabs/import/bf/bf8fd9e4-a29f-4ae7-a205-6453798d5417.json',
  'assets/prefabs/import/0f/0f8576c0f.json',
  'assets/prefabs/import/45/45b55dcc-9d9b-4d16-a628-03241e7e4475.json',
  'assets/main/import/ee/eeec5720-7028-48a1-9aec-e9bb18f4abbc.json',
];
const STARTUP_IMAGES = [
  'assets/prefabs/native/33/33165d2d-c612-40a4-8a3f-68c37683717f.png',
  'assets/prefabs/native/bf/bf8fd9e4-a29f-4ae7-a205-6453798d5417.png',
  'assets/prefabs/native/45/45b55dcc-9d9b-4d16-a628-03241e7e4475.png',
  'assets/prefabs/native/68/68cff636-3303-4b8e-a7af-1fd1bdcfeeb9.png',
];

/**
 * Restore the original internal JSON on the static host and discover critical
 * startup downloads earlier. The ZIP and all engine/game assets are unchanged.
 */
export function prepareGooseStaticPlay(id: string, bundleSha256: string, files: Map<string, Buffer>): void {
  if (id !== 'catch-goose-3d' || bundleSha256 !== LEGACY_GOOSE_SHA256) return;

  const index = files.get('index.html')?.toString('utf8');
  assert(index?.includes(INTERNAL_MAP), 'Unexpected legacy goose JSON split map');
  assert(!files.has(INTERNAL_JSON), 'Legacy goose already contains the internal JSON');
  const parts = [0, 1].map(part => {
    const data = files.get(`${INTERNAL_JSON}.part${part}`);
    assert(data, `Missing legacy goose internal JSON part ${part}`);
    return data;
  });
  const joined = Buffer.concat(parts);
  JSON.parse(joined.toString('utf8'));
  // Retain the old parts for cached entry pages. The new path gets the normal
  // application/json MIME type and can be compressed by the CDN.
  files.set(INTERNAL_JSON, joined);

  const preloads = [
    ...STARTUP_SCRIPTS.map(href => ({ href, attributes: 'as="script"' })),
    ...STARTUP_BUNDLES.map(name => ({ href: `assets/${name}/index.js`, attributes: 'as="script" crossorigin="anonymous"' })),
    ...STARTUP_IMAGES.map(href => ({ href, attributes: 'as="image" crossorigin="anonymous" fetchpriority="low"' })),
    ...STARTUP_FETCHES.map(href => ({ href, attributes: 'as="fetch" crossorigin="anonymous"' })),
  ].map(({ href, attributes }) => {
    assert(files.has(href), `Missing legacy goose startup resource ${href}`);
    return `<link rel="preload" ${attributes} href="${href}">`;
  }).join('\n');
  assert(index.includes('</head>'), 'Missing legacy goose head');
  files.set('index.html', Buffer.from(index
    .replace(INTERNAL_MAP, 'var MAP={};')
    .replace('</head>', `${preloads}\n</head>`)));
}
