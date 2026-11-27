import {
  applyDeviceImageSettings,
  compositePartialRegion,
  escapeXml,
  savePluginInstanceImageBuffer,
  svgToPng,
  writeCurrentDisplayImage,
} from './display.ts';
import type { DeviceStore, RefreshRegion } from './models.ts';
import { addLog, getPluginInstanceImageFilename } from './models.ts';

export interface HourlyPoint {
  timeIso: string;
  hourLabel: string;
  temp: number;
  precipProb: number;
  rainMm: number;
  weatherCode: number;
  isDay: boolean;
}

export interface DailyForecastItem {
  dateIso: string;
  dayLabel: string;
  high: number;
  low: number;
  weatherCode: number;
  moonPhase: number; // 0..1
}

export interface WeatherClockData {
  locationTitle: string;
  timezone: string;
  tempSymbol: string;
  speedSymbol: string;
  rainSymbol: string;
  currentTemp: number;
  feelsLike: number;
  todayHigh: number;
  todayLow: number;
  condition: string;
  weatherCode: number;
  isDay: boolean;
  humidity: number;
  windSpeed: number;
  windDirDeg: number;
  pressureHpa: number;
  uvIndex: number;
  sunrise: string;
  sunset: string;
  hourly: HourlyPoint[];
  daily: DailyForecastItem[];
  fetchedAtIso: string;
}

interface StyleOptions {
  bgColor: string;
  textColor: string;
  frameStyle: string;
  margins: { top: number; bottom: number; left: number; right: number };
}

interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WeatherClockLayout {
  width: number;
  height: number;
  isVertical: boolean;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  headerRect: LayoutRect;
  weatherRect: LayoutRect;
  sidePanelRect: LayoutRect;
  clockRegion: RefreshRegion;
  graphRect: LayoutRect | null;
  forecastRect: LayoutRect | null;
}

function isTruthy(val: unknown, defaultVal = false): boolean {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'on' || s === 'yes';
}

function getStyleOptions(settings: Record<string, unknown>): StyleOptions {
  return {
    bgColor: String(settings.backgroundColor || '#ffffff'),
    textColor: String(settings.textColor || '#111111'),
    frameStyle: String(settings.selectedFrame || 'None'),
    margins: {
      top: Number(settings.topMargin ?? 20) || 20,
      bottom: Number(settings.bottomMargin ?? 20) || 20,
      left: Number(settings.leftMargin ?? 20) || 20,
      right: Number(settings.rightMargin ?? 20) || 20,
    },
  };
}

