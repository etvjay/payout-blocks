import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const page = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

test('owner and payee pages say earlier on-chain rulings were not made by a live model', () => {
  for (const name of ['owner.html', 'payee.html']) {
    const html = page(name);
    assert.ok(!html.includes('Judgments are advisory until a live model run passes.'), `${name} keeps the old advisory line`);
    assert.ok(html.includes('Earlier on-chain rulings were not made by a live model.'), `${name} lacks the new line`);
  }
});

test('the payee page says where the brief and the delivery text go', () => {
  const html = page('payee.html');
  assert.ok(!html.includes('the decisions page says so'), 'the payee page still claims the decisions page names a fake model');
  assert.ok(html.includes('DeepSeek V4.1 Flash on Nebius'), 'the payee page does not name the model that reads the texts');
  assert.ok(html.includes('Nebius data terms for this use are not confirmed'), 'the payee page does not state the open data terms');
});
