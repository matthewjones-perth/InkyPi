import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  CLOCK_FACES,
  COMIC_FEEDS,
  FRAME_STYLES,
  LOCALE_MAP,
  getNewspapers,
  getUniqueNewspaperLocations,
} from './constants.ts';
import { escapeXml, svgToPng } from './display.ts';
import type { DeviceStore, PluginInfo } from './models.ts';
import { addLog } from './models.ts';
import { generateWeatherClockImage } from './weatherClock.ts';

export interface PluginTemplateParams {
  settings_template: string;
  frame_styles: typeof FRAME_STYLES;
  style_settings?: boolean;
  api_key?: {
    required: boolean;
    service: string;
    expected_key: string;
  };
  clock_faces?: typeof CLOCK_FACES;
  locale_map?: typeof LOCALE_MAP;
  comics?: string[];
  newspapers?: ReturnType<typeof getNewspapers>;
  unique_locations?: ReturnType<typeof getUniqueNewspaperLocations>;
  [key: string]: unknown;
}

export function getPluginSettingsTemplateParams(
  pluginInfo: PluginInfo,
  store: DeviceStore
): PluginTemplateParams {
  const id = pluginInfo.id;
  const settingsHtmlPath = path.join(store.pluginsDir, id, 'settings.html');
  const params: PluginTemplateParams = {
    settings_template: fs.existsSync(settingsHtmlPath) ? `${id}/settings.html` : 'base_plugin/settings.html',
    frame_styles: FRAME_STYLES,
  };

  switch (id) {
    case 'clock':
      params.clock_faces = CLOCK_FACES;
      break;
    case 'weather':
      params.style_settings = true;
      params.api_key = {
        required: true,
        service: 'OpenWeatherMap',
        expected_key: 'OPEN_WEATHER_MAP_SECRET',
      };
      break;
    case 'weather_clock':
      params.style_settings = true;
      params.clock_faces = CLOCK_FACES;
      params.api_key = {
        required: true,
        service: 'OpenWeatherMap',
        expected_key: 'OPEN_WEATHER_MAP_SECRET',
      };
      break;
    case 'calendar':
      params.style_settings = true;
      params.locale_map = LOCALE_MAP;
      break;
    case 'countdown':
    case 'year_progress':
    case 'rss':
    case 'todo_list':
      params.style_settings = true;
      break;
    case 'ai_text':
      params.style_settings = true;
      params.api_key = {
        required: true,
        service: 'OpenAI',
        expected_key: 'OPEN_AI_SECRET',
      };
      break;
    case 'ai_image':
      params.api_key = {
        required: true,
        service: 'OpenAI',
        expected_key: 'OPEN_AI_SECRET',
      };
      break;
    case 'github':
      params.style_settings = true;
      params.api_key = {
        required: true,
        service: 'GitHub',
        expected_key: 'GITHUB_SECRET',
      };
      break;
    case 'unsplash':
      params.api_key = {
        required: true,
        service: 'Unsplash',
        expected_key: 'UNSPLASH_ACCESS_KEY',
      };
      break;
    case 'image_album':
      params.api_key = {
        required: true,
        service: 'Immich',
        expected_key: 'IMMICH_KEY',
      };
      break;
    case 'comic':
      params.comics = COMIC_FEEDS.map((c) => c.name);
      break;
    case 'newspaper':
      params.newspapers = getNewspapers();
      params.unique_locations = getUniqueNewspaperLocations();
      break;
    case 'apod':
    case 'wpotd':
      params.style_settings = false;
      break;
    default:
      break;
  }

  return params;
}

function getTimeInTimezone(timezone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateObj: Date;
} {
  const now = new Date();
  let tz = timezone || 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(now);
  } catch {
    tz = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  return {
    year: getNum('year'),
    month: getNum('month'),
    day: getNum('day'),
    hour: getNum('hour') % 24,
    minute: getNum('minute'),
    second: getNum('second'),
    dateObj: now,
  };
}

