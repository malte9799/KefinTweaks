// Run: node --test tests/series-info-specials.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts/seriesInfo.js'), 'utf8');

async function labels(item, seasons, episodes) {
    const shown = [];
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        ApiClient: { serverAddress: () => '' },
        apiHelper: { getQuery: async (url) => ({ Items: url.endsWith('/Seasons') ? seasons : episodes }) },
        document: { createElement: () => ({}) },
        window: { KefinTweaksUtils: { onViewPage() {} } }
    });
    context.window.apiHelper = context.apiHelper;
    vm.runInContext(source.replace(/\}\)\(\);\s*$/, `
        formatEndTime = (ticks) => String(ticks);
        window.addSeriesInfo = addSeriesInfo;
    })();`), context);
    await context.window.addSeriesInfo({ Id: 'show', ...item }, {
        dataset: {}, querySelectorAll: () => [], appendChild: (el) => shown.push(el.textContent)
    });
    return shown;
}
const seasons = (...numbers) => numbers.map((IndexNumber) => ({ IndexNumber }));
const episodes = (...numbers) => numbers.map((ParentIndexNumber) => ({ ParentIndexNumber }));

test('Specials plus one season is one season', async () => {
    assert.deepEqual(await labels({ ChildCount: 2, RecursiveItemCount: 3 }, seasons(0, 1), episodes(0, 1, 1)), ['1 Season', '2 Episodes']);
});

test('the labels do not depend on ChildCount and RecursiveItemCount', async () => {
    assert.deepEqual(await labels({}, seasons(1, 2), episodes(1, 2)), ['2 Seasons', '2 Episodes']);
    assert.deepEqual(await labels({ ChildCount: 44, RecursiveItemCount: 1 }, seasons(0, 1, 2), episodes(1)), ['2 Seasons', '1 Episode']);
});

test('a series with only Specials shows no zero counts', async () => {
    assert.deepEqual(await labels({ ChildCount: 2, RecursiveItemCount: 2, RunTimeTicks: 10 }, seasons(0), episodes(0, 0)), []);
});

test('the end time counts the same episodes as the label', async () => {
    assert.deepEqual(await labels({ ChildCount: 2, RecursiveItemCount: 5, RunTimeTicks: 10 }, seasons(0, 1), episodes(0, 0, 0, 1, 1)),
        ['1 Season', '2 Episodes', 'Ends at 20']);
});
