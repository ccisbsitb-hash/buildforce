// Tiny stand-in for Supabase's Kong gateway (local development only).
const http = require('http');
const routes = { '/auth/v1': ['auth', 9999], '/rest/v1': ['rest', 3000], '/storage/v1': ['storage', 5000] };
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,apikey,content-type,x-client-info,x-upsert,x-supabase-api-version');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const prefix = Object.keys(routes).find((p) => req.url.startsWith(p));
  if (!prefix) { res.writeHead(404); return res.end('not found'); }
  const [host, port] = routes[prefix];
  const p = http.request({ host, port, path: req.url.slice(prefix.length) || '/', method: req.method, headers: req.headers }, (r) => {
    const h = { ...r.headers }; delete h['access-control-allow-origin'];
    res.writeHead(r.statusCode, h); r.pipe(res);
  });
  p.on('error', (e) => { res.writeHead(502); res.end(e.message); });
  req.pipe(p);
}).listen(54321, () => console.log('gateway on :54321'));
