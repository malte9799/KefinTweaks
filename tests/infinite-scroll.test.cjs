// Run: node --test tests/infinite-scroll.test.cjs
// Runs the real modules against a small DOM: scroll to the end, then check the requests that
// were sent and the elements that were added. No Jellyfin server is involved.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '../scripts', file), 'utf8');
const scrollSource = read('infiniteScroll.js');
const cardSource = read('cardBuilder.js');

// --- Small DOM -------------------------------------------------------------------------

function splitOutside(text, separator) {
    const parts = [''];
    let depth = 0;
    for (const char of text) {
        if ('(['.includes(char)) depth++;
        if (')]'.includes(char)) depth--;
        if (char === separator && depth === 0) parts.push('');
        else parts[parts.length - 1] += char;
    }
    return parts.map((part) => part.trim()).filter(Boolean);
}

function matchesCompound(el, compound, scope) {
    const parts = compound.match(/:not\([^)]*\)|:scope|\[[^\]]+\]|[.#]?[\w-]+/g);
    assert.equal(parts?.join(''), compound, 'Unsupported selector: ' + compound);
    return parts.every((part) => {
        if (part === ':scope') return el === scope;
        if (part.startsWith(':not(')) return !matches(el, part.slice(5, -1), scope);
        if (part[0] === '.') return el.classList.contains(part.slice(1));
        if (part[0] === '#') return el.id === part.slice(1);
        if (part[0] === '[') {
            const [, name, value] = part.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
            return value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value;
        }
        return el.tagName.toLowerCase() === part.toLowerCase();
    });
}

function matches(el, selector, scope) {
    return splitOutside(selector, ',').some((complex) => {
        const steps = splitOutside(complex.replace(/\s*>\s*/g, ' > '), ' ');
        const walk = (node, i) => {
            if (!node || !matchesCompound(node, steps[i], scope)) return false;
            if (i === 0) return true;
            if (steps[i - 1] === '>') return walk(node.parentElement, i - 2);
            for (let up = node.parentElement; up; up = up.parentElement) if (walk(up, i - 1)) return true;
            return false;
        };
        return walk(el, steps.length - 1);
    });
}

class Node {
    constructor(type) { this.nodeType = type; this.childNodes = []; this.parentNode = null; }
    get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; }
    get previousElementSibling() {
        const all = this.parentNode?.children || [];
        return all[all.indexOf(this) - 1] || null;
    }
    get childElementCount() { return this.children.length; }
    get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
    set textContent(text) {
        [...this.childNodes].forEach((node) => node.remove());
        if (text != null && text !== '') this.appendChild(new Text(String(text)));
    }
    appendChild(node) { return this.insertBefore(node, null); }
    removeChild(node) { node.remove(); return node; }
    insertBefore(node, before) {
        if (node.nodeType === 11) {
            [...node.childNodes].forEach((child) => this.insertBefore(child, before));
            return node;
        }
        node.remove();
        const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
        this.childNodes.splice(at, 0, node);
        node.parentNode = this;
        return node;
    }
    remove() {
        if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
        this.parentNode = null;
    }
    replaceWith(...nodes) {
        nodes.forEach((node) => this.parentNode.insertBefore(node, this));
        this.remove();
    }
    after(node) { this.parentNode.insertBefore(node, this.nextSibling); }
    contains(node) { return node === this || this.childNodes.some((child) => child.contains(node)); }
    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => node.children.forEach((child) => {
            if (matches(child, selector, this)) found.push(child);
            visit(child);
        });
        visit(this);
        return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class Text extends Node {
    constructor(text) { super(3); this.text = text; }
    get textContent() { return this.text; }
}