function renderFrameSvg(
  width: number,
  height: number,
  frameStyle: string,
  strokeColor: string,
  margins: { top: number; bottom: number; left: number; right: number }
): string {
  const x = Math.max(10, margins.left - 4);
  const y = Math.max(10, margins.top - 4);
  const w = width - x - Math.max(10, margins.right - 4);
  const h = height - y - Math.max(10, margins.bottom - 4);

  switch (frameStyle) {
    case 'Rectangle':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="2.5" rx="6"/>`;
    case 'Top and Bottom':
      return `<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y}" stroke="${escapeXml(strokeColor)}" stroke-width="2.5"/>
              <line x1="${x}" y1="${y + h}" x2="${x + w}" y2="${y + h}" stroke="${escapeXml(strokeColor)}" stroke-width="2.5"/>`;
    case 'Corner': {
      const c = 26;
      return `
        <path d="M ${x} ${y + c} L ${x} ${y} L ${x + c} ${y}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="3.5"/>
        <path d="M ${x + w - c} ${y} L ${x + w} ${y} L ${x + w} ${y + c}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="3.5"/>
        <path d="M ${x} ${y + h - c} L ${x} ${y + h} L ${x + c} ${y + h}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="3.5"/>
        <path d="M ${x + w - c} ${y + h} L ${x + w} ${y + h} L ${x + w} ${y + h - c}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="3.5"/>
      `;
    }
    default:
      return '';
  }
}

function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear Sky';
  if (code === 1) return 'Mainly Clear';
  if (code === 2) return 'Partly Cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code === 56 || code === 57) return 'Freezing Drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code === 66 || code === 67) return 'Freezing Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain Showers';
  if (code >= 85 && code <= 86) return 'Snow Showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Fair';
}

function owmIdToWmoCode(id: number): number {
  if (id >= 200 && id < 300) return 95;
  if (id >= 300 && id < 400) return 53;
  if (id >= 500 && id < 510) return 63;
  if (id === 511) return 66;
  if (id >= 520 && id < 600) return 80;
  if (id >= 600 && id < 700) return 73;
  if (id >= 700 && id < 800) return 45;
  if (id === 800) return 0;
  if (id === 801) return 1;
  if (id === 802) return 2;
  return 3;
}

function compassDirection(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function computeMoonPhase(date: Date): number {
  // Synodic month calculation relative to known new moon (2000-01-06 18:14 UTC)
  const synodicMonth = 29.53058867;
  const knownNewMoonMs = Date.UTC(2000, 0, 6, 18, 14, 0);
  const diffDays = (date.getTime() - knownNewMoonMs) / 86400000;
  const phase = ((diffDays % synodicMonth) + synodicMonth) % synodicMonth;
  return phase / synodicMonth;
}

function resolveTimezone(preferredTz: string | undefined, fallbackTz: string): string {
  const candidates = [preferredTz, fallbackTz, 'UTC'].filter(Boolean) as string[];
  for (const tz of candidates) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
      return tz;
    } catch {
      // try next
    }
  }
  return 'UTC';
}

function getTimePartsInTimezone(timezone: string, date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayShort: string;
  monthShort: string;
} {
  const tz = resolveTimezone(timezone, 'UTC');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const weekdayShort = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
  const monthShort = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short' }).format(date);
  return {
    year: getNum('year'),
    month: getNum('month'),
    day: getNum('day'),
    hour: getNum('hour') % 24,
    minute: getNum('minute'),
    second: getNum('second'),
    weekdayShort,
    monthShort,
  };
}

function formatClockString(hour24: number, minute: number, timeFormat: '12h' | '24h'): { main: string; suffix: string } {
  const mm = String(minute).padStart(2, '0');
  if (timeFormat === '24h') {
    return { main: `${String(hour24).padStart(2, '0')}:${mm}`, suffix: '' };
  }
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 || 12;
  return { main: `${h12}:${mm}`, suffix };
}

function formatTimeFromIso(isoOrUnix: string | number, timezone: string, timeFormat: '12h' | '24h'): string {
  try {
    if (typeof isoOrUnix === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(isoOrUnix) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(isoOrUnix)) {
      // Open-Meteo local ISO timestamp e.g. "2025-05-01T06:42"
      const [hStr, mStr] = isoOrUnix.slice(11, 16).split(':');
      const h = Number(hStr);
      const m = Number(mStr);
      const formatted = formatClockString(h, m, timeFormat);
      return formatted.suffix ? `${formatted.main} ${formatted.suffix}` : formatted.main;
    }
    const d = typeof isoOrUnix === 'number' ? new Date(isoOrUnix * 1000) : new Date(isoOrUnix);
    if (Number.isNaN(d.getTime())) return '--:--';
    const t = getTimePartsInTimezone(timezone, d);
    const formatted = formatClockString(t.hour, t.minute, timeFormat);
    return formatted.suffix ? `${formatted.main} ${formatted.suffix}` : formatted.main;
  } catch {
    return '--:--';
  }
}

function formatHourAxisLabel(hour24: number, timeFormat: '12h' | '24h'): string {
  if (timeFormat === '24h') {
    return `${String(hour24).padStart(2, '0')}h`;
  }
  const suffix = hour24 >= 12 ? 'p' : 'a';
  const h12 = hour24 % 12 || 12;
  return `${h12}${suffix}`;
}

export async function fetchWeatherClockData(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<WeatherClockData> {
  const latStr = String(settings.latitude ?? '').trim();
  const lonStr = String(settings.longitude ?? '').trim();
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (!latStr || !lonStr || !Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new Error('Valid Latitude and Longitude are required.');
  }

  const units = String(settings.units || 'metric');
  const provider = String(settings.weatherProvider || 'OpenMeteo');
  const tempSymbol = units === 'metric' ? '°C' : units === 'standard' ? 'K' : '°F';
  const speedSymbol = units === 'imperial' ? 'mph' : 'm/s';
  const rainSymbol = units === 'imperial' ? 'in' : 'mm';
  const timeFormat = store.getConfig().time_format;
  const deviceTz = store.getConfig().timezone || 'UTC';
  const tzPref = String(settings.weatherTimeZone || 'locationTimeZone');
  const titleSelection = String(settings.titleSelection || 'custom');
  const customTitle = String(settings.customTitle || '').trim();

  if (provider === 'OpenWeatherMap') {
    const apiKey = store.getEnvKey('OPEN_WEATHER_MAP_SECRET');
    if (!apiKey) {
      throw new Error('OpenWeatherMap API Key (OPEN_WEATHER_MAP_SECRET) not configured.');
    }

    const url = `https://api.openweathermap.org/data/3.0/onecall?lat=${lat}&lon=${lon}&units=${units}&exclude=minutely,alerts&appid=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) {
      throw new Error(`Failed to retrieve OpenWeatherMap data (HTTP ${resp.status}).`);
    }

    const data = (await resp.json()) as {
      timezone?: string;
      current: {
        dt: number;
        sunrise?: number;
        sunset?: number;
        temp: number;
        feels_like: number;
        pressure: number;
        humidity: number;
        uvi?: number;
        wind_speed: number;
        wind_deg?: number;
        weather?: Array<{ id: number; description: string; icon?: string }>;
      };
      hourly?: Array<{
        dt: number;
        temp: number;
        pop?: number;
        rain?: { '1h'?: number };
        weather?: Array<{ id: number; icon?: string }>;
      }>;
      daily?: Array<{
        dt: number;
        temp: { max: number; min: number };
        moon_phase?: number;
        weather?: Array<{ id: number }>;
      }>;
    };

    let resolvedTitle = customTitle || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
    if (titleSelection === 'location') {
      try {
        const geoResp = await fetch(
          `https://api.openweathermap.org/geo/1.0/reverse?lat=${lat}&lon=${lon}&limit=1&appid=${encodeURIComponent(apiKey)}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (geoResp.ok) {
          const geo = (await geoResp.json()) as Array<{ name?: string; state?: string; country?: string }>;
          if (geo[0]?.name) {
            resolvedTitle = geo[0].state ? `${geo[0].name}, ${geo[0].state}` : geo[0].name;
          }
        }
      } catch {
        // Fallback silently to coords/custom title
      }
    }

    const activeTz = tzPref === 'localTimeZone' ? deviceTz : resolveTimezone(data.timezone, deviceTz);
    const curWmo = owmIdToWmoCode(data.current.weather?.[0]?.id ?? 800);
    const curIcon = data.current.weather?.[0]?.icon || '01d';
    const rawDesc = data.current.weather?.[0]?.description || weatherCodeLabel(curWmo);
    const condition = rawDesc.replace(/\b\w/g, (c) => c.toUpperCase());

    const hourly: HourlyPoint[] = (data.hourly || []).slice(0, 24).map((pt) => {
      const t = getTimePartsInTimezone(activeTz, new Date(pt.dt * 1000));
      const rainMm = pt.rain?.['1h'] ?? 0;
      return {
        timeIso: new Date(pt.dt * 1000).toISOString(),
        hourLabel: formatHourAxisLabel(t.hour, timeFormat),
        temp: Math.round(pt.temp),
        precipProb: Math.round((pt.pop ?? 0) * 100),
        rainMm: units === 'imperial' ? Number((rainMm / 25.4).toFixed(2)) : Number(rainMm.toFixed(1)),
        weatherCode: owmIdToWmoCode(pt.weather?.[0]?.id ?? 800),
        isDay: !(pt.weather?.[0]?.icon || 'd').endsWith('n'),
      };
    });

    const daily: DailyForecastItem[] = (data.daily || []).slice(0, 7).map((d) => {
      const dt = new Date(d.dt * 1000);
      const dayLabel = new Intl.DateTimeFormat('en-US', { timeZone: activeTz, weekday: 'short' }).format(dt);
      return {
        dateIso: dt.toISOString().slice(0, 10),
        dayLabel,
        high: Math.round(d.temp.max),
        low: Math.round(d.temp.min),
        weatherCode: owmIdToWmoCode(d.weather?.[0]?.id ?? 800),
        moonPhase: typeof d.moon_phase === 'number' ? d.moon_phase : computeMoonPhase(dt),
      };
    });

    return {
      locationTitle: resolvedTitle,
      timezone: activeTz,
      tempSymbol,
      speedSymbol,
      rainSymbol,
      currentTemp: Math.round(data.current.temp),
      feelsLike: Math.round(data.current.feels_like),
      todayHigh: daily[0]?.high ?? Math.round(data.current.temp),
      todayLow: daily[0]?.low ?? Math.round(data.current.temp),
      condition,
      weatherCode: curWmo,
      isDay: !curIcon.endsWith('n'),
      humidity: Math.round(data.current.humidity),
      windSpeed: Math.round(data.current.wind_speed),
      windDirDeg: data.current.wind_deg ?? 0,
      pressureHpa: Math.round(data.current.pressure),
      uvIndex: Number((data.current.uvi ?? 0).toFixed(1)),
      sunrise: data.current.sunrise ? formatTimeFromIso(data.current.sunrise, activeTz, timeFormat) : '--:--',
      sunset: data.current.sunset ? formatTimeFromIso(data.current.sunset, activeTz, timeFormat) : '--:--',
      hourly,
      daily,
      fetchedAtIso: new Date().toISOString(),
    };
  }

  // Open-Meteo (default, no API key required)
  const unitParams =
    units === 'imperial'
      ? 'temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch'
      : 'temperature_unit=celsius&wind_speed_unit=ms&precipitation_unit=mm';
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,surface_pressure,wind_speed_10m,wind_direction_10m` +
    `&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,is_day` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max` +
    `&timezone=auto&forecast_days=7&${unitParams}`;

  const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) {
    throw new Error(`Failed to retrieve Open-Meteo weather data (HTTP ${resp.status}).`);
  }

  const data = (await resp.json()) as {
    timezone?: string;
    current: {
      time: string;
      temperature_2m: number;
      apparent_temperature: number;
      relative_humidity_2m: number;
      is_day: number;
      weather_code: number;
      surface_pressure: number;
      wind_speed_10m: number;
      wind_direction_10m: number;
    };
    hourly: {
      time: string[];
      temperature_2m: number[];
      precipitation_probability?: number[];
      precipitation?: number[];
      weather_code: number[];
      is_day?: number[];
    };
    daily: {
      time: string[];
      weather_code: number[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      sunrise: string[];
      sunset: string[];
      uv_index_max?: number[];
    };
  };

  const activeTz = tzPref === 'localTimeZone' ? deviceTz : resolveTimezone(data.timezone, deviceTz);
  const kelvinOffset = units === 'standard' ? 273.15 : 0;

  // Find starting hourly index closest to current time string
  const currentPrefix = data.current.time.slice(0, 13);
  let startIdx = data.hourly.time.findIndex((t) => t.slice(0, 13) >= currentPrefix);
  if (startIdx < 0) startIdx = 0;

  const hourly: HourlyPoint[] = [];
  for (let i = startIdx; i < Math.min(data.hourly.time.length, startIdx + 24); i++) {
    const iso = data.hourly.time[i];
    const hourNum = Number(iso.slice(11, 13)) || 0;
    hourly.push({
      timeIso: iso,
      hourLabel: formatHourAxisLabel(hourNum, timeFormat),
      temp: Math.round((data.hourly.temperature_2m[i] ?? 0) + kelvinOffset),
      precipProb: Math.round(data.hourly.precipitation_probability?.[i] ?? 0),
      rainMm: Number((data.hourly.precipitation?.[i] ?? 0).toFixed(units === 'imperial' ? 2 : 1)),
      weatherCode: data.hourly.weather_code[i] ?? 0,
      isDay: (data.hourly.is_day?.[i] ?? 1) === 1,
    });
  }

  const daily: DailyForecastItem[] = (data.daily.time || []).slice(0, 7).map((iso, i) => {
    const dt = new Date(`${iso}T12:00:00Z`);
    const dayLabel = dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    return {
      dateIso: iso,
      dayLabel,
      high: Math.round((data.daily.temperature_2m_max[i] ?? 0) + kelvinOffset),
      low: Math.round((data.daily.temperature_2m_min[i] ?? 0) + kelvinOffset),
      weatherCode: data.daily.weather_code[i] ?? 0,
      moonPhase: computeMoonPhase(dt),
    };
  });

  const resolvedTitle = customTitle || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;

  return {
    locationTitle: resolvedTitle,
    timezone: activeTz,
    tempSymbol,
    speedSymbol,
    rainSymbol,
    currentTemp: Math.round(data.current.temperature_2m + kelvinOffset),
    feelsLike: Math.round(data.current.apparent_temperature + kelvinOffset),
    todayHigh: daily[0]?.high ?? Math.round(data.current.temperature_2m + kelvinOffset),
    todayLow: daily[0]?.low ?? Math.round(data.current.temperature_2m + kelvinOffset),
    condition: weatherCodeLabel(data.current.weather_code),
    weatherCode: data.current.weather_code,
    isDay: data.current.is_day === 1,
    humidity: Math.round(data.current.relative_humidity_2m),
    windSpeed: Math.round(data.current.wind_speed_10m),
    windDirDeg: Math.round(data.current.wind_direction_10m ?? 0),
    pressureHpa: Math.round(data.current.surface_pressure ?? 1013),
    uvIndex: Number((data.daily.uv_index_max?.[0] ?? 0).toFixed(1)),
    sunrise: data.daily.sunrise?.[0] ? formatTimeFromIso(data.daily.sunrise[0], activeTz, timeFormat) : '--:--',
    sunset: data.daily.sunset?.[0] ? formatTimeFromIso(data.daily.sunset[0], activeTz, timeFormat) : '--:--',
    hourly,
    daily,
    fetchedAtIso: new Date().toISOString(),
  };
}

// ==================== CRISP VECTOR WEATHER & MOON ICONS ====================

function renderWeatherIconSvg(
  code: number,
  isDay: boolean,
  cx: number,
  cy: number,
  size: number,
  strokeColor: string,
  bgColor: string
): string {
  const s = size / 64;
  const sw = Math.max(2, 2.8 / Math.sqrt(s));
  const col = escapeXml(strokeColor);
  const bg = escapeXml(bgColor);

  const sunGroup = `
    <circle cx="0" cy="0" r="11" fill="none" stroke="${col}" stroke-width="${sw}"/>
    <g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">
      <line x1="0" y1="-21" x2="0" y2="-16"/>
      <line x1="0" y1="16" x2="0" y2="21"/>
      <line x1="-21" y1="0" x2="-16" y2="0"/>
      <line x1="16" y1="0" x2="21" y2="0"/>
      <line x1="-15" y1="-15" x2="-11.5" y2="-11.5"/>
      <line x1="11.5" y1="11.5" x2="15" y2="15"/>
      <line x1="15" y1="-15" x2="11.5" y2="-11.5"/>
      <line x1="-11.5" y1="11.5" x2="-15" y2="15"/>
    </g>`;

  const moonGroup = `
    <path d="M 8 -14 A 15 15 0 1 0 15 8 A 11.5 11.5 0 1 1 8 -14 Z" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>`;

  const cloudPath = `M -15 11 H 15 A 9 9 0 0 0 16 -6.5 A 13 13 0 0 0 -8.5 -9.5 A 10 10 0 0 0 -15 11 Z`;

  let body = '';
  if (code === 0 || code === 1) {
    body = isDay ? sunGroup : moonGroup;
  } else if (code === 2) {
    body = `
      <g transform="translate(-10,-9) scale(0.72)">${isDay ? sunGroup : moonGroup}</g>
      <path d="${cloudPath}" transform="translate(3,5)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (code === 3) {
    body = `
      <path d="${cloudPath}" transform="translate(-5,-5) scale(0.82)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round" opacity="0.6"/>
      <path d="${cloudPath}" transform="translate(3,5)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (code === 45 || code === 48) {
    body = `
      <path d="${cloudPath}" transform="translate(0,-6) scale(0.88)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>
      <g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">
        <line x1="-18" y1="12" x2="18" y2="12"/>
        <line x1="-14" y1="19" x2="14" y2="19"/>
      </g>`;
  } else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    body = `
      <path d="${cloudPath}" transform="translate(0,-7) scale(0.92)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>
      <g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">
        <line x1="-10" y1="10" x2="-13" y2="19"/>
        <line x1="0" y1="10" x2="-3" y2="19"/>
        <line x1="10" y1="10" x2="7" y2="19"/>
      </g>`;
  } else if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) {
    body = `
      <path d="${cloudPath}" transform="translate(0,-7) scale(0.92)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>
      <g fill="${col}">
        <circle cx="-10" cy="14" r="2.6"/>
        <circle cx="0" cy="18" r="2.6"/>
        <circle cx="10" cy="14" r="2.6"/>
      </g>`;
  } else if (code >= 95) {
    body = `
      <path d="${cloudPath}" transform="translate(0,-8) scale(0.92)" fill="${bg}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>
      <polyline points="2,6 -5,16 1,16 -3,25" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
  } else {
    body = isDay ? sunGroup : moonGroup;
  }

  return `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) scale(${s.toFixed(3)})">${body}</g>`;
}

function renderMoonIconSvg(phase: number, cx: number, cy: number, r: number, strokeColor: string, bgColor: string): string {
  const col = escapeXml(strokeColor);
  const bg = escapeXml(bgColor);
  const p = ((phase % 1) + 1) % 1;
  // Simple crisp lunar disk representation
  const clipId = `moon_${Math.round(cx)}_${Math.round(cy)}`;
  const offset = (p <= 0.5 ? 1 - p * 4 : (p - 0.5) * 4 - 1) * r * 1.9;
  const darkFill = p < 0.05 || p > 0.95 ? col : bg;
  if (p > 0.45 && p < 0.55) {
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${bg}" stroke="${col}" stroke-width="1.5"/>`;
  }
  if (p < 0.05 || p > 0.95) {
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${darkFill}" stroke="${col}" stroke-width="1.5"/>`;
  }
  return `
    <defs><clipPath id="${clipId}"><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}"/></clipPath></defs>
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${col}"/>
    <circle cx="${(cx + offset).toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${bg}" clip-path="url(#${clipId})"/>
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="none" stroke="${col}" stroke-width="1.4"/>
  `;
}

// ==================== LAYOUT GEOMETRY ====================

function computeWeatherClockLayout(
  width: number,
  height: number,
  style: StyleOptions,
  showGraph: boolean,
  showForecast: boolean
): WeatherClockLayout {
  const isVertical = height > width;
  const padL = Math.max(18, style.margins.left + 8);
  const padR = Math.max(18, style.margins.right + 8);
  const padT = Math.max(14, style.margins.top + 4);
  const padB = Math.max(14, style.margins.bottom + 4);
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const headerH = Math.round(innerH * (isVertical ? 0.075 : 0.115));
  const headerRect: LayoutRect = { x: padL, y: padT, width: innerW, height: headerH };

  const bodyY = padT + headerH + 8;
  const bodyH = innerH - headerH - 8;
  const gap = isVertical ? 12 : 8;

  let primaryH: number;
  let graphH = 0;
  let forecastH = 0;

  if (showGraph && showForecast) {
    primaryH = Math.round(bodyH * (isVertical ? 0.43 : 0.44));
    graphH = Math.round(bodyH * (isVertical ? 0.25 : 0.26));
    forecastH = bodyH - primaryH - graphH - gap * 2;
  } else if (showGraph) {
    primaryH = Math.round(bodyH * 0.56);
    graphH = bodyH - primaryH - gap;
  } else if (showForecast) {
    primaryH = Math.round(bodyH * 0.62);
    forecastH = bodyH - primaryH - gap;
  } else {
    primaryH = bodyH;
  }

  let weatherRect: LayoutRect;
  let sidePanelRect: LayoutRect;

  if (isVertical) {
    const topH = Math.round(primaryH * 0.46);
    const botH = primaryH - topH - 10;
    weatherRect = { x: padL, y: bodyY, width: innerW, height: topH };
    sidePanelRect = { x: padL, y: bodyY + topH + 10, width: innerW, height: botH };
  } else {
    const leftW = Math.round(innerW * 0.48);
    const rightW = innerW - leftW - 14;
    weatherRect = { x: padL, y: bodyY, width: leftW, height: primaryH };
    sidePanelRect = { x: padL + leftW + 14, y: bodyY, width: rightW, height: primaryH };
  }

  // Exact integer pixel bounding box for localized partial-screen clock refresh
  const cx = Math.max(0, Math.round(sidePanelRect.x));
  const cy = Math.max(0, Math.round(sidePanelRect.y));
  const cw = Math.min(width - cx, Math.max(40, Math.round(sidePanelRect.width)));
  const ch = Math.min(height - cy, Math.max(40, Math.round(sidePanelRect.height)));

  const clockRegion: RefreshRegion = {
    x: cx,
    y: cy,
    width: cw,
    height: ch,
    xPct: Number(((cx / width) * 100).toFixed(3)),
    yPct: Number(((cy / height) * 100).toFixed(3)),
    wPct: Number(((cw / width) * 100).toFixed(3)),
    hPct: Number(((ch / height) * 100).toFixed(3)),
  };

  let cursorY = bodyY + primaryH + gap;
  let graphRect: LayoutRect | null = null;
  let forecastRect: LayoutRect | null = null;

  if (showGraph && graphH > 0) {
    graphRect = { x: padL, y: cursorY, width: innerW, height: graphH };
    cursorY += graphH + gap;
  }
  if (showForecast && forecastH > 0) {
    forecastRect = { x: padL, y: cursorY, width: innerW, height: forecastH };
  }

  return {
    width,
    height,
    isVertical,
    padL,
    padR,
    padT,
    padB,
    headerRect,
    weatherRect,
    sidePanelRect,
    clockRegion,
    graphRect,
    forecastRect,
  };
}

// ==================== WORD CLOCK HELPER ====================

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

// ==================== PARTIAL CLOCK PATCH RENDERER ====================

export async function renderClockPatchPng(
  region: RefreshRegion,
  settings: Record<string, unknown>,
  timezone: string,
  timeFormat: '12h' | '24h',
  now = new Date()
): Promise<Buffer> {
  const w = region.width;
  const h = region.height;
  const cx = w / 2;
  const cy = h / 2;
  const style = getStyleOptions(settings);
  const face = String(settings.selectedClockFace || 'Digital Clock');
  const matchTheme = isTruthy(settings.matchWeatherTheme, true);

  const primary = matchTheme ? style.textColor : String(settings.clockPrimaryColor || '#111111');
  const secondary = matchTheme ? style.bgColor : String(settings.clockSecondaryColor || '#ffffff');
  const outerBg = style.bgColor;

  const t = getTimePartsInTimezone(timezone, now);
  const radius = 10;

  let innerSvg = '';

  if (face === 'Digital Clock') {
    const formatted = formatClockString(t.hour, t.minute, timeFormat);
    const hasSuffix = Boolean(formatted.suffix);
    const digitFontSize = Math.min(Math.round(h * 0.56), Math.round(w * (hasSuffix ? 0.25 : 0.29)));
    const suffixFontSize = Math.max(13, Math.round(digitFontSize * 0.30));
    const dateSubSize = Math.max(12, Math.min(16, Math.round(h * 0.105)));
    const textY = h >= 120 ? cy - Math.round(h * 0.06) : cy;
    const ghostDigits = timeFormat === '24h' || formatted.main.length === 5 ? '88:88' : '8:88';
    const xOffset = hasSuffix ? -Math.round(suffixFontSize * 0.85) : 0;

    innerSvg = `
      <rect x="1.5" y="1.5" width="${w - 3}" height="${h - 3}" rx="${radius}" fill="${escapeXml(secondary)}" stroke="${escapeXml(primary)}" stroke-opacity="0.22" stroke-width="1.5"/>
      <text x="${(cx + xOffset).toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" dominant-baseline="central"
        font-family="monospace" font-weight="700" font-size="${digitFontSize}" fill="${escapeXml(primary)}" opacity="0.11">${ghostDigits}</text>
      <text x="${(cx + xOffset).toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" dominant-baseline="central"
        font-family="monospace" font-weight="700" font-size="${digitFontSize}" fill="${escapeXml(primary)}">${escapeXml(formatted.main)}</text>
      ${
        hasSuffix
          ? `<text x="${(cx + xOffset + digitFontSize * (formatted.main.length === 5 ? 1.62 : 1.35)).toFixed(1)}" y="${(textY - digitFontSize * 0.14).toFixed(1)}" text-anchor="start" dominant-baseline="central"
              font-family="sans-serif" font-weight="700" font-size="${suffixFontSize}" fill="${escapeXml(primary)}" opacity="0.82">${escapeXml(formatted.suffix)}</text>`
          : ''
      }
      ${
        h >= 120
          ? `<text x="${cx.toFixed(1)}" y="${(h - Math.max(16, h * 0.13)).toFixed(1)}" text-anchor="middle" dominant-baseline="central"
              font-family="sans-serif" font-weight="600" font-size="${dateSubSize}" fill="${escapeXml(primary)}" opacity="0.65">${escapeXml(`${t.weekdayShort}, ${t.monthShort} ${t.day}`)}</text>`
          : ''
      }
    `;
  } else if (face === 'Word Clock') {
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
    const padX = Math.max(14, Math.round(w * 0.08));
    const padY = Math.max(12, Math.round(h * 0.10));
    const availW = w - padX * 2;
    const availH = h - padY * 2;
    const fontSize = Math.max(9, Math.min(Math.round(availH / 10.5), Math.round(availW / 12.5)));
    const letters: string[] = [];

    grid.forEach((row, r) => {
      [...row].forEach((ch, c) => {
        const px = padX + (c * availW) / (row.length - 1);
        const py = padY + (r * availH) / (grid.length - 1);
        const isLit = active.has(`${r},${c}`);
        letters.push(
          `<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" text-anchor="middle" dominant-baseline="central"
            font-family="sans-serif" font-weight="${isLit ? '700' : '400'}" font-size="${fontSize}"
            fill="${escapeXml(primary)}" opacity="${isLit ? '1' : '0.18'}">${ch}</text>`
        );
      });
    });

    innerSvg = `
      <rect x="1.5" y="1.5" width="${w - 3}" height="${h - 3}" rx="${radius}" fill="${escapeXml(secondary)}" stroke="${escapeXml(primary)}" stroke-opacity="0.22" stroke-width="1.5"/>
      ${letters.join('\n')}
    `;
  } else {
    // Analog clocks: Divided Clock or Gradient Clock
    const dim = Math.min(w, h);
    const faceR = Math.max(24, dim * 0.41);
    const minuteAngleDeg = t.minute * 6 - 90;
    const hourAngleDeg = (t.hour % 12) * 30 + t.minute * 0.5 - 90;
    const minRad = (minuteAngleDeg * Math.PI) / 180;
    const hrRad = (hourAngleDeg * Math.PI) / 180;
    const minLen = faceR * 0.72;
    const hrLen = faceR * 0.48;

    const marks: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = (i * 30 * Math.PI) / 180;
      const isQuarter = i % 3 === 0;
      const innerR = faceR - (isQuarter ? Math.max(8, faceR * 0.18) : Math.max(5, faceR * 0.11));
      const outerR = faceR - Math.max(3, faceR * 0.05);
      marks.push(
        `<line x1="${(cx + innerR * Math.cos(r)).toFixed(1)}" y1="${(cy + innerR * Math.sin(r)).toFixed(1)}"
          x2="${(cx + outerR * Math.cos(r)).toFixed(1)}" y2="${(cy + outerR * Math.sin(r)).toFixed(1)}"
          stroke="${escapeXml(face === 'Gradient Clock' ? '#ffffff' : primary)}" stroke-width="${isQuarter ? 2.6 : 1.6}" stroke-linecap="round"/>`
      );
    }

    if (face === 'Divided Clock') {
      const clipId = 'divClockClip';
      innerSvg = `
        <defs><clipPath id="${clipId}"><rect x="1.5" y="1.5" width="${w - 3}" height="${h - 3}" rx="${radius}"/></clipPath></defs>
        <g clip-path="url(#${clipId})">
          <rect x="0" y="0" width="${w}" height="${h / 2}" fill="${escapeXml(secondary)}"/>
          <rect x="0" y="${h / 2}" width="${w}" height="${h / 2}" fill="${escapeXml(primary)}" opacity="0.12"/>
        </g>
        <rect x="1.5" y="1.5" width="${w - 3}" height="${h - 3}" rx="${radius}" fill="none" stroke="${escapeXml(primary)}" stroke-opacity="0.25" stroke-width="1.5"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${faceR.toFixed(1)}" fill="${escapeXml(secondary)}" stroke="${escapeXml(primary)}" stroke-width="3"/>
        ${marks.join('\n')}
        <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + minLen * Math.cos(minRad)).toFixed(1)}" y2="${(cy + minLen * Math.sin(minRad)).toFixed(1)}" stroke="${escapeXml(primary)}" stroke-width="3.2" stroke-linecap="round"/>
        <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + hrLen * Math.cos(hrRad)).toFixed(1)}" y2="${(cy + hrLen * Math.sin(hrRad)).toFixed(1)}" stroke="${escapeXml(primary)}" stroke-width="4.5" stroke-linecap="round"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${escapeXml(secondary)}" stroke="${escapeXml(primary)}" stroke-width="2.5"/>
      `;
    } else {
      // Gradient Clock
      const gradPrimary = matchTheme ? style.textColor : String(settings.clockPrimaryColor || '#db3246');
      const gradSecondary = matchTheme ? '#334155' : String(settings.clockSecondaryColor || '#000000');
      innerSvg = `
        <defs>
          <linearGradient id="wcClockGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${escapeXml(gradSecondary)}"/>
            <stop offset="55%" stop-color="${escapeXml(gradPrimary)}" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="${escapeXml(gradSecondary)}"/>
          </linearGradient>
        </defs>
        <rect x="1.5" y="1.5" width="${w - 3}" height="${h - 3}" rx="${radius}" fill="url(#wcClockGrad)"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${faceR.toFixed(1)}" fill="none" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>
        ${marks.join('\n')}
        <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + minLen * Math.cos(minRad)).toFixed(1)}" y2="${(cy + minLen * Math.sin(minRad)).toFixed(1)}" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round"/>
        <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + hrLen * Math.cos(hrRad)).toFixed(1)}" y2="${(cy + hrLen * Math.sin(hrRad)).toFixed(1)}" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="${escapeXml(gradPrimary)}" stroke="#ffffff" stroke-width="2.5"/>
      `;
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(outerBg)}"/>
    ${innerSvg}
  </svg>`;

  return svgToPng(svg, w, h);
}

// ==================== METRICS PANEL RENDERER ====================

function renderMetricsPanelSvg(
  rect: LayoutRect,
  data: WeatherClockData,
  textColor: string,
  bgColor: string,
  isVertical: boolean
): string {
  const cols = isVertical ? 3 : 2;
  const rows = isVertical ? 2 : 3;
  const items: Array<{ label: string; value: string; icon: string }> = [
    { label: 'Sunrise', value: data.sunrise, icon: 'sunrise' },
    { label: 'Sunset', value: data.sunset, icon: 'sunset' },
    { label: 'Wind', value: `${data.windSpeed} ${data.speedSymbol} ${compassDirection(data.windDirDeg)}`, icon: 'wind' },
    { label: 'Humidity', value: `${data.humidity}%`, icon: 'humidity' },
    { label: 'Pressure', value: `${data.pressureHpa} hPa`, icon: 'pressure' },
    { label: 'UV Index', value: `${data.uvIndex}`, icon: 'uv' },
  ];

  const colW = rect.width / cols;
  const rowH = rect.height / rows;
  const col = escapeXml(textColor);
  const labelSize = Math.max(11, Math.min(13, Math.round(rowH * 0.22)));
  const valSize = Math.max(13, Math.min(18, Math.round(rowH * 0.32)));

  const cells = items.map((item, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    const x = rect.x + c * colW;
    const y = rect.y + r * rowH;
    const pad = 6;
    const ix = x + 16;
    const iy = y + rowH / 2;

    let iconSvg = '';
    if (item.icon === 'sunrise' || item.icon === 'sunset') {
      const arrow = item.icon === 'sunrise' ? 'M 0 1 L 0 -6 M -3 -3 L 0 -6 L 3 -3' : 'M 0 -6 L 0 1 M -3 -2 L 0 1 L 3 -2';
      iconSvg = `<g transform="translate(${ix.toFixed(1)},${iy.toFixed(1)})" stroke="${col}" stroke-width="1.6" fill="none" stroke-linecap="round">
        <line x1="-8" y1="5" x2="8" y2="5"/><path d="M -5 5 A 5 5 0 0 1 5 5"/><path d="${arrow}"/>
      </g>`;
    } else if (item.icon === 'wind') {
      iconSvg = `<g transform="translate(${ix.toFixed(1)},${iy.toFixed(1)})" stroke="${col}" stroke-width="1.6" fill="none" stroke-linecap="round">
        <path d="M -8 -3 H 4 A 2.5 2.5 0 1 0 2 -7"/><path d="M -8 1 H 7 A 2.5 2.5 0 1 1 5 5"/><line x1="-8" y1="5" x2="0" y2="5"/>
      </g>`;
    } else if (item.icon === 'humidity') {
      iconSvg = `<g transform="translate(${ix.toFixed(1)},${iy.toFixed(1)})" stroke="${col}" stroke-width="1.6" fill="none" stroke-linejoin="round">
        <path d="M 0 -7 C 4 -2 6 1 6 3.5 A 6 6 0 0 1 -6 3.5 C -6 1 -4 -2 0 -7 Z"/>
      </g>`;
    } else if (item.icon === 'pressure') {
      iconSvg = `<g transform="translate(${ix.toFixed(1)},${iy.toFixed(1)})" stroke="${col}" stroke-width="1.6" fill="none" stroke-linecap="round">
        <circle cx="0" cy="0" r="7"/><line x1="0" y1="0" x2="4" y2="-3"/>
      </g>`;
    } else {
      iconSvg = `<g transform="translate(${ix.toFixed(1)},${iy.toFixed(1)})" stroke="${col}" stroke-width="1.6" fill="none" stroke-linecap="round">
        <circle cx="0" cy="0" r="4"/><line x1="0" y1="-8" x2="0" y2="-6"/><line x1="0" y1="6" x2="0" y2="8"/><line x1="-8" y1="0" x2="-6" y2="0"/><line x1="6" y1="0" x2="8" y2="0"/>
      </g>`;
    }

    return `
      <rect x="${(x + pad / 2).toFixed(1)}" y="${(y + pad / 2).toFixed(1)}" width="${(colW - pad).toFixed(1)}" height="${(rowH - pad).toFixed(1)}"
        rx="7" fill="${escapeXml(bgColor)}" stroke="${col}" stroke-opacity="0.16" stroke-width="1.2"/>
      ${iconSvg}
      <text x="${(x + 32).toFixed(1)}" y="${(y + rowH * 0.37).toFixed(1)}" font-family="sans-serif" font-size="${labelSize}" fill="${col}" opacity="0.65">${escapeXml(item.label)}</text>
      <text x="${(x + 32).toFixed(1)}" y="${(y + rowH * 0.72).toFixed(1)}" font-family="sans-serif" font-size="${valSize}" font-weight="700" fill="${col}">${escapeXml(item.value)}</text>
    `;
  });

  return cells.join('\n');
}

// ==================== HOURLY GRAPH RENDERER ====================

function renderHourlyGraphSvg(
  rect: LayoutRect,
  data: WeatherClockData,
  textColor: string,
  bgColor: string,
  showRain: boolean,
  showIcons: boolean,
  iconStep: number
): string {
  const pts = data.hourly.slice(0, 24);
  if (pts.length < 2) return '';

  const col = escapeXml(textColor);
  const padL = 34;
  const padR = 14;
  const padT = showIcons ? 24 : 14;
  const padB = 20;
  const plotX = rect.x + padL;
  const plotY = rect.y + padT;
  const plotW = Math.max(40, rect.width - padL - padR);
  const plotH = Math.max(24, rect.height - padT - padB);

  const temps = pts.map((p) => p.temp);
  const minT = Math.min(...temps) - 1;
  const maxT = Math.max(...temps) + 1;
  const spanT = Math.max(2, maxT - minT);

  const xFor = (i: number) => plotX + (i * plotW) / (pts.length - 1);
  const yFor = (t: number) => plotY + plotH - ((t - minT) / spanT) * plotH;

  // Rain bars (precipitation probability or amount)
  const rainBars: string[] = [];
  if (showRain) {
    const barW = Math.max(3, (plotW / pts.length) * 0.52);
    pts.forEach((p, i) => {
      const pct = Math.max(0, Math.min(100, p.precipProb));
      if (pct > 0) {
        const bh = (pct / 100) * plotH * 0.65;
        const bx = xFor(i) - barW / 2;
        const by = plotY + plotH - bh;
        rainBars.push(
          `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${col}" opacity="0.22"/>`
        );
      }
    });
  }

  // Temperature polyline + soft fill
  const polyPoints = pts.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p.temp).toFixed(1)}`).join(' ');
  const areaPath =
    `M ${xFor(0).toFixed(1)} ${(plotY + plotH).toFixed(1)} ` +
    pts.map((p, i) => `L ${xFor(i).toFixed(1)} ${yFor(p.temp).toFixed(1)}`).join(' ') +
    ` L ${xFor(pts.length - 1).toFixed(1)} ${(plotY + plotH).toFixed(1)} Z`;

  // X-axis hour labels every 3h or 4h
  const labelStep = rect.width < 460 ? 4 : 3;
  const xLabels: string[] = [];
  for (let i = 0; i < pts.length; i += labelStep) {
    xLabels.push(
      `<text x="${xFor(i).toFixed(1)}" y="${(rect.y + rect.height - 5).toFixed(1)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${col}" opacity="0.7">${escapeXml(pts[i].hourLabel)}</text>`
    );
  }

  // Optional graph weather icons
  const graphIcons: string[] = [];
  if (showIcons) {
    const step = Math.max(1, Math.min(12, iconStep || 2));
    for (let i = 0; i < pts.length; i += step) {
      graphIcons.push(
        renderWeatherIconSvg(pts[i].weatherCode, pts[i].isDay, xFor(i), rect.y + 11, 16, textColor, bgColor)
      );
    }
  }

  const maxLabel = `${Math.round(Math.max(...temps))}°`;
  const minLabel = `${Math.round(Math.min(...temps))}°`;

  return `
    <line x1="${rect.x}" y1="${rect.y}" x2="${rect.x + rect.width}" y2="${rect.y}" stroke="${col}" stroke-opacity="0.16" stroke-width="1"/>
    <text x="${(plotX - 6).toFixed(1)}" y="${(plotY + 4).toFixed(1)}" text-anchor="end" font-family="sans-serif" font-size="11" font-weight="600" fill="${col}" opacity="0.75">${maxLabel}</text>
    <text x="${(plotX - 6).toFixed(1)}" y="${(plotY + plotH).toFixed(1)}" text-anchor="end" font-family="sans-serif" font-size="11" font-weight="600" fill="${col}" opacity="0.75">${minLabel}</text>
    <line x1="${plotX}" y1="${plotY}" x2="${plotX + plotW}" y2="${plotY}" stroke="${col}" stroke-opacity="0.1" stroke-dasharray="3,3" stroke-width="1"/>
    <line x1="${plotX}" y1="${plotY + plotH}" x2="${plotX + plotW}" y2="${plotY + plotH}" stroke="${col}" stroke-opacity="0.22" stroke-width="1"/>
    ${rainBars.join('\n')}
    <path d="${areaPath}" fill="${col}" opacity="0.08"/>
    <polyline points="${polyPoints}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    ${graphIcons.join('\n')}
    ${xLabels.join('\n')}
  `;
}

// ==================== FORECAST STRIP RENDERER ====================

function renderForecastStripSvg(
  rect: LayoutRect,
  data: WeatherClockData,
  textColor: string,
  bgColor: string,
  forecastDays: number,
  showMoonPhase: boolean
): string {
  const days = data.daily.slice(0, Math.max(1, Math.min(7, forecastDays || 5)));
  if (days.length === 0) return '';

  const col = escapeXml(textColor);
  const colW = rect.width / days.length;
  const iconSize = Math.min(34, Math.max(20, Math.round(rect.height * 0.34)));
  const dayFontSize = Math.max(12, Math.min(16, Math.round(rect.height * 0.16)));
  const tempFontSize = Math.max(12, Math.min(16, Math.round(rect.height * 0.17)));

  const items = days.map((d, i) => {
    const cx = rect.x + colW * i + colW / 2;
    const divider =
      i > 0
        ? `<line x1="${(rect.x + colW * i).toFixed(1)}" y1="${(rect.y + 8).toFixed(1)}" x2="${(rect.x + colW * i).toFixed(1)}" y2="${(rect.y + rect.height - 6).toFixed(1)}" stroke="${col}" stroke-opacity="0.14" stroke-width="1"/>`
        : '';
    const dayY = rect.y + Math.round(rect.height * 0.22);
    const iconY = rect.y + Math.round(rect.height * (showMoonPhase ? 0.50 : 0.54));
    const tempY = rect.y + Math.round(rect.height * (showMoonPhase ? 0.80 : 0.88));
    const moonSvg = showMoonPhase
      ? renderMoonIconSvg(d.moonPhase, cx + colW * 0.28, dayY - 4, 6, textColor, bgColor)
      : '';

    return `
      ${divider}
      <text x="${cx.toFixed(1)}" y="${dayY}" text-anchor="middle" font-family="sans-serif" font-size="${dayFontSize}" font-weight="700" fill="${col}">${escapeXml(d.dayLabel)}</text>
      ${moonSvg}
      ${renderWeatherIconSvg(d.weatherCode, true, cx, iconY, iconSize, textColor, bgColor)}
      <text x="${cx.toFixed(1)}" y="${tempY}" text-anchor="middle" font-family="sans-serif" font-size="${tempFontSize}" fill="${col}">
        <tspan font-weight="700">${d.high}°</tspan><tspan opacity="0.6"> / ${d.low}°</tspan>
      </text>
    `;
  });

  return `
    <line x1="${rect.x}" y1="${rect.y}" x2="${rect.x + rect.width}" y2="${rect.y}" stroke="${col}" stroke-opacity="0.18" stroke-width="1.2"/>
    ${items.join('\n')}
  `;
}

// ==================== FULL BASE DASHBOARD RENDERER ====================

export async function renderWeatherClockBase(
  data: WeatherClockData,
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<{ baseRawBuffer: Buffer; layout: WeatherClockLayout }> {
  const [w, h] = store.getResolution();
  const style = getStyleOptions(settings);
  const rightPanelMode = String(settings.rightPanelMode || 'time');
  const showRefreshTime = isTruthy(settings.displayRefreshTime, true);
  const showGraph = isTruthy(settings.displayGraph, true);
  const showRain = isTruthy(settings.displayRain, false);
  const showMoonPhase = isTruthy(settings.moonPhase, false);
  const showGraphIcons = isTruthy(settings.displayGraphIcons, false);
  const graphIconStep = Number(settings.graphIconStep || 2);
  const showForecast = isTruthy(settings.displayForecast, true);
  const forecastDays = Number(settings.forecastDays || 5);
  const timeFormat = store.getConfig().time_format;

  const layout = computeWeatherClockLayout(w, h, style, showGraph, showForecast);
  const col = escapeXml(style.textColor);

  // Header
  const nowParts = getTimePartsInTimezone(data.timezone);
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveTimezone(data.timezone, 'UTC'),
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date());
  const refreshClock = formatClockString(nowParts.hour, nowParts.minute, timeFormat);
  const refreshTimeStr = refreshClock.suffix ? `${refreshClock.main} ${refreshClock.suffix}` : refreshClock.main;

  const titleSize = Math.max(18, Math.min(26, Math.round(layout.headerRect.height * 0.50)));
  const subSize = Math.max(12, Math.min(15, Math.round(layout.headerRect.height * 0.30)));

  const headerSvg = `
    <text x="${layout.headerRect.x}" y="${layout.headerRect.y + titleSize}" font-family="sans-serif" font-size="${titleSize}" font-weight="700" fill="${col}">${escapeXml(data.locationTitle)}</text>
    <text x="${layout.headerRect.x}" y="${layout.headerRect.y + titleSize + subSize + 4}" font-family="sans-serif" font-size="${subSize}" fill="${col}" opacity="0.7">${escapeXml(dateLabel)}</text>
    ${
      showRefreshTime
        ? `<text x="${layout.headerRect.x + layout.headerRect.width}" y="${layout.headerRect.y + titleSize - 2}" text-anchor="end" font-family="sans-serif" font-size="${Math.max(11, subSize - 1)}" fill="${col}" opacity="0.58">Weather ${escapeXml(refreshTimeStr)}</text>`
        : ''
    }
    <line x1="${layout.headerRect.x}" y1="${layout.headerRect.y + layout.headerRect.height + 2}" x2="${layout.headerRect.x + layout.headerRect.width}" y2="${layout.headerRect.y + layout.headerRect.height + 2}" stroke="${col}" stroke-opacity="0.2" stroke-width="1.2"/>
  `;

  // Left (or top in vertical) Current Weather Hero
  const wr = layout.weatherRect;
  const iconSize = Math.min(Math.round(wr.height * 0.62), Math.round(wr.width * 0.30), 96);
  const iconCx = wr.x + Math.round(iconSize * 0.62);
  const iconCy = wr.y + Math.round(wr.height * 0.48);

  const textX = wr.x + Math.round(iconSize * 1.28);
  const tempSize = Math.min(Math.round(wr.height * 0.46), Math.round((wr.width - iconSize * 1.2) * 0.34), 72);
  const condSize = Math.max(15, Math.min(21, Math.round(wr.height * 0.14)));
  const metaSize = Math.max(12, Math.min(15, Math.round(wr.height * 0.105)));
  const tempY = wr.y + Math.round(wr.height * 0.44);

  const weatherHeroSvg = `
    ${renderWeatherIconSvg(data.weatherCode, data.isDay, iconCx, iconCy, iconSize, style.textColor, style.bgColor)}
    <text x="${textX}" y="${tempY}" font-family="sans-serif" font-size="${tempSize}" font-weight="700" fill="${col}">${data.currentTemp}<tspan font-size="${Math.round(tempSize * 0.48)}" dy="${-Math.round(tempSize * 0.32)}">${escapeXml(data.tempSymbol)}</tspan></text>
    <text x="${textX}" y="${tempY + condSize + 6}" font-family="sans-serif" font-size="${condSize}" font-weight="600" fill="${col}">${escapeXml(data.condition)}</text>
    <text x="${textX}" y="${tempY + condSize + metaSize + 14}" font-family="sans-serif" font-size="${metaSize}" fill="${col}" opacity="0.72">Feels ${data.feelsLike}° · H ${data.todayHigh}° · L ${data.todayLow}°</text>
  `;

  // Side Panel: Weather Metrics OR Placeholder Frame (for Clock Patch)
  const sidePanelSvg =
    rightPanelMode === 'metrics'
      ? renderMetricsPanelSvg(layout.sidePanelRect, data, style.textColor, style.bgColor, layout.isVertical)
      : '';

  const graphSvg = layout.graphRect
    ? renderHourlyGraphSvg(layout.graphRect, data, style.textColor, style.bgColor, showRain, showGraphIcons, graphIconStep)
    : '';

  const forecastSvg = layout.forecastRect
    ? renderForecastStripSvg(layout.forecastRect, data, style.textColor, style.bgColor, forecastDays, showMoonPhase)
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${escapeXml(style.bgColor)}"/>
    ${renderFrameSvg(w, h, style.frameStyle, style.textColor, style.margins)}
    ${headerSvg}
    ${weatherHeroSvg}
    ${sidePanelSvg}
    ${graphSvg}
    ${forecastSvg}
  </svg>`;

  const baseRawBuffer = await svgToPng(svg, w, h);
  return { baseRawBuffer, layout };
}

