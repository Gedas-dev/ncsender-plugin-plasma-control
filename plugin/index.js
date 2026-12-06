import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const resolveServerPort = (pluginSettings = {}, appSettings = {}) => {
  const appPort = Number.parseInt(appSettings?.senderPort, 10);
  if (Number.isFinite(appPort)) {
    return appPort;
  }
  const pluginPort = Number.parseInt(pluginSettings?.port, 10);
  if (Number.isFinite(pluginPort)) {
    return pluginPort;
  }
  return 8090;
};

// Older ncSender versions that load plugins in Node use this file to open the
// window. ncSender 2 opens config.html itself and runs commands.js.
// No logging through the plugin context: it has crashed the packaged app.
export async function onLoad(ctx) {
  ctx.registerToolMenu('Plasma & Laser Control', async () => {
    const storedSettings = ctx.getSettings() || {};
    const appSettings = ctx.getAppSettings() || {};
    const serverPort = resolveServerPort(storedSettings, appSettings);

    let html = readFileSync(join(__dirname, 'config.html'), 'utf-8');
    html = html.replace(/__SERVER_PORT__/g, String(serverPort));

    ctx.showDialog('Plasma & Laser Control', html, { closable: true, width: '1180px' });
  }, { clientOnly: true, icon: 'icon.png' });
}

export function onUnload() {
  console.log('[PLUGIN:com.gedasdev.plasmacontrol] Plasma & Laser Control plugin unloaded');
}