class Element extends Node {
    constructor(tagName) {
        super(1);
        this.tagName = tagName.toUpperCase();
        this.attrs = new Map();
        this.style = {};
        const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
        const save = (list) => this.setAttribute('class', list.join(' '));
        this.classList = {
            contains: (name) => names().includes(name),
            add: (...added) => save([...new Set([...names(), ...added])]),
            remove: (...removed) => save(names().filter((name) => !removed.includes(name))),
            [Symbol.iterator]: () => names()[Symbol.iterator]()
        };
        this.dataset = new Proxy({}, {
            get: (_, key) => this.attrs.get(dataName(key)),
            set: (_, key, value) => { this.setAttribute(dataName(key), value); return true; },
            deleteProperty: (_, key) => { this.removeAttribute(dataName(key)); return true; }
        });
    }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    setAttribute(name, value) { this.attrs.set(name, String(value)); }
    hasAttribute(name) { return this.attrs.has(name); }
    removeAttribute(name) { this.attrs.delete(name); }
    get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value })); }
    matches(selector) { return matches(this, selector, this); }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
    addEventListener() {}
}
const dataName = (key) => 'data-' + String(key).replace(/[A-Z]/g, (char) => '-' + char.toLowerCase());
for (const [property, attribute] of [['className', 'class'], ['id', 'id'], ['href', 'href'], ['title', 'title'], ['type', 'type']]) {
    Object.defineProperty(Element.prototype, property, {
        get() { return this.getAttribute(attribute) || ''; },
        set(value) { this.setAttribute(attribute, value); }
    });
}

function el(tag, attrs = {}, ...children) {
    const node = new Element(tag);
    Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, value));
    children.forEach((child) => node.appendChild(typeof child === 'string' ? new Text(child) : child));
    return node;
}

// --- Library page ----------------------------------------------------------------------

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function createWindow({ modern = true, htmlClass = 'layout-desktop' } = {}) {
    const html = Object.assign(el('html', { class: htmlClass }), { scrollHeight: 1000, scrollTop: 0 });
    const document = Object.assign(new Node(9), {
        documentElement: html,
        head: html.appendChild(el('head')),
        body: html.appendChild(el('body')),
        createElement: (tag) => new Element(tag),
        createElementNS: (_, tag) => new Element(tag),
        createTextNode: (text) => new Text(text),
        createDocumentFragment: () => new Node(11),
        getElementById: (id) => document.querySelectorAll('#' + id)[0] || null,
        addEventListener() {}
    });
    document.appendChild(html);

    const store = new Map();
    const listeners = {};
    const timers = [];
    const frames = [];
    class Observer { observe() {} unobserve() {} disconnect() {} }
    const window = {
        document, Node, Element, URL, URLSearchParams,
        console: { log() {}, warn() {}, error() {} },
        location: { hash: '', search: '' },
        localStorage: {
            getItem: (key) => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: (key) => store.delete(key)
        },
        scrollY: 0, innerHeight: 800, innerWidth: 1400,
        addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); },
        removeEventListener: (type, fn) => listeners[type]?.delete(fn),
        setTimeout: (fn, delay = 0) => timers.push({ fn, delay }),
        clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
        setInterval: () => 0, clearInterval() {},
        requestAnimationFrame: (fn) => frames.push(fn),
        matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
        MutationObserver: Observer, IntersectionObserver: Observer, ResizeObserver: Observer,
        KefinTweaksUtils: { isModernUI: () => modern, onViewPage: (fn) => { window.navigated = fn; }, pollUntil() {}, onBodyMutation() {} },
        ApiClient: {
            _serverInfo: { UserId: 'U' }, _serverAddress: 'http://server',
            getCurrentUserId: () => 'U', serverId: () => 'S', serverAddress: () => 'http://server'
        }
    };
    window.window = window;
    vm.createContext(window);
    return {
        window, document, store, listeners,
        // Runs waiting timers with at most this delay, e.g. not the retry or cooldown timers.
        runTimers(maxDelay = Infinity) {
            [...timers].sort((a, b) => a.delay - b.delay).forEach((timer) => {
                if (!timer.fn || timer.delay > maxDelay) return;
                const { fn } = timer;
                timer.fn = null;
                fn();
            });
        }
    };
}

const PAGE_IDS = { movies: 'moviesPage', tv: 'tvshowsPage', music: 'musicPage', mixed: 'mixed' };