export async function generateWeatherClockImage(
  settings: Record<string, unknown>,
  store: DeviceStore
): Promise<Buffer> {
  const data = await fetchWeatherClockData(settings, store);
  const { baseRawBuffer, layout } = await renderWeatherClockBase(data, settings, store);
  const rightPanelMode = String(settings.rightPanelMode || 'time');

  if (rightPanelMode !== 'time') {
    return baseRawBuffer;
  }

  const clockPatch = await renderClockPatchPng(
    layout.clockRegion,
    settings,
    data.timezone,
    store.getConfig().time_format
  );

  // Composite clock patch onto raw base buffer for callers expecting raw PNG
  const sharpMod = (await import('sharp')).default;
  return sharpMod(baseRawBuffer)
    .composite([{ input: clockPatch, left: layout.clockRegion.x, top: layout.clockRegion.y }])
    .png()
    .toBuffer();
}

// ==================== DUAL-CYCLE SCHEDULER & PARTIAL REFRESH MANAGER ====================

interface ActiveWeatherClockSession {
  sessionId: number;
  settings: Record<string, unknown>;
  pluginImageSettings: string[];
  weatherData: WeatherClockData;
  baseProcessedBuffer: Buffer;
  clockRegion: RefreshRegion;
  rightPanelMode: 'time' | 'metrics';
  refreshType: string;
  playlistName: string | null;
  instanceName: string | null;
  lastWeatherRefreshIso: string;
  lastRenderedMinuteKey: string;
}

