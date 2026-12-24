// Run: node --test tests/home-section-results.test.cjs
// Loads sections through the real sectionHelper / cardBuilder / config code with a stubbed server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const cardBuilderSource = read('scripts/cardBuilder.js');
const slice = (from, to) => cardBuilderSource.slice(cardBuilderSource.indexOf(from), cardBuilderSource.indexOf(to));

function setup({ response = [], refreshed = null, major = 12, libraries = [] } = {}) {
    const ApiClient = { serverId: () => 'srv', getCurrentUserId: () => 'user', serverAddress: () => 'http://server' };
    const window = { addEventListener() {}, ApiClient };
    const context = {
        window,
        console: { log() {}, warn() {}, error() {} },
        performance,
        ApiClient,
        document: { querySelectorAll: () => [] },
    };
    vm.createContext(context);
    vm.runInContext(read('scripts/homeScreenConfig2.js'), context);
    vm.runInContext(`(() => {
        ${slice('    function shuffle(array)', '    /** Element.replaceChildren polyfill')}
        ${slice('    function flattenSeriesEpisodes', '    function getQueryDisplayName')}
        window.cardBuilder = {
            postProcessItems,
            applySingleQuerySectionRules: typeof applySingleQuerySectionRules === 'function' ? applySingleQuerySectionRules : undefined,
        };
    })()`, context);
    const copy = (items) => JSON.parse(JSON.stringify(items));
    window.apiHelper = {
        buildQueryFromSection: () => 'url',
        getQuery: () => ({
            ensureData: async () => ({ Items: copy(response) }),
            ...(refreshed && { _refreshPromise: Promise.resolve({ Items: copy(refreshed) }) }),
        }),
        fetchFromDataSource: async () => ({ dataPromise: Promise.resolve({ Items: copy(response) }) }),
    };
    window.KefinTweaks = { getJellyfinMajorVersion: async () => major };
    window.dataHelper = { getLibraries: async () => libraries };
    vm.runInContext(read('scripts/sectionHelper.js'), context);

    const sections = [];
    for (const key of ['HOME_SECTION_GROUPS', 'SEASONAL_SECTION_GROUPS', 'DISCOVERY_SECTION_GROUPS']) {
        for (const group of window.KefinHomeConfig2[key]) sections.push(...group.sections);
    }
    const section = (id) => copy(sections.find((s) => s.id === id));
    const load = async (config) => {
        const loaded = await window.sectionHelper.loadSectionForRendering(config);
        const items = await loaded.result.ensureData();
        return { ids: Array.from(items, (i) => i.Id), result: loaded.result, config: loaded.config };
    };
    return { window, sections, section, load };
}

const many = (count, extra = () => ({})) => Array.from({ length: count }, (_, i) => ({ Id: `i${i}`, Name: `Item ${i}`, ...extra(i) }));
const ids = (items) => items.map((i) => i.Id);

// --- Duplicates ---------------------------------------------------------------------------------

const episode = (number, ProviderIds, extra = {}) => ({ Id: `e${number}`, Type: 'Episode', Name: `Part ${number}`, ParentIndexNumber: 1, IndexNumber: number, ProviderIds, ...extra });

test('the episode list of a series page shows every episode', async () => {
    const response = [
        episode(1, { Imdb: 'tt1', Tvdb: '1' }),
        episode(2, { Imdb: 'tt0583647', Tvdb: '2' }),
        episode(3, { Imdb: 'tt0583647', Tvdb: '3' }),
        // The same episode twice, e.g. in two qualities
        { ...episode(3, { Imdb: 'tt0583647', Tvdb: '3' }), Id: 'e3b' },
    ];
    const { load } = setup({ response });
    const { ids: shown } = await load({ id: 'series-episodes-x', type: 'series-episodes', queries: [{ path: '/Shows/x/Episodes' }] });
    assert.deepEqual(shown, ['e1', 'e2', 'e3', 'e3b']);
});

const plain = { id: 'custom-1', type: 'home', queries: [{ queryOptions: { SortBy: 'DateCreated' } }] };
const loadPlain = async (response) => (await setup({ response }).load(structuredClone(plain))).ids;

