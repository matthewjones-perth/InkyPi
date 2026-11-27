import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

export interface ImageSettings {
  saturation: number;
  contrast: number;
  sharpness: number;
  brightness: number;
  inky_saturation?: number;
}

export interface PluginInfo {
  id: string;
  display_name: string;
  class?: string;
  image_settings?: string[];
  [key: string]: unknown;
}

export interface RefreshConfig {
  interval?: number;
  scheduled?: string;
}

export interface PluginInstanceData {
  plugin_id: string;
  name: string;
  plugin_settings: Record<string, unknown>;
  refresh: RefreshConfig;
  latest_refresh_time: string | null;
}

export interface PlaylistData {
  name: string;
  start_time: string;
  end_time: string;
  plugins: PluginInstanceData[];
  current_plugin_index: number | null;
}

export type RefreshMode = 'full' | 'partial';

export interface RefreshRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export interface RefreshInfoData {
  refresh_time: string | null;
  image_hash: string | null;
  refresh_type: string | null;
  plugin_id: string | null;
  playlist?: string | null;
  plugin_instance?: string | null;
  refresh_mode?: RefreshMode;
  refresh_region?: RefreshRegion | null;
  last_weather_refresh?: string | null;
  last_time_refresh?: string | null;
}

export interface DeviceConfigData {
  name: string;
  display_type: string;
  resolution: [number, number];
  orientation: 'horizontal' | 'vertical';
  inverted_image?: string | boolean | null;
  log_system_stats?: string | boolean | null;
  timezone: string;
  time_format: '12h' | '24h';
  plugin_cycle_interval_seconds: number;
  image_settings: ImageSettings;
  plugin_order: string[];
  playlist_config: {
    playlists: PlaylistData[];
    active_playlist: string | null;
  };
  refresh_info: RefreshInfoData;
  startup?: boolean;
  [key: string]: unknown;
}

const MAX_LOG_ENTRIES = 500;
const logEntries: string[] = [];

export function addLog(level: string, message: string): void {
  const ts = new Date().toISOString();
  const line = `${ts} [${level}] ${message}`;
  logEntries.push(line);
  if (logEntries.length > MAX_LOG_ENTRIES) {
    logEntries.shift();
  }
  console.log(line);
}

export function getLogs(): string[] {
  return [...logEntries];
}

export function calculateSeconds(interval: number, unit: string): number {
  switch (unit) {
    case 'minute':
      return interval * 60;
    case 'hour':
      return interval * 3600;
    case 'day':
      return interval * 86400;
    default:
      throw new Error(`Invalid time unit: ${unit}`);
  }
}

export function formatRelativeTime(isoDateString: string): string {
  try {
    const dt = new Date(isoDateString);
    if (Number.isNaN(dt.getTime())) return isoDateString;
    const now = new Date();
    const diffSeconds = (now.getTime() - dt.getTime()) / 1000;
    const diffMinutes = diffSeconds / 60;

    if (diffSeconds < 120) return 'just now';
    if (diffMinutes < 60) return `${Math.floor(diffMinutes)} minutes ago`;

    const timeStr = dt.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    const isSameDay =
      dt.getFullYear() === now.getFullYear() &&
      dt.getMonth() === now.getMonth() &&
      dt.getDate() === now.getDate();
    if (isSameDay) return `today at ${timeStr}`;

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
      dt.getFullYear() === yesterday.getFullYear() &&
      dt.getMonth() === yesterday.getMonth() &&
      dt.getDate() === yesterday.getDate();
    if (isYesterday) return `yesterday at ${timeStr}`;

    const monthDay = dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    return `${monthDay} at ${timeStr}`;
  } catch {
    return isoDateString;
  }
}

export function getPluginInstanceImageFilename(pluginId: string, instanceName: string): string {
  return `${pluginId}_${instanceName.replace(/ /g, '_')}.png`;
}

export class DeviceStore {
  public readonly srcDir: string;
  public readonly rootDir: string;
  public readonly configFile: string;
  public readonly currentImageFile: string;
  public readonly pluginImageDir: string;
  public readonly savedImageDir: string;
  public readonly pluginsDir: string;

  private config: DeviceConfigData;
  private pluginsList: PluginInfo[];
  private runtimeSecrets: Map<string, string> = new Map();

  constructor(rootDir: string) {
    this.rootDir = rootDir;
    this.srcDir = path.join(rootDir, 'src');
    this.configFile = path.join(this.srcDir, 'config', 'device_dev.json');
    this.currentImageFile = path.join(this.srcDir, 'static', 'images', 'current_image.png');
    this.pluginImageDir = path.join(this.srcDir, 'static', 'images', 'plugins');
    this.savedImageDir = path.join(this.srcDir, 'static', 'images', 'saved');
    this.pluginsDir = path.join(this.srcDir, 'plugins');

    fs.mkdirSync(this.pluginImageDir, { recursive: true });
    fs.mkdirSync(this.savedImageDir, { recursive: true });

    this.pluginsList = this.readPluginsList();
    this.config = this.readConfig();
    this.loadEnvKeysIntoMemory();
  }

