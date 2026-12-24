// Run: node --test tests/spotlight-layout.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const js = read('scripts/cardBuilder.js');
const css = read('scripts/cardBuilder.css');

/** A slide whose tagline box reacts to data-fit the way the stylesheet positions it. */
function slide({ width, taglineWidth, buttonsRight, metadataRight = 0, buttonsTop = 340 }) {
    const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
    const props = {};
    const tagline = {
        dataset: {},
        style: { setProperty: (name, value) => { props[name] = parseFloat(value); } },
        getBoundingClientRect() {
            if (this.dataset.fit === 'beside-buttons') {
                const left = props['--spotlight-tagline-start'];
                return box(left, 345, left + Math.min(taglineWidth, props['--spotlight-tagline-space'], 700), 400);
            }
            return box((width - taglineWidth) / 2, 345, (width + taglineWidth) / 2, 400);
        },
    };
    const el = (rect) => ({ getBoundingClientRect: () => rect });
    const buttons = [el(box(40, buttonsTop, 140, buttonsTop + 48)), el(box(buttonsRight - 60, buttonsTop + 9, buttonsRight, buttonsTop + 39))];
    const metadata = metadataRight ? [el(box(40, 330, metadataRight, 360))] : [];
    return {
        tagline,
        getBoundingClientRect: () => box(0, 0, width, 420),
        querySelector: (selector) => (selector.includes('tagline') ? tagline : null),
        querySelectorAll: (selector) => [
            ...(selector.includes('buttons') ? buttons : []),
            ...(selector.includes('metadata') ? metadata : []),
        ],
    };
}

function fit(options) {
    const start = js.indexOf('    const SPOTLIGHT_TAGLINE_GAP');
    assert.notEqual(start, -1, 'the tagline is not fitted to the button row');
    const source = js.slice(start, js.indexOf('    /** Fires when the slide becomes visible', start));
    const target = slide(options);
    vm.runInNewContext(`${source}\nfitSpotlightTagline;`)(target);
    return { state: target.tagline.dataset.fit, rect: target.tagline.getBoundingClientRect() };
}

test('a short tagline stays centred', () => {
    const { state, rect } = fit({ width: 1238, taglineWidth: 100, buttonsRight: 395 });
    assert.equal(state, undefined);
    assert.equal((rect.left + rect.right) / 2, 619);
});

test('a long tagline moves clear of the rating', () => {
    const { state, rect } = fit({ width: 1238, taglineWidth: 591, buttonsRight: 395 });
    assert.equal(state, 'beside-buttons');
    assert.ok(rect.left > 395 && rect.right < 1238, JSON.stringify(rect));
});

test('a long tagline also clears metadata that reaches its height', () => {
    const { rect } = fit({ width: 1238, taglineWidth: 591, buttonsRight: 300, metadataRight: 450 });
    assert.ok(rect.left > 450);
});

test('a tagline below the buttons is left alone, and one without room is hidden', () => {
    assert.equal(fit({ width: 1238, taglineWidth: 591, buttonsRight: 395, buttonsTop: 200 }).state, undefined);
    assert.equal(fit({ width: 600, taglineWidth: 300, buttonsRight: 420 }).state, 'hidden');
    assert.match(css, /\.spotlight-tagline\[data-fit="hidden"\] \{\s*visibility: hidden !important;/);
});

test('phones in landscape keep room for the logo in every spotlight', () => {
    const query = '@media (orientation: landscape) and (max-height: 500px) {';
    const block = css.slice(css.indexOf(query), css.indexOf('\n}\n', css.indexOf(query)));
    assert.ok(css.includes(query), 'no rules for low landscape viewports');
    // Portrait, tablets and desktop are untouched: every rule sits in the query and is mobile only
    const selectors = block.slice(query.length).match(/^\t[.@:\w].*\{$/gm);
    assert.ok(selectors.length > 0 && selectors.every((s) => s.startsWith('\t.layout-mobile .spotlight-section[data-layout')));

    const rule = (selector, property) => {
        const start = block.indexOf(`\t.layout-mobile .spotlight-section${selector} {`);
        assert.notEqual(start, -1, selector);
        return block.slice(start, block.indexOf('}', start)).match(new RegExp(`${property}: ([^;]+);`))[1];
    };
    const REM = 16;
    const height = (selector, viewport) => {
        const [, vh, px] = rule(`${selector} .spotlight-banner-container`, 'height').match(/^max\((\d+)vh, (\d+)px\)/);
        return Math.max(viewport * vh / 100, Number(px));
    };
    const padding = (selector) => {
        const [top, , bottom] = rule(`${selector} .spotlight-overlay`, 'padding').split(' ').map(parseFloat);
        return (top + bottom) * REM;
    };
    const buttonsAndGaps = 48 + 2 * REM;
    for (const viewport of [320, 375, 390, 430]) {
        for (const size of ['normal', 'full']) {
            const border = height(`[data-layout][data-size="${size}"]`, viewport) - padding('[data-layout]') - buttonsAndGaps;
            assert.ok(border >= 60, `Border ${size} at ${viewport}px leaves ${border}px`);
        }
        const borderless = height('[data-layout="Borderless"][data-size]', viewport) - padding('[data-layout="Borderless"]') - buttonsAndGaps;
        assert.ok(borderless >= 60, `Borderless at ${viewport}px leaves ${borderless}px`);
    }
});
