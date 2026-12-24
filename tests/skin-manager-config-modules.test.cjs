// Run: node --test tests/skin-manager-config-modules.test.cjs
// Drives the real Skin Manager configuration modal: tick, switch category, save, cancel.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('configuration/skinManager-configuration.js');
const url = (author, file) => `https://cdn.jsdelivr.net/gh/${author}/repo@main/${file}`;
const skin = (name, ...files) => ({ name, optionalIncludes: files.map((file) => ({ name: file, url: url('me', file) })) });

class El {
    constructor(attrs = {}) {
        this.attrs = attrs; this.listeners = {}; this.style = {}; this.checked = 'checked' in attrs;
        this.classList = { contains: (name) => (attrs.class || '').split(' ').includes(name) };
    }
    getAttribute(name) { return this.attrs[name] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    fire(type, target = this) { return Promise.all([...(this.listeners[type] || [])].map((fn) => fn({ target }))); }
}
const checkboxes = (html) => [...html.matchAll(/<input type="checkbox"([^>]*)>/g)].map(([, text]) => {
    const attrs = Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (/\schecked\s/.test(text)) attrs.checked = '';
    return new El(attrs);
});

function setup(optionalIncludes) {
    const catalog = {
        globalOptionalIncludes: [{ name: 'g', url: url('me', 'g.css') }, { name: 'h', url: url('some-one', 'h.css') }],
        skins: [skin('Finimalism 7', 'a.css', 'b.css'), skin('Neo-Fin', 'n.css'), skin('Neo', 'n.css')]
    };
    const window = {
        innerWidth: 1000, KefinTweaksDefaultSkinsConfig: catalog, KefinTweaksConfig: { skins: [], optionalIncludes },
        KefinTweaksUtils: { saveConfigToJavaScriptInjector: async () => {} }
    };
    let select, editor, saveButton, modal, renders;
    const makeEditor = (html) => {
        const el = new El();
        el.boxes = checkboxes(html);
        Object.defineProperty(el, 'innerHTML', { set(value) { renders++; el.boxes = checkboxes(value); } });
        return el;
    };
    window.ModalSystem = {
        close() {},
        create(options) {
            select = new El(); select.value = 'global';
            editor = makeEditor(options.content.innerHTML); saveButton = new El();
            const byId = { '#optionalIncludesCategory': select, '#optionalIncludesEditor': editor };
            modal = { dialogContent: { querySelector: (s) => byId[s] || null }, dialogFooter: { querySelector: () => saveButton } };
            options.onOpen(modal);
        }
    };
    const context = vm.createContext({
        window, alert(message) { throw new Error(message); }, console: { log() {}, warn() {}, error() {} },
        document: {
            createElement: () => new El(),
            getElementById: (id) => (id === 'optionalIncludesCategory' ? select : null),
            querySelectorAll: (s) => (s === '.optionalIncludeCheckbox' ? editor.boxes : [])
        }
    });
    vm.runInContext(source, context);
    const box = (key) => editor.boxes.find((b) => b.getAttribute('data-key') === key);
    return {
        open: () => window.KefinTweaksFeatureConfigs.skinManager.openConfigModal(),
        async show(category) { select.value = category; renders = 0; await select.fire('change'); return renders; },
        async set(key, checked) { const b = box(key); b.checked = checked; await editor.fire('change', b); },
        checked: (key) => box(key).checked,
        save: () => saveButton.fire('click'),
        saved: () => JSON.parse(JSON.stringify(window.KefinTweaksConfig.optionalIncludes)),
        // The lookup used when a skin is loaded
        loads: vm.runInNewContext(`${read('scripts/skinManager.js').match(/^ {4}function isOptionalIncludeEnabled\([\s\S]*?^ {4}\}/m)[0]}
            (key) => isOptionalIncludeEnabled(key, false, { optionalIncludes: [] })`, { window })
    };
}

test('ticks in several categories survive switching and are all saved', async () => {
    const m = setup([]);
    await m.open();
    await m.set('global-me-g.css', true);
    await m.show('Finimalism 7');
    await m.set('Finimalism_7-me-a.css', true);
    await m.show('Neo-Fin');
    await m.set('Neo-Fin-me-n.css', true);
    await m.show('global');
    assert.equal(m.checked('global-me-g.css'), true);
    await m.save();
    for (const key of ['global-me-g.css', 'Finimalism_7-me-a.css', 'Neo-Fin-me-n.css']) assert.equal(m.loads(key), true, key);
    for (const key of ['Finimalism_7-me-b.css', 'Neo-me-n.css']) assert.equal(m.loads(key), false, key);
});

test('closing without saving discards the ticks', async () => {
    const m = setup([{ key: 'global-me-g.css', enabled: false }]);
    await m.open();
    await m.set('global-me-g.css', true);
    await m.show('Finimalism 7');
    await m.set('Finimalism_7-me-a.css', true);
    assert.deepEqual(m.saved(), [{ key: 'global-me-g.css', enabled: false }]);
    await m.open();
    assert.equal(m.checked('global-me-g.css'), false);
    await m.show('Finimalism 7');
    assert.equal(m.checked('Finimalism_7-me-a.css'), false);
});

test('repeated saves replace the entry of a skin with a space or "-" in its name', async () => {
    const m = setup([]);
    for (const enabled of [true, false, true]) {
        await m.open();
        await m.show('Finimalism 7');
        await m.set('Finimalism_7-me-a.css', enabled);
        await m.show('Neo-Fin');
        await m.set('Neo-Fin-me-n.css', enabled);
        await m.save();
        assert.equal(m.loads('Finimalism_7-me-a.css'), enabled);
        assert.equal(m.loads('Neo-Fin-me-n.css'), enabled);
        const keys = m.saved().map((entry) => entry.key);
        assert.equal(new Set(keys).size, keys.length, 'no duplicates');
    }
});

test('saving removes existing duplicates without changing what loads', async () => {
    const before = [
        { key: 'Finimalism_7-me-a.css', enabled: true }, { key: 'Finimalism_7-me-a.css', enabled: false },
        { key: 'global-me-g.css', enabled: false }, { key: 'global-me-g.css', enabled: true },
        'global-some-one-h.css', { key: 'Gone-me-x.css', enabled: true }
    ];
    const m = setup(before);
    const effective = () => ['Finimalism_7-me-a.css', 'global-me-g.css', 'global-some-one-h.css', 'Gone-me-x.css'].map(m.loads);
    const loadedBefore = effective();
    assert.deepEqual(loadedBefore, [true, false, true, true]);
    await m.open();
    assert.equal(m.checked('global-me-g.css'), false, 'editor shows the entry that loads');
    assert.equal(m.checked('global-some-one-h.css'), true);
    await m.save();
    assert.deepEqual(effective(), loadedBefore);
    const keys = m.saved().map((entry) => entry.key);
    assert.equal(new Set(keys).size, keys.length);
});

test('switching categories does not stack listeners', async () => {
    const m = setup([]);
    await m.open();
    for (const category of ['Finimalism 7', 'global', 'Neo', 'global']) assert.equal(await m.show(category), 1);
});