export interface WeatherClockRunMeta {
  refreshType?: string;
  playlistName?: string | null;
  instanceName?: string | null;
}

export class WeatherClockManager {
  private session: ActiveWeatherClockSession | null = null;
  private sessionCounter = 0;
  private timeAlignTimeout: ReturnType<typeof setTimeout> | null = null;
  private timeIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private weatherIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private isRefreshingWeather = false;
  private isRefreshingTime = false;

  public deactivate(): void {
    this.clearTimers();
    if (this.session) {
      addLog('INFO', 'Deactivated Weather Clock dual-cycle refresh timers.');
      this.session = null;
    }
  }

  private clearTimers(): void {
    if (this.timeAlignTimeout) {
      clearTimeout(this.timeAlignTimeout);
      this.timeAlignTimeout = null;
    }
    if (this.timeIntervalTimer) {
      clearInterval(this.timeIntervalTimer);
      this.timeIntervalTimer = null;
    }
    if (this.weatherIntervalTimer) {
      clearInterval(this.weatherIntervalTimer);
      this.weatherIntervalTimer = null;
    }
  }

  private getMinuteKey(timezone: string, date = new Date()): string {
    const t = getTimePartsInTimezone(timezone, date);
    return `${t.year}-${t.month}-${t.day} ${t.hour}:${t.minute}`;
  }

