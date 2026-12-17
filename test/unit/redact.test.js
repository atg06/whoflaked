import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactValue, redactName, isSensitiveName, HIDDEN } from '../../src/core/redact.js';

test('[OZ-009] sensitive names: broad list, any case, split by _ . camelCase', () => {
  for (const n of ['DSN', 'x.db_dsn', 'jwt', 'app.JWT_TOKEN', 'SECRET', 'api_key', 'apiKey', 'x.PW', 'DB_PWD', 'user_passwd', 'Password', 'cookie', 'session_id', 'salt', 'AUTH', 'x.authHeader', 'credentials', 'private_key', 'tls_cert', 'signature', "CONFIG['password']", 'm.SECRET_KEY']) {
    assert.ok(isSensitiveName(n), n);
  }
  for (const n of ['app_state.CACHE', "app_state.SETTINGS['locale']", 'm.FLAGS', 'x.author']) assert.ok(!isSensitiveName(n), n);
});

test('[OZ-009] credentials inside URLs and DSNs are masked, the rest of the URL stays', () => {
  assert.equal(redactText("'postgres://admin:hunter2pw@db.internal/prod'"), "'postgres://***@db.internal/prod'");
  assert.equal(redactText('https://abc123SENTRYKEY@sentry.io/1'), 'https://***@sentry.io/1');
  assert.equal(redactText('https://example.com/a?token=abc123&x=1'), `https://example.com/a?token=${HIDDEN}&x=1`);
});

test('[OZ-009] JWT-like values, long high-entropy strings and Bearer headers are hidden; ordinary text is not', () => {
  assert.ok(!redactText('eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxMjMifQ.abcDEF123_-xyz').includes('eyJ'));
  assert.ok(!redactText("'k': 'sk_" + "live_4eC39HqLyjWDarjtT1zdp7dc'").includes('4eC39'));
  assert.ok(!redactText('a3f5c9d8e7b6a5f4c3d2e1f0a9b8c7d6').includes('a3f5c9'));
  assert.ok(!redactText('Authorization: Bearer abcdef123456789').includes('abcdef'));
  for (const ok of ["['item']", "'en'", '[]', '12345678901234567890123456', 'package.module.attribute', 'a_long_identifier_name_without_digits', '/usr/lib/python3/site-packages/x']) assert.equal(redactText(ok), ok);
});

test('[OZ-009] dict repr: values of sensitive keys are hidden inside the whole repr, nested values included', () => {
  const out = redactText("{'service': 'x', 'password': 'p w', 'nested': {'token': {'a': 1}}, 'creds': ('u', 'p'), 'secret_key': 5, 'locale': 'en'}");
  assert.equal(out, `{'service': 'x', 'password': ${HIDDEN}, 'nested': {'token': ${HIDDEN}}, 'creds': ('u', 'p'), 'secret_key': ${HIDDEN}, 'locale': 'en'}`);
  assert.equal(redactText('{"password":"p","a":1}'), `{"password":${HIDDEN},"a":1}`);
  assert.equal(redactText('password=hunter2 user=bob'), `password=${HIDDEN} user=bob`);
});

test('[OZ-009] redactValue hides by name; redactName scrubs a secret dict key but leaves normal names', () => {
  assert.equal(redactValue('m.DSN', 'anything'), HIDDEN);
  assert.equal(redactValue('m.CACHE', "['item']"), "['item']");
  assert.equal(redactName("m.SETTINGS['locale']"), "m.SETTINGS['locale']");
  assert.ok(!redactName("m.TOKENS['AbCdEfGhIjKlMnOpQrStUvWx12345']").includes('AbCdEf'));
});