function renderFrameSvg(
  width: number,
  height: number,
  frameStyle: string,
  strokeColor: string,
  margins: { top: number; bottom: number; left: number; right: number }
): string {
  const x = Math.max(12, margins.left);
  const y = Math.max(12, margins.top);
  const w = width - x - Math.max(12, margins.right);
  const h = height - y - Math.max(12, margins.bottom);

  switch (frameStyle) {
    case 'Rectangle':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="3" rx="4"/>`;
    case 'Top and Bottom':
      return `<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y}" stroke="${escapeXml(strokeColor)}" stroke-width="3"/>
              <line x1="${x}" y1="${y + h}" x2="${x + w}" y2="${y + h}" stroke="${escapeXml(strokeColor)}" stroke-width="3"/>`;
    case 'Corner': {
      const c = 28;
      return `
        <path d="M ${x} ${y + c} L ${x} ${y} L ${x + c} ${y}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="4"/>
        <path d="M ${x + w - c} ${y} L ${x + w} ${y} L ${x + w} ${y + c}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="4"/>
        <path d="M ${x} ${y + h - c} L ${x} ${y + h} L ${x + c} ${y + h}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="4"/>
        <path d="M ${x + w - c} ${y + h} L ${x + w} ${y + h} L ${x + w} ${y + h - c}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="4"/>
      `;
    }
    default:
      return '';
  }
}

function getStyleOptions(settings: Record<string, unknown>) {
  return {
    bgColor: String(settings.backgroundColor || '#ffffff'),
    textColor: String(settings.textColor || '#111111'),
    frameStyle: String(settings.selectedFrame || 'None'),
    margins: {
      top: Number(settings.topMargin || 20),
      bottom: Number(settings.bottomMargin || 20),
      left: Number(settings.leftMargin || 20),
      right: Number(settings.rightMargin || 20),
    },
  };
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!word) continue;
    if ((current + ' ' + word).trim().length <= maxChars) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      current = word.slice(0, maxChars);
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

// --- CLOCK PLUGIN ---
function getWordClockPositions(hour12: number, minute: number): Set<string> {
  const pos: Array<[number, number]> = [
    [0, 0], [0, 1], [0, 3], [0, 4], // IT IS
  ];
  const m = minute > 30 ? 60 - minute : minute;
  if (m >= 3) {
    const blocks: Array<Array<[number, number]>> = [
      [[2, 6], [2, 7], [2, 8], [2, 9]], // FIVE
      [[3, 5], [3, 6], [3, 7]], // TEN
      [[1, 0], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8]], // A QUARTER
      [[2, 0], [2, 1], [2, 2], [2, 3], [2, 4], [2, 5]], // TWENTY
      [[2, 0], [2, 1], [2, 2], [2, 3], [2, 4], [2, 5], [2, 6], [2, 7], [2, 8], [2, 9]], // TWENTYFIVE
      [[3, 0], [3, 1], [3, 2], [3, 3]], // HALF
    ];
    const idx = Math.max(0, Math.min(5, Math.round(5 * ((m - 3) / 25) - 0.4)));
    pos.push(...blocks[idx]);
  }
  if (minute >= 3 && minute < 33) {
    pos.push([4, 0], [4, 1], [4, 2], [4, 3]); // PAST
  } else if (minute >= 33 && minute <= 57) {
    pos.push([3, 9], [3, 10]); // TO
  }

  const hours: Array<Array<[number, number]>> = [
    [[5, 0], [5, 1], [5, 2]], // ONE
    [[6, 8], [6, 9], [6, 10]], // TWO
    [[5, 6], [5, 7], [5, 8], [5, 9], [5, 10]], // THREE
    [[6, 0], [6, 1], [6, 2], [6, 3]], // FOUR
    [[6, 4], [6, 5], [6, 6], [6, 7]], // FIVE
    [[5, 3], [5, 4], [5, 5]], // SIX
    [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4]], // SEVEN
    [[7, 0], [7, 1], [7, 2], [7, 3], [7, 4]], // EIGHT
    [[4, 7], [4, 8], [4, 9], [4, 10]], // NINE
    [[9, 0], [9, 1], [9, 2]], // TEN
    [[7, 5], [7, 6], [7, 7], [7, 8], [7, 9], [7, 10]], // ELEVEN
    [[8, 5], [8, 6], [8, 7], [8, 8], [8, 9], [8, 10]], // TWELVE
  ];
  const hIdx = minute > 33 ? hour12 % 12 : (hour12 + 11) % 12;
  pos.push(...hours[hIdx]);

  if (minute < 3 || minute > 57) {
    pos.push([9, 5], [9, 6], [9, 7], [9, 8], [9, 9], [9, 10]); // OCLOCK
  }

  return new Set(pos.map(([r, c]) => `${r},${c}`));
}

async function generateClockImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const [w, h] = store.getResolution();
  const face = String(settings.selectedClockFace || 'Gradient Clock');
  const primary = String(settings.primaryColor || '#db3246');
  const secondary = String(settings.secondaryColor || '#000000');
  const t = getTimeInTimezone(store.getConfig().timezone);
  const cx = w / 2;
  const cy = h / 2;
  const dim = Math.min(w, h);

  if (face === 'Digital Clock') {
    const hh = String(t.hour).padStart(2, '0');
    const mm = String(t.minute).padStart(2, '0');
    const fontSize = Math.round(w * 0.28);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <rect width="100%" height="100%" fill="${escapeXml(secondary)}"/>
      <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"
        font-family="monospace" font-weight="700" font-size="${fontSize}" fill="${escapeXml(primary)}" opacity="0.14">88:88</text>
      <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"
        font-family="monospace" font-weight="700" font-size="${fontSize}" fill="${escapeXml(primary)}">${hh}:${mm}</text>
    </svg>`;
    return svgToPng(svg, w, h);
  }

  if (face === 'Word Clock') {
    const grid = [
      'ITLISASAMPM',
      'ACQUARTERDC',
      'TWENTYFIVEX',
      'HALFSTENFTO',
      'PASTERUNINE',
      'ONESIXTHREE',
      'FOURFIVETWO',
      'EIGHTELEVEN',
      'SEVENTWELVE',
      'TENSEOCLOCK',
    ];
    const active = getWordClockPositions(t.hour % 12, t.minute);
    const padX = w > h ? 40 + (w - h) / 2 : 40;
    const padY = h > w ? 40 + (h - w) / 2 : 40;
    const gridSize = dim - 80;
    const fontSize = Math.round(dim * 0.055);
    const letters: string[] = [];

    grid.forEach((row, y) => {
      [...row].forEach((ch, x) => {
        const px = padX + (x * gridSize) / (row.length - 1);
        const py = padY + (y * gridSize) / (grid.length - 1);
        const isLit = active.has(`${y},${x}`);
        letters.push(
          `<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" text-anchor="middle" dominant-baseline="central"
            font-family="sans-serif" font-weight="${isLit ? '700' : '400'}" font-size="${fontSize}"
            fill="${escapeXml(secondary)}" opacity="${isLit ? '1' : '0.22'}">${ch}</text>`
        );
      });
    });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <rect width="100%" height="100%" fill="${escapeXml(primary)}"/>
      ${letters.join('\n')}
    </svg>`;
    return svgToPng(svg, w, h);
  }

  const minuteAngleDeg = (t.minute * 6 + t.second * 0.1) - 90;
  const hourAngleDeg = ((t.hour % 12) * 30 + t.minute * 0.5) - 90;
  const minRad = (minuteAngleDeg * Math.PI) / 180;
  const hrRad = (hourAngleDeg * Math.PI) / 180;

  if (face === 'Divided Clock') {
    const faceR = dim * 0.43;
    const marks: string[] = [];
    for (let deg = 0; deg < 360; deg += 30) {
      const r = (deg * Math.PI) / 180;
      const x1 = cx + (faceR - 36) * Math.cos(r);
      const y1 = cy + (faceR - 36) * Math.sin(r);
      const x2 = cx + (faceR - 14) * Math.cos(r);
      const y2 = cy + (faceR - 14) * Math.sin(r);
      marks.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${escapeXml(secondary)}" stroke-width="3" stroke-linecap="round"/>`
      );
    }
    const minLen = dim * 0.30;
    const hrLen = dim * 0.20;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <rect width="${w}" height="${h / 2}" fill="${escapeXml(primary)}"/>
      <rect y="${h / 2}" width="${w}" height="${h / 2}" fill="${escapeXml(secondary)}"/>
      <circle cx="${cx}" cy="${cy + 4}" r="${faceR + 3}" fill="rgba(0,0,0,0.18)"/>
      <circle cx="${cx}" cy="${cy}" r="${faceR}" fill="${escapeXml(primary)}" stroke="${escapeXml(secondary)}" stroke-width="${Math.round(dim * 0.03)}"/>
      ${marks.join('\n')}
      <line x1="${cx}" y1="${cy}" x2="${(cx + minLen * Math.cos(minRad)).toFixed(1)}" y2="${(cy + minLen * Math.sin(minRad)).toFixed(1)}" stroke="${escapeXml(secondary)}" stroke-width="${Math.max(4, Math.round(dim * 0.015))}" stroke-linecap="round"/>
      <line x1="${cx}" y1="${cy}" x2="${(cx + hrLen * Math.cos(hrRad)).toFixed(1)}" y2="${(cy + hrLen * Math.sin(hrRad)).toFixed(1)}" stroke="${escapeXml(secondary)}" stroke-width="${Math.max(5, Math.round(dim * 0.018))}" stroke-linecap="round"/>
      <circle cx="${cx}" cy="${cy}" r="${Math.round(dim * 0.022)}" fill="${escapeXml(primary)}" stroke="${escapeXml(secondary)}" stroke-width="4"/>
    </svg>`;
    return svgToPng(svg, w, h);
  }

  // Default: Gradient Clock
  const minLen = dim * 0.36;
  const hrLen = dim * 0.24;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${escapeXml(secondary)}"/>
        <stop offset="55%" stop-color="${escapeXml(primary)}" stop-opacity="0.85"/>
        <stop offset="100%" stop-color="${escapeXml(secondary)}"/>
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#bgGrad)"/>
    <circle cx="${cx}" cy="${cy}" r="${dim * 0.44}" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="2"/>
    <line x1="${cx}" y1="${cy}" x2="${(cx + minLen * Math.cos(minRad)).toFixed(1)}" y2="${(cy + minLen * Math.sin(minRad)).toFixed(1)}" stroke="#ffffff" stroke-width="14" stroke-linecap="round"/>
    <line x1="${cx}" y1="${cy}" x2="${(cx + minLen * Math.cos(minRad)).toFixed(1)}" y2="${(cy + minLen * Math.sin(minRad)).toFixed(1)}" stroke="${escapeXml(primary)}" stroke-width="9" stroke-linecap="round"/>
    <line x1="${cx}" y1="${cy}" x2="${(cx + hrLen * Math.cos(hrRad)).toFixed(1)}" y2="${(cy + hrLen * Math.sin(hrRad)).toFixed(1)}" stroke="#ffffff" stroke-width="16" stroke-linecap="round"/>
    <line x1="${cx}" y1="${cy}" x2="${(cx + hrLen * Math.cos(hrRad)).toFixed(1)}" y2="${(cy + hrLen * Math.sin(hrRad)).toFixed(1)}" stroke="${escapeXml(primary)}" stroke-width="10" stroke-linecap="round"/>
    <circle cx="${cx}" cy="${cy}" r="9" fill="${escapeXml(primary)}" stroke="#ffffff" stroke-width="3"/>
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- YEAR PROGRESS PLUGIN ---
async function generateYearProgressImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const t = getTimeInTimezone(store.getConfig().timezone);
  const startOfYear = new Date(Date.UTC(t.year, 0, 1));
  const startOfNext = new Date(Date.UTC(t.year + 1, 0, 1));
  const todayUtc = new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute));
  const totalMs = startOfNext.getTime() - startOfYear.getTime();
  const elapsedMs = todayUtc.getTime() - startOfYear.getTime();
  const percent = Math.max(0, Math.min(100, Math.round((elapsedMs / totalMs) * 100)));
  const daysLeft = Math.max(0, Math.round((startOfNext.getTime() - todayUtc.getTime()) / 86400000));

  const barW = Math.round(w * 0.72);
  const barH = Math.round(h * 0.1);
  const barX = Math.round((w - barW) / 2);
  const barY = Math.round(h * 0.56);
  const fillW = Math.round((barW * percent) / 100);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${h * 0.28}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.14)}" font-weight="700" fill="${escapeXml(textColor)}">${t.year}</text>
    <text x="${w / 2}" y="${h * 0.45}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.08)}" font-weight="600" fill="${escapeXml(textColor)}">${percent}% Complete</text>
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="10" fill="none" stroke="${escapeXml(textColor)}" stroke-width="4"/>
    <rect x="${barX + 4}" y="${barY + 4}" width="${Math.max(0, fillW - 8)}" height="${barH - 8}" rx="6" fill="${escapeXml(textColor)}"/>
    <text x="${w / 2}" y="${barY + barH + Math.round(h * 0.11)}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.055)}" fill="${escapeXml(textColor)}" opacity="0.8">${daysLeft} days left in ${t.year}</text>
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- COUNTDOWN PLUGIN ---
async function generateCountdownImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const dateStr = String(settings.date || '').trim();
  if (!dateStr) throw new Error('Date is required.');
  const title = String(settings.title || 'Countdown');
  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);

  const t = getTimeInTimezone(store.getConfig().timezone);
  const todayUtc = Date.UTC(t.year, t.month - 1, t.day);
  const [yy, mm, dd] = dateStr.split('-').map(Number);
  const targetUtc = Date.UTC(yy, mm - 1, dd);
  if (Number.isNaN(targetUtc)) throw new Error('Invalid date format.');

  const diffDays = Math.round((targetUtc - todayUtc) / 86400000);
  const label = diffDays >= 0 ? 'Days Left' : 'Days Passed';
  const formattedDate = new Date(targetUtc).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${h * 0.22}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.08)}" font-weight="600" fill="${escapeXml(textColor)}">${escapeXml(title)}</text>
    <text x="${w / 2}" y="${h * 0.56}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.30)}" font-weight="700" fill="${escapeXml(textColor)}">${Math.abs(diffDays)}</text>
    <text x="${w / 2}" y="${h * 0.74}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.07)}" font-weight="600" fill="${escapeXml(textColor)}">${label}</text>
    <text x="${w / 2}" y="${h * 0.85}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.045)}" fill="${escapeXml(textColor)}" opacity="0.7">${escapeXml(formattedDate)}</text>
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- TODO LIST PLUGIN ---
async function generateTodoListImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const title = String(settings.title || 'To-Do List');
  const listStyle = String(settings.listStyle || 'disc');

  const rawTitles = settings['list-title[]'];
  const rawLists = settings['list[]'];
  const titles = Array.isArray(rawTitles) ? rawTitles.map(String) : rawTitles ? [String(rawTitles)] : [];
  const lists = Array.isArray(rawLists) ? rawLists.map(String) : rawLists ? [String(rawLists)] : [];

  const bullet = listStyle === 'checkbox' ? '☐' : listStyle === 'decimal' ? '#' : '•';
  const sections = titles.map((t, i) => ({
    title: t,
    items: (lists[i] || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  }));

  const colCount = Math.max(1, Math.min(3, sections.length || 1));
  const innerW = w - margins.left - margins.right - 40;
  const colW = innerW / colCount;
  const startX = margins.left + 20;
  let contentSvg = '';

  sections.slice(0, 3).forEach((sec, colIdx) => {
    const x = startX + colIdx * colW;
    let y = margins.top + 95;
    if (sec.title) {
      contentSvg += `<text x="${x}" y="${y}" font-family="sans-serif" font-size="22" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(sec.title)}</text>`;
      y += 32;
    }
    sec.items.slice(0, 12).forEach((item, idx) => {
      const prefix = bullet === '#' ? `${idx + 1}.` : bullet;
      contentSvg += `<text x="${x + 8}" y="${y}" font-family="sans-serif" font-size="18" fill="${escapeXml(textColor)}">${escapeXml(`${prefix} ${item.slice(0, 42)}`)}</text>`;
      y += 28;
    });
  });

  if (sections.length === 0) {
    contentSvg = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="sans-serif" font-size="22" fill="${escapeXml(textColor)}" opacity="0.6">No list items added yet</text>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${margins.top + 48}" text-anchor="middle" font-family="sans-serif" font-size="32" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(title)}</text>
    ${contentSvg}
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- IMAGE UPLOAD / IMAGE URL / APOD / WPOTD ---
async function formatPhotoBuffer(
  imgBuffer: Buffer,
  dimensions: [number, number],
  padImage: boolean,
  bgOption = 'blur',
  bgColor = '#ffffff'
): Promise<Buffer> {
  const [w, h] = dimensions;
  if (!padImage) {
    return sharp(imgBuffer).rotate().resize(w, h, { fit: 'cover' }).png().toBuffer();
  }

  const foreground = await sharp(imgBuffer)
    .rotate()
    .resize(w, h, { fit: 'inside' })
    .toBuffer();

  if (bgOption === 'blur') {
    const background = await sharp(imgBuffer)
      .rotate()
      .resize(w, h, { fit: 'cover' })
      .blur(20)
      .toBuffer();
    return sharp(background)
      .composite([{ input: foreground, gravity: 'center' }])
      .png()
      .toBuffer();
  }

  return sharp(imgBuffer)
    .rotate()
    .resize(w, h, { fit: 'contain', background: bgColor })
    .png()
    .toBuffer();
}

async function generateImageUploadImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const rawFiles = settings['imageFiles[]'];
  const files = Array.isArray(rawFiles) ? rawFiles.map(String) : rawFiles ? [String(rawFiles)] : [];
  if (files.length === 0) throw new Error('No images provided.');

  let index = Number(settings.image_index || 0);
  if (index >= files.length) index = 0;
  if (settings.randomize === 'true') {
    index = Math.floor(Math.random() * files.length);
  } else {
    settings.image_index = (index + 1) % files.length;
  }

  const filePath = files[index];
  if (!fs.existsSync(filePath)) throw new Error('Uploaded image file not found.');
  const buf = fs.readFileSync(filePath);
  return formatPhotoBuffer(
    buf,
    store.getResolution(),
    settings.padImage === 'true',
    String(settings.backgroundOption || 'blur'),
    String(settings.backgroundColor || '#ffffff')
  );
}

async function generateImageUrlImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const url = String(settings.url || '').trim();
  if (!url) throw new Error('URL is required.');
  const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error(`Failed to fetch image from URL (HTTP ${resp.status}).`);
  const buf = Buffer.from(await resp.arrayBuffer());
  return formatPhotoBuffer(buf, store.getResolution(), settings.padImage === 'true');
}

async function generateApodImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  let apodDate: string | null = null;
  if (settings.randomizeApod === 'true') {
    const start = new Date('2015-01-01').getTime();
    const end = Date.now();
    const rnd = new Date(start + Math.random() * (end - start));
    apodDate = `${String(rnd.getUTCFullYear()).slice(-2)}${String(rnd.getUTCMonth() + 1).padStart(2, '0')}${String(rnd.getUTCDate()).padStart(2, '0')}`;
  } else if (settings.customDate) {
    const [y, m, d] = String(settings.customDate).split('-');
    apodDate = `${y.slice(-2)}${m}${d}`;
  }

  const url = apodDate
    ? `https://science.nasa.gov/wp-json/wp/v2/apod-basic/${apodDate}`
    : 'https://science.nasa.gov/wp-json/wp/v2/apod-basic?per_page=1';
  const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error('Failed to retrieve NASA APOD.');
  const raw = (await resp.json()) as Record<string, unknown> | Array<Record<string, unknown>>;
  const data = Array.isArray(raw) ? raw[0] : raw;
  if (!data || data.media_type !== 'image') throw new Error('APOD is not an image today.');
  const imgUrl = String(data.hdurl || data.url || '');
  if (!imgUrl) throw new Error('APOD image URL missing.');
  const imgResp = await fetch(imgUrl, { signal: AbortSignal.timeout(30000) });
  if (!imgResp.ok) throw new Error('Failed to download APOD image.');
  return formatPhotoBuffer(Buffer.from(await imgResp.arrayBuffer()), store.getResolution(), false);
}

