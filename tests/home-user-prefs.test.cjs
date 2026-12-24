// Run: node --test tests/home-user-prefs.test.cjs
// Runs the real home screen scripts and userHelper against a fake server and a fake native settings form.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const copy = (value) => JSON.parse(JSON.stringify(value));
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const MOVED = 'recentlyReleased.movies';
// jellyfin-web 12.4 DEFAULT_SECTIONS
const NATIVE_DEFAULTS = ['smalllibrarytiles', 'resume', 'resumeaudio', 'resumebook', 'livetv', 'nextup', 'latestmedia', 'none', 'none', 'none'];

function el() {
    const handlers = {};
    return {
        dataset: {}, style: {}, handlers, firstChild: {}, classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(name, fn) { handlers[name] = fn; },
        appendChild() {}, setAttribute() {}, remove() {}, closest: () => null,
        querySelector: () => null, querySelectorAll: () => []
    };
}

// The slot's default option has value "" and labels are translated, see updateHomeSectionValues.
function nativeSelect(index) {
    const values = ['smalllibrarytiles', 'librarybuttons', 'activerecordings', 'resume', 'resumeaudio', 'resumebook', 'latestmedia', 'nextup', 'livetv', 'none'];
    const options = values.map((type) => ({ value: type === NATIVE_DEFAULTS[index] ? '' : type, textContent: `übersetzt ${type}` }));
    let current = '';
    return {
        id: `selectHomeSection${index + 1}`, options, dispatchEvent() {},
        get value() { return current; },
        set value(next) { current = options.some((o) => o.value === next) ? next : ''; }
    };
}

