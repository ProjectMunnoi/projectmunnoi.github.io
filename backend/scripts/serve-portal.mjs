import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
const root = new URL('../../', import.meta.url);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1) || 'index.html';
  if (
    !/^(index\.html|community(?:-[a-z]+)?\.(js|css|json)|assets\/[A-Za-z0-9._/-]+)$/.test(path) ||
    path.includes('..') ||
    !['HEAD', 'GET'].includes(req.method)
  ) {
    res.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(new URL(path, root));
    res.writeHead(200, {
      'Content-Type': types[extname(path)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(4173, '127.0.0.1', () => console.log('Portal en http://127.0.0.1:4173'));