async function library({ page = 'movies', hash, id = 'LIB', shown = 100, modern = true, settings = {}, config, total = 1000, header } = {}) {
    const env = createWindow({ modern });
    const { window, document } = env;
    if (config) window.KefinTweaksConfig = { infiniteScroll: config };
    document.documentElement.dataset.activePage = page;
    Object.entries(settings).forEach(([key, value]) => env.store.set(key, typeof value === 'string' ? value : JSON.stringify(value)));
    if (header) document.body.appendChild(header);
    const main = document.body.appendChild(el('main'));

    const f = {
        ...env, requests: [], pending: [], hold: false, built: [], container: null,
        show(nextId, count = 100, nextPage = page) {
            f.container = el('div', { class: 'itemsContainer' });
            f.fill(count);
            main.textContent = '';
            main.appendChild(modern
                ? el('div', { id: PAGE_IDS[nextPage] }, f.container)
                : el('div', { class: 'libraryPage' }, el('div', { id: nextPage === 'tv' ? 'seriesTab' : 'moviesTab', class: 'is-active' }, f.container)));
            window.location.hash = `#/${nextPage}?topParentId=${nextId}`;
        },
        fill(count) {
            for (let i = 0; i < count; i++) f.container.appendChild(el('div', { class: 'card portraitCard', 'data-id': 'native' + i }));
        },
        change(key, value) {
            env.store.set(key, JSON.stringify(value));
            env.listeners['local-storage']?.forEach((fn) => fn({ key }));
        },
        async scroll() {
            env.listeners.scroll?.forEach((fn) => fn());
            env.runTimers(300);
            await flush();
        },
        async cooldown() { env.runTimers(); await flush(); },
        appended: () => f.container.children.filter((child) => child.hasAttribute('data-new')).map((child) => child.getAttribute('data-id'))
    };
    window.ApiClient.getUrl = (route, params) => ({ route, params: { ...params } });
    window.ApiClient.getJSON = (request) => {
        f.requests.push(request);
        const answer = () => {
            const start = request.params.StartIndex;
            const size = f.total(request);
            return { TotalRecordCount: size, Items: Array.from({ length: Math.max(0, Math.min(100, size - start)) }, (_, i) => ({ Id: String(start + i) })) };
        };
        if (f.fail) return Promise.reject(new Error('offline'));
        if (!f.hold) return Promise.resolve(answer());
        return new Promise((resolve) => f.pending.push(() => { resolve(answer()); return flush(); }));
    };
    f.total = () => total;
    window.cardBuilder = {
        buildCard: (item, ...args) => {
            f.built.push(args);
            return el('div', { class: 'card', 'data-id': item.Id, 'data-new': '', 'data-kefin-card': 'true' });
        }
    };
    f.show(id, shown);
    if (hash) window.location.hash = hash;
    vm.runInContext(scrollSource, window);
    await flush();
    return f;
}

const last = (f) => f.requests.at(-1);
const NATIVE = { ShowTitle: true, ShowYear: true, ViewMode: 'grid', ImageType: 'Primary', CardLayout: false, SortBy: ['SortName'], SortOrder: 'Ascending', StartIndex: 0 };

// --- Modern query ----------------------------------------------------------------------

test('Modern sort, filters and letter are sent like jellyfin-web sends them', async () => {
    const f = await library({
        settings: {
            'movies - LIB': {
                ...NATIVE, SortBy: ['DateCreated', 'SortName'], SortOrder: 'Descending', Alphabet: 'M',
                Filters: {
                    Features: ['HasSubtitles', 'HasTrailer', 'HasSpecialFeature', 'HasThemeSong', 'HasThemeVideo'],
                    Genres: ['Action, Adventure', 'Drama'], OfficialRatings: ['FSK-12', 'PG'], Tags: ['a', 'b'],
                    EpisodeFilter: ['ParentIndexNumber'], Status: ['IsUnplayed', 'IsFavorite'], SeriesStatus: ['Ended'],
                    StudioIds: ['s1', 's2'], VideoBasicFilter: ['IsHD', 'IsSD', 'Is4K', 'Is3D'], VideoTypes: ['BluRay', 'Dvd'],
                    Years: [1999, 2000], AudioLanguages: ['deu', 'eng'], SubtitleLanguages: ['fra']
                }
            }
        }
    });
    await f.scroll();
    assert.equal(last(f).route, 'Items', 'the user route ignores language filters');
    const { Fields, ImageTypeLimit, EnableImageTypes, Limit, ...params } = last(f).params;
    assert.deepEqual(params, {
        UserId: 'U', ParentId: 'LIB', IncludeItemTypes: 'Movie', Recursive: true, StartIndex: 100,
        SortBy: 'DateCreated,SortName', SortOrder: 'Descending', NameStartsWith: 'M',
        HasSubtitles: true, HasTrailer: true, HasSpecialFeature: true, HasThemeSong: true, HasThemeVideo: true,
        Genres: 'Action, Adventure|Drama', OfficialRatings: 'FSK-12|PG', Tags: 'a|b', ParentIndexNumber: 0,
        Filters: 'IsUnplayed,IsFavorite', SeriesStatus: 'Ended', StudioIds: 's1,s2', IsHd: false, Is4K: true, Is3D: true,
        VideoTypes: 'BluRay,Dvd', Years: '1999,2000', AudioLanguages: 'deu,eng', SubtitleLanguages: 'fra'
    });
});