async function generateWpotdImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  let targetDate = new Date();
  if (settings.randomizeWpotd === 'true') {
    const start = new Date('2015-01-01').getTime();
    targetDate = new Date(start + Math.random() * (Date.now() - start));
  } else if (settings.customDate) {
    targetDate = new Date(String(settings.customDate));
  }
  const isoDate = targetDate.toISOString().slice(0, 10);
  const headers = { 'User-Agent': 'InkyPi/1.0 (https://github.com/fatihak/InkyPi/)' };
  const potdTitle = `Template:Potd/${isoDate}`;
  const apiUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=images&titles=${encodeURIComponent(potdTitle)}`;
  const r1 = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(15000) });
  if (!r1.ok) throw new Error('Failed to fetch Wikipedia POTD metadata.');
  const d1 = (await r1.json()) as { query?: { pages?: Array<{ images?: Array<{ title: string }> }> } };
  const fileName = d1.query?.pages?.[0]?.images?.[0]?.title;
  if (!fileName) throw new Error(`No Wikipedia POTD image found for ${isoDate}.`);

  const infoUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url&titles=${encodeURIComponent(fileName)}`;
  const r2 = await fetch(infoUrl, { headers, signal: AbortSignal.timeout(15000) });
  if (!r2.ok) throw new Error('Failed to fetch Wikipedia POTD image URL.');
  const d2 = (await r2.json()) as { query?: { pages?: Array<{ imageinfo?: Array<{ url: string }> }> } };
  const imgUrl = d2.query?.pages?.[0]?.imageinfo?.[0]?.url;
  if (!imgUrl) throw new Error('Wikipedia POTD image URL not found.');

  const r3 = await fetch(imgUrl, { headers, signal: AbortSignal.timeout(20000) });
  if (!r3.ok) throw new Error('Failed to download Wikipedia POTD image.');
  return formatPhotoBuffer(
    Buffer.from(await r3.arrayBuffer()),
    store.getResolution(),
    settings.shrinkToFitWpotd === 'true'
  );
}