test('episodes with different numbers are never merged elsewhere either', async () => {
    assert.deepEqual(await loadPlain([episode(2, { Imdb: 'tt1' }), episode(3, { Imdb: 'tt1' })]), ['e2', 'e3']);
    const unnumbered = { ParentIndexNumber: undefined, IndexNumber: undefined };
    assert.deepEqual(await loadPlain([episode(4, { Imdb: 'tt1' }, unnumbered), episode(5, { Imdb: 'tt1' }, unnumbered)]), ['e4', 'e5']);
});

test('equal numbers of different types or providers are not the same title', async () => {
    const item = (Id, Type, ProviderIds) => ({ Id, Type, ProviderIds });
    assert.deepEqual(await loadPlain([item('movie', 'Movie', { Tmdb: '1399' }), item('series', 'Series', { Tmdb: '1399' })]), ['movie', 'series']);
    assert.deepEqual(await loadPlain([item('a', 'Series', { Tmdb: '500' }), item('b', 'Series', { Tvdb: '500' })]), ['a', 'b']);
});

test('the same title from two libraries is still shown once, with the richer artwork', async () => {
    const movie = (Id, ImageTags) => ({ Id, Type: 'Movie', ProviderIds: { Imdb: 'tt7', Tmdb: '7' }, ImageTags });
    assert.deepEqual(await loadPlain([movie('sd', { Primary: 'x' }), movie('uhd', { Primary: 'x', Logo: 'y' })]), ['uhd']);
    assert.deepEqual(await loadPlain([episode(1, { Tvdb: '1' }), { ...episode(1, { Tvdb: '1' }), Id: 'copy' }]), ['e1']);
});

// --- Section limit and sort with one query --------------------------------------------------------

test('popular studios show the 20 biggest studios, shuffled', async () => {
    for (const id of ['popularTVStudios', 'popularMovieStudios', 'popularStudios']) {
        // The server returns them unsorted: i0 has the fewest titles
        const { load, section } = setup({ response: many(417, (i) => ({ Type: 'Studio', ChildCount: i })) });
        const { ids: shown } = await load(section(id));
        const top = ids(many(417)).slice(-20);
        assert.deepEqual([...shown].sort(), [...top].sort(), id);
        assert.notDeepEqual(shown, top.reverse(), `${id} is shuffled`);
    }
});

test('server order survives, also with a section sort', async () => {
    const response = many(12);
    const { load, sections } = setup({ response });
    for (const id of ['nextUp', 'continueWatching', 'continueListening', 'watchlist', 'recentlyReleased.movies']) {
        assert.deepEqual((await load(structuredClone(sections.find((s) => s.id === id)))).ids, ids(response), id);
    }
    const sorted = { id: 'custom-2', sortBy: 'Random', itemLimit: 8 };
    for (const query of [
        { path: '/Shows/NextUp' }, { path: '/UserItems/Resume' }, { path: '/Items/abc/Similar', queryOptions: { Limit: 20 } },
        { path: '/Playlists/abc/Items' }, { _parentItemType: 'Collection', queryOptions: { ParentId: 'abc' } },
    ]) {
        assert.deepEqual((await load({ ...sorted, queries: [query] })).ids, ids(response).slice(0, 8), JSON.stringify(query));
    }
});

test('configured item ids keep their order and are not cut before it is applied', async () => {
    const { load } = setup({ response: many(5) });
    const wanted = ['i4', 'i3', 'i2', 'i1', 'i0'];
    const config = { id: 'custom-3', itemLimit: 2, sortBy: 'Random', queries: [{ queryOptions: { Ids: wanted } }] };
    assert.deepEqual((await load(config)).ids, wanted);
});

test('a query picker uses the section limit', async () => {
    const { load, section } = setup({ response: many(50) });
    assert.equal((await load(section('seasonal.halloween.halloween-pick-your-poison'))).ids.length, 16);
});

test('a background refresh does not swap a random pick that is already on screen', async () => {
    const response = many(100, () => ({ Type: 'Movie' }));
    const { load, section } = setup({ response, refreshed: response.filter((i) => i.Id !== 'i3') });
    const { ids: shown, result } = await load(section('spotlightGenre'));
    const fresh = Array.from(await result.refreshPromise, (i) => i.Id);
    assert.equal(shown.length, 20);
    assert.equal(fresh.length, 20);
    const stillThere = shown.filter((id) => id !== 'i3');
    assert.deepEqual(fresh.slice(0, stillThere.length), stillThere);
});