function setup(customPrefs = {}, { users = ['u1'], currentUser = 'u1', extraViews = [] } = {}) {
    const server = Object.fromEntries(users.map((id) => [id, { Id: 'usersettings', CustomPrefs: copy(customPrefs) }]));
    const env = { server, posts: [], failSaves: 0 };
    const selects = NATIVE_DEFAULTS.map((_, i) => nativeSelect(i));
    const page = el();
    const form = { ...el(), closest: () => page };
    const pages = [];
    const g = {
        URL, URLSearchParams, JSON, Math, Date, Promise, clearInterval, setInterval, clearTimeout, setTimeout,
        console: { log() {}, warn() {}, error() {} },
        localStorage: { getItem: () => null, setItem() {} },
        location: { hash: '#/mypreferenceshome', search: '' },
        addEventListener() {}, CSS: { escape: (s) => s }, CustomEvent: class {}, Event: class {},
        MutationObserver: class { observe() {} disconnect() {} },
        document: {
            ...el(), createElement: el, head: el(), body: el(), documentElement: el(), readyState: 'complete',
            getElementById: (id) => selects.find((s) => s.id === id) || null,
            querySelector: (sel) => (sel.endsWith('.homeScreenSettingsContainer > form') ? form : null)
        }
    };
    g.window = g;
    g.globalThis = g;
    g.fetch = async (url, options = {}) => {
        const userId = new URL(url).searchParams.get('userId');
        await tick(2);
        if (options.method !== 'POST') return { ok: true, json: async () => copy(server[userId]) };
        env.posts.push(userId);
        if (env.failSaves > 0) {
            env.failSaves--;
            return { ok: false, status: 500 };
        }
        server[userId] = JSON.parse(options.body);
        return { ok: true };
    };
    g.ApiClient = {
        _loggedIn: true, getCurrentUserId: () => currentUser, serverAddress: () => 'http://jf', serverId: () => 's',
        getUserViews: async () => ({ Items: extraViews }), getCurrentUser: async () => ({}), getUser: async () => ({}),
        getUsers: async () => users.map((Id) => ({ Id, Name: Id })), getJSON: async () => ({ Items: [] }), getUrl: (x) => x,
        updateDisplayPreferences: async (id, prefs, userId) => { server[userId] = copy(prefs); }
    };
    g.apiHelper = { isAdmin: async () => false, getAuthHeader: () => '' };
    g.KefinTweaksConfig = { homeScreenConfig: { HOME_SECTION_GROUPS: [] } };
    g.KefinTweaksUtils = { onViewPage: (fn) => pages.push(fn) };
    let modalClick;
    g.ModalSystem = {
        close() {}, isOpen: () => false,
        create: ({ onOpen }) => onOpen({ dialogFooter: { querySelector: () => ({ addEventListener: (_, fn) => { modalClick = fn; } }) } })
    };
    g.KefinTweaksUI = {
        renderHomeSectionsOrderEditor(sections) {
            env.sections = sections;
            env.rows = sections.filter((s) => s.enabled !== false && !s.hidden).sort((a, b) => a.order - b.order).map((s) => s.id);
            return '';
        },
        setupOrderEditorListeners: (_, options) => { env.editor = options; },
        buildToggleCard: () => 'card'
    };
    vm.createContext(g);
    for (const file of ['scripts/userHelper.js', 'scripts/homeScreenConfig2.js', 'configuration/homeScreen-configuration.js', 'configuration/homeScreen-user-configuration.js']) {
        vm.runInContext(read(file), g, { filename: file });
    }
    const api = g.KefinUserHomeScreenConfig;

    const list = { querySelectorAll: () => env.rows.map((sectionId) => ({ dataset: { sectionId } })) };
    const restore = el();
    const pairCheckbox = { checked: false, handlers: {}, closest: () => el(), addEventListener(n, fn) { this.handlers[n] = fn; } };
    const container = {
        ...el(),
        querySelector: (sel) => ({
            '.sections-container': list, '.enabled-sections-list': list, '.kefin-restore-defaults-btn': restore,
            '#kefin-user-pair-native-home-sections': pairCheckbox
        })[sel] || null
    };

    const catalog = () => g.KefinHomeScreen.getConfig().HOME_SECTION_GROUPS.flatMap((group) => group.sections);
    form.querySelector = (sel) => (sel === '#kefin-user-home-sections-editor' && env.sections ? container : null);
    return Object.assign(env, {
        g, api, selects,
        // Browser back: the cached page is shown again and the selects are refilled from an older copy
        async goBackTo(types) {
            selects.forEach((select, i) => { select.value = types[i] || 'none'; });
            env.sections = [];
            page.handlers.viewshow?.({ detail: { isRestored: true } });
            for (let i = 0; i < 100 && !env.sections.length; i++) await tick(2);
        },
        async openEditor() {
            await pages[0](null, null, '');
            await api.renderUserHomeSectionsEditor(container);
        },
        move(id, position) {
            env.rows.splice(env.rows.indexOf(id), 1);
            env.rows.splice(position, 0, id);
        },
        // jellyfin-web saveUser: selects go into its own copy of the prefs, the whole copy is posted
        async nativeSave(shell = copy(server[currentUser]), userId = currentUser) {
            form.handlers.submit();
            selects.forEach((select, i) => { shell.CustomPrefs[`homesection${i}`] = select.value; });
            await g.ApiClient.updateDisplayPreferences('usersettings', shell, userId, 'emby');
        },
        async restoreDefaults() {
            restore.handlers.click();
            await modalClick();
        },
        async togglePair(on) {
            pairCheckbox.checked = on;
            return pairCheckbox.handlers.change();
        },
        admin(id, values) {
            catalog().filter((s) => s.id === id).forEach((s) => Object.assign(s, values));
            g.KefinHomeScreen.getConfig().ENABLED_NORMAL_SECTIONS = catalog().filter((s) => s.enabled);
        },
        // Visiting Home runs getConfig
        async visit(id = 'my-media') {
            return (await api.getConfig()).sections.find((s) => s.id === id)?.enabled === true;
        },
        prefs: (user = currentUser) => server[user].CustomPrefs,
        kefin: (user = currentUser) => JSON.parse(server[user].CustomPrefs.kefinTweaks || '{}'),
        pref(id, user = currentUser) {
            return (env.kefin(user).homeScreen?.sections || []).find((s) => s.startsWith(`${id};`));
        },
        slots: (user = currentUser) => NATIVE_DEFAULTS.map((_, i) => server[user].CustomPrefs[`homesection${i}`]).filter((t) => t && t !== 'none')
    });
}

