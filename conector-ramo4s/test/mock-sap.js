// Servidor falso que imita o Service Layer do B1 e o S/4HANA, para testes.
import http from 'node:http';

export function startMock() {
  const state = { sessions: new Set(), tokens: new Set(), posts: [], expireNextToken: false };
  const items = Array.from({ length: 7 }, (_, i) => ({ ItemCode: 'A' + i, ItemName: 'Item ' + i }));
  const plants = [{ Plant: '1010', PlantName: 'Fábrica' }, { Plant: '1020', PlantName: 'CD' }, { Plant: '1030', PlantName: 'Loja' }];
  const json = (res, s, o, h = {}) => { res.writeHead(s, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
  const basicOk = (req) => req.headers.authorization === 'Basic ' + Buffer.from('COMM:pw').toString('base64');

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = u.pathname;
      // ---------- B1 Service Layer ----------
      if (p === '/b1s/v1/Login' && req.method === 'POST') {
        const b = JSON.parse(body);
        if (b.Password !== 'b1pw') return json(res, 401, { error: { code: -304, message: { lang: 'en-us', value: 'Fail to get DB Credentials' } } });
        const sid = 'S' + Math.random();
        state.sessions.add(sid);
        return json(res, 200, { SessionId: sid, Version: '1000190', SessionTimeout: 30 }, state.noCookies ? {} : { 'Set-Cookie': [`B1SESSION=${sid}; path=/b1s; HttpOnly`, 'ROUTEID=.node1; path=/b1s'] });
      }
      if (p === '/b1s/v1/Logout') { state.sessions.delete((req.headers.cookie || '').match(/B1SESSION=([^;]+)/)?.[1]); res.writeHead(204); return res.end(); }
      if (p === '/b1s/v1/Items') {
        const sid = (req.headers.cookie || '').match(/B1SESSION=([^;]+)/)?.[1];
        if (!state.sessions.has(sid) || (!state.noCookies && !/ROUTEID/.test(req.headers.cookie))) return json(res, 401, { error: { message: { value: 'Invalid session' } } });
        const size = Number((req.headers.prefer || '').match(/maxpagesize=(\d+)/)?.[1] || 20);
        const skip = Number(u.searchParams.get('$skip') || 0);
        state.lastItemsQuery = u.search;
        const page = items.slice(skip, skip + size);
        const out = { value: page };
        if (skip + size < items.length) out['odata.nextLink'] = `Items?$select=ItemCode,ItemName&$skip=${skip + size}`;
        return json(res, 200, out);
      }
      // ---------- S/4HANA ----------
      const svc = p.match(/^\/sap\/opu\/odata\/sap\/(API_PRODUCT_SRV|API_BUSINESS_PARTNER|ZAUX)(\/.*)?$/);
      if (svc) {
        if (!basicOk(req)) return json(res, 401, { error: { message: { value: 'Unauthorized' } } });
        const rest = svc[2] || '/';
        if (rest === '/' && req.method === 'GET') {
          const h = {};
          if (req.headers['x-csrf-token'] === 'Fetch') { const t = 'T' + Math.random(); state.tokens.add(t); h['x-csrf-token'] = t; h['Set-Cookie'] = ['SAP_SESSIONID=abc; path=/']; }
          return json(res, 200, { d: { EntitySets: svc[1] === 'ZAUX' ? ['I_Plant'] : ['A_Product', 'A_ProductPlant'] } }, h);
        }
        if (rest === '/I_Plant') {
          const skip = Number(u.searchParams.get('$skip') || 0);
          const out = { d: { results: plants.slice(skip, skip + 2).map((x) => ({ __metadata: { uri: 'x' }, ...x })) } };
          if (skip + 2 < plants.length) out.d.__next = `${p}?$skip=${skip + 2}&$format=json`;
          return json(res, 200, out);
        }
        if (req.method === 'POST') {
          const tok = req.headers['x-csrf-token'];
          if (state.expireNextToken) { state.expireNextToken = false; state.tokens.delete(tok); }
          if (!state.tokens.has(tok) || !/SAP_SESSIONID/.test(req.headers.cookie || '')) return json(res, 403, { error: { message: { value: 'CSRF token validation failed' } } }, { 'x-csrf-token': 'Required' });
          const b = JSON.parse(body);
          if (!b.Product && !b.BusinessPartnerCategory) return json(res, 400, { error: { message: { lang: 'en', value: 'Product number missing' } } });
          state.posts.push(b);
          return json(res, 201, { d: { ...b, BusinessPartner: b.BusinessPartnerCategory ? '1000' + state.posts.length : undefined } });
        }
      }
      json(res, 404, { error: { message: { value: 'Not found' } } });
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, state, base: `http://127.0.0.1:${server.address().port}` })));
}