test('native defaults apply without a settings key, and empty filters are not sent', async () => {
    for (const settings of [{}, { 'movies - LIB': { ...NATIVE, Filters: { Genres: [], Status: undefined } } }]) {
        const f = await library({ settings });
        await f.scroll();
        const { SortBy, SortOrder, StartIndex, ...rest } = last(f).params;
        assert.deepEqual([SortBy, SortOrder, StartIndex], ['SortName', 'Ascending', 100]);
        assert.equal(Object.keys(rest).some((key) => /Genres|Filters|IsHd|Name/.test(key)), false);
    }
});

test('a stored native page continues after that page', async () => {
    const f = await library({ settings: { 'movies - LIB': { ...NATIVE, StartIndex: 200 } } });
    await f.scroll();
    assert.equal(last(f).params.StartIndex, 300);
    await f.cooldown();
    await f.scroll();
    assert.equal(last(f).params.StartIndex, 400);
});

test('every Modern library queries the types and settings of its first tab', async () => {
    for (const [page, view, types, recursive] of [
        ['tv', 'series', 'Series', true],
        ['music', 'albums', 'MusicAlbum', true],
        ['mixed', 'folders', 'Folder,Movie,Series', false]
    ]) {
        const f = await library({ page, settings: { [`${view} - LIB`]: { ...NATIVE, SortBy: ['Random'] } } });
        await f.scroll();
        const { IncludeItemTypes, Recursive, SortBy } = last(f).params;
        assert.deepEqual([IncludeItemTypes, Recursive, SortBy], [types, recursive, 'Random'], page);
    }
});

test('other tabs stay untouched, also when they are the landing screen', async () => {
    const landing = await library({ page: 'music', settings: { 'U-landing-LIB': 'artists' }, config: { hidePageControls: true } });
    await landing.scroll();
    assert.equal(landing.requests.length, 0);
    assert.doesNotMatch(landing.document.getElementById('infinite-scroll-paging-hide').textContent, /MuiAppBar/,
        'native paging is the only way through this tab');
    const tab = await library({ hash: '#/movies?topParentId=LIB&tab=3' });
    await tab.scroll();
    assert.equal(tab.requests.length, 0);
    const first = await library({ settings: { 'U-landing-LIB': 'favorites' }, hash: '#/movies?topParentId=LIB&tab=0' });
    await first.scroll();
    assert.equal(first.requests.length, 1);
});

test('# asks for everything before A in both layouts and can continue at A', async () => {
    const modern = await library({ settings: { 'movies - LIB': { ...NATIVE, Alphabet: '#' } } });
    await modern.scroll();
    assert.equal(last(modern).params.NameLessThan, 'A');
    assert.equal('NameStartsWith' in last(modern).params, false);

    const legacy = await library({ modern: false });
    legacy.container.parentNode.appendChild(el('button', { class: 'alphaPickerButton-selected', 'data-value': '#' }));
    await legacy.scroll();
    assert.equal(last(legacy).params.NameLessThan, 'A');

    // Native page 2 shows 101 to 105 of the 105 titles before A.
    const following = await library({
        shown: 5, config: { showFollowingAlphaLetters: true },
        settings: { 'movies - LIB': { ...NATIVE, Alphabet: '#', StartIndex: 100 } }
    });
    following.total = ({ params }) => (params.NameLessThan ? 105 : 300);
    await following.scroll();
    assert.deepEqual(following.requests.map(({ params }) => [params.NameLessThan, params.NameStartsWithOrGreater, params.StartIndex]),
        [['A', undefined, 105], [undefined, 'A', 0]]);
    await following.cooldown();
    await following.scroll();
    assert.equal(last(following).params.StartIndex, 100, 'the offset after # does not count the # titles');
});

