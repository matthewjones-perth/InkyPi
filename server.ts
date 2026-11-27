import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import nunjucks from 'nunjucks';
import {
  displayImageBuffer,
  generateStartupImage,
  savePluginInstanceImageBuffer,
} from './src/server/display.ts';
import {
  DeviceStore,
  addLog,
  calculateSeconds,
  formatRelativeTime,
  getLogs,
  getPluginInstanceImageFilename,
} from './src/server/models.ts';
import {
  generatePluginImage,
  getPluginSettingsTemplateParams,
} from './src/server/plugins.ts';
import { WeatherClockManager } from './src/server/weatherClock.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const app = express();
const store = new DeviceStore(__dirname);
const weatherClockManager = new WeatherClockManager();

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static assets (CSS, JS, fonts, icons, images)
app.use('/static', express.static(path.join(store.srcDir, 'static')));

// Configure Nunjucks template engine for existing Jinja2 templates
const njkEnv = nunjucks.configure(
  [path.join(store.srcDir, 'templates'), path.join(store.srcDir, 'plugins')],
  {
    autoescape: true,
    express: app,
    noCache: true,
  }
);

njkEnv.addFilter('tojson', (value: unknown) => {
  return new nunjucks.runtime.SafeString(JSON.stringify(value ?? {}));
});

njkEnv.addFilter('format_relative_time', (isoDate: string) => {
  return formatRelativeTime(isoDate);
});

njkEnv.addGlobal('url_for', (endpoint: string, kwargs: Record<string, string | number> = {}) => {
  switch (endpoint) {
    case 'static':
      return `/static/${kwargs.filename ?? ''}`;
    case 'main.main_page':
      return '/';
    case 'main.get_current_image':
      return '/api/current_image';
    case 'main.save_plugin_order':
      return '/api/plugin_order';
    case 'apikeys.apikeys_page':
      return '/api-keys';
    case 'apikeys.save_apikeys':
      return '/api-keys/save';
    case 'playlist.playlists':
      return '/playlist';
    case 'playlist.add_plugin':
      return '/add_plugin';
    case 'playlist.create_playlist':
      return '/create_playlist';
    case 'playlist.update_playlist':
      return `/update_playlist/${encodeURIComponent(String(kwargs.playlist_name ?? ''))}`;
    case 'playlist.delete_playlist':
      return `/delete_playlist/${encodeURIComponent(String(kwargs.playlist_name ?? ''))}`;
    case 'settings.settings_page':
      return '/settings';
    case 'settings.save_settings':
      return '/save_settings';
    case 'settings.shutdown':
      return '/shutdown';
    case 'settings.download_logs':
      return `/download-logs${kwargs.hours ? `?hours=${encodeURIComponent(String(kwargs.hours))}` : ''}`;
    case 'plugin.plugin_page':
      return `/plugin/${encodeURIComponent(String(kwargs.plugin_id ?? ''))}`;
    case 'plugin.image':
      return `/images/${encodeURIComponent(String(kwargs.plugin_id ?? ''))}/${String(kwargs.filename ?? '')}`;
    case 'plugin.plugin_instance_image':
      return `/plugin_instance_image/${encodeURIComponent(String(kwargs.playlist_name ?? ''))}/${encodeURIComponent(String(kwargs.plugin_id ?? ''))}/${encodeURIComponent(String(kwargs.instance_name ?? ''))}`;
    case 'plugin.delete_plugin_instance':
      return '/delete_plugin_instance';
    case 'plugin.update_plugin_instance':
      return `/update_plugin_instance/${encodeURIComponent(String(kwargs.instance_name ?? ''))}`;
    case 'plugin.display_plugin_instance':
      return '/display_plugin_instance';
    case 'plugin.update_now':
      return '/update_now';
    default:
      return '/';
  }
});

// Multer configuration for multipart plugin settings & image uploads
const allowedExtensions = new Set(['pdf', 'png', 'avif', 'jpg', 'jpeg', 'gif', 'webp', 'heif', 'heic']);
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(store.savedImageDir, { recursive: true });
    cb(null, store.savedImageDir);
  },
  filename: (_req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, safeName || `upload_${Date.now()}.png`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).replace('.', '').toLowerCase();
    if (!ext || !allowedExtensions.has(ext)) {
      cb(null, false);
      return;
    }
    cb(null, true);
  },
});

