// `npm run next:chrome`: start posting Chrome on port 9333 only during a registration job.
// That Chrome uses its own profile (D:\chrome-posting), so connecting does not ask for debugging approval.
process.env.POSTGEN_BROWSER_CDP_ENDPOINT ||= 'http://127.0.0.1:9333';
await import('./server.mjs');