const slotPrefs = (...types) => Object.fromEntries(NATIVE_DEFAULTS.map((_, i) => [`homesection${i}`, types[i] || 'none']));
const stored = (sections, types = [], extra = {}) => ({
    ...slotPrefs(...types),
    kefinTweaks: JSON.stringify({ homeScreen: { sections, pinnedLists: ['Mine;abc'], pinnedParents: [] }, watchTogether: { keep: 1 } }),
    kefinHomeScreen: '[]',
    chromecastVersion: 'stable',
    ...extra
});

// ---- a) native Save

test('native Save keeps the order set in the editor', async () => {
    const env = setup();
    await env.openEditor();
    const last = env.rows.length - 1;
    env.move(MOVED, last);
    await env.editor.onSave();
    assert.match(env.pref(MOVED), new RegExp(`;true;${last + 1};`));
    const before = env.kefin().homeScreen;
    await env.nativeSave();
    assert.deepEqual(env.kefin().homeScreen, before);
    await env.openEditor();
    assert.equal(env.rows.indexOf(MOVED), last);
});

test('native Save posting an older copy still stores the live order and keeps foreign keys', async () => {
    const env = setup(stored([]));
    await env.openEditor();
    const shell = copy(env.server.u1);
    shell.CustomPrefs.tvhome = 'x';
    env.move(MOVED, 0);
    await env.editor.onSave();
    await env.nativeSave(shell);
    await env.openEditor();
    assert.equal(env.rows.indexOf(MOVED), 0);
    assert.equal(env.prefs().tvhome, 'x');
    assert.equal(env.prefs().chromecastVersion, 'stable');
    assert.deepEqual(env.kefin().watchTogether, { keep: 1 });
    assert.deepEqual(env.kefin().homeScreen.pinnedLists, ['Mine;abc']);
});

test('native Save without the server catalog does not empty stored orders', async () => {
    const env = setup();
    await env.openEditor();
    env.move(MOVED, 0);
    await env.editor.onSave();
    env.g.KefinHomeScreen.getConfig = () => undefined;
    await env.nativeSave();
    assert.match(env.pref(MOVED), /;true;1;/);
});

test('the order of a combined library row, which the server catalog does not know, is saved', async () => {
    const env = setup({}, { extraViews: [{ Id: 'combined', CollectionType: 'movies', Name: 'Movies' }] });
    const id = 'recently-added-combined';
    await env.openEditor();
    env.move(id, 0);
    await env.editor.onSave();
    assert.match(env.pref(id), /;true;1;/);
    await env.openEditor();
    assert.equal(env.rows.indexOf(id), 0);
});

test('native Save right after the performance toggle keeps the toggle', async () => {
    const env = setup();
    await env.openEditor();
    const shell = copy(env.server.u1);
    await env.togglePair(true);
    assert.equal(env.kefin().homeScreen.pairNativeHomeSections, false);
    await env.nativeSave(shell);
    assert.equal(env.kefin().homeScreen.pairNativeHomeSections, false);
});

test('a post for another user or list passes the armed native Save untouched', async () => {
    const env = setup({}, { users: ['u1', 'u2'] });
    await env.openEditor();
    env.move(MOVED, 0);
    await env.editor.onSave();
    const other = { CustomPrefs: { a: '1' } };
    env.g.document.querySelector('.homeScreenSettingsContainer > form').handlers.submit();
    await env.g.ApiClient.updateDisplayPreferences('usersettings', other, 'u2', 'emby');
    assert.deepEqual(env.prefs('u2'), { a: '1' });
    await env.g.ApiClient.updateDisplayPreferences('usersettings', { CustomPrefs: {} }, 'u1', 'emby');
    assert.ok(env.pref(MOVED), 'still armed for the edited user');
});

// ---- b) sections the admin disabled

test('a section the admin disables disappears for a user who only visited Home', async () => {
    const env = setup();
    env.admin('my-media', { enabled: true, order: 1 });
    assert.equal(await env.visit(), true);
    assert.equal(await env.visit(), true);
    assert.ok(env.slots().includes('smalllibrarytiles'));
    env.admin('my-media', { enabled: false });
    assert.equal(await env.visit(), false);
    assert.equal(env.pref('my-media'), undefined);
    assert.ok(!env.slots().includes('smalllibrarytiles'));
    assert.equal(await env.visit(), false);
});

