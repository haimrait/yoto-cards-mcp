import { spawn } from 'node:child_process';

/** Opens a web address in this computer's own browser. False when nothing could be started. */
export function openInBrowser(url: string): Promise<boolean> {
  // On Windows, `cmd /c start` would cut the address at its first "&".
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  return new Promise(resolve => {
    try {
      const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => resolve(true));
      child.unref();
    } catch {
      resolve(false);
    }
  });
}