  private getWeatherIntervalMs(settings: Record<string, unknown>): number {
    const rawVal = Number(settings.weatherRefreshInterval ?? 30);
    const val = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 30;
    const unit = String(settings.weatherRefreshUnit || 'minute');
    const ms = unit === 'hour' ? val * 3600_000 : val * 60_000;
    return Math.max(5 * 60_000, Math.min(24 * 3600_000, ms));
  }

  private getTimeIntervalMinutes(settings: Record<string, unknown>): number {
    const raw = Number(settings.timeRefreshInterval ?? 1);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return Math.max(1, Math.min(60, Math.round(raw)));
  }

  public async runFullRefresh(
    settings: Record<string, unknown>,
    store: DeviceStore,
    pluginImageSettings: string[] = [],
    meta: WeatherClockRunMeta = {}
  ): Promise<{ hash: string; buffer: Buffer }> {
    this.isRefreshingWeather = true;
    this.clearTimers();
    const currentSessionId = ++this.sessionCounter;

    try {
      const settingsCopy: Record<string, unknown> = { ...settings };
      const rightPanelMode: 'time' | 'metrics' =
        String(settingsCopy.rightPanelMode || 'time') === 'metrics' ? 'metrics' : 'time';

      const weatherData = await fetchWeatherClockData(settingsCopy, store);
      const { baseRawBuffer, layout } = await renderWeatherClockBase(weatherData, settingsCopy, store);
      const baseProcessedBuffer = await applyDeviceImageSettings(baseRawBuffer, store, pluginImageSettings);

      let finalProcessedBuffer = baseProcessedBuffer;
      const now = new Date();
      const nowIso = now.toISOString();

      if (rightPanelMode === 'time') {
        const patchRaw = await renderClockPatchPng(
          layout.clockRegion,
          settingsCopy,
          weatherData.timezone,
          store.getConfig().time_format,
          now
        );
        finalProcessedBuffer = await compositePartialRegion(
          baseProcessedBuffer,
          patchRaw,
          layout.clockRegion,
          store
        );
      }

      const hash = writeCurrentDisplayImage(store, finalProcessedBuffer, 'weather_clock:full');

      if (meta.playlistName && meta.instanceName) {
        savePluginInstanceImageBuffer(
          store,
          getPluginInstanceImageFilename('weather_clock', meta.instanceName),
          finalProcessedBuffer
        );
        const found = store.findPluginInstance('weather_clock', meta.instanceName);
        if (found) {
          found.instance.latest_refresh_time = nowIso;
        }
      }

      store.updateRefreshInfo({
        refresh_time: nowIso,
        image_hash: hash,
        refresh_type: meta.refreshType || 'Manual Update',
        plugin_id: 'weather_clock',
        playlist: meta.playlistName ?? null,
        plugin_instance: meta.instanceName ?? null,
        refresh_mode: 'full',
        refresh_region: null,
        last_weather_refresh: nowIso,
        last_time_refresh: rightPanelMode === 'time' ? nowIso : null,
      });

      // Cache base weather frame so subsequent minute updates perform localized partial updates only
      this.session = {
        sessionId: currentSessionId,
        settings: settingsCopy,
        pluginImageSettings: [...pluginImageSettings],
        weatherData,
        baseProcessedBuffer,
        clockRegion: layout.clockRegion,
        rightPanelMode,
        refreshType: meta.refreshType || 'Manual Update',
        playlistName: meta.playlistName ?? null,
        instanceName: meta.instanceName ?? null,
        lastWeatherRefreshIso: nowIso,
        lastRenderedMinuteKey: this.getMinuteKey(weatherData.timezone, now),
      };

      this.scheduleDualTimers(store, currentSessionId);

      return { hash, buffer: finalProcessedBuffer };
    } finally {
      this.isRefreshingWeather = false;
    }
  }

