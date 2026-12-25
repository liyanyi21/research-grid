const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../plugin/content/display.js');
const ordered = (sort, rows) => [...rows].sort((a, b) => D.compareRows(sort, a, b)).map(row => row.key);
const row = (key, extras = {}) => ({ key, title: key, ...extras });
const rated = (key, rating) => row(key, { rating });

test('sort groups expose both directions, retain stored legacy IDs and normalize unsupported input', () => {
  assert.deepEqual(D.SORT_GROUPS.map(group => group.id), ['title', 'author', 'year', 'venue', 'ranking', 'dateAdded']);
  const ids = D.SORT_GROUPS.flatMap(group => [group.ascending.id, group.descending.id]);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['title', 'author', 'yearAsc', 'yearDesc', 'rankAsc', 'rankDesc']) assert.equal(D.normalizeSort(id), id);
  for (const id of ids) assert.equal(D.normalizeSort(id), id);
  for (const invalid of [null, undefined, '', 'random', 'constructor', {}, 12, ['title']]) assert.equal(D.normalizeSort(invalid), 'title');
  assert.ok(Object.isFrozen(D.SORT_GROUPS));
  assert.ok(D.SORT_GROUPS.every(group => Object.isFrozen(group) && Object.isFrozen(group.ascending) && Object.isFrozen(group.descending)));
  assert.equal(D.COLUMNS.find(column => column.id === 'ranking').label, 'Ranking');
  assert.deepEqual(D.normalize({ metadataColumns: ['ranking', 'ranking', 'year'] }).metadataColumns, ['ranking', 'year']);
});

test('year sorts numerically and keeps missing or invalid years last in both directions', () => {
  const rows = [row('unknown', { year: 'n.d.' }), row('new', { year: '2026' }), row('old', { year: 1999 }),
    row('middle', { metadata: { year: '2020' } }), row('empty', { year: '' }), row('not-number', { year: NaN })];
  assert.deepEqual(ordered('yearAsc', rows).slice(0, 3), ['old', 'middle', 'new']);
  assert.deepEqual(ordered('yearDesc', rows).slice(0, 3), ['new', 'middle', 'old']);
  for (const sort of ['yearAsc', 'yearDesc']) {
    assert.deepEqual(new Set(ordered(sort, rows).slice(3)), new Set(['unknown', 'empty', 'not-number']));
    assert.ok(D.compareRows(sort, row('valid', { year: '2026' }), row('missing', { year: 0 })) < 0);
  }
});

test('title, author and venue offer reverse order while blank text remains last', () => {
  const titles = [row('ten', { title: 'Paper 10' }), row('blank', { title: '' }), row('two', { title: 'Paper 2' })];
  assert.deepEqual(ordered('title', titles), ['two', 'ten', 'blank']);
  assert.deepEqual(ordered('titleDesc', titles), ['ten', 'two', 'blank']);
  assert.deepEqual(ordered('not-a-sort', titles), ordered('title', titles));
  const authors = [row('z', { authors: 'Zhang' }), row('a', { metadata: { creators: 'Adams' } }), row('empty', { authors: ' ' })];
  assert.deepEqual(ordered('author', authors), ['a', 'z', 'empty']);
  assert.deepEqual(ordered('authorDesc', authors), ['z', 'a', 'empty']);
  const venues = [row('z', { metadata: { publicationTitle: 'Zoology' } }), row('a', { publicationTitle: 'Aviation' }), row('empty')];
  assert.deepEqual(ordered('venue', venues), ['a', 'z', 'empty']);
  assert.deepEqual(ordered('venueDesc', venues), ['z', 'a', 'empty']);
});

test('date-added sorting compares instants, handles Zotero UTC timestamps and leaves invalid dates last', () => {
  const rows = [row('later', { metadata: { dateAdded: '2026-11-20 02:00:00' } }),
    row('earlier', { metadata: { dateAdded: '2026-11-20T08:00:00+08:00' } }),
    row('between', { dateAdded: '2026-11-20T01:00:00Z' }), row('empty'),
    row('invalid', { metadata: { dateAdded: '2026-02-30 00:00:00' } })];
  assert.deepEqual(ordered('dateAddedAsc', rows).slice(0, 3), ['earlier', 'between', 'later']);
  assert.deepEqual(ordered('dateAddedDesc', rows).slice(0, 3), ['later', 'between', 'earlier']);
  for (const sort of ['dateAddedAsc', 'dateAddedDesc']) {
    assert.deepEqual(new Set(ordered(sort, rows).slice(3)), new Set(['empty', 'invalid']));
    assert.ok(D.compareRows(sort, row('valid', { dateAdded: '2026-02-28' }), row('invalid-hour', { dateAdded: '2026-02-28 25:00:00' })) < 0);
  }
});

