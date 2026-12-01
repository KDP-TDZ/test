// Placeholder entrypoint for Vercel pre-build function discovery; overwritten by `npm run build:api`.
export default function handler(_req, res) {
  res.statusCode = 503;
  res.end('API bundle not built');
}
