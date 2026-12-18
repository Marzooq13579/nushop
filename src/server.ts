import { spawn } from 'node:child_process';
import { createApp } from './app.ts';
import { extract, helpRetriever } from './providers/gemini.ts';
import { catalog } from './catalog/index.ts';

/**
 * Start the HTTP process using the already loaded catalog. This is the startup sequence before
 * requests arrive.
 *
 * Flow: Warm help retrieval in the background, report catalog statistics, inject extract into
 * createApp and call listen on the configured host and port.
 *
 * @example
 * Input: No host or port override, default port free
 * Output: Express listens at http://127.0.0.1:3000.
 *
 * @example
 * Input: PORT=3100 and BROWSER=none, port free
 * Output: The server listens on 3100 without launching a browser.
 */
void helpRetriever.warm();
console.info('Catalog', catalog.stats);
const app = createApp(extract);
const host = process.env.NUSHOP_HOST || '127.0.0.1';
const preferred = Number(process.env.PORT || 3000);

/**
 * Bind the app and report the actual address only after the operating system confirms it. The
 * function returns immediately while events handle startup.
 *
 * Flow: On a busy requested port, retry once with port zero. On success optionally open the
 * browser. Other binding errors set a failing exit code.
 *
 * @example
 * Input: listen(3000) with port 3000 occupied
 * Output: Calls listen(0) and prints the assigned port on success.
 *
 * @example
 * Input: listen(3100) with a free port and no --open flag
 * Output: Prints the URL for port 3100 without spawning a browser.
 */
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