// --- WEATHER PLUGIN ---
function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear Sky';
  if (code <= 2) return 'Partly Cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain Showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Fair';
}

async function generateWeatherImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const lat = Number(String(settings.latitude || '').trim());
  const lon = Number(String(settings.longitude || '').trim());
  if (Number.isNaN(lat) || Number.isNaN(lon) || !settings.latitude || !settings.longitude) {
    throw new Error('Latitude and Longitude are required.');
  }
  const units = String(settings.units || 'imperial');
  const provider = String(settings.weatherProvider || 'OpenWeatherMap');
  const title = String(settings.customTitle || `${lat.toFixed(2)}, ${lon.toFixed(2)}`);
  const tempSymbol = units === 'metric' ? '°C' : units === 'standard' ? 'K' : '°F';
  const speedSymbol = units === 'imperial' ? 'mph' : 'm/s';

  let currentTemp = 0;
  let feelsLike = 0;
  let condition = 'Clear';
  let wind = 0;
  let humidity = 0;
  let forecast: Array<{ day: string; high: number; low: number }> = [];

  if (provider === 'OpenWeatherMap') {
    const apiKey = store.getEnvKey('OPEN_WEATHER_MAP_SECRET');
    if (!apiKey) throw new Error('Open Weather Map API Key not configured.');
    const url = `https://api.openweathermap.org/data/3.0/onecall?lat=${lat}&lon=${lon}&units=${units}&exclude=minutely&appid=${apiKey}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error('Failed to retrieve OpenWeatherMap data.');
    const data = (await resp.json()) as {
      current: { temp: number; feels_like: number; humidity: number; wind_speed: number; weather?: Array<{ description: string }> };
      daily?: Array<{ dt: number; temp: { max: number; min: number } }>;
    };
    currentTemp = Math.round(data.current.temp);
    feelsLike = Math.round(data.current.feels_like);
    condition = data.current.weather?.[0]?.description || 'Fair';
    wind = Math.round(data.current.wind_speed);
    humidity = Math.round(data.current.humidity);
    forecast = (data.daily || []).slice(0, 5).map((d) => ({
      day: new Date(d.dt * 1000).toLocaleDateString('en-US', { weekday: 'short' }),
      high: Math.round(d.temp.max),
      low: Math.round(d.temp.min),
    }));
  } else {
    const unitParams =
      units === 'imperial'
        ? 'temperature_unit=fahrenheit&wind_speed_unit=mph'
        : 'temperature_unit=celsius&wind_speed_unit=ms';
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=5&${unitParams}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error('Failed to retrieve Open-Meteo weather data.');
    const data = (await resp.json()) as {
      current: {
        temperature_2m: number;
        apparent_temperature: number;
        relative_humidity_2m: number;
        wind_speed_10m: number;
        weather_code: number;
      };
      daily: { time: string[]; temperature_2m_max: number[]; temperature_2m_min: number[] };
    };
    const kelvinOffset = units === 'standard' ? 273.15 : 0;
    currentTemp = Math.round(data.current.temperature_2m + kelvinOffset);
    feelsLike = Math.round(data.current.apparent_temperature + kelvinOffset);
    condition = weatherCodeLabel(data.current.weather_code);
    wind = Math.round(data.current.wind_speed_10m);
    humidity = Math.round(data.current.relative_humidity_2m);
    forecast = (data.daily.time || []).slice(0, 5).map((iso, i) => ({
      day: new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
      high: Math.round((data.daily.temperature_2m_max[i] ?? 0) + kelvinOffset),
      low: Math.round((data.daily.temperature_2m_min[i] ?? 0) + kelvinOffset),
    }));
  }

  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const dateLabel = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  const forecastCols = forecast
    .map((f, i) => {
      const colW = (w - 80) / Math.max(1, forecast.length);
      const x = 40 + colW * i + colW / 2;
      return `
        <text x="${x.toFixed(1)}" y="${h * 0.77}" text-anchor="middle" font-family="sans-serif" font-size="20" font-weight="600" fill="${escapeXml(textColor)}">${escapeXml(f.day)}</text>
        <text x="${x.toFixed(1)}" y="${h * 0.86}" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="700" fill="${escapeXml(textColor)}">${f.high}° / ${f.low}°</text>
      `;
    })
    .join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${h * 0.14}" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(title)}</text>
    <text x="${w / 2}" y="${h * 0.22}" text-anchor="middle" font-family="sans-serif" font-size="18" fill="${escapeXml(textColor)}" opacity="0.75">${escapeXml(dateLabel)}</text>
    <text x="${w * 0.34}" y="${h * 0.48}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(h * 0.24)}" font-weight="700" fill="${escapeXml(textColor)}">${currentTemp}${tempSymbol}</text>
    <text x="${w * 0.68}" y="${h * 0.38}" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="600" fill="${escapeXml(textColor)}">${escapeXml(condition)}</text>
    <text x="${w * 0.68}" y="${h * 0.46}" text-anchor="middle" font-family="sans-serif" font-size="19" fill="${escapeXml(textColor)}" opacity="0.8">Feels like ${feelsLike}${tempSymbol}</text>
    <text x="${w * 0.68}" y="${h * 0.54}" text-anchor="middle" font-family="sans-serif" font-size="19" fill="${escapeXml(textColor)}" opacity="0.8">Humidity ${humidity}% · Wind ${wind} ${speedSymbol}</text>
    <line x1="40" y1="${h * 0.66}" x2="${w - 40}" y2="${h * 0.66}" stroke="${escapeXml(textColor)}" stroke-opacity="0.25" stroke-width="2"/>
    ${forecastCols}
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- RSS PLUGIN ---
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function generateRssImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const feedUrl = String(settings.feedUrl || '').trim();
  if (!feedUrl) throw new Error('RSS Feed Url is required.');
  const resp = await fetch(feedUrl, {
    headers: { 'User-Agent': 'InkyPi/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) throw new Error(`Failed to fetch RSS feed (HTTP ${resp.status}).`);
  const xml = await resp.text();
  const itemMatches = [...xml.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)];
  const items = itemMatches.slice(0, 7).map((m) => {
    const block = m[1];
    const tMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return decodeHtmlEntities(tMatch ? tMatch[1] : 'Untitled');
  });

  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const title = String(settings.title || 'RSS Feed');

  let y = margins.top + 92;
  const rows = items
    .map((headline, idx) => {
      const lineY = y;
      y += 48;
      return `
        <text x="${margins.left + 24}" y="${lineY}" font-family="sans-serif" font-size="19" font-weight="600" fill="${escapeXml(textColor)}">${idx + 1}. ${escapeXml(headline.slice(0, 68))}</text>
        <line x1="${margins.left + 24}" y1="${lineY + 14}" x2="${w - margins.right - 24}" y2="${lineY + 14}" stroke="${escapeXml(textColor)}" stroke-opacity="0.15" stroke-width="1"/>
      `;
    })
    .join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${margins.top + 46}" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(title)}</text>
    ${rows || `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${escapeXml(textColor)}">No feed entries found</text>`}
  </svg>`;
  return svgToPng(svg, w, h);
}

// --- COMIC PLUGIN ---
async function generateComicImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const comicName = String(settings.comic || 'XKCD');
  const feedInfo = COMIC_FEEDS.find((c) => c.name === comicName) || COMIC_FEEDS[0];
  const resp = await fetch(feedInfo.feed, {
    headers: { 'User-Agent': 'InkyPi/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) throw new Error(`Failed to retrieve comic feed for ${comicName}.`);
  const xml = await resp.text();
  const imgMatch = xml.match(/<img[^>]+src=["']([^"']+)["']/i) || xml.match(/&lt;img[^&]+src=(?:&quot;|")([^&"]+)/i);
  if (!imgMatch) throw new Error(`Could not locate comic image in ${comicName} feed.`);
  const imgUrl = imgMatch[1].replace(/&amp;/g, '&');
  const imgResp = await fetch(imgUrl, { signal: AbortSignal.timeout(20000) });
  if (!imgResp.ok) throw new Error('Failed to download comic image.');
  return formatPhotoBuffer(Buffer.from(await imgResp.arrayBuffer()), store.getResolution(), true, 'solid', '#ffffff');
}

// --- NEWSPAPER PLUGIN ---
async function generateNewspaperImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const slug = String(settings.newspaperSlug || '').trim();
  if (!slug) throw new Error('Please select a newspaper.');
  const now = new Date();
  const day = now.getDate();
  const url = `https://cdn.freedomforum.org/dfp/jpg${day}/lg/${slug}.jpg`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error(`Front page not available today for ${settings.newspaperName || slug}.`);
  return formatPhotoBuffer(Buffer.from(await resp.arrayBuffer()), store.getResolution(), true, 'solid', '#ffffff');
}