test('personal star rating preserves sort IDs with five-to-one and one-to-five directions', () => {
  const rows = [rated('three', 3), rated('five', 5), rated('one', 1), rated('four', 4), rated('two', 2), row('unrated')];
  assert.deepEqual(ordered('rankAsc', rows), ['five', 'four', 'three', 'two', 'one', 'unrated']);
  assert.deepEqual(ordered('rankDesc', rows), ['one', 'two', 'three', 'four', 'five', 'unrated']);
  const group = D.SORT_GROUPS.find(group => group.id === 'ranking');
  assert.equal(group.label, 'Ranking（星级评分）');
  assert.equal(group.ascending.label, '5 星 → 1 星');
  assert.equal(group.descending.label, '1 星 → 5 星');
});

test('personal star rating accepts only numeric integers from one to five and ignores publication ranking data', () => {
  const invalid = [rated('zero', 0), rated('negative', -1), rated('six', 6), rated('fraction', 2.5),
    rated('nan', NaN), rated('infinite', Infinity), rated('numeric-string', '5'), rated('boolean', true),
    rated('null', null), row('display-only', { metadata: { ranking: '★★★★★' } }),
    row('publication-rank', { ranking: { scheme: 'CAS', level: 1 }, metadata: { ranking: 'CAS 1区' } })];
  const rows = [...invalid, rated('five', 5), rated('one', 1)];
  for (const sort of ['rankAsc', 'rankDesc']) {
    assert.deepEqual(new Set(ordered(sort, rows).slice(0, 2)), new Set(['five', 'one']));
    assert.deepEqual(new Set(ordered(sort, rows).slice(2)), new Set(invalid.map(item => item.key)));
  }
  const actualRating = row('personal', { rating: 4, ranking: { scheme: 'JCR', level: 1 }, metadata: { ranking: 'Q1' } });
  assert.ok(D.compareRows('rankAsc', rated('five', 5), actualRating) < 0);
  assert.ok(D.compareRows('rankDesc', rated('one', 1), actualRating) < 0);
});

test('ties use a fixed title and stable identity fallback without mutating row metadata', () => {
  const rows = [row('B', { title: 'Same', year: '2026', metadata: { dateAdded: '2026-11-20 01:00:00' }, rating: 3 }),
    row('A', { title: 'Same', year: '2026', metadata: { dateAdded: '2026-11-20 01:00:00' }, rating: 3 }),
    row('C', { title: 'Earlier title', year: '2026', metadata: { dateAdded: '2026-11-20 01:00:00' }, rating: 3 })];
  const before = structuredClone(rows);
  for (const item of rows) { Object.freeze(item.metadata); Object.freeze(item); }
  for (const sort of ['yearAsc', 'yearDesc', 'dateAddedAsc', 'dateAddedDesc', 'rankAsc', 'rankDesc']) {
    assert.deepEqual(ordered(sort, rows), ['C', 'A', 'B']);
    assert.deepEqual(ordered(sort, [...rows].reverse()), ['C', 'A', 'B']);
  }
  assert.deepEqual(rows, before);
});

test('all catalog comparators form consistent orders for valid, missing and mixed metadata', () => {
  const rows = [rated('five', 5), rated('two', 2), row('year', { year: '2026' }),
    row('blank', { title: '', authors: '' }), row('venue', { metadata: { publicationTitle: 'A', dateAdded: '2020-01-01' } }),
    row('author', { authors: 'B', year: '1999' })];
  const sign = value => value === 0 ? 0 : value < 0 ? -1 : 1;
  for (const sort of D.SORT_GROUPS.flatMap(group => [group.ascending.id, group.descending.id])) {
    for (const a of rows) for (const b of rows) {
      assert.equal(sign(D.compareRows(sort, a, b)), -sign(D.compareRows(sort, b, a)) || 0, sort);
      for (const c of rows) {
        if (D.compareRows(sort, a, b) <= 0 && D.compareRows(sort, b, c) <= 0) assert.ok(D.compareRows(sort, a, c) <= 0, sort);
      }
    }
  }
});
