const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/homeScreen3.js'), 'utf8');
const start = source.indexOf('    let offscreenSections = null;');
const end = source.indexOf('    /**\n     * Main Entry Point');

function setup({ tv = false } = {}) {
    const observers = { visibility: [], children: [], resize: [] };
    class IntersectionObserver {
        constructor(callback) { this.callback = callback; this.targets = new Set(); observers.visibility.push(this); }
        observe(el) { this.targets.add(el); }
        unobserve(el) { this.targets.delete(el); }
        disconnect() { this.targets.clear(); }
    }
    class MutationObserver {
        constructor(callback) { this.callback = callback; observers.children.push(this); }
        observe() {}
        disconnect() { this.disconnected = true; }
    }
    class ResizeObserver {
        constructor(callback) { this.callback = callback; observers.resize.push(this); }
        observe() {}
        disconnect() {}
    }
    const document = { activeElement: null };
    const context = { IntersectionObserver, MutationObserver, ResizeObserver, document, isTvLayoutChrome: () => tv };
    vm.runInNewContext(`${source.slice(start, end)}\nthis.watch = watchOffscreenSections;`, context);
    return { watch: context.watch, observers, document };
}

function row() {
    const classes = new Set();
    const props = {};
    return {
        nodeType: 1,
        props,
        classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
        style: { setProperty: (k, v) => { props[k] = v; } },
        skeleton: false,
        querySelector(selector) { return selector === '.skeleton-card' && this.skeleton ? {} : null; },
        contains(el) { return el === this.focused; },
        focused: {}
    };
}
const entry = (target, isIntersecting, height = 348.5) => ({ target, isIntersecting, boundingClientRect: { height } });
const HIDDEN = 'kefin-section-offscreen';

test('far rows are hidden at their height and shown again when they come near', () => {
    const { watch, observers } = setup();
    const el = row();
    watch({ children: [el] });
    const io = observers.visibility[0];
    io.callback([entry(el, false)]);
    assert.equal(el.classList.contains(HIDDEN), true);
    assert.equal(el.props['--kefin-section-height'], '348.5px');
    io.callback([entry(el, true)]);
    assert.equal(el.classList.contains(HIDDEN), false);
});

test('rows without a height or with the focused element stay as they are', () => {
    const { watch, observers, document } = setup();
    const filtered = row();
    const focused = row();
    document.activeElement = focused.focused;
    watch({ children: [filtered, focused] });
    observers.visibility[0].callback([entry(filtered, false, 0), entry(focused, false)]);
    assert.equal(filtered.classList.contains(HIDDEN), false);
    assert.equal(focused.classList.contains(HIDDEN), false);
});

test('rows added later are watched, removed ones are released, a new container replaces the old one', () => {
    const { watch, observers } = setup();
    const container = { children: [] };
    watch(container);
    watch(container);
    assert.equal(observers.visibility.length, 1);
    const el = row();
    observers.children[0].callback([{ addedNodes: [el], removedNodes: [] }]);
    assert.equal(observers.visibility[0].targets.has(el), true);
    observers.children[0].callback([{ addedNodes: [], removedNodes: [el] }]);
    assert.equal(observers.visibility[0].targets.has(el), false);
    watch({ children: [] });
    assert.equal(observers.visibility.length, 2);
    assert.equal(observers.children[0].disconnected, true);
});

test('TV layout keeps every row, since the remote moves focus between rows', () => {
    const { watch, observers } = setup({ tv: true });
    watch({ children: [row()] });
    assert.equal(observers.visibility.length, 0);
});

test('rows still loading are hidden only once their placeholders are gone', () => {
    const { watch, observers } = setup();
    const el = row();
    const other = row();
    el.skeleton = true;
    watch({ children: [el, other] });
    const io = observers.visibility[0];
    io.callback([entry(el, false)]);
    assert.equal(el.classList.contains(HIDDEN), false);

    const observed = [];
    const observe = io.observe;
    io.observe = function (target) { observed.push(target); observe.call(this, target); };
    io.callback([entry(other, true)]);
    assert.deepEqual(observed, []);
    el.skeleton = false;
    io.callback([entry(other, true)]);
    assert.deepEqual(observed, [el]);
    io.callback([entry(el, false, 300)]);
    assert.equal(el.classList.contains(HIDDEN), true);
    assert.equal(el.props['--kefin-section-height'], '300px');
});

test('a new width drops stored heights, a height change alone does not', () => {
    const { watch, observers } = setup();
    const el = row();
    const container = { children: [el], clientWidth: 393, querySelectorAll: () => [el] };
    watch(container);
    observers.visibility[0].callback([entry(el, false)]);
    observers.resize[0].callback();
    assert.equal(el.classList.contains(HIDDEN), true);
    container.clientWidth = 852;
    observers.resize[0].callback();
    assert.equal(el.classList.contains(HIDDEN), false);
    assert.equal(observers.visibility[0].targets.has(el), true);
});