// --- AI TEXT / AI IMAGE / GITHUB / UNSPLASH ---
async function generateAiTextImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const apiKey = store.getEnvKey('OPEN_AI_SECRET');
  if (!apiKey) throw new Error('OPEN AI API Key not configured.');
  const prompt = String(settings.textPrompt || '').trim();
  if (!prompt) throw new Error('Text Prompt is required.');
  const model = String(settings.textModel || 'gpt-4o-mini');
  const title = String(settings.title || '');

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'You are a concise assistant writing plain text for an e-ink display.' },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) throw new Error(`OpenAI API request failed (HTTP ${resp.status}).`);
  const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = json.choices?.[0]?.message?.content?.trim() || '';

  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const lines = wrapText(text, 56, 12);
  let y = margins.top + (title ? 105 : 70);
  const textLines = lines
    .map((line) => {
      const ly = y;
      y += 30;
      return `<text x="${w / 2}" y="${ly}" text-anchor="middle" font-family="sans-serif" font-size="21" fill="${escapeXml(textColor)}">${escapeXml(line)}</text>`;
    })
    .join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    ${title ? `<text x="${w / 2}" y="${margins.top + 52}" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(title)}</text>` : ''}
    ${textLines}
  </svg>`;
  return svgToPng(svg, w, h);
}

async function generateAiImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const apiKey = store.getEnvKey('OPEN_AI_SECRET');
  if (!apiKey) throw new Error('OPEN AI API Key not configured.');
  const prompt = String(settings.textPrompt || '').trim();
  if (!prompt) throw new Error('Text Prompt is required.');
  const model = String(settings.imageModel || 'dall-e-3');
  const resp = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024', response_format: 'b64_json' }),
    signal: AbortSignal.timeout(45000),
  });
  if (!resp.ok) throw new Error(`OpenAI Image API request failed (HTTP ${resp.status}).`);
  const json = (await resp.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
  const first = json.data?.[0];
  if (first?.b64_json) {
    return formatPhotoBuffer(Buffer.from(first.b64_json, 'base64'), store.getResolution(), settings.padImage === 'true');
  }
  if (first?.url) {
    const imgResp = await fetch(first.url, { signal: AbortSignal.timeout(20000) });
    return formatPhotoBuffer(Buffer.from(await imgResp.arrayBuffer()), store.getResolution(), settings.padImage === 'true');
  }
  throw new Error('No image returned from OpenAI.');
}

async function generateUnsplashImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const accessKey = store.getEnvKey('UNSPLASH_ACCESS_KEY');
  if (!accessKey) throw new Error("'Unsplash Access Key' not found.");
  const params = new URLSearchParams({ client_id: accessKey });
  if (settings.search_query) params.set('query', String(settings.search_query));
  if (settings.collections) params.set('collections', String(settings.collections));
  if (settings.orientation) params.set('orientation', String(settings.orientation));
  const resp = await fetch(`https://api.unsplash.com/photos/random?${params.toString()}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) throw new Error(`Unsplash API failed (HTTP ${resp.status}).`);
  const data = (await resp.json()) as { urls?: { regular?: string; full?: string } };
  const imgUrl = data.urls?.regular || data.urls?.full;
  if (!imgUrl) throw new Error('No photo URL returned by Unsplash.');
  const imgResp = await fetch(imgUrl, { signal: AbortSignal.timeout(20000) });
  return formatPhotoBuffer(Buffer.from(await imgResp.arrayBuffer()), store.getResolution(), false);
}

