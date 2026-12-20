// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokens, criticalItems, compare } from '../docs/js/readback.js';

test('tokens split units off numbers and keep clock times', () => {
  assert.deepEqual(tokens('Take 500mg at 8:30.'), ['take', '500', 'mg', 'at', '8:30']);
});

test('critical items find numbers, number words, negations, units, days, names', () => {
  const items = criticalItems('Take two pills each morning with *Amoxicillin*. Do not drive on Friday, Maria.');
  const keys = items.map((i) => i.kind + ':' + i.key);
  for (const k of ['number:2', 'unit:pill', 'unit:morn', 'negation:neg', 'day:friday', 'term:amoxicillin', 'term:maria']) {
    assert.ok(keys.includes(k), k + ' missing from ' + keys.join(','));
  }
});

test('sentence-start capitals are not treated as names', () => {
  const items = criticalItems('Please wait here. Thanks.');
  assert.equal(items.filter((i) => i.kind === 'term').length, 0);
});

test('real round trip from the API: prescription lost -> check', () => {
  const r = compare('Hello. Your prescription is ready. Please sign here.', 'Hello, Dr. Spriggen! Please sign up here.');
  assert.equal(r.verdict, 'check');
  assert.ok(r.overlap < 1);
});

test('number words and digits match each other', () => {
  const r = compare('Take 2 pills every day.', 'Take two pills every day.');
  assert.equal(r.verdict, 'clear');
  assert.deepEqual(r.missing, []);
});

test('lost number is risky', () => {
  const r = compare('Take 3 pills a day.', 'Take pills a day.');
  assert.equal(r.verdict, 'risky');
  assert.equal(r.missing[0].kind, 'number');
  assert.ok(r.card.includes('3'));
});

test('lost negation is risky', () => {
  const r = compare('Do not take it with alcohol.', 'Take it with alcohol.');
  assert.equal(r.verdict, 'risky');
});

test('added negation is risky', () => {
  const r = compare('You can eat before the test.', 'You cannot eat before the test.');
  assert.equal(r.verdict, 'risky');
  assert.equal(r.addedNegation, true);
});

test('plural and tense differences still count as matches', () => {
  const r = compare('Your refill is ready on Monday.', 'Your refills ready Monday.');
  assert.equal(r.verdict, 'clear');
});

test('empty read-back is never clear', () => {
  assert.notEqual(compare('Room 4, second floor.', '').verdict, 'clear');
});

test('lost key noun is flagged even when overlap looks fine', () => {
  const r = compare('Do you have any allergies?', 'Do you have any success?');
  assert.equal(r.verdict, 'check');
  assert.ok(r.lostKeyWords.includes('allergi'));
});

test('synonyms are not flagged', () => {
  assert.equal(compare('The restroom is on the second floor.', 'The bathroom is on the second floor.').verdict, 'clear');
});
