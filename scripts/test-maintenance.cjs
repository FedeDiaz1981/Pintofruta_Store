const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHmac } = require('node:crypto');
const ts = require('typescript');
const { NextRequest } = require('next/server');

function load(file, overrides = {}) {
  const result = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, { exports: result.exports, module: result, require: name => overrides[name] || require(name), process, Buffer, Response });
  return result.exports;
}

const original = { ...process.env };
try {
  process.env.AUTH_SESSION_SECRET = 'maintenance-test-secret';
  process.env.MAINTENANCE_ADMIN_PATH = '/private-test-937';
  const helpers = load('src/lib/maintenance.ts');
  function proxy(mode, admin) {
    process.env.MAINTENANCE_MODE = mode;
    process.env.MAINTENANCE_ADMIN_ENABLED = admin;
    return load('src/proxy.ts', { '@/lib/maintenance': helpers }).proxy;
  }
  function session(role, expiresAt = Date.now() + 60000) {
    const body = Buffer.from(JSON.stringify({ role, expiresAt })).toString('base64url');
    return `${body}.${createHmac('sha256', process.env.AUTH_SESSION_SECRET).update(body).digest('base64url')}`;
  }
  function request(path, cookie, options = {}) {
    return new NextRequest(`https://example.test${path}`, { ...options, headers: { ...(cookie ? { cookie: `pintofruta_session=${cookie}` } : {}), ...options.headers } });
  }
  let handler = proxy('false', 'true');
  assert.equal(handler(request('/')), undefined);
  handler = proxy('true', 'false');
  for (const path of ['/', '/admin', '/private-test-937', '/api/admin/upload-image', '/_next/static/app.js']) assert.equal(handler(request(path, session('Administrador'))).status, 503);
  handler = proxy('true', 'true');
  for (const path of ['/', '/galeria', '/admin', '/maintenance-admin', '/api/admin/upload-image']) assert.equal(handler(request(path)).status, 503);
  assert.match(handler(request('/private-test-937')).headers.get('x-middleware-rewrite'), /maintenance-admin$/);
  assert.equal(handler(request('/_next/static/app.js')).status, 200);
  assert.equal(handler(request('/api/admin/upload-image', session('Administrador'))).status, 200);
  assert.equal(handler(request('/api/admin/upload-image', session('Cliente'))).status, 503);
  assert.equal(handler(request('/api/admin/upload-image', session('Administrador', 1))).status, 503);
  assert.equal(handler(request('/api/admin/upload-image', `${session('Administrador')}tampered`)).status, 503);
  assert.equal(handler(request('/galeria', session('Administrador'))).status, 503);
  assert.equal(handler(request('/admin', session('Administrador'))).status, 503);
  assert.equal(handler(request('/admin', session('Administrador'), { method: 'POST', headers: { 'next-action': 'test' } })).status, 200);
  console.log('OK: mantenimiento total, acceso privado, sesiones y bloqueo público.');
} finally {
  for (const key of ['AUTH_SESSION_SECRET', 'MAINTENANCE_ADMIN_PATH', 'MAINTENANCE_MODE', 'MAINTENANCE_ADMIN_ENABLED']) {
    if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
  }
}
