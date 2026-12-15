import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, isLang, spokenToken, t, waitIn } from '../server/i18n.js';

test('every language has every phrase', () => {
  const keys = Object.keys(t('en')).sort();
  for (const { code } of LANGS) {
    assert.deepEqual(Object.keys(t(code)).sort(), keys, `${code} is missing phrases`);
    for (const [k, v] of Object.entries(t(code))) {
      if (typeof v === 'function') assert.equal(typeof v('C007', 'Room 1'), 'string', `${code}.${k}`);
    }
    assert.equal(t(code).digits.length, 10);
  }
});

test('unknown languages fall back to English', () => {
  assert.equal(isLang('hi'), true);
  assert.equal(isLang('xx'), false);
  assert.equal(t('xx'), t('en'));
});

test('tokens are read out letter by letter, then digit by digit', () => {
  assert.equal(spokenToken('C007', 'en'), 'C, zero zero seven');
  assert.equal(spokenToken('P12', 'hi'), 'P, एक दो');
  assert.match(spokenToken('L3', 'bn'), /^L, /);
});

test('waits are worded in the patient’s language', () => {
  assert.equal(waitIn(600, 'en'), 'about 10 min');
  assert.equal(waitIn(600, 'hi'), 'लगभग 10 मिनट');
  assert.equal(waitIn(null, 'bn'), 'বন্ধ');
});
