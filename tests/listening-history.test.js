const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { ListeningHistory, historyMatches } = vm.runInNewContext(
    fs.readFileSync('listening-history.js', 'utf8') + '\n({ListeningHistory,historyMatches})',
    { crypto:require('node:crypto') });

test('record only opt-in metadata, isolate plays and exclude pauses and jumps', () => {
    const saved = [];
    const h = Object.assign(Object.create(ListeningHistory.prototype), {
        days:'off', write:async run => run({put:row => saved.push(row)}), changed() {}
    });
    const s = { track:'Alice', artist:'PEGGY', trackToken:'private', audioURL:'private', stationName:'My Radio' };
    h.sample(s, 0, 0);
    assert.equal(saved.length,0);
    h.days = 'forever';
    h.sample(s, 0, 0);
    h.sample(s, 3, 3000);
    h.interrupt();
    h.sample(s, 230, 8000);
    h.sample(s, 232, 10000);
    h.sample({...s, trackToken:'another'}, 0, 11000);
    assert.equal(saved.at(-2).seconds,5);
    assert.notEqual(saved.at(-2).id, saved.at(-1).id);
    assert.ok(historyMatches(saved[0], 'peggy', '', 'radio'));
    assert.ok(!historyMatches(saved[0], 'peggy', '', 'shuffle'));
    assert.ok(!JSON.stringify(saved).includes('private'));
});

test('Wrapped separates years, ignores short skips in charts, and finds new artists', () => {
    const totals = vm.runInNewContext(fs.readFileSync('listening-history.js', 'utf8') + '\nrecap(2027)');
    for (const [year, artist, seconds] of [[2027,'A',60],[2027,'B',180],[2027,'C',5],[2026,'B',90]]) {
        totals.visit({started:new Date(year,4,22,23).getTime(), artist, title:'Single', station:'Radio', seconds});
    }
    const summary = totals.result();
    assert.equal(summary.previous,2);
    assert.equal(summary.plays,2);
    assert.equal(summary.unique,2);
    assert.equal(summary.minutes,4);
    assert.equal(summary.personality,'Night owl');
    assert.equal(summary.discovery,'A');
});