  public async runPartialTimeRefresh(store: DeviceStore, force = false): Promise<boolean> {
    const active = this.session;
    if (!active || active.rightPanelMode !== 'time') return false;
    if (this.isRefreshingWeather || this.isRefreshingTime) return false;

    // Ensure weather_clock is still the active displayed plugin
    if (store.getConfig().refresh_info.plugin_id !== 'weather_clock') {
      this.deactivate();
      return false;
    }

    const now = new Date();
    const minuteKey = this.getMinuteKey(active.weatherData.timezone, now);
    if (!force && minuteKey === active.lastRenderedMinuteKey) {
      return false;
    }

    this.isRefreshingTime = true;
    try {
      const patchRaw = await renderClockPatchPng(
        active.clockRegion,
        active.settings,
        active.weatherData.timezone,
        store.getConfig().time_format,
        now
      );

      const composited = await compositePartialRegion(
        active.baseProcessedBuffer,
        patchRaw,
        active.clockRegion,
        store
      );

      // Guard in case session changed while awaiting Sharp
      if (!this.session || this.session.sessionId !== active.sessionId) {
        return false;
      }

      const hash = writeCurrentDisplayImage(
        store,
        composited,
        `weather_clock:partial(${active.clockRegion.x},${active.clockRegion.y},${active.clockRegion.width}x${active.clockRegion.height})`
      );

      const nowIso = now.toISOString();
      active.lastRenderedMinuteKey = minuteKey;

      store.updateRefreshInfo({
        refresh_time: nowIso,
        image_hash: hash,
        refresh_type: 'Partial Time Update',
        plugin_id: 'weather_clock',
        playlist: active.playlistName,
        plugin_instance: active.instanceName,
        refresh_mode: 'partial',
        refresh_region: active.clockRegion,
        last_weather_refresh: active.lastWeatherRefreshIso,
        last_time_refresh: nowIso,
      });

      return true;
    } catch (err) {
      addLog('ERROR', `Weather Clock partial time refresh failed: ${String(err)}`);
      return false;
    } finally {
      this.isRefreshingTime = false;
    }
  }

