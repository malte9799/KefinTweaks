// Run: node --test tests/fork-issue-fixes.test.cjs
// Exercise the actual functions from the scripts with DOM-shaped elements, not copies of them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
function extract(file, name) {
    const match = read(file).match(new RegExp(`^([ \\t]*)function ${name}\\([\\s\\S]*?^\\1\\}`, 'm'));
    assert.ok(match, `${name} not found in ${file}`);
    return match[0];
}
const jsFiles = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.js') && !file.includes('thirdparty'))
    .map((file) => path.join(dir, file));

class El {
    constructor(className = '', attrs = {}) { this.className = className; this.attrs = attrs; this.children = []; this.textContent = ''; }
    get firstChild() { return this.children[0] || null; }
    get classList() {
        const el = this;
        return { toggle(name, on) {
            const set = new Set(el.className.split(' ').filter(Boolean));
            if (on) set.add(name); else set.delete(name);
            el.className = [...set].join(' ');
        } };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    insertBefore(c, ref) { c.parent = this; this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, c); }
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    querySelector(sel) {
        const hit = (el) => sel.startsWith('[is=')
            ? el.attrs.is === sel.slice(5, -2)
            : sel.split('.').filter(Boolean).every((c) => el.className.split(' ').includes(c));
        for (const c of this.children) { if (hit(c)) return c; const deep = c.querySelector(sel); if (deep) return deep; }
        return null;
    }
}

function playedCard(played) {
    const card = new El('card');
    const indicators = card.appendChild(new El('cardIndicators'));
    if (played) indicators.appendChild(new El('playedIndicator indicator'));
    const button = card.appendChild(new El('', { is: 'emby-playstatebutton', 'data-played': String(played) }));
    button.appendChild(new El(`material-icons check playstatebutton-icon-${played ? 'played' : 'unplayed'}`));
    return { card, indicators, button };
}
const patchPlayed = vm.runInNewContext(`${extract('scripts/cardBuilder.js', 'patchCardPlayedState')}\npatchCardPlayedState;`,
    { document: { createElement: () => new El() } });

test('fresh watched state is painted on a stale cached card, and removed again', () => {
    const { card, indicators, button } = playedCard(false);
    patchPlayed(card, { UserData: { Played: true } });
    patchPlayed(card, { UserData: { Played: true } });
    assert.equal(indicators.children.length, 1);
    assert.equal(button.getAttribute('data-played'), 'true');
    assert.match(button.children[0].className, /icon-played/);

    patchPlayed(card, { UserData: { Played: false } });
    assert.equal(indicators.children.length, 0);
    assert.equal(button.getAttribute('data-played'), 'false');
    assert.match(button.children[0].className, /icon-unplayed/);
});

test('unwatched counts follow fresh data and cards without UserData stay untouched', () => {
    const { card, indicators } = playedCard(false);
    patchPlayed(card, { UserData: { Played: false, UnplayedItemCount: 3 } });
    assert.equal(indicators.children[0].textContent, '3');
    patchPlayed(card, { UserData: { Played: false, UnplayedItemCount: 2 } });
    assert.deepEqual(indicators.children.map((c) => c.textContent), ['2']);
    patchPlayed(card, {});
    assert.equal(indicators.children.length, 1);
    patchPlayed(card, { UserData: { Played: false, UnplayedItemCount: 0 } });
    assert.equal(indicators.children.length, 0);
});

test('native scrollers report scrollLeft, transformed ones their stored position', () => {
    const getCurrentPosition = vm.runInNewContext(`${extract('scripts/cardBuilder.js', 'getCurrentPosition')}\ngetCurrentPosition;`,
        { getScrollerMetrics: () => ({ scrollX: 120 }) });
    const scroller = (native) => ({ scrollLeft: 40, classList: { contains: () => native } });
    assert.equal(getCurrentPosition(scroller(true)), 40);
    assert.equal(getCurrentPosition(scroller(false)), 120);
});

function place(rect, size = { offsetWidth: 300, offsetHeight: 200 }) {
    const popover = { ...size, style: {} };
    vm.runInNewContext(`${extract('scripts/skinManager.js', 'positionPopover')}\npositionPopover;`,
        { window: { innerWidth: 1400, innerHeight: 800 } })(popover, rect && { getBoundingClientRect: () => rect });
    return [popover.style.left, popover.style.top];
}
test('the appearance popover opens at its button and never at the left edge without one', () => {
    assert.deepEqual(place({ right: 1300, bottom: 50, top: 10, width: 40, height: 40 }), ['1000px', '66px']);
    assert.deepEqual(place({ right: 1399, bottom: 50, top: 10, width: 40, height: 40 }), ['1092px', '66px']);
    assert.deepEqual(place({ right: 0, bottom: 0, top: 0, width: 0, height: 0 }), ['1092px', '64px']);
    assert.deepEqual(place(null), ['1092px', '64px']);
});

test('no link ignores the Base URL by starting at /web/', () => {
    const offenders = jsFiles('scripts').filter((file) => /(?:`|'|")\/web\/(?:#|index\.html)/.test(read(file)
        // apiHelper prefixes this one with the server address
        .replace('const itemUrl = `/web/#/details', '')));
    assert.deepEqual(offenders, []);
});

test('the skins editor keeps every property of a custom skin', () => {
    const mapper = read('configuration/skinManager-configuration.js').match(/\.map\((s => \(\{[^}]*\}\))\), null, 2\)/)?.[1];
    assert.ok(mapper, 'Skins JSON mapping not found');
    const skin = { name: 'Mine', author: 'me', url: [], optionalIncludes: [{ name: 'x' }], enabled: true };
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInNewContext(mapper)(skin))), { ...skin, colorSchemes: [] });
});

test('info-level module logs are silent unless kefinTweaksDebug is set', () => {
    for (const file of [...jsFiles('scripts'), ...jsFiles('configuration'), ...jsFiles('helpers')]) {
        if (file.includes('homescreenBenchmark')) continue;
        for (const [line] of read(file).matchAll(/^.*const (?:DEBUG_)?LOG = .*$/gm)) {
            let calls = 0;
            const run = (value) => vm.runInNewContext(`${line.trim()}\n(typeof LOG === 'function' ? LOG : DEBUG_LOG)('x')`,
                { console: { log: () => { calls++; } }, localStorage: { getItem: () => value } });
            run(null);
            assert.equal(calls, 0, file);
            run('true');
            assert.equal(calls, 1, file);
        }
    }
});
