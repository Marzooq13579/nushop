import { spawn } from 'node:child_process';
import { createApp } from './app.ts';
import { extract, helpRetriever } from './providers/gemini.ts';
import { catalog } from './catalog/index.ts';

void helpRetriever.warm();
console.info('Catalog', catalog.stats);
const app = createApp(extract);
const host = process.env.NUSHOP_HOST || '127.0.0.1';
const preferred = Number(process.env.PORT || 3000);

function listen(port: number) {
  const server = app.listen(port, host);
  server.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && port !== 0) {
      console.warn('Port ' + port + ' is busy. Choosing an available port.');
      listen(0);
      return;
    }
    console.error('Cannot start NuShop:', err.message);
    process.exitCode = 1;
  });
  server.once('listening', () => {
    const address = server.address();
    if (!address || typeof address === 'string') return;
    const url = 'http://' + host + ':' + address.port;
    console.log('NuShop is ready at ' + url + '\nKeep this terminal open. Press Ctrl+C to stop.');
    if (!process.argv.includes('--open') || process.env.BROWSER === 'none') return;
    const opener =
      process.platform === 'win32'
        ? 'explorer.exe'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open';
    const browser = spawn(opener, [url], { stdio: 'ignore', windowsHide: true });
    browser.on('error', () => console.warn('Open ' + url + ' in your browser.'));
    browser.unref();
  });
}
listen(preferred);