test('the legacy layout keeps its keys, route and offsets', async () => {
    const f = await library({
        modern: false,
        settings: {
            'U-LIB-movies': { SortBy: 'DateCreated', SortOrder: 'Descending', StartIndex: 100 },
            'U-LIB-movies-filter': { Filters: 'IsUnplayed', Genres: 'Action', Years: '1999', Tags: 'x' }
        }
    });
    await f.scroll();
    assert.equal(last(f).route, 'Users/U/Items');
    assert.deepEqual(last(f).params, {
        SortBy: 'DateCreated', SortOrder: 'Descending', Recursive: true, Fields: 'PrimaryImageAspectRatio,MediaSourceCount',
        ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop,Banner,Thumb', ParentId: 'LIB', StartIndex: 100, Limit: 100,
        IncludeItemTypes: 'Movie', Filters: 'IsUnplayed', Years: '1999', Genres: 'Action', Tags: 'x'
    });
});

// --- State -----------------------------------------------------------------------------

test('libraries load after another one was scrolled to its end', async () => {
    for (const modern of [true, false]) {
        const f = await library({ modern, id: 'A', total: 120 });
        await f.scroll();
        await f.cooldown();
        await f.scroll();
        assert.equal(f.requests.length, 1, 'the end of a list is remembered');
        for (const [id, page] of [['B', 'movies'], ['C', 'tv'], ['A', 'movies'], ['A', 'movies']]) {
            f.show(id, 100, page);
            f.window.navigated();
            f.window.navigated();
            const before = f.requests.length;
            await f.scroll();
            await f.cooldown();
            assert.deepEqual(f.requests.slice(before).map(({ params }) => [params.ParentId, params.StartIndex]), [[id, 100]]);
        }
        assert.equal(f.listeners.scroll.size, 1);
    }
});

test('a sort change starts over and removes only the appended items', async () => {
    const f = await library({ total: 120 });
    await f.scroll();
    assert.equal(f.appended().length, 20);
    // With cached data React keeps the container, so nobody else removes them.
    f.change('movies - LIB', { ...NATIVE, SortBy: ['DateCreated'] });
    assert.equal(f.appended().length, 0);
    assert.equal(f.container.children.length, 100);
    await f.scroll();
    assert.deepEqual([last(f).params.SortBy, last(f).params.StartIndex], ['DateCreated', 100]);
});

test('a legacy list that was rendered again can load again', async () => {
    const f = await library({ modern: false, total: 120 });
    await f.scroll();
    await f.cooldown();
    f.container.textContent = '';
    f.fill(100);
    await f.scroll();
    assert.equal(f.requests.length, 2);
});

test('a late response is dropped and does not unlock the next load', async () => {
    const f = await library();
    f.hold = true;
    await f.scroll();
    f.change('movies - LIB', { ...NATIVE, SortBy: ['DateCreated'] });
    await f.scroll();
    assert.equal(f.requests.length, 2);
    await f.pending[0]();
    assert.deepEqual(f.appended(), []);
    await f.cooldown();
    await f.scroll();
    assert.equal(f.requests.length, 2, 'the second load is still running');
    await f.pending[1]();
    assert.equal(f.appended().length, 100);

    await f.cooldown();
    await f.scroll();
    f.show('OTHER');
    await f.pending[2]();
    assert.deepEqual(f.appended(), [], 'a response for the previous library');
});

test('scrolling does not start a second load while a retry is waiting', async () => {
    const f = await library();
    f.fail = true;
    await f.scroll();
    await f.cooldown();
    assert.equal(f.requests.length, 2);
    // The second retry waits longer than the pause between two scroll triggers.
    f.runTimers(1000);
    await f.scroll();
    assert.equal(f.requests.length, 2);
    f.fail = false;
    await f.cooldown();
    assert.equal(f.requests.length, 3);
    assert.equal(f.appended().length, 100);
});

test('the loading indicator goes away after the last retry', async () => {
    const f = await library();
    f.fail = true;
    await f.scroll();
    assert.notEqual(f.document.getElementById('infinite-scroll-loading-indicator'), null);
    for (let i = 0; i < 6; i++) await f.cooldown();
    assert.equal(f.requests.length, 4);
    assert.equal(f.document.getElementById('infinite-scroll-loading-indicator'), null);
});

// --- Labels and buttons ----------------------------------------------------------------