test('the refresh button and the query picker reload follow the same rules', () => {
    const body = slice('    async function loadActiveSectionQueryItems', '     * Toggle data-refreshing');
    assert.equal(body.match(/postProcessSingleQueryItems\(/g)?.length, 4);
    assert.doesNotMatch(body, /[^.\w]postProcessItems\(/);
});

test('the section rules leave the query, and so View more, untouched', async () => {
    const { load, window } = setup({ response: many(30) });
    const config = { id: 'custom-4', itemLimit: 5, queries: [{ queryOptions: { StudioIds: ['st'], Limit: 30 } }] };
    const before = structuredClone(config.queries);
    const loaded = await load(config);
    assert.equal(loaded.ids.length, 5);
    assert.deepEqual(structuredClone(loaded.config.queries), before);
    assert.equal(await window.sectionHelper.resolveViewMoreUrl(config), '#/list.html?studioId=st&serverId=srv');
});

// --- Recordings -------------------------------------------------------------------------------------

test('active and latest recordings are two sections', () => {
    const { sections, window } = setup();
    const active = sections.find((s) => s.id === 'liveTv-recordings');
    const latest = sections.find((s) => s.id === 'liveTv-latest-recordings');
    assert.equal(active.name, 'Active Recordings');
    assert.equal(active.jellyfinId, 'activerecordings');
    assert.equal(active.queries[0].queryOptions.IsInProgress, true);
    assert.equal(latest.name, 'Latest Recordings');
    assert.equal(latest.enabled, false);
    assert.equal(latest.jellyfinId, undefined);
    assert.equal(latest.queries[0].path, '/LiveTv/Recordings');
    assert.equal('IsInProgress' in latest.queries[0].queryOptions, false);
    const home = window.KefinHomeConfig2.HOME_SECTION_GROUPS.flatMap((g) => g.sections);
    assert.deepEqual(home.filter((s) => s.order === latest.order).map((s) => s.id).join(), latest.id);
    assert.match(read('configuration/homeScreenEditorProfiles.js'), /'liveTv-latest-recordings': 'normal'/);
});

// --- Jellyfin version ---------------------------------------------------------------------------------

test('View more of Upcoming works on both versions and without a single TV library', async () => {
    const tv = { Id: 'tv1', CollectionType: 'tvshows' };
    const url = (options) => setup(options).window.sectionHelper.resolveViewMoreUrl({ id: 'upcoming', queries: [] });
    assert.equal(await url({ major: 12, libraries: [tv] }), '#/tv?topParentId=tv1&collectionType=tvshows&tab=2&serverId=srv');
    assert.equal(await url({ major: 11, libraries: [tv] }), '#/tv.html?collectionType=tvshows&tab=2&serverId=srv');
    assert.equal(await url({ major: 12, libraries: [{ Id: 'm', CollectionType: 'movies' }] }), null);
    assert.equal(await url({ major: 12, libraries: null }), null);
    assert.equal(await url({ major: 12, libraries: [tv, { ...tv, Id: 'tv2' }] }), null);
});

test('Recently Added links use the Jellyfin 12 pages only from version 12', async () => {
    const source = read('configuration/homeScreen-configuration.js');
    const cut = (from) => source.slice(source.indexOf(from), source.indexOf('\n    }\n', source.indexOf(from)) + 6);
    const link = async (major) => {
        const window = {
            dataHelper: { getLibraries: async () => [{ Id: 'b', Name: 'Books', CollectionType: 'books' }] },
            KefinTweaks: { getJellyfinMajorVersion: async () => major },
        };
        const build = vm.runInNewContext(`const RECENTLY_ADDED_POSTER_TYPES = [];
            ${cut('    function buildRecentlyAddedSection')}
            ${cut('    async function buildRecentlyAddedDefaultSection')}
            buildRecentlyAddedDefaultSection;`, { window });
        return (await build('recently-added-b')).viewMoreUrl;
    };
    assert.match(await link(12), /^#\/books\?/);
    assert.match(await link(11), /^#\/list\.html\?/);
    assert.match(await link(null), /^#\/list\.html\?/);
    assert.doesNotMatch(source, /isJellyfin12 = await/);
});