  private scheduleDualTimers(store: DeviceStore, expectedSessionId: number): void {
    const active = this.session;
    if (!active || active.sessionId !== expectedSessionId) return;

    // 1. Short-cycle localized partial refresh timer for the clock panel
    if (active.rightPanelMode === 'time') {
      const timeIntervalMin = this.getTimeIntervalMinutes(active.settings);
      if (timeIntervalMin > 0) {
        const msUntilNextMinute = 60_000 - (Date.now() % 60_000) + 250;
        const repeatMs = timeIntervalMin * 60_000;

        addLog(
          'INFO',
          `Weather Clock scheduled partial time refresh every ${timeIntervalMin} min (first tick in ${Math.round(msUntilNextMinute / 1000)}s)`
        );

        this.timeAlignTimeout = setTimeout(() => {
          if (!this.session || this.session.sessionId !== expectedSessionId) return;
          void this.runPartialTimeRefresh(store);

          this.timeIntervalTimer = setInterval(() => {
            if (!this.session || this.session.sessionId !== expectedSessionId) {
              this.clearTimers();
              return;
            }
            void this.runPartialTimeRefresh(store);
          }, repeatMs);
          this.timeIntervalTimer.unref?.();
        }, msUntilNextMinute);
        this.timeAlignTimeout.unref?.();
      }
    }

    // 2. Separate longer-cycle full-screen refresh timer for weather data
    const weatherMs = this.getWeatherIntervalMs(active.settings);
    addLog(
      'INFO',
      `Weather Clock scheduled full weather refresh every ${Math.round(weatherMs / 60_000)} min`
    );

    this.weatherIntervalTimer = setInterval(() => {
      const current = this.session;
      if (!current || current.sessionId !== expectedSessionId) {
        this.clearTimers();
        return;
      }
      void this.runFullRefresh(current.settings, store, current.pluginImageSettings, {
        refreshType: 'Weather Cycle Update',
        playlistName: current.playlistName,
        instanceName: current.instanceName,
      }).catch((err) => {
        addLog('ERROR', `Weather Clock scheduled full refresh failed: ${String(err)}`);
      });
    }, weatherMs);
    this.weatherIntervalTimer.unref?.();
  }
}