  private readPluginsList(): PluginInfo[] {
    const plugins: PluginInfo[] = [];
    if (!fs.existsSync(this.pluginsDir)) return plugins;

    const entries = fs.readdirSync(this.pluginsDir).sort();
    for (const entry of entries) {
      const pluginPath = path.join(this.pluginsDir, entry);
      if (!fs.statSync(pluginPath).isDirectory() || entry === '__pycache__' || entry === 'base_plugin') {
        continue;
      }
      const infoPath = path.join(pluginPath, 'plugin-info.json');
      if (fs.existsSync(infoPath)) {
        try {
          const info = JSON.parse(fs.readFileSync(infoPath, 'utf-8')) as PluginInfo;
          plugins.push(info);
        } catch (err) {
          addLog('WARN', `Failed reading ${infoPath}: ${String(err)}`);
        }
      }
    }
    return plugins;
  }

  private readConfig(): DeviceConfigData {
    let raw: Partial<DeviceConfigData> = {};
    try {
      if (fs.existsSync(this.configFile)) {
        raw = JSON.parse(fs.readFileSync(this.configFile, 'utf-8')) as Partial<DeviceConfigData>;
      }
    } catch (err) {
      addLog('WARN', `Failed reading config file: ${String(err)}`);
    }

    const playlists = raw.playlist_config?.playlists?.length
      ? raw.playlist_config.playlists
      : [
          {
            name: 'Default',
            start_time: '00:00',
            end_time: '24:00',
            plugins: [],
            current_plugin_index: null,
          },
        ];

    return {
      name: raw.name || 'InkyPi',
      display_type: raw.display_type || 'mock',
      resolution: Array.isArray(raw.resolution) && raw.resolution.length === 2 ? raw.resolution : [800, 480],
      orientation: raw.orientation === 'vertical' ? 'vertical' : 'horizontal',
      inverted_image: raw.inverted_image ?? null,
      log_system_stats: raw.log_system_stats ?? null,
      timezone: raw.timezone || 'America/New_York',
      time_format: raw.time_format === '24h' ? '24h' : '12h',
      plugin_cycle_interval_seconds:
        typeof raw.plugin_cycle_interval_seconds === 'number' ? raw.plugin_cycle_interval_seconds : 3600,
      image_settings: {
        saturation: raw.image_settings?.saturation ?? 1.0,
        contrast: raw.image_settings?.contrast ?? 1.0,
        sharpness: raw.image_settings?.sharpness ?? 1.0,
        brightness: raw.image_settings?.brightness ?? 1.0,
        ...(raw.image_settings?.inky_saturation !== undefined
          ? { inky_saturation: raw.image_settings.inky_saturation }
          : {}),
      },
      plugin_order: Array.isArray(raw.plugin_order) ? raw.plugin_order : [],
      playlist_config: {
        playlists,
        active_playlist: raw.playlist_config?.active_playlist ?? null,
      },
      refresh_info: {
        refresh_time: raw.refresh_info?.refresh_time ?? null,
        image_hash: raw.refresh_info?.image_hash ?? null,
        refresh_type: raw.refresh_info?.refresh_type ?? null,
        plugin_id: raw.refresh_info?.plugin_id ?? null,
        playlist: raw.refresh_info?.playlist ?? null,
        plugin_instance: raw.refresh_info?.plugin_instance ?? null,
        refresh_mode: raw.refresh_info?.refresh_mode === 'partial' ? 'partial' : 'full',
        refresh_region: raw.refresh_info?.refresh_region ?? null,
        last_weather_refresh: raw.refresh_info?.last_weather_refresh ?? null,
        last_time_refresh: raw.refresh_info?.last_time_refresh ?? null,
      },
      startup: raw.startup ?? true,
    };
  }

  public writeConfig(): void {
    try {
      fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
      fs.writeFileSync(this.configFile, JSON.stringify(this.config, null, 4), 'utf-8');
    } catch (err) {
      addLog('WARN', `Could not write device config to disk: ${String(err)}`);
    }
  }

  public getConfig(): DeviceConfigData {
    return this.config;
  }

  public getResolution(): [number, number] {
    const [w, h] = this.config.resolution;
    return this.config.orientation === 'vertical' ? [h, w] : [w, h];
  }

  public updateConfig(partial: Partial<DeviceConfigData>): void {
    this.config = { ...this.config, ...partial };
    this.writeConfig();
  }