function parseMultipartFormAndFiles(req: express.Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const body = (req.body || {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(body)) {
    if (key.endsWith('[]')) {
      result[key] = Array.isArray(value) ? value : [value];
    } else {
      result[key] = value;
    }
  }

  const files = (req.files || []) as Express.Multer.File[];
  for (const file of files) {
    const key = file.fieldname;
    if (key.endsWith('[]')) {
      const existing = Array.isArray(result[key]) ? (result[key] as string[]) : [];
      existing.push(file.path);
      result[key] = existing;
    } else {
      result[key] = file.path;
    }
  }

  return result;
}

function paramStr(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val.join('/');
  return val ?? '';
}

function maskValue(value: string): string {
  if (!value) return '(empty)';
  return '●'.repeat(Math.min(value.length, 20));
}

function getAllTimezones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone').sort();
  } catch {
    return ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Tokyo', 'Australia/Perth'];
  }
}

// ==================== MAIN ROUTES ====================

app.get('/', (_req, res) => {
  res.render('inky.html', {
    config: store.getConfig(),
    plugins: store.getPlugins(),
  });
});

app.get('/api/current_image', (req, res) => {
  if (!fs.existsSync(store.currentImageFile)) {
    res.status(404).json({ error: 'Image not found' });
    return;
  }

  const stat = fs.statSync(store.currentImageFile);
  const fileMtimeSec = Math.floor(stat.mtimeMs / 1000);
  const lastModified = new Date(fileMtimeSec * 1000).toUTCString();
  const refreshInfo = store.getConfig().refresh_info;
  const etag = `"${refreshInfo.image_hash || String(Math.floor(stat.mtimeMs))}"`;

  const ifNoneMatch = req.header('If-None-Match');
  if (ifNoneMatch) {
    if (ifNoneMatch === etag) {
      res.status(304).end();
      return;
    }
  } else {
    const ifModifiedSince = req.header('If-Modified-Since');
    if (ifModifiedSince) {
      const clientMs = Date.parse(ifModifiedSince);
      if (!Number.isNaN(clientMs) && fileMtimeSec <= Math.floor(clientMs / 1000)) {
        res.status(304).end();
        return;
      }
    }
  }

  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', lastModified);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Inky-Refresh-Mode', refreshInfo.refresh_mode || 'full');
  if (refreshInfo.refresh_mode === 'partial' && refreshInfo.refresh_region) {
    const r = refreshInfo.refresh_region;
    res.setHeader(
      'X-Inky-Refresh-Region',
      JSON.stringify({ xPct: r.xPct, yPct: r.yPct, wPct: r.wPct, hPct: r.hPct })
    );
  }
  res.type('image/png');
  res.sendFile(store.currentImageFile);
});

app.post('/api/plugin_order', (req, res) => {
  const order = req.body?.order;
  if (!Array.isArray(order)) {
    res.status(400).json({ error: 'Order must be a list' });
    return;
  }
  store.setPluginOrder(order.map(String));
  res.json({ success: true });
});

// ==================== PLUGIN ROUTES ====================