test('page controls and the total do not depend on the display language', async () => {
    for (const [label, total] of [
        ['1-100 of 1,234', '1,234'], ['1-100 von 1.234', '1,234'], ['1-100 de 1\u202F234', '1,234'], ['1-100 of 1 234', '1,234'],
        ['1,234 \u7684 1-100', '1,234'], ['1-100 234 \u0131\u015F\u0131nen', '234'], ['\u7B2C 1 \u81F3 100 \u9805\uFF08\u7E3D\u5171 1234 \u9805\uFF09', '1,234'],
        ['\u06F1-\u06F1\u06F0\u06F0 \u0627\u0632 \u06F1\u066C\u06F2\u06F3\u06F4', '1,234'], ['80', '80'], ['\u2219', '\u2219']
    ]) {
        const chip = el('span', { class: 'MuiChip-label' }, label);
        const f = await library({ header: el('header', { class: 'MuiAppBar-root' }, chip), config: { hidePageControls: true, onlyShowTotalItemCount: true } });
        assert.equal(chip.textContent, total, label);
        const css = f.document.getElementById('infinite-scroll-paging-hide').textContent;
        assert.match(css, /button:has\(> \[data-testid="NavigateBeforeIcon"\]\)/);
        assert.match(css, /button:has\(> \[data-testid="NavigateNextIcon"\]\)/);
        assert.doesNotMatch(css, /title=/);
    }
});

test('the legacy range label keeps its translation', async () => {
    for (const [label, next] of [['1-100 von 1234', '1-200 von 1,000'], ['1234 \u7684 1-100', '1,000 \u7684 1-200'], ['1-100 of 1234', '1-200 of 1,000']]) {
        const f = await library({ modern: false });
        const span = el('span', {}, label);
        f.container.parentNode.appendChild(el('div', { class: 'listPaging' }, span));
        await f.scroll();
        assert.equal(span.textContent, next);
    }
});

// --- Cards -----------------------------------------------------------------------------

const MOVIE = {
    Id: 'm1', Name: 'Film', Type: 'Movie', MediaType: 'Video', ProductionYear: 2020, MediaSourceCount: 2,
    ImageTags: { Primary: 'tag' }, BackdropImageTags: [], UserData: { Played: true, IsFavorite: true, UnplayedItemCount: 3 }
};
const DISPLAY = { showTitle: true, showYear: true, visualCardBox: false };

function cards(htmlClass) {
    const env = createWindow({ htmlClass });
    env.window.KefinTweaksConfig = { scripts: { watchlist: true } };
    const source = cardSource.replace('buildModernLibraryCard: buildModernLibraryCard,', '$& liveSync: replaceVisibleCardWithFreshItem,');
    vm.runInContext(source, env.window);
    return env.window.cardBuilder;
}
const outline = (node) => [node.tagName.toLowerCase(), ...String(node.className).split(' ').slice(0, 1)].filter(Boolean).join('.');

test('library cards have the structure of native Modern cards', () => {
    const card = cards().buildModernLibraryCard(MOVIE, 'portrait', DISPLAY, { touchButton: 'play' });
    const scalable = card.querySelector('.cardScalable');
    assert.deepEqual(scalable.children.map(outline), ['div.cardPadder', 'div.cardContent', 'div.cardOverlayContainer']);
    assert.equal(scalable.children[0].children.length, 0);

    const image = card.querySelector('.cardContent > .cardImageContainer');
    assert.equal(image.tagName, 'DIV');
    assert.match(image.getAttribute('data-src'), /tag=tag/);
    assert.equal(image.getAttribute('aria-label'), 'Film');
    assert.equal(image.classList.contains('lazy'), true);
    assert.equal(image.querySelector('.indicators > .cardIndicators > .playedIndicator > svg') !== null, true);
    assert.equal(image.querySelector('.indicators > .mediaSourceIndicator').textContent, '2');

    const overlay = card.querySelector('.cardOverlayContainer');
    assert.equal(overlay.children[0].tagName, 'A');
    assert.equal(overlay.children[0].getAttribute('href'), '#/details?id=m1&serverId=S');
    assert.deepEqual(overlay.querySelectorAll('svg').map((svg) => svg.getAttribute('data-testid')),
        ['PlayArrowIcon', 'CheckIcon', 'FavoriteIcon', 'MoreVertIcon']);
    assert.deepEqual(card.querySelector('.cardBox').children.map((child) => child.className),
        ['cardScalable', 'cardText cardTextCentered cardText-first', 'cardText cardTextCentered cardText-secondary']);
});

