// 도트 아이콘 (문자열 격자로 직접 찍음). 화면 곳곳의 이모지를 대신한다.
import { fromGrid, type Pix } from './engine.js';

const PAL: Record<string, string> = {
  k: '#2b1a16',
  w: '#fbf6ea',
  z: '#d8d2c4',
  p: '#efdcae',
  P: '#c79a5c',
  g: '#e9c46a',
  G: '#b5862f',
  y: '#ffd166',
  r: '#d6455b',
  R: '#8a2a36',
  b: '#4f7fd6',
  B: '#2f4f7a',
  t: '#2a9d8f',
  T: '#1d6a61',
  s: '#b4bec8',
  S: '#6b7480',
  n: '#9a6b3f',
  N: '#6a4128',
  e: '#5cb85c',
  E: '#2f6b45',
  v: '#8a6ad6',
  V: '#563c9a',
  o: '#f4a261',
  c: '#bfe3f0',
  m: '#9ad1d4',
};

const GRIDS = {
  // ---- 몸짓 ----
  idle: ['..k..k....', '...k..k...', '..k..k....', '.kkkkkkk..', '.kwwwwwkkk', '.kwzwwwk.k', '.kwzwwwkkk', '..kwwwk...', 'kkkkkkkkk.'],
  thinking: ['..kkkkkk..', '.kwwwwwwk.', 'kwwwwwwwwk', 'kwkwwkwwkk', 'kwwwwwwwwk', '.kwwwwwwk.', '..kkkkkk..', '..kk......', '.kwk......', '..k.......'],
  reading: ['..........', 'kkkk..kkkk', 'kppkkkkppk', 'kpkpkkpkpk', 'kppppkpppk', 'kpkpkkpkpk', 'kppppkpppk', 'kPPPkkPPPk', '.kkkkkkkk.'],
  editing: ['.kkkkkk...', 'kssssssk..', 'kSSSSSSk..', '.kkkkkkk..', '...knk....', '...knk....', '...knk....', '...knk....', '...knk....', '...kkk....'],
  running: ['....kk....', '.k.kssk.k.', 'kskssssksk', '.kssSSssk.', 'kssSkkSssk', 'kssSkkSssk', '.kssSSssk.', 'kskssssksk', '.k.kssk.k.', '....kk....'],
  testing: ['...kkkk...', '...kcck...', '...kcck...', '..kccck...', '.kccccck..', '.kmmmmmk..', 'kmmwmmmmk.', 'kmmmmmwmk.', '.kkkkkkk..'],
  browsing: ['..kkkk....', '.kssssk...', 'ksccwcsk..', 'kscwccsk..', 'ksccccsk..', 'ksccccsk..', '.kssssnk..', '..kkkknnk.', '......knnk', '.......kk.'],
  reporting: ['.......kk.', '......kwwk', '.....kwwzk', '....kwwzk.', '...kwwzk..', '..kwwzk...', '..kwzk....', '.kkkk.....', '.kk.......', 'k.........'],
  resting: ['.....kkkkkk', '.....kwwwwk', '.....kkkwkk', '......kwk..', '.....kwkkkk', 'kkkkkkwwwwk', 'kwwwkkkkkkk', 'kkwkk......', 'kwkkk......', 'kwwwk......', 'kkkkk......'],
  celebrating: ['....kk....', '....kyk...', '...kyyk...', 'kkkkyyykkk', 'kyyyyyyyyk', '.kyyyyyyk.', '..kyyyyk..', '.kyykkyyk.', '.kyk..kyk.', '.kk....kk.'],
  waiting: ['..kkkkk...', '.krrrrrk..', 'krrwwrrrk.', 'krrwwrrrk.', 'krrwwrrrk.', 'krrrrrrrk.', 'krrwwrrrk.', '.krrrrrk..', '..kkrkk...', '....kk....'],
  // ---- 산출물 ----
  spec: ['.kkkkkkkk.', 'kPPPPPPPPk', '.kppppppk.', '.kpkkkkpk.', '.kppppppk.', '.kpkkkppk.', '.kppppppk.', '.kpkkkkpk.', 'kPPPPPPPPk', '.kkkkkkkk.'],
  build: ['..kkkkkk..', '.knnnnnnk.', 'kNNNNNNNNk', 'knnnggnnnk', 'knnnggnnnk', 'kNNNggNNNk', 'knnnggnnnk', 'knnnnnnnnk', 'kNNNNNNNNk', 'kkkkkkkkkk'],
  check_result: ['...kkkk...', '.kkSssSkk.', 'knkkkkkknk', 'knwwwwwwnk', 'knwkwwwwnk', 'knkwwkkwnk', 'knwwwwwwnk', 'knwkwkkwnk', 'knwwwwwwnk', 'kkkkkkkkkk'],
  e2e_tests: ['.kkkkkkkk.', 'kbbbbbbbbk', 'kbbwwwwbbk', 'kbbbbbbbbk', 'kbbwwwbbbk', 'kbbbbbbbbk', 'kbbbbbbbbk', 'kBBBBBBBBk', 'kwwwwwwwwk', 'kkkkkkkkkk'],
  report: ['..........', 'kkkkkkkkkk', 'kwkwwwwkwk', 'kwwkwwkwwk', 'kwwwkkwwwk', 'kwwwrrwwwk', 'kwwwrrwwwk', 'kwwwwwwwwk', 'kkkkkkkkkk'],
  // ---- 화면 ----
  pin: ['...kkkk...', '..krrrRk..', '..krwrRk..', '..krrrRk..', '.kkrrrRkk.', '.kRRRRRRk.', '..kkkkkk..', '....kSk...', '....kSk...', '.....k....'],
  castle: ['.k.k..k.k.', '.kkk..kkk.', '.ksk..ksk.', '.kskkkksk.', '.kssssssk.', '.kssSSssk.', '.ksSkkSsk.', '.ksSkkSsk.', 'kkkkkkkkkk'],
  bell: ['....kk....', '...kggk...', '..kgyggk..', '..kgyggk..', '..kgyggk..', '.kgyggggk.', 'kggggggGGk', 'kkkkkkkkkk', '....kGk...', '.....k....'],
  stamp: ['...kkkk...', '...knnk...', '...knnk...', '..kkNNkk..', '.knnnnnnk.', '.kNNNNNNk.', 'kkkkkkkkkk', 'krrrrrrrrk', 'kkkkkkkkkk'],
  quill: ['.......kk.', '......kwwk', '.....kwwzk', '....kwwzk.', '...kwwzk..', '..kwwzk...', '..kwzk....', '.kkkk.....', '.kk.......', 'k.........'],
  coin: ['...kkkk...', '....kk....', '...kGGk...', '..kggggk..', '.kggyggGk.', 'kggyGyggGk', 'kgggyggGGk', 'kgggggGGGk', '.kGGGGGGk.', '..kkkkkk..'],
  crew: ['.kkk...kkk.', 'kpppk.kpppk', 'kpppk.kpppk', '.kkk...kkk.', 'kbbbk.krrrk', 'kbbbk.krrrk', 'kbbbk.krrrk', 'kkkkk.kkkkk'],
  warn: ['.....k.....', '....kyk....', '....kyk....', '...kykyk...', '...kykyk...', '..kyykyyk..', '..kyyyyyk..', '.kyyykyyyk.', 'kkkkkkkkkkk'],
  folder: ['kkkk......', 'kggGk.....', 'kkkkkkkkkk', 'kgggggggGk', 'kgggggggGk', 'kgggggggGk', 'kgggggggGk', 'kGGGGGGGGk', 'kkkkkkkkkk'],
  compass: ['...kkkk...', '..kwwwwk..', '.kwwkrwwk.', 'kwwwkrrwwk', 'kwwkkrrwwk', 'kwwkSkkwwk', 'kwwSSkwwwk', '.kwwSkwwk.', '..kwwwwk..', '...kkkk...'],
  clock: ['..kkkkk...', '.kwwkwwk..', 'kwwwkwwwk.', 'kwwwkwwwk.', 'kwwwkkkwk.', 'kwwwwwwwk.', 'kwwwwwwwk.', '.kwwwwwk..', '..kkkkk...'],
  crest: ['kkkkkkkkkkk', 'kbbbbgbbbbk', 'kbbbbgbbbbk', 'kbbgggggbbk', 'kbbbgggbbbk', 'kbbggbggbbk', '.kbgbbbgbk.', '..kbbbbbk..', '...kbbbk...', '....kkk....'],
  ok: ['........kk', '.......kek', '......keek', 'kk...keek.', 'kekk.keek.', '.keekeek..', '..keeeek..', '...keek...', '....kk....'],
  fail: ['kk......kk', 'krk....krk', '.krk..krk.', '..krkkrk..', '...krrk...', '...krrk...', '..krkkrk..', '.krk..krk.', 'krk....krk', 'kk......kk'],
  flag: ['kk........', 'knkkkk....', 'knrrrrkkk.', 'knrrrrrrrk', 'knrrrrrrk.', 'knkkkkkk..', 'kn........', 'kn........', 'kn........', 'kk........'],
  scroll: ['.kkkkkkkk.', 'kPPPPPPPPk', '.kppppppk.', '.kpkkkkpk.', '.kppppppk.', '.kpkkkppk.', '.kppppppk.', 'kPPPPPPPPk', '.kkkkkkkk.'],
  gear: ['.....k.....', '..k.ksk.k..', '.ksksssksk.', '..ksssssk..', '.kssSkSsSk.', 'kssskkkSSSk', '.kssSkSSSk.', '..kssSSSk..', '.kskSSSkSk.', '..k.kSk.k..', '.....k.....'],
  door: ['..kkkkkk..', '.knnnnnnk.', 'knNnnnnNnk', 'knNnnnnNnk', 'knnnnnnnnk', 'knNnnnngnk', 'knNnnnnNnk', 'knnnnnnnnk', 'kkkkkkkkkk'],
} satisfies Record<string, string[]>;

export type IconName = keyof typeof GRIDS;

const cache = new Map<string, Pix>();

export function iconPix(name: IconName): Pix {
  let p = cache.get(name);
  if (!p) {
    p = fromGrid(GRIDS[name], PAL);
    cache.set(name, p);
  }
  return p;
}

export const ICON_NAMES = Object.keys(GRIDS) as IconName[];
