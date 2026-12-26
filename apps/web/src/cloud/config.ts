/**
 * Build-time settings for where the app is hosted (set in the host's
 * environment, e.g. Vercel → Settings → Environment Variables):
 *
 *   VITE_CLOUD=off     a drawing-only site with no server: no sign-in, cloud
 *                      drawings or collaboration (drawings save as files)
 *   VITE_LIVE=off      accounts and cloud drawings without live collaboration
 *                      (an API on a serverless host, which can't keep sockets
 *                      open); cloud drawings autosave instead
 *   VITE_LIVE_URL=wss://api.example.com
 *                      where live-collaboration sockets connect when the site
 *                      proxies /v1 to an API on another host (sockets can't
 *                      go through the proxy)
 */
export const CLOUD_ENABLED = import.meta.env.VITE_CLOUD !== 'off';
export const LIVE_URL = (import.meta.env.VITE_LIVE_URL as string | undefined)?.replace(/\/+$/, '') || undefined;
export const LIVE_ENABLED = CLOUD_ENABLED && import.meta.env.VITE_LIVE !== 'off';