  public getPlugins(): PluginInfo[] {
    const order = this.config.plugin_order || [];
    if (order.length === 0) return [...this.pluginsList];

    const byId = new Map(this.pluginsList.map((p) => [p.id, p]));
    const ordered: PluginInfo[] = [];
    for (const id of order) {
      const found = byId.get(id);
      if (found) {
        ordered.push(found);
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) {
      ordered.push(remaining);
    }
    return ordered;
  }

  public getPlugin(pluginId: string): PluginInfo | undefined {
    return this.pluginsList.find((p) => p.id === pluginId);
  }

  public setPluginOrder(order: string[]): void {
    this.config.plugin_order = order;
    this.writeConfig();
  }

  // Playlist operations
  public getPlaylists(): PlaylistData[] {
    return this.config.playlist_config.playlists;
  }

  public getPlaylistNames(): string[] {
    return this.config.playlist_config.playlists.map((p) => p.name);
  }

  public getPlaylist(name: string): PlaylistData | undefined {
    return this.config.playlist_config.playlists.find((p) => p.name === name);
  }

  public addPlaylist(name: string, startTime = '00:00', endTime = '24:00'): boolean {
    if (this.getPlaylist(name)) return false;
    this.config.playlist_config.playlists.push({
      name,
      start_time: startTime,
      end_time: endTime,
      plugins: [],
      current_plugin_index: null,
    });
    this.writeConfig();
    return true;
  }

  public updatePlaylist(oldName: string, newName: string, startTime: string, endTime: string): boolean {
    const playlist = this.getPlaylist(oldName);
    if (!playlist) return false;
    playlist.name = newName;
    playlist.start_time = startTime;
    playlist.end_time = endTime;
    if (this.config.playlist_config.active_playlist === oldName) {
      this.config.playlist_config.active_playlist = newName;
    }
    this.writeConfig();
    return true;
  }

  public deletePlaylist(name: string): boolean {
    const before = this.config.playlist_config.playlists.length;
    this.config.playlist_config.playlists = this.config.playlist_config.playlists.filter((p) => p.name !== name);
    if (this.config.playlist_config.active_playlist === name) {
      this.config.playlist_config.active_playlist = null;
    }
    this.writeConfig();
    return this.config.playlist_config.playlists.length < before;
  }

  public findPluginInstance(pluginId: string, instanceName: string): { playlist: PlaylistData; instance: PluginInstanceData } | null {
    for (const playlist of this.config.playlist_config.playlists) {
      const inst = playlist.plugins.find((p) => p.plugin_id === pluginId && p.name === instanceName);
      if (inst) return { playlist, instance: inst };
    }
    return null;
  }

  public addPluginToPlaylist(playlistName: string, pluginData: PluginInstanceData): boolean {
    const playlist = this.getPlaylist(playlistName);
    if (!playlist) return false;
    if (playlist.plugins.some((p) => p.plugin_id === pluginData.plugin_id && p.name === pluginData.name)) {
      return false;
    }
    playlist.plugins.push(pluginData);
    this.writeConfig();
    return true;
  }

  public deletePluginFromPlaylist(playlistName: string, pluginId: string, instanceName: string): PluginInstanceData | null {
    const playlist = this.getPlaylist(playlistName);
    if (!playlist) return null;
    const idx = playlist.plugins.findIndex((p) => p.plugin_id === pluginId && p.name === instanceName);
    if (idx === -1) return null;
    const [removed] = playlist.plugins.splice(idx, 1);
    this.writeConfig();
    return removed;
  }

  public updateRefreshInfo(info: RefreshInfoData): void {
    this.config.refresh_info = info;
    if (info.playlist) {
      this.config.playlist_config.active_playlist = info.playlist;
    }
    this.writeConfig();
  }

  // Env / API Keys
  public getEnvPath(): string {
    return path.join(this.rootDir, '.env');
  }

  private loadEnvKeysIntoMemory(): void {
    const envPath = this.getEnvPath();
    if (fs.existsSync(envPath)) {
      try {
        const parsed = dotenv.parse(fs.readFileSync(envPath));
        for (const [k, v] of Object.entries(parsed)) {
          this.runtimeSecrets.set(k, v);
          if (!process.env[k]) {
            process.env[k] = v;
          }
        }
      } catch (err) {
        addLog('WARN', `Failed parsing .env file: ${String(err)}`);
      }
    }
  }

  public getEnvEntries(): Array<[string, string]> {
    return Array.from(this.runtimeSecrets.entries());
  }

  public saveEnvEntries(entries: Array<[string, string]>): boolean {
    this.runtimeSecrets.clear();
    const lines = ['# InkyPi API Keys and Secrets', '# Managed via web interface', ''];
    for (const [key, rawVal] of entries) {
      this.runtimeSecrets.set(key, rawVal);
      process.env[key] = rawVal;
      const needsQuotes = /[\s"']/.test(rawVal);
      const formattedVal = needsQuotes ? `"${rawVal.replace(/"/g, '\\"')}"` : rawVal;
      lines.push(`${key}=${formattedVal}`);
    }
    try {
      fs.writeFileSync(this.getEnvPath(), `${lines.join('\n')}\n`, 'utf-8');
      return true;
    } catch (err) {
      addLog('ERROR', `Error writing .env file: ${String(err)}`);
      return false;
    }
  }

  public getEnvKey(key: string): string | undefined {
    return this.runtimeSecrets.get(key) || process.env[key] || undefined;
  }
}