test('sections added in another client are still taken over, without bringing back disabled ones', async () => {
    const env = setup();
    env.admin('my-media', { enabled: true, order: 1 });
    env.admin('nextUp', { enabled: false });
    env.admin('continueWatching', { enabled: false });
    env.admin('continueWatchingAndNextUp', { enabled: false });
    await env.visit();
    env.admin('my-media', { enabled: false });
    Object.assign(env.prefs(), slotPrefs('smalllibrarytiles', 'nextup'));
    assert.equal(await env.visit('nextUp'), true);
    assert.match(env.pref('nextUp'), /^nextUp;true/);
    assert.equal(await env.visit(), false);
});

test('a section hidden in KefinTweaks and then added in another client comes back', async () => {
    const env = setup();
    env.admin('my-media', { enabled: true, order: 1 });
    await env.visit();
    const home = env.api.upsertSectionPref(env.api.parseKefinTweaksHomeScreen(env.prefs()), { id: 'my-media', enabled: false });
    await env.api.saveKefinTweaksHomeScreenAndSyncNative(home);
    assert.equal(await env.visit(), false);
    env.prefs().homesection0 = '';
    assert.equal(await env.visit(), true, 'empty slot 0 means My Media');
});

test('a pick in the native form is honoured, on a translated UI nothing else changes', async () => {
    const env = setup();
    env.admin('my-media', { enabled: false });
    env.admin('nextUp', { enabled: false });
    env.admin('continueWatching', { enabled: false });
    env.admin('continueWatchingAndNextUp', { enabled: false });
    await env.openEditor();
    await env.nativeSave();
    assert.equal(await env.visit(), false);
    assert.equal(await env.visit('nextUp'), false);
    await env.openEditor();
    env.selects[2].value = 'nextup';
    await env.nativeSave();
    assert.equal(await env.visit('nextUp'), true);
    assert.equal(await env.visit(), false);
});

test('native Save on a page restored by going back does not bring back a hidden section', async () => {
    const env = setup();
    env.admin('my-media', { enabled: true, order: 1 });
    await env.openEditor();
    env.rows = env.rows.filter((id) => id !== 'my-media');
    await env.editor.onToggleChange('my-media', false);
    assert.equal(await env.visit(), false);
    await env.goBackTo(['smalllibrarytiles']);
    await env.nativeSave();
    assert.equal(await env.visit(), false);
});

test('default options of a translated native form are selected', async () => {
    const env = setup();
    env.admin('my-media', { enabled: true, order: 1 });
    env.selects[0].value = 'none';
    await env.openEditor();
    assert.equal(env.selects[0].value, '');
});

test('existing prefs without a record: visibility stays, native changes count once, then the record applies', async () => {
    const env = setup(stored([`${MOVED};true;7`], ['smalllibrarytiles', 'nextup']));
    env.admin('my-media', { enabled: true, order: 1 });
    env.admin('nextUp', { enabled: false });
    env.admin('continueWatching', { enabled: false });
    env.admin('continueWatchingAndNextUp', { enabled: false });
    assert.equal(await env.visit(), true);
    assert.equal(env.pref('my-media'), undefined);
    assert.match(env.pref('nextUp'), /^nextUp;true/);
    assert.match(env.pref(MOVED), /;true;7/);
    assert.deepEqual(env.kefin().watchTogether, { keep: 1 });
    assert.deepEqual(env.kefin().homeScreen.pinnedLists, ['Mine;abc']);
    assert.equal(env.prefs().chromecastVersion, 'stable');
    const posts = env.posts.length;
    await env.visit();
    assert.equal(env.posts.length, posts, 'a further visit writes nothing');
    env.admin('my-media', { enabled: false });
    assert.equal(await env.visit(), false);
});

test('an already stored my-media;true stays until defaults are restored', async () => {
    const env = setup(stored(['my-media;true'], ['smalllibrarytiles']));
    env.admin('my-media', { enabled: false });
    assert.equal(await env.visit(), true);
    await env.openEditor();
    await env.restoreDefaults();
    assert.equal(await env.visit(), false);
    assert.ok(!env.slots().includes('smalllibrarytiles'));
    assert.deepEqual(env.kefin().homeScreen.pinnedLists, ['Mine;abc']);
    assert.deepEqual(env.kefin().watchTogether, { keep: 1 });
});