test('library card buttons keep what the web client and the watchlist need', () => {
    const card = cards().buildModernLibraryCard(MOVIE, 'portrait', DISPLAY);
    const played = card.querySelector('[is="emby-playstatebutton"]');
    const favorite = card.querySelector('[is="emby-ratingbutton"]');
    assert.deepEqual([played, favorite].map((button) => [button.getAttribute('data-id'), button.getAttribute('data-serverid'), button.getAttribute('data-action')]),
        [['m1', 'S', 'none'], ['m1', 'S', 'none']]);
    assert.equal(played.classList.contains('playstatebutton-played'), true);
    assert.equal(favorite.classList.contains('ratingbutton-withrating'), true);
    assert.equal(card.querySelector('[data-action="menu"]') !== null, true);
    assert.equal(card.querySelector('[data-action="resume"]') !== null, true);
    assert.equal(card.querySelector('.watchlist-button').getAttribute('data-id'), 'm1');
});

test('touch cards are covered by a link with the native button', () => {
    const builder = cards('layout-mobile');
    const link = builder.buildModernLibraryCard({ ...MOVIE, Type: 'Series' }, 'portrait', DISPLAY, { touchButton: 'menu' }).querySelector('.cardScalable > a');
    assert.equal(link.getAttribute('href'), '#/details?id=m1&serverId=S');
    assert.deepEqual(link.querySelectorAll('button').map((button) => button.getAttribute('data-action')), ['menu']);
    const folder = builder.buildModernLibraryCard({ ...MOVIE, Type: 'Folder' }, 'portrait', DISPLAY, {}).querySelector('.cardScalable > a');
    assert.equal(folder.getAttribute('href'), '#/list?parentId=m1&serverId=S');
    assert.equal(folder.querySelectorAll('button').length, 0);
});

test('album cards name their artists between title and year', () => {
    const album = { Id: 'a', Name: 'Album', Type: 'MusicAlbum', IsFolder: true, ProductionYear: 1999, ImageTags: {}, BackdropImageTags: [], AlbumArtists: [{ Id: 'x', Name: 'X' }, { Id: 'y', Name: 'Y' }] };
    const card = cards().buildModernLibraryCard(album, 'square', DISPLAY);
    assert.deepEqual(card.querySelectorAll('.cardText').map((line) => line.textContent), ['Album', 'X / Y', '1999']);
});

test('a metadata update rebuilds a library card in the same structure', () => {
    const builder = cards();
    const card = builder.buildModernLibraryCard(MOVIE, 'portrait', DISPLAY, { touchButton: 'play' });
    const parent = el('div', {}, card);
    assert.equal(builder.liveSync(card, MOVIE), false, 'nothing changed');
    assert.equal(builder.liveSync(card, { ...MOVIE, Name: 'New name' }), true);
    assert.equal(parent.querySelector('.cardContent > .cardImageContainer').getAttribute('aria-label'), 'New name');
    assert.equal(parent.children[0].getAttribute('data-kefin-library-card'), 'true');
});

test('buildCard keeps the markup that home and search use', () => {
    const card = cards().buildCard(MOVIE, false, 'portrait', null, false, null, DISPLAY);
    assert.deepEqual(card.querySelector('.cardScalable').children.map(outline),
        ['div.cardPadder', 'canvas.blurhash-canvas', 'a.cardImageContainer', 'div.cardOverlayContainer', 'div.cardBorder']);
    assert.equal(card.querySelectorAll('svg').length, 0);
    assert.equal(card.querySelectorAll('.cardTextStack bdi').length, 2);
});

test('only Modern grids use the library card, with the native view options', async () => {
    for (const modern of [true, false]) {
        const f = await library({ modern, settings: { 'movies - LIB': { ...NATIVE, ImageType: 'Thumb', ShowYear: false } } });
        const calls = [];
        f.window.cardBuilder.buildModernLibraryCard = (item, ...args) => {
            calls.push(args);
            return f.window.cardBuilder.buildCard(item);
        };
        f.container.children[0].appendChild(el('button', { 'data-action': 'menu', title: 'Mehr' }));
        await f.scroll();
        assert.equal(f.appended().length, 100);
        assert.equal(calls.length, modern ? 100 : 0);
        if (modern) {
            assert.equal(JSON.stringify(calls[0]), JSON.stringify(['thumb', { showTitle: true, showYear: false, visualCardBox: false }, { touchButton: 'play' }]));
        }
    }
});
