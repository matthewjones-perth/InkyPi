import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FrameStyle {
  name: string;
  icon: string;
}

export const FRAME_STYLES: FrameStyle[] = [
  { name: 'None', icon: 'frames/blank.png' },
  { name: 'Corner', icon: 'frames/corner.png' },
  { name: 'Top and Bottom', icon: 'frames/top_and_bottom.png' },
  { name: 'Rectangle', icon: 'frames/rectangle.png' },
];

export interface ClockFace {
  name: string;
  primary_color: string;
  secondary_color: string;
  icon: string;
}

export const CLOCK_FACES: ClockFace[] = [
  {
    name: 'Gradient Clock',
    primary_color: '#db3246',
    secondary_color: '#000000',
    icon: 'faces/gradient.png',
  },
  {
    name: 'Digital Clock',
    primary_color: '#ffffff',
    secondary_color: '#000000',
    icon: 'faces/digital.png',
  },
  {
    name: 'Divided Clock',
    primary_color: '#20b7ae',
    secondary_color: '#ffffff',
    icon: 'faces/divided.png',
  },
  {
    name: 'Word Clock',
    primary_color: '#000000',
    secondary_color: '#ffffff',
    icon: 'faces/word.png',
  },
];

export const LOCALE_MAP: Record<string, string> = {
  af: 'Afrikaans',
  'ar-dz': 'Arabic (Algeria)',
  'ar-kw': 'Arabic (Kuwait)',
  'ar-ly': 'Arabic (Libya)',
  'ar-ma': 'Arabic (Morocco)',
  'ar-sa': 'Arabic (Saudi Arabia)',
  'ar-tn': 'Arabic (Tunisia)',
  ar: 'Arabic',
  az: 'Azerbaijani',
  bg: 'Bulgarian',
  bn: 'Bengali',
  bs: 'Bosnian',
  ca: 'Catalan',
  cs: 'Czech',
  cy: 'Welsh',
  da: 'Danish',
  'de-at': 'German (Austria)',
  de: 'German',
  el: 'Greek',
  en: 'English',
  'en-au': 'English (Australia)',
  'en-gb': 'English (UK)',
  'en-nz': 'English (New Zealand)',
  eo: 'Esperanto',
  'es-us': 'Spanish (US)',
  es: 'Spanish',
  et: 'Estonian',
  eu: 'Basque',
  fa: 'Persian',
  fi: 'Finnish',
  'fr-ca': 'French (Canada)',
  'fr-ch': 'French (Switzerland)',
  fr: 'French',
  gl: 'Galician',
  he: 'Hebrew',
  hi: 'Hindi',
  hr: 'Croatian',
  hu: 'Hungarian',
  'hy-am': 'Armenian',
  id: 'Indonesian',
  is: 'Icelandic',
  it: 'Italian',
  ja: 'Japanese',
  ka: 'Georgian',
  kk: 'Kazakh',
  km: 'Khmer',
  ko: 'Korean',
  ku: 'Kurdish',
  lb: 'Luxembourgish',
  lt: 'Lithuanian',
  lv: 'Latvian',
  mk: 'Macedonian',
  ms: 'Malay',
  nb: 'Norwegian Bokmål',
  ne: 'Nepali',
  nl: 'Dutch',
  nn: 'Norwegian Nynorsk',
  pl: 'Polish',
  'pt-br': 'Portuguese (Brazil)',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  'si-lk': 'Sinhala (Sri Lanka)',
  sk: 'Slovak',
  sl: 'Slovenian',
  sm: 'Samoan',
  sq: 'Albanian',
  'sr-cyrl': 'Serbian (Cyrillic)',
  sr: 'Serbian (Latin)',
  sv: 'Swedish',
  'ta-in': 'Tamil (India)',
  th: 'Thai',
  tr: 'Turkish',
  ug: 'Uyghur',
  uk: 'Ukrainian',
  'uz-cy': 'Uzbek (Cyrillic)',
  uz: 'Uzbek (Latin)',
  vi: 'Vietnamese',
  'zh-cn': 'Chinese (Simplified)',
  'zh-tw': 'Chinese (Traditional)',
};

export interface ComicFeedConfig {
  name: string;
  feed: string;
}

export const COMIC_FEEDS: ComicFeedConfig[] = [
  { name: 'XKCD', feed: 'https://xkcd.com/atom.xml' },
  { name: 'Cyanide & Happiness', feed: 'https://explosm-1311.appspot.com/' },
  { name: 'Saturday Morning Breakfast Cereal', feed: 'http://www.smbc-comics.com/comic/rss' },
  { name: 'The Perry Bible Fellowship', feed: 'https://pbfcomics.com/feed/' },
  { name: 'Questionable Content', feed: 'http://www.questionablecontent.net/QCRSS.xml' },
  { name: 'Poorly Drawn Lines', feed: 'https://poorlydrawnlines.com/feed/' },
  { name: 'Dinosaur Comics', feed: 'https://www.qwantz.com/rssfeed.php' },
  { name: 'webcomic name', feed: 'https://webcomicname.com/rss' },
];

export interface NewspaperEntry {
  city: string;
  country: string;
  name: string;
  slug: string;
  state?: string;
}

let cachedNewspapers: NewspaperEntry[] | null = null;
let cachedUniqueLocations: Array<{ city: string; country: string }> | null = null;

export function getNewspapers(): NewspaperEntry[] {
  if (!cachedNewspapers) {
    const filePath = path.join(__dirname, 'data', 'newspapers.json');
    if (fs.existsSync(filePath)) {
      const list = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as NewspaperEntry[];
      cachedNewspapers = list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      cachedNewspapers = [];
    }
  }
  return cachedNewspapers;
}

export function getUniqueNewspaperLocations(): Array<{ city: string; country: string }> {
  if (!cachedUniqueLocations) {
    const seen = new Map<string, string>();
    for (const np of getNewspapers()) {
      if (!seen.has(np.city)) {
        seen.set(np.city, np.country);
      }
    }
    cachedUniqueLocations = Array.from(seen.entries())
      .map(([city, country]) => ({ city, country }))
      .sort((a, b) => a.city.localeCompare(b.city));
  }
  return cachedUniqueLocations;
}