app.get('/plugin/:plugin_id', (req, res) => {
  const pluginId = paramStr(req.params.plugin_id);
  const pluginConfig = store.getPlugin(pluginId);
  if (!pluginConfig) {
    res.status(404).send('Plugin not found');
    return;
  }

  try {
    const templateParams: Record<string, unknown> = {
      ...getPluginSettingsTemplateParams(pluginConfig, store),
      plugin: pluginConfig,
      playlists: store.getPlaylistNames(),
    };

    const instanceName = typeof req.query.instance === 'string' ? req.query.instance : undefined;
    if (instanceName) {
      const found = store.findPluginInstance(pluginId, instanceName);
      if (!found) {
        res.status(500).json({ error: `Plugin instance: ${instanceName} does not exist` });
        return;
      }
      templateParams.plugin_settings = found.instance.plugin_settings;
      templateParams.plugin_instance = instanceName;
      templateParams.refresh_settings = found.instance.refresh;
    }

    res.render('plugin.html', templateParams);
  } catch (err) {
    addLog('ERROR', `Error rendering plugin '${pluginId}': ${String(err)}`);
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.get('/images/:plugin_id/*filename', (req, res) => {
  const pluginId = paramStr(req.params.plugin_id);
  const filename = paramStr((req.params as Record<string, string | string[] | undefined>).filename);

  const pluginsRoot = path.resolve(store.pluginsDir);
  const safePath = path.resolve(pluginsRoot, pluginId, filename);
  if (!safePath.startsWith(pluginsRoot + path.sep)) {
    res.status(403).send('Invalid path');
    return;
  }
  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    res.status(404).send('File not found');
    return;
  }
  res.sendFile(safePath);
});

app.get('/plugin_instance_image/:playlist_name/:plugin_id/:instance_name', (req, res) => {
  const playlist_name = paramStr(req.params.playlist_name);
  const plugin_id = paramStr(req.params.plugin_id);
  const instance_name = paramStr(req.params.instance_name);
  const playlist = store.getPlaylist(playlist_name);
  if (!playlist) {
    res.status(404).send('Playlist not found');
    return;
  }
  const inst = playlist.plugins.find((p) => p.plugin_id === plugin_id && p.name === instance_name);
  if (!inst) {
    res.status(404).send('Plugin instance not found');
    return;
  }

  const filename = getPluginInstanceImageFilename(plugin_id, instance_name);
  const fullPath = path.join(store.pluginImageDir, filename);
  if (!fs.existsSync(fullPath)) {
    res.status(404).send('Image not yet generated');
    return;
  }
  res.sendFile(fullPath);
});

app.post('/update_now', upload.any(), async (req, res) => {
  try {
    const settings = parseMultipartFormAndFiles(req);
    const pluginId = String(settings.plugin_id || '');
    delete settings.plugin_id;

    const pluginConfig = store.getPlugin(pluginId);
    if (!pluginConfig) {
      res.status(404).json({ error: `Plugin '${pluginId}' not found` });
      return;
    }

    if (pluginId === 'weather_clock') {
      await weatherClockManager.runFullRefresh(settings, store, pluginConfig.image_settings || [], {
        refreshType: 'Manual Update',
      });
    } else {
      weatherClockManager.deactivate();
      const rawImg = await generatePluginImage(pluginId, settings, store);
      const hash = await displayImageBuffer(store, rawImg, pluginConfig.image_settings || []);
      store.updateRefreshInfo({
        refresh_time: new Date().toISOString(),
        image_hash: hash,
        refresh_type: 'Manual Update',
        plugin_id: pluginId,
        refresh_mode: 'full',
        refresh_region: null,
      });
    }

    res.status(200).json({ success: true, message: 'Display updated' });
  } catch (err) {
    addLog('ERROR', `Error in update_now: ${String(err)}`);
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.post('/display_plugin_instance', async (req, res) => {
  try {
    const { playlist_name, plugin_id, plugin_instance } = req.body || {};
    const playlist = store.getPlaylist(String(playlist_name || ''));
    if (!playlist) {
      res.status(400).json({ success: false, message: `Playlist ${playlist_name} not found` });
      return;
    }
    const inst = playlist.plugins.find((p) => p.plugin_id === plugin_id && p.name === plugin_instance);
    if (!inst) {
      res.status(400).json({ success: false, message: `Plugin instance '${plugin_instance}' not found` });
      return;
    }
    const pluginConfig = store.getPlugin(plugin_id);
    if (!pluginConfig) {
      res.status(404).json({ error: `Plugin '${plugin_id}' not found` });
      return;
    }

    if (plugin_id === 'weather_clock') {
      await weatherClockManager.runFullRefresh(
        inst.plugin_settings,
        store,
        pluginConfig.image_settings || [],
        {
          refreshType: 'Playlist',
          playlistName: playlist.name,
          instanceName: inst.name,
        }
      );
    } else {
      weatherClockManager.deactivate();
      const rawImg = await generatePluginImage(plugin_id, inst.plugin_settings, store);
      const hash = await displayImageBuffer(store, rawImg, pluginConfig.image_settings || []);
      savePluginInstanceImageBuffer(store, getPluginInstanceImageFilename(plugin_id, inst.name), rawImg);

      const nowIso = new Date().toISOString();
      inst.latest_refresh_time = nowIso;
      store.updateRefreshInfo({
        refresh_time: nowIso,
        image_hash: hash,
        refresh_type: 'Playlist',
        plugin_id,
        playlist: playlist.name,
        plugin_instance: inst.name,
        refresh_mode: 'full',
        refresh_region: null,
      });
    }

    res.status(200).json({ success: true, message: 'Display updated' });
  } catch (err) {
    addLog('ERROR', `Error displaying plugin instance: ${String(err)}`);
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.put('/update_plugin_instance/:instance_name', upload.any(), (req, res) => {
  try {
    const instanceName = paramStr(req.params.instance_name);
    if (!instanceName) {
      res.status(400).json({ error: 'Instance name is required' });
      return;
    }
    const formData = parseMultipartFormAndFiles(req);
    const pluginId = String(formData.plugin_id || '');
    delete formData.plugin_id;

    const found = store.findPluginInstance(pluginId, instanceName);
    if (!found) {
      res.status(500).json({ error: `Plugin instance: ${instanceName} does not exist` });
      return;
    }

    const refreshSettingsRaw = formData.refresh_settings;
    delete formData.refresh_settings;
    if (typeof refreshSettingsRaw === 'string' && refreshSettingsRaw) {
      const rs = JSON.parse(refreshSettingsRaw) as {
        refreshType?: string;
        unit?: string;
        interval?: string | number;
        refreshTime?: string;
      };
      if (rs.refreshType === 'interval' && rs.unit && rs.interval) {
        found.instance.refresh = { interval: calculateSeconds(Number(rs.interval), rs.unit) };
      } else if (rs.refreshType === 'scheduled' && rs.refreshTime) {
        found.instance.refresh = { scheduled: rs.refreshTime };
      }
    }

    if (Object.keys(formData).length > 0) {
      found.instance.plugin_settings = formData;
    }
    store.writeConfig();

    res.json({ success: true, message: `Updated plugin instance ${instanceName}.` });
  } catch (err) {
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.post('/delete_plugin_instance', (req, res) => {
  try {
    const { playlist_name, plugin_id, plugin_instance } = req.body || {};
    const removed = store.deletePluginFromPlaylist(
      String(playlist_name || ''),
      String(plugin_id || ''),
      String(plugin_instance || '')
    );
    if (!removed) {
      res.status(400).json({ success: false, message: 'Plugin instance not found' });
      return;
    }

    const imgFile = path.join(store.pluginImageDir, getPluginInstanceImageFilename(removed.plugin_id, removed.name));
    if (fs.existsSync(imgFile)) {
      fs.unlinkSync(imgFile);
    }

    res.json({ success: true, message: 'Deleted plugin instance.' });
  } catch (err) {
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

// ==================== PLAYLIST ROUTES ====================

app.get('/playlist', (_req, res) => {
  const cfg = store.getConfig();
  const pluginsMap: Record<string, unknown> = {};
  for (const p of store.getPlugins()) {
    pluginsMap[p.id] = p;
  }

  res.render('playlist.html', {
    playlist_config: cfg.playlist_config,
    refresh_info: cfg.refresh_info,
    plugins: pluginsMap,
  });
});

app.post('/add_plugin', upload.any(), (req, res) => {
  try {
    const pluginSettings = parseMultipartFormAndFiles(req);
    const refreshSettingsRaw = String(pluginSettings.refresh_settings || '{}');
    delete pluginSettings.refresh_settings;
    const pluginId = String(pluginSettings.plugin_id || '');
    delete pluginSettings.plugin_id;

    const rs = JSON.parse(refreshSettingsRaw) as {
      playlist?: string;
      instance_name?: string;
      refreshType?: string;
      unit?: string;
      interval?: string | number;
      refreshTime?: string;
    };

    const playlistName = rs.playlist;
    const instanceName = rs.instance_name;
    if (!playlistName) {
      res.status(400).json({ error: 'Playlist name is required' });
      return;
    }
    if (!instanceName || !instanceName.trim()) {
      res.status(400).json({ error: 'Instance name is required' });
      return;
    }
    if (!/^[a-zA-Z0-9\s]+$/.test(instanceName)) {
      res.status(400).json({ error: 'Instance name can only contain alphanumeric characters and spaces' });
      return;
    }
    if (!rs.refreshType || !['interval', 'scheduled'].includes(rs.refreshType)) {
      res.status(400).json({ error: 'Refresh type is required' });
      return;
    }
    if (store.findPluginInstance(pluginId, instanceName)) {
      res.status(400).json({ error: `Plugin instance '${instanceName}' already exists` });
      return;
    }

    let refreshConfig: { interval?: number; scheduled?: string };
    if (rs.refreshType === 'interval') {
      if (!rs.unit || !['minute', 'hour', 'day'].includes(rs.unit)) {
        res.status(400).json({ error: 'Refresh interval unit is required' });
        return;
      }
      if (!rs.interval) {
        res.status(400).json({ error: 'Refresh interval is required' });
        return;
      }
      refreshConfig = { interval: calculateSeconds(Number(rs.interval), rs.unit) };
    } else {
      if (!rs.refreshTime) {
        res.status(400).json({ error: 'Refresh time is required' });
        return;
      }
      refreshConfig = { scheduled: rs.refreshTime };
    }

    const added = store.addPluginToPlaylist(playlistName, {
      plugin_id: pluginId,
      name: instanceName,
      plugin_settings: pluginSettings,
      refresh: refreshConfig,
      latest_refresh_time: null,
    });
    if (!added) {
      res.status(500).json({ error: 'Failed to add to playlist' });
      return;
    }

    res.json({ success: true, message: 'Scheduled refresh configured.' });
  } catch (err) {
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.post('/create_playlist', (req, res) => {
  const { playlist_name, start_time, end_time } = req.body || {};
  if (!playlist_name || !String(playlist_name).trim()) {
    res.status(400).json({ error: 'Playlist name is required' });
    return;
  }
  if (!start_time || !end_time) {
    res.status(400).json({ error: 'Start time and End time are required' });
    return;
  }
  if (store.getPlaylist(String(playlist_name))) {
    res.status(400).json({ error: `Playlist with name '${playlist_name}' already exists` });
    return;
  }
  store.addPlaylist(String(playlist_name), String(start_time), String(end_time));
  res.json({ success: true, message: 'Created new Playlist!' });
});

app.put('/update_playlist/:playlist_name', (req, res) => {
  const oldName = paramStr(req.params.playlist_name);
  const { new_name, start_time, end_time } = req.body || {};
  if (!new_name || !start_time || !end_time) {
    res.status(400).json({ success: false, error: 'Missing required fields' });
    return;
  }
  if (!store.getPlaylist(oldName)) {
    res.status(400).json({ error: `Playlist '${oldName}' does not exist` });
    return;
  }
  store.updatePlaylist(oldName, String(new_name), String(start_time), String(end_time));
  res.json({ success: true, message: `Updated playlist '${oldName}'!` });
});

app.delete('/delete_playlist/:playlist_name', (req, res) => {
  const name = paramStr(req.params.playlist_name);
  const playlist = store.getPlaylist(name);
  if (!playlist) {
    res.status(400).json({ error: `Playlist '${name}' does not exist` });
    return;
  }
  for (const inst of playlist.plugins) {
    const imgFile = path.join(store.pluginImageDir, getPluginInstanceImageFilename(inst.plugin_id, inst.name));
    if (fs.existsSync(imgFile)) fs.unlinkSync(imgFile);
  }
  store.deletePlaylist(name);
  res.json({ success: true, message: `Deleted playlist '${name}'!` });
});

// ==================== SETTINGS ROUTES ====================

app.get('/settings', (_req, res) => {
  res.render('settings.html', {
    device_settings: store.getConfig(),
    timezones: getAllTimezones(),
  });
});

app.post('/save_settings', upload.none(), (req, res) => {
  try {
    const form = (req.body || {}) as Record<string, string>;
    const { unit, interval, timeFormat, timezoneName } = form;

    if (!unit || !['minute', 'hour'].includes(unit)) {
      res.status(400).json({ error: 'Plugin cycle interval unit is required' });
      return;
    }
    if (!interval || !/^\d+$/.test(interval)) {
      res.status(400).json({ error: 'Refresh interval is required' });
      return;
    }
    if (!timezoneName) {
      res.status(400).json({ error: 'Time Zone is required' });
      return;
    }
    if (!timeFormat || !['12h', '24h'].includes(timeFormat)) {
      res.status(400).json({ error: 'Time format is required' });
      return;
    }

    const cycleSeconds = calculateSeconds(Number(interval), unit);
    if (cycleSeconds > 86400 || cycleSeconds <= 0) {
      res.status(400).json({ error: 'Plugin cycle interval must be less than 24 hours' });
      return;
    }

    const imageSettings: {
      saturation: number;
      brightness: number;
      sharpness: number;
      contrast: number;
      inky_saturation?: number;
    } = {
      saturation: Number.parseFloat(form.saturation || '1.0'),
      brightness: Number.parseFloat(form.brightness || '1.0'),
      sharpness: Number.parseFloat(form.sharpness || '1.0'),
      contrast: Number.parseFloat(form.contrast || '1.0'),
    };
    if (form.inky_saturation !== undefined) {
      imageSettings.inky_saturation = Number.parseFloat(form.inky_saturation || '0.5');
    }

    store.updateConfig({
      name: form.deviceName || 'InkyPi',
      orientation: form.orientation === 'vertical' ? 'vertical' : 'horizontal',
      inverted_image: form.invertImage || null,
      log_system_stats: form.logSystemStats || null,
      timezone: timezoneName,
      time_format: timeFormat === '24h' ? '24h' : '12h',
      plugin_cycle_interval_seconds: cycleSeconds,
      image_settings: imageSettings,
    });

    addLog('INFO', 'Updated device settings.');
    res.json({ success: true, message: 'Saved settings.' });
  } catch (err) {
    res.status(500).json({ error: `An error occurred: ${err instanceof Error ? err.message : String(err)}` });
  }
});

app.post('/shutdown', (req, res) => {
  const reboot = Boolean(req.body?.reboot);
  addLog('INFO', `${reboot ? 'Reboot' : 'Shutdown'} requested (simulated in web preview environment).`);
  res.json({ success: true });
});

app.get('/download-logs', (req, res) => {
  const hours = Number(req.query.hours || 2) || 2;
  const nowStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `inkypi_${nowStr}.log`;
  const content = [
    `# InkyPi Node.js Server Logs (requested last ${hours} hours)`,
    ...getLogs(),
  ].join('\n');

  res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
  res.type('text/plain');
  res.send(`${content}\n`);
});

// ==================== API KEYS ROUTES ====================

app.get('/api-keys', (_req, res) => {
  const entries = store.getEnvEntries().map(([key, val]) => ({
    key,
    masked: maskValue(val),
  }));
  res.render('apikeys.html', {
    entries,
    env_exists: fs.existsSync(store.getEnvPath()),
  });
});

app.post('/api-keys/save', (req, res) => {
  try {
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const existingMap = new Map(store.getEnvEntries());
    const validEntries: Array<[string, string]> = [];

    for (const entry of entries as Array<{ key?: string; value?: string; keepExisting?: boolean }>) {
      const key = String(entry.key || '').trim();
      if (!key) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        res.status(400).json({ error: `Invalid key format: ${key}` });
        return;
      }
      const value = entry.keepExisting ? existingMap.get(key) || '' : String(entry.value || '').trim();
      validEntries.push([key, value]);
    }

    if (store.saveEnvEntries(validEntries)) {
      addLog('INFO', `Saved ${validEntries.length} API key(s).`);
      res.json({
        success: true,
        message: `Saved ${validEntries.length} API key(s).`,
      });
    } else {
      res.status(500).json({ error: 'Failed to write .env file' });
    }
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ==================== BOOTSTRAP ====================

async function startServer(): Promise<void> {
  if (!fs.existsSync(store.currentImageFile)) {
    try {
      const startupPng = await generateStartupImage(store.getResolution());
      await displayImageBuffer(store, startupPng);
      addLog('INFO', 'Generated initial InkyPi startup display image.');
    } catch (err) {
      addLog('ERROR', `Failed generating startup image: ${String(err)}`);
    }
  }

  app.listen(PORT, HOST, () => {
    addLog('INFO', `InkyPi server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
