import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The regular suite sets NODE_ENV=test. Start a fresh process to exercise the
// actual production import path and ensure no valid database is needed.
const runProduction = (overrides) => {
  const script = `
    import assert from 'node:assert/strict';
    import request from 'supertest';
    const { default: handler } = await import('./api/index.js');
    const origin = 'https://civitraq-web.vercel.app';
    const root = await request(handler).get('/');
    assert.equal(root.status, 200);
    assert.equal(root.body.documentation, '/api/docs/');
    const live = await request(handler).get('/health/live/');
    assert.equal(live.status, 200);
    const ready = await request(handler).get('/health/ready');
    assert.equal(ready.status, 503);
    assert.equal(ready.body.status, 'not_ready');
    assert.equal(ready.body.db, 'down');
    assert.equal((await request(handler).get('/api/openapi.json')).body.info.title, 'CiviTraq API');
    assert.equal((await request(handler).get('/api/docs/')).status, 200);
    assert.match((await request(handler).get('/api/docs/swagger-ui.css')).headers['content-type'], /text\\/css/);
    const preflight = await request(handler).options('/api/v1/auth/login')
      .set('Origin', origin).set('Access-Control-Request-Method', 'POST');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], origin);
    for (const [method, path] of [
      ['post', '/api/v1/auth/login'],
      ['get', '/api/v1/departments'],
      ['get', '/api/v1/jobs/sla'],
      ['get', '/open311/v2/services.json'],
      ['get', '/uploads/sample.jpg'],
    ]) {
      const response = await request(handler)[method](path).set('Origin', origin);
      assert.equal(response.status, 503);
      assert.equal(response.body.error.code, 'SERVICE_NOT_CONFIGURED');
      assert.equal(response.headers['access-control-allow-origin'], origin);
      assert.equal(response.body.requestId, response.headers['x-request-id']);
      assert.doesNotMatch(JSON.stringify(response.body), /mongodb|JWT_SECRET|password@/i);
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: new URL('../', import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      MONGODB_URI: '',
      JWT_SECRET: 'x'.repeat(48),
      CORS_ORIGINS: 'https://civitraq-web.vercel.app',
      ...overrides,
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
};

test('missing MongoDB configuration does not crash production cold starts', () => {
  runProduction({});
});

test('weak production signing credentials fail closed even with a MongoDB URI', () => {
  runProduction({ MONGODB_URI: 'mongodb://127.0.0.1:1/civitraq', JWT_SECRET: 'weak' });
});

test('Vercel directs the public API root to the web app without redirecting API paths', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.redirects, [{ source: '/', destination: 'https://civitraq-web.vercel.app/', permanent: false }]);
  assert.equal(config.rewrites[0].destination, '/api');
});