test('unreadable kefinTweaks is not overwritten by the record', () => {
    const env = setup();
    const prefs = { kefinTweaks: '{broken' };
    env.api.syncNativeHomeSectionsFromKefin([], prefs, null);
    assert.equal(prefs.kefinTweaks, '{broken');
});

test('Update All Users clears stored choices for every user and they stay cleared', async () => {
    const env = setup(stored(['my-media;true'], ['smalllibrarytiles']), { users: ['u1', 'u2'] });
    env.admin('my-media', { enabled: false });
    const result = await env.api.updateUserHomeScreenConfiguration();
    assert.equal(result.failed, 0);
    for (const user of ['u1', 'u2']) {
        assert.deepEqual(env.kefin(user).homeScreen.sections, []);
        assert.deepEqual(env.kefin(user).homeScreen.pinnedLists, ['Mine;abc']);
        assert.deepEqual(env.kefin(user).watchTogether, { keep: 1 });
        assert.equal(env.prefs(user).chromecastVersion, 'stable');
        assert.ok(!env.slots(user).includes('smalllibrarytiles'));
    }
    assert.equal(await env.visit(), false);
});

test('Update All Users followed by an admin change without a visit in between', async () => {
    const env = setup(stored([], ['smalllibrarytiles']));
    env.admin('my-media', { enabled: true, order: 1 });
    await env.api.updateUserHomeScreenConfiguration();
    env.admin('my-media', { enabled: false });
    assert.equal(await env.visit(), false);
});

test('resetting one section for all users is not undone by the leftover slot', async () => {
    const env = setup(stored(['my-media;true', `${MOVED};true;7`], ['smalllibrarytiles', 'nextup']));
    env.admin('my-media', { enabled: false });
    env.admin('nextUp', { enabled: false });
    env.admin('continueWatching', { enabled: false });
    env.admin('continueWatchingAndNextUp', { enabled: false });
    await env.api.updateUserHomeScreenSectionConfiguration('my-media');
    assert.equal(await env.visit(), false);
    assert.equal(await env.visit('nextUp'), true, 'other slots keep counting');
    assert.match(env.pref(MOVED), /;true;7/);
});

// ---- c) fast changes

test('a change made while a save runs is saved afterwards', async () => {
    const env = setup();
    await env.openEditor();
    env.move(MOVED, 3);
    const first = env.editor.onSave();
    env.move(MOVED, 5);
    const second = env.editor.onSave();
    env.move(MOVED, 0);
    const third = env.editor.onSave();
    const posts = env.posts.length;
    await Promise.all([first, second, third]);
    assert.equal(env.posts.length - posts, 2, 'changes during a save are saved together');
    await env.openEditor();
    assert.equal(env.rows.indexOf(MOVED), 0);
});

test('a failed save is not repeated on its own, the next change saves everything', async () => {
    const env = setup();
    await env.openEditor();
    const posts = env.posts.length;
    env.failSaves = 1;
    await env.togglePair(true);
    await tick(20);
    assert.equal(env.posts.length - posts, 1);
    env.move(MOVED, 0);
    await env.editor.onSave();
    assert.match(env.pref(MOVED), /;true;1;/);
    assert.equal(env.kefin().homeScreen.pairNativeHomeSections, false);
});

test('Restore Defaults is not overwritten by a running or queued save', async () => {
    const env = setup();
    await env.openEditor();
    const start = env.rows.indexOf(MOVED);
    env.move(MOVED, 0);
    env.editor.onSave();
    env.move(MOVED, 1);
    env.editor.onSave();
    await env.restoreDefaults();
    await tick(30);
    assert.deepEqual(env.kefin().homeScreen.sections, []);
    assert.equal(env.rows.indexOf(MOVED), start);
});

test('a queued save still goes to the edited user after leaving the page', async () => {
    const env = setup({}, { users: ['admin', 'u2'], currentUser: 'admin' });
    env.g.location.hash = '#/mypreferenceshome?userId=u2';
    await env.openEditor();
    env.move(MOVED, 3);
    const first = env.editor.onSave();
    env.move(MOVED, 0);
    const second = env.editor.onSave();
    env.g.location.hash = '#/home';
    await Promise.all([first, second]);
    assert.deepEqual(env.prefs('admin'), {});
    assert.match(env.pref(MOVED, 'u2'), /;true;1;/);
});