async function generateFallbackCard(
  pluginName: string,
  subtitle: string,
  store: DeviceStore,
  settings: Record<string, unknown>
): Promise<Buffer> {
  const [w, h] = store.getResolution();
  const { bgColor, textColor, frameStyle, margins } = getStyleOptions(settings);
  const lines = wrapText(subtitle, 52, 5);
  let y = h * 0.52;
  const subSvg = lines
    .map((line) => {
      const ly = y;
      y += 28;
      return `<text x="${w / 2}" y="${ly}" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${escapeXml(textColor)}" opacity="0.8">${escapeXml(line)}</text>`;
    })
    .join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(bgColor)}"/>
    ${renderFrameSvg(w, h, frameStyle, textColor, margins)}
    <text x="${w / 2}" y="${h * 0.36}" text-anchor="middle" font-family="sans-serif" font-size="34" font-weight="700" fill="${escapeXml(textColor)}">${escapeXml(pluginName)}</text>
    ${subSvg}
  </svg>`;
  return svgToPng(svg, w, h);
}

export async function generatePluginImage(
  pluginId: string,
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  addLog('INFO', `Generating image for plugin '${pluginId}'`);
  switch (pluginId) {
    case 'clock':
      return generateClockImage(settings, store);
    case 'year_progress':
      return generateYearProgressImage(settings, store);
    case 'countdown':
      return generateCountdownImage(settings, store);
    case 'todo_list':
      return generateTodoListImage(settings, store);
    case 'image_upload':
      return generateImageUploadImage(settings, store);
    case 'image_url':
      return generateImageUrlImage(settings, store);
    case 'weather':
      return generateWeatherImage(settings, store);
    case 'weather_clock':
      return generateWeatherClockImage(settings, store);
    case 'apod':
      return generateApodImage(settings, store);
    case 'wpotd':
      return generateWpotdImage(settings, store);
    case 'rss':
      return generateRssImage(settings, store);
    case 'comic':
      return generateComicImage(settings, store);
    case 'newspaper':
      return generateNewspaperImage(settings, store);
    case 'ai_text':
      return generateAiTextImage(settings, store);
    case 'ai_image':
      return generateAiImage(settings, store);
    case 'unsplash':
      return generateUnsplashImage(settings, store);
    case 'github': {
      const apiKey = store.getEnvKey('GITHUB_SECRET');
      if (!apiKey) throw new Error('GitHub API Key (GITHUB_SECRET) not configured.');
      const user = String(settings.githubUsername || 'octocat');
      return generateFallbackCard(
        `GitHub · ${user}`,
        `Configured for ${String(settings.githubType || 'contributions')} view.`,
        store,
        settings
      );
    }
    case 'calendar': {
      const urls = settings['calendarURLs[]'];
      const urlList = Array.isArray(urls) ? urls.map(String) : urls ? [String(urls)] : [];
      if (urlList.length === 0 || !urlList[0].trim()) {
        throw new Error('At least one calendar URL is required.');
      }
      return generateFallbackCard(
        'Calendar',
        `Synced ${urlList.length} calendar feed(s) · View: ${String(settings.viewMode || 'dayGridMonth')}`,
        store,
        settings
      );
    }
    case 'image_album': {
      const key = store.getEnvKey('IMMICH_KEY');
      if (!key) throw new Error('Immich API Key (IMMICH_KEY) not configured.');
      return generateFallbackCard('Image Album', `Provider: ${String(settings.albumProvider || 'Immich')}`, store, settings);
    }
    case 'image_folder':
      return generateFallbackCard(
        'Image Folder',
        `Folder path: ${String(settings.folder_path || '(not set)')} — local Pi filesystem folders are simulated in web preview.`,
        store,
        settings
      );
    case 'screenshot':
      return generateFallbackCard(
        'Web Screenshot',
        `Target URL: ${String(settings.url || '(not set)')} — headless Chromium capture is unavailable in Node.js preview container.`,
        store,
        settings
      );
    default:
      return generateFallbackCard(pluginId, 'Display updated.', store, settings);
  }
}
